import { kfAt, kfIndex } from "./ease";
import { exportFrameTimes } from "./frame-grid";
import type { SceneCue } from "./input";
import { lastSpokenMs } from "./layout";
import { COVER_OPACITY, carriesWord } from "./readable";
import { type Box, type Measure, type Piece, type PieceBoundsSampler, pieceBoundsSampler } from "./scene";

/**
 * One handoff rule for every program (as the inserted-scene cut is one rule): where two cues spoken one after the other are both
 * on screen and a piece of one crosses a word of the other, they hand over at one time instead of painting over each other.
 *
 * For cues A then B whose pieces (by the `<scene>:<cue>:` id; clip-wide pieces are left alone) are both live on some painted
 * frame, if on such a frame a piece of one covers a word-carrying text piece of the other (`carriesWord`), both opacity > 0.3 with
 * intersecting boxes, both are cut at
 *
 *   X = clamp(A's last piece end, lo, hi),  lo = A's last spoken word end (`lastSpokenMs`),  hi = B's first word start,
 *
 * B's pieces start at X or later and A's covering pieces end by X (a piece left with no time is dropped); "A's last piece end"
 * is the last end of A's covering pieces. Tracks are kept, so B joins its entrance partway, and every word keeps every spoken
 * frame it had: A's words end by lo <= X, B's start at hi >= X. A's pieces that cover nothing keep their times: a backdrop shared
 * by a run of cues (Index's card, named for the run's first cue) and earlier cues held as context (Dialogue's thread) stay as the
 * template draws them. Everything of B before X is its own lead, so all of it waits and its entrance stays whole.
 *
 * Any two speakers: a speaker change drawn in the same place is the same collision, and a template that gives speakers their own
 * lanes never meets the box test. Speech that overlaps (hi < lo: B speaks before A's last word ends) is never cut, since no handoff
 * time keeps both voices' spoken frames; drawing two voices at once apart is the template's job.
 *
 * Covering (`covers`): text over or under a word muddles it either way; a shape covers it only painted above it (a later paint
 * order), so a card, screen or paper of one cue that the next cue's words are drawn on is not a collision.
 */


/** The word a text piece draws, by the id convention `<scene>:<cue>:w<word>…` (`w3`, `w3l1`, `w3:base`); null for anything else. */
const WORD_STEM = /^[^:]+:\d+:w\d+/;
function wordStem(piece: Piece): string | null {
  return piece.kind === "text" ? (WORD_STEM.exec(piece.id)?.[0] ?? null) : null;
}

/** The cue number a piece's id names (`<scene>:<cue>:…`), or null when it names none. */
export function pieceCueNumber(piece: Piece): number | null {
  const id = piece.id;
  const start = id.indexOf(":") + 1;
  if (start === 0) return null;
  let end = id.indexOf(":", start);
  if (end === -1) end = id.length;
  if (end === start) return null;
  let cue = 0;
  for (let at = start; at < end; at++) {
    const digit = id.charCodeAt(at) - 48;
    if (digit < 0 || digit > 9) return null;
    cue = cue * 10 + digit;
  }
  return cue;
}

const intersects = (a: Box, b: Box): boolean => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;

const union = (drawn: readonly { readonly box: Box }[]): Box => {
  let { x1, y1, x2, y2 } = drawn[0]!.box;
  for (const { box } of drawn) [x1, y1, x2, y2] = [Math.min(x1, box.x1), Math.min(y1, box.y1), Math.max(x2, box.x2), Math.max(y2, box.y2)];
  return { x1, y1, x2, y2 };
};

/** A piece as drawn on one frame: its box, kind and paint order (z, then position in the piece list, as both painters sort). */
export interface DrawnPiece {
  readonly box: Box;
  readonly kind: Piece["kind"];
  readonly z: number;
  readonly order: number;
}

/** Whether `piece` covers the word carried by `word` on that frame: their boxes meet, and `piece` is text or paints above it. */
export function covers(piece: DrawnPiece, word: DrawnPiece): boolean {
  if (!intersects(piece.box, word.box)) return false;
  return piece.kind === "text" || piece.z > word.z || (piece.z === word.z && piece.order > word.order);
}

/** One piece sampled in time order: the opacity track's keyframe cursor (`kfIndex`), and its bounds once it is drawn. */
interface Sampler {
  bounds: PieceBoundsSampler | null;
  o: number;
}

/** A piece's flags while one pair of cues is checked: it could cover the other cue's words; it was found covering one. */
const COULD_COVER = 1;
const FOUND = 2;

/**
 * `pieces` with each colliding handoff cut at one time; the same array when nothing collides.
 *
 * Cost: each cue's window is computed once (again only after a cut moves its pieces); a later cue is checked against A only while
 * some cue from it on starts before A's window ends; only the pieces that could take part are sampled, on the painted frames where
 * both cues have them, skipping frames on which none of them can have changed, and sampling a pair stops once nothing more can be
 * found.
 */
export function separateCueHandoffs(pieces: readonly Piece[], cues: readonly SceneCue[], measure: Measure, fps?: number): readonly Piece[] {
  const count = pieces.length;
  const from = new Float64Array(count);
  const to = new Float64Array(count);
  const word = new Uint8Array(count);
  const flags = new Uint8Array(count);
  const byCue: number[][] = cues.map(() => []);
  for (let index = 0; index < count; index++) {
    const piece = pieces[index]!;
    from[index] = piece.fromMs;
    to[index] = piece.toMs;
    const cue = pieceCueNumber(piece);
    if (cue === null || cue >= cues.length) continue;
    byCue[cue]!.push(index);
    if (carriesWord(piece)) word[index] = 1;
  }
  const firstWord = cues.map((cue) => Math.min(...cue.words.map((spoken) => spoken.startMs)));
  // Each cue's live window (its pieces' earliest start and latest end), computed once and again only after a cut moves its pieces.
  const windows: ({ start: number; end: number } | null)[] = cues.map(() => null);
  const window = (cue: number): { start: number; end: number } => {
    const known = windows[cue];
    if (known) return known;
    let start = Number.POSITIVE_INFINITY;
    let end = Number.NEGATIVE_INFINITY;
    for (const index of byCue[cue]!) {
      if (to[index]! <= from[index]!) continue;
      start = Math.min(start, from[index]!);
      end = Math.max(end, to[index]!);
    }
    windows[cue] = { start, end };
    return windows[cue]!;
  };
  // The pieces of `indexes` that `wanted` keeps, live and drawn at `t` with opacity over the cover floor. `samplers` resume each
  // piece's keyframe searches where the previous (earlier) time left them. `steady` is lowered to the first time from `t` on at which
  // what it saw can change (a piece starts or ends, its opacity or its box moves): until then every frame draws the same.
  let steady = Number.POSITIVE_INFINITY;
  const drawnAt = (indexes: readonly number[], wanted: (index: number) => boolean, t: number, samplers: Map<number, Sampler>): (DrawnPiece & { word: boolean })[] => {
    const drawn: (DrawnPiece & { word: boolean })[] = [];
    for (const index of indexes) {
      if (!wanted(index)) continue;
      if (t < from[index]!) {
        steady = Math.min(steady, from[index]!);
        continue;
      }
      if (t >= to[index]!) continue;
      steady = Math.min(steady, to[index]!);
      const piece = pieces[index]!;
      const sampler = samplers.get(index) ?? { bounds: null, o: 1 };
      samplers.set(index, sampler);
      const o = piece.track.o;
      if (o) {
        const at = kfIndex(t, o, sampler.o);
        if (at > 0) sampler.o = at;
        steady = Math.min(steady, at === 0 ? o[0]![0] : at >= o.length ? Number.POSITIVE_INFINITY : o[at - 1]![1] === o[at]![1] ? o[at]![0] : t);
        if (Math.min(1, kfAt(t, o, at)) <= COVER_OPACITY) continue;
      }
      sampler.bounds ??= pieceBoundsSampler(piece, measure);
      const box = sampler.bounds.at(t);
      steady = Math.min(steady, sampler.bounds.steadyUntil);
      if (box && box.x2 > box.x1 && box.y2 > box.y1) drawn.push({ box, kind: piece.kind, z: piece.z, order: index, word: word[index] === 1 });
    }
    return drawn;
  };
  // Paint order of a piece: z, then its place in the list.
  const above = (index: number, other: number): boolean => pieces[index]!.z > pieces[other]!.z || (pieces[index]!.z === pieces[other]!.z && index > other);
  // The word of `indexes` painted lowest (-1 without one), and whether a piece could cover one of the other cue's words given the
  // lowest of them: it is text, or a shape painted above that word.
  const lowestWord = (indexes: readonly number[]): number => {
    let lowest = -1;
    for (const index of indexes) if (word[index] === 1 && (lowest < 0 || above(lowest, index))) lowest = index;
    return lowest;
  };
  const couldCover = (index: number, lowest: number): boolean => lowest >= 0 && (pieces[index]!.kind === "text" || (pieces[index]!.kind === "shape" && above(index, lowest)));
  // The pieces of A that cover a word of B, and whether some piece of B covers a word of A, on a painted frame of `[start, end)`.
  const coverers = (a: number, b: number, start: number, end: number): { a: number[]; b: boolean } => {
    const found = { a: [] as number[], b: false };
    const piecesA = byCue[a]!.filter((index) => from[index]! < end && to[index]! > start);
    const piecesB = byCue[b]!.filter((index) => from[index]! < end && to[index]! > start);
    const lowestA = lowestWord(piecesA);
    const lowestB = lowestWord(piecesB);
    // Only these can take part: the pieces that could cover the other cue's words, and those words.
    let pendingA = 0;
    let pendingB = false;
    for (const index of piecesA) {
      if (couldCover(index, lowestB)) [flags[index], pendingA] = [COULD_COVER, pendingA + 1];
    }
    for (const index of piecesB) {
      if (couldCover(index, lowestA)) [flags[index], pendingB] = [COULD_COVER, true];
    }
    const sideA = piecesA.filter((index) => flags[index] === COULD_COVER || (pendingB && word[index] === 1));
    const sideB = piecesB.filter((index) => flags[index] === COULD_COVER || (pendingA > 0 && word[index] === 1));
    if (sideA.length > 0 && sideB.length > 0) {
      let first = Number.NEGATIVE_INFINITY;
      let last = Number.POSITIVE_INFINITY;
      for (const side of [sideA, sideB]) {
        let sideFrom = Number.POSITIVE_INFINITY;
        let sideTo = Number.NEGATIVE_INFINITY;
        for (const index of side) [sideFrom, sideTo] = [Math.min(sideFrom, from[index]!), Math.max(sideTo, to[index]!)];
        [first, last] = [Math.max(first, sideFrom), Math.min(last, sideTo)];
      }
      const samplers = new Map<number, Sampler>();
      const smallerB = sideB.length < sideA.length;
      // Still looked for: A's pieces that could cover and are not found yet, and whether B covers.
      const wantedA = (index: number) => flags[index] === COULD_COVER || (pendingB && word[index] === 1);
      const wantedB = (index: number) => (pendingB && flags[index] === COULD_COVER) || (pendingA > 0 && word[index] === 1);
      let next = Number.NEGATIVE_INFINITY;
      for (const t of exportFrameTimes(Math.max(start, first), Math.min(end, last), fps)) {
        if (pendingA === 0 && !pendingB) break;
        // Nothing sampled on the last frame changes before `next`: this frame draws the same, so it finds nothing new.
        if (t < next) continue;
        steady = Number.POSITIVE_INFINITY;
        // The smaller side first: a frame where it draws nothing needs no bounds from the other.
        const one = smallerB ? drawnAt(sideB, wantedB, t, samplers) : drawnAt(sideA, wantedA, t, samplers);
        next = steady;
        if (one.length === 0) continue;
        const other = smallerB ? drawnAt(sideA, wantedA, t, samplers) : drawnAt(sideB, wantedB, t, samplers);
        next = steady;
        if (other.length === 0 || !intersects(union(one), union(other))) continue;
        const [drawnA, drawnB] = smallerB ? [other, one] : [one, other];
        for (const pa of drawnA) {
          for (const pb of drawnB) {
            if (pb.word && flags[pa.order] === COULD_COVER && covers(pa, pb)) {
              flags[pa.order] = COULD_COVER | FOUND;
              found.a.push(pa.order);
              pendingA--;
            }
            if (pendingB && pa.word && covers(pb, pa)) [pendingB, found.b] = [false, true];
          }
        }
      }
    }
    for (const index of piecesA) flags[index] = 0;
    for (const index of piecesB) flags[index] = 0;
    return found;
  };
  // The earliest start of any cue's window from cue `b` on: a later cue can meet A only while this is before A's end. A cut only
  // moves windows later, so a value computed before it stays a safe bound.
  const earliestFrom: number[] = new Array(cues.length + 1).fill(Number.POSITIVE_INFINITY);
  for (let b = cues.length - 1; b >= 0; b--) earliestFrom[b] = Math.min(earliestFrom[b + 1]!, window(b).start);
  let changed = false;
  for (let a = 0; a < cues.length; a++) {
    const lo = lastSpokenMs(cues[a]!);
    for (let b = a + 1; b < cues.length && earliestFrom[b]! < window(a).end; b++) {
      const hi = firstWord[b]!;
      // Speech that overlaps (B speaks before A's last word ends) is two voices at once: separate lanes are the template's job.
      if (hi < lo) continue;
      const windowA = window(a);
      const windowB = window(b);
      const start = Math.max(windowA.start, windowB.start);
      const end = Math.min(windowA.end, windowB.end);
      if (start >= end) continue;
      const cover = coverers(a, b, start, end);
      if (cover.a.length === 0 && !cover.b) continue;
      let lastCover = Number.NEGATIVE_INFINITY;
      for (const index of cover.a) lastCover = Math.max(lastCover, to[index]!);
      const handoff = Math.min(hi, Math.max(lo, lastCover));
      // A word drawn as several pieces (letters, parts) leaves whole: cutting only the letters that cross B would leave a
      // fragment of it beside B's words (Wallpaper's "ME" of "TIME" reading "TO ME").
      const stems = new Set<string>();
      for (const index of cover.a) {
        const stem = wordStem(pieces[index]!);
        if (stem !== null) stems.add(stem);
      }
      const leaving = stems.size === 0 ? cover.a : [...cover.a, ...byCue[a]!.filter((index) => stems.has(wordStem(pieces[index]!) ?? ""))];
      for (const index of leaving) {
        if (to[index]! > handoff) [to[index], changed, windows[a]] = [handoff, true, null];
      }
      for (const index of byCue[b]!) {
        if (from[index]! < handoff) [from[index], changed, windows[b]] = [handoff, true, null];
      }
    }
  }
  if (!changed) return pieces;
  const cut: Piece[] = [];
  pieces.forEach((piece, index) => {
    const fromMs = from[index]!;
    const toMs = to[index]!;
    if (toMs <= fromMs) return;
    cut.push(fromMs === piece.fromMs && toMs === piece.toMs ? piece : { ...piece, fromMs, toMs });
  });
  return cut;
}
