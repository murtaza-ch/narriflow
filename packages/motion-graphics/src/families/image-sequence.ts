import { type Ease, type Frames, type Measure, type Piece, roundedRectPath, type ShapePiece, type Track } from "@narriflow/caption-scene";
import type { GraphicBuildInput, GraphicBuildResult, GraphicProgram } from "../contract";
import {
  type Beat,
  blockTextPiece,
  combine,
  fade,
  fadeFrames,
  fadeScale,
  type GraphicFace,
  graphicFace,
  introAt,
  inTurn,
  introSpan,
  layeredTracks,
  lineAnchor,
  mixColour,
  moveTrack,
  mutedText,
  outroAt,
  outroSpan,
  panelPath,
  type Phases,
  phases,
  photoSlot,
  restBox,
  rise,
  shrink,
  sink,
  type Step,
  type TextBlock,
  textBlock,
  wipeClip,
} from "../kit";

/**
 * image-sequence: three uploaded photos sequenced through fixed rounded image windows (families.md §14).
 *
 * - `image-carousel-classic` (OpusClip's Image carousel): three level landscape windows; the front
 *   one lands, the two others slide out from behind it into an overlapping row, each caption on its
 *   own plate below its photo.
 * - `card-swap-classic` (OpusClip's Card swap): a stack of three level 3:2 cards. At each swap the
 *   front card slides away and fades, the next one comes forward, and the departed photo returns to
 *   the back of the stack; the caption footer changes with it.
 * - `image-story-classic` (OpusClip's Image story): a tall rounded window under three story bars;
 *   the photos crossfade in turn and the caption beneath changes with them.
 * - `fast-cut-classic` (OpusClip's Fast cut): one fixed landscape window; each cut opens the next
 *   photo with a brief opacity gate and a small punch-in, and the caption footer changes.
 *
 * Photos are image slots (soft placeholder cards until ticket 10 draws uploads), each tinted apart so
 * an empty sequence still reads as three photos. They only move, scale uniformly and fade; nothing is
 * drawn on them, and they take the graphic's highest z values (images are topmost). A card swap
 * changes which card is in front only where the departing card has fully faded, by ending one piece
 * and starting another at the new z. Captions use the title font, the "1/3" index the body font.
 *
 * The three photos share the reading hold in equal parts; every swap is a short beat inside it.
 *
 * Layout in design units (1 u = 1 px on a 1080-wide 9:16 canvas at scale 1).
 */

const TIMING = { introMs: 600, outroMs: 300 } as const;
const COUNT = 3;
const Z = { plate: 0, text: 2, bar: 1, barFill: 2, photo: 20 } as const;

type Pt = { readonly x: number; readonly y: number };

interface Ctx {
  readonly input: GraphicBuildInput;
  readonly u: number;
  readonly measure: Measure;
  readonly ph: Phases;
  readonly centre: Pt;
  readonly panel: string;
  readonly ink: string;
  readonly accent: string;
  readonly captions: readonly string[];
  readonly captionFace: GraphicFace;
  readonly indexFace: GraphicFace;
  readonly rtl: boolean;
  readonly language: string | null;
  /** Content leaves over the first half of the outro. */
  readonly exit: Step;
}

function context(input: GraphicBuildInput): Ctx {
  const ph = phases(input.fromMs, input.toMs, TIMING);
  const captions = [1, 2, 3].map((n) => input.fields[`caption${n}`]?.text ?? "");
  const captionFace = graphicFace(input.fonts.title ?? "Inter Tight", "bold");
  const probe = textBlock({ text: captions.find((text) => text.trim() !== "") ?? "", font: captionFace, sizePx: 10, maxWidth: 1e9 }, input.measure);
  return {
    input,
    u: input.u,
    measure: input.measure,
    ph,
    centre: input.centerPx,
    panel: input.colours.panel!,
    ink: input.colours.text!,
    accent: input.colours.accent!,
    captions,
    captionFace,
    indexFace: graphicFace(input.fonts.body ?? "Inter", "bold"),
    rtl: probe.direction === "rtl",
    language: input.language,
    exit: { move: combine(sink(10 * input.u), fade()), beat: outroSpan(ph, 0, 0.5) },
  };
}

/** The placeholder tones of the three photos: apart from each other, all drawn from the palette. */
function photoTones(c: Ctx, index: number): { fill: string; ink: string } {
  const fill = [mixColour(c.panel, c.accent, 0.24), mixColour(c.panel, c.ink, 0.14), mixColour(c.panel, c.accent, 0.46)][index]!;
  return { fill, ink: mixColour(fill, c.ink, 0.3) };
}

const indexText = (index: number) => `${index + 1}/${COUNT}`;

/**
 * The hold split into three equal segments; swap `k` (1, 2) is a beat of `durMs` centred on the
 * boundary between segments `k - 1` and `k`.
 */
function swaps(ph: Phases, longestMs: number): { startMs: number; durMs: number }[] {
  const hold = ph.outroStart - ph.introEnd;
  const segment = hold / COUNT;
  const durMs = Math.min(longestMs, segment * 0.6);
  return [1, 2].map((k) => ({ startMs: ph.introEnd + k * segment - durMs / 2, durMs }));
}

/** Absolute time `fraction` of the way through a swap beat. */
const atSwap = (swap: { startMs: number; durMs: number }, fraction: number) => swap.startMs + swap.durMs * fraction;
const beatOf = (swap: { startMs: number; durMs: number }, from: number, to: number): Beat => ({ startMs: atSwap(swap, from), durMs: swap.durMs * (to - from) });

/** A caption plate: one opaque piece that fades in after `fadeIn` and out over `fadeOut`. */
function plate(c: Ctx, id: string, at: Pt, width: number, height: number, fadeIn: Beat, fadeOut: Beat): ShapePiece {
  return {
    id,
    kind: "shape",
    z: Z.plate,
    fromMs: c.ph.fromMs,
    toMs: c.ph.toMs,
    track: { ...moveTrack(at, { move: rise(14 * c.u), beat: fadeIn }, { move: shrink(0.96), beat: fadeOut }), o: fadeFrames(fadeIn, fadeOut) },
    path: panelPath(width, height, Math.min(22 * c.u, height / 2)),
    fill: { colour: c.panel },
  };
}

/**
 * Text that holds for one segment: it rises in over `enter` (or the intro), and fades out over
 * `leave` (or with the content at the end).
 */
function segmentText(c: Ctx, block: TextBlock, o: { id: string; x1: number; x2: number; top: number; align: "start" | "center" | "end"; fill: string; enter: Beat; leave: Beat | null }): Piece[] {
  const leaveBeat = o.leave ?? c.exit.beat;
  const toMs = o.leave ? o.leave.startMs + o.leave.durMs : c.ph.toMs;
  // Lines fade one after another, never two at once (their ink boxes may touch): in reading order on
  // the way in, last line first on the way out.
  const n = Math.max(1, block.lines.length);
  const inDur = o.enter.durMs / (1 + 0.6 * (n - 1));
  return block.lines.map((line, index) => {
    const enter: Beat = { startMs: o.enter.startMs + index * 0.6 * inDur, durMs: inDur };
    const exit: Step = { move: combine(sink(8 * c.u), fade()), beat: { startMs: leaveBeat.startMs + ((n - 1 - index) * leaveBeat.durMs) / n, durMs: leaveBeat.durMs / n } };
    const at = lineAnchor(line, o.align, o.x1, o.x2);
    return blockTextPiece(block, {
      id: `${o.id}:${index}`,
      z: Z.text,
      fromMs: o.enter.startMs,
      toMs,
      text: line.text,
      fill: o.fill,
      anchor: at.anchor,
      track: moveTrack({ x: at.x, y: o.top + line.baseline }, { move: rise(12 * c.u), beat: enter }, exit),
      language: c.language,
    });
  });
}

/** When segment `index`'s text enters and leaves: with the intro, at the swaps, with the outro. */
function segmentBeats(c: Ctx, cuts: readonly { startMs: number; durMs: number }[], index: number, introAtFraction: number): { enter: Beat; leave: Beat | null } {
  const enter = index === 0 ? introSpan(c.ph, introAtFraction, introAtFraction + 0.36) : beatOf(cuts[index - 1]!, 0.5, 0.9);
  const leave = index < COUNT - 1 ? beatOf(cuts[index]!, 0, 0.4) : null;
  return { enter, leave };
}

/**
 * A footer plate as wide as the window, the changing caption at its start and the changing index at
 * its end, both swapping at the cuts.
 */
function footer(c: Ctx, o: { top: number; width: number; cuts: readonly { startMs: number; durMs: number }[]; enterAt: number }): Piece[] {
  const { u } = c;
  const pad = 30 * u;
  const indexBlocks = c.captions.map((_, index) => textBlock({ text: indexText(index), font: c.indexFace, sizePx: 26 * u, maxWidth: 120 * u }, c.measure));
  const indexWidth = Math.max(...indexBlocks.map((block) => block.width));
  const room = o.width - 2 * pad - indexWidth - 24 * u;
  const blocks = c.captions.map((text) => textBlock({ text, font: c.captionFace, sizePx: 34 * u, minSizePx: 26 * u, maxWidth: room }, c.measure));
  const height = 84 * u;
  const at = { x: c.centre.x, y: o.top + height / 2 };
  const left = c.centre.x - o.width / 2 + pad;
  const right = c.centre.x + o.width / 2 - pad;
  const pieces: Piece[] = [plate(c, "footer", at, o.width, height, introSpan(c.ph, o.enterAt, o.enterAt + 0.3), outroSpan(c.ph, 0.5, 1))];
  blocks.forEach((block, index) => {
    const beats = segmentBeats(c, o.cuts, index, o.enterAt + 0.3);
    const capTop = at.y - (c.captionFace.capHeight * block.sizePx) / 2;
    const caption = segmentText(c, block, { id: `caption${index + 1}`, x1: c.rtl ? left + indexWidth + 24 * u : left, x2: c.rtl ? right : right - indexWidth - 24 * u, top: capTop, align: "start", fill: c.ink, ...beats });
    const indexBlock = indexBlocks[index]!;
    const indexTop = at.y - (c.indexFace.capHeight * indexBlock.sizePx) / 2;
    const counter = segmentText(c, indexBlock, { id: `index${index + 1}`, x1: left, x2: right, top: indexTop, align: c.rtl ? "start" : "end", fill: c.accent, ...beats });
    // The caption and its counter share a row (their ink boxes can meet): every line fades in turn.
    pieces.push(...inTurn([...caption, ...counter], beats.enter, beats.leave ?? c.exit.beat));
  });
  return pieces;
}

const footerHeight = (u: number) => 84 * u;

/** A photo slot with a card track and a glyph track (the glyph never fades with its card). */
function photoPieces(c: Ctx, o: { id: string; index: number; z: number; fromMs: number; toMs: number; at: Pt; width: number; height: number; radius: number; card: Track; glyph: Track }): Piece[] {
  const tones = photoTones(c, o.index);
  return photoSlot({
    id: o.id,
    z: o.z,
    fromMs: o.fromMs,
    toMs: o.toMs,
    x: o.at.x,
    y: o.at.y,
    width: o.width,
    height: o.height,
    radius: o.radius,
    slot: `photo${o.index + 1}`,
    image: c.input.images[`photo${o.index + 1}`] ?? null,
    fill: tones.fill,
    ink: tones.ink,
    track: o.card,
    inkTrack: o.glyph,
  }).pieces;
}

// ─── Variants ──────────────────────────────────────────────────────────────

function imageCarousel(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const FRONT = { width: 440, height: 290 };
  const SIDE = { width: 320, height: 212, offset: 290 };
  const PLATE = { gap: 24, pad: 18, centreMax: 400, sideMax: 220, min: 150, sideCentre: 330, indexGap: 10 };
  const pieces: Piece[] = [];

  const maxText = (index: number) => ((index === 1 ? PLATE.centreMax : PLATE.sideMax) - 2 * PLATE.pad) * u;
  const order = [1, 0, 2];
  const captions = c.captions.map((text, index) => textBlock({ text, font: c.captionFace, sizePx: 26 * u, minSizePx: 22 * u, maxWidth: maxText(index), maxLines: 2, lineHeight: 1.18 }, c.measure));
  const indexes = c.captions.map((_, index) => textBlock({ text: indexText(index), font: c.indexFace, sizePx: 20 * u, maxWidth: 100 * u }, c.measure));
  const captionH = Math.max(...captions.map((block) => block.height));
  const indexCap = c.indexFace.capHeight * indexes[0]!.sizePx;
  const plateH = 2 * PLATE.pad * u + indexCap + (captionH > 0 ? PLATE.indexGap * u + captionH : 0);
  const total = FRONT.height * u + PLATE.gap * u + plateH;
  const rowY = c.centre.y - total / 2 + (FRONT.height / 2) * u;
  const plateTop = rowY + (FRONT.height / 2 + PLATE.gap) * u;

  // Photo 2 is the front window; photos 1 and 3 slide out from behind it to the left and right.
  const frontAt = { x: c.centre.x, y: rowY };
  const frontEnter: Step = { move: fadeScale(0.92), beat: introSpan(ph, 0, 0.5) };
  const frontExit: Step = { move: shrink(0.94), beat: outroSpan(ph, 0.4, 1) };
  const front = layeredTracks(moveTrack(frontAt, frontEnter, frontExit), introSpan(ph, 0, 0.46), outroSpan(ph, 0.4, 1));
  pieces.push(...photoPieces(c, { id: "photo2", index: 1, z: Z.photo + 2, fromMs: ph.fromMs, toMs: ph.toMs, at: frontAt, width: FRONT.width * u, height: FRONT.height * u, radius: 26 * u, card: front.backing, glyph: front.foreground }));
  for (const index of [0, 2]) {
    const side = index === 0 ? -1 : 1;
    const at = { x: c.centre.x + side * (c.rtl ? -1 : 1) * SIDE.offset * u, y: rowY };
    const fromMs = introAt(ph, 0.46);
    const toMs = outroAt(ph, 0.4);
    const track = moveTrack(at, { move: { pose: { dx: c.centre.x - at.x }, ease: "outQuint", fadeShare: 0 }, beat: introSpan(ph, 0.46, 0.96) }, { move: { pose: { dx: c.centre.x - at.x }, ease: "inOut", fadeShare: 0 }, beat: outroSpan(ph, 0, 0.4) });
    const still = { ...track, o: [[fromMs, 1]] as Frames };
    pieces.push(...photoPieces(c, { id: `photo${index + 1}`, index, z: Z.photo, fromMs, toMs, at, width: SIDE.width * u, height: SIDE.height * u, radius: 22 * u, card: still, glyph: still }));
  }

  order.forEach((index, rank) => {
    const caption = captions[index]!;
    const indexBlock = indexes[index]!;
    const maxWidth = (index === 1 ? PLATE.centreMax : PLATE.sideMax) * u;
    const width = Math.min(maxWidth, Math.max(PLATE.min * u, Math.max(caption.width, indexBlock.width) + 2 * PLATE.pad * u));
    const side = index === 1 ? 0 : (index === 0 ? -1 : 1) * (c.rtl ? -1 : 1);
    const at = { x: c.centre.x + side * PLATE.sideCentre * u, y: plateTop + plateH / 2 };
    const start = 0.52 + 0.08 * rank;
    pieces.push(plate(c, `plate${index + 1}`, at, width, plateH, introSpan(ph, start, start + 0.2), outroSpan(ph, 0.3, 0.55)));
    const x1 = at.x - width / 2 + PLATE.pad * u;
    const x2 = at.x + width / 2 - PLATE.pad * u;
    // The index lands, then the caption under it; on the way out the caption goes first.
    const top = plateTop + PLATE.pad * u;
    pieces.push(...segmentText(c, indexBlock, { id: `index${index + 1}`, x1, x2, top, align: "start", fill: c.accent, enter: introSpan(ph, start + 0.2, start + 0.38), leave: outroSpan(ph, 0.15, 0.3) }).map((piece) => ({ ...piece, toMs: ph.toMs })));
    pieces.push(...segmentText(c, caption, { id: `caption${index + 1}`, x1, x2, top: top + indexCap + PLATE.indexGap * u, align: "start", fill: c.ink, enter: introSpan(ph, start + 0.32, start + 0.62), leave: outroSpan(ph, 0, 0.15) }).map((piece) => ({ ...piece, toMs: ph.toMs })));
  });

  return { pieces, box: restBox(pieces, c.measure, ph, c.centre) };
}

function cardSwap(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const CARD = { width: 600, height: 400, radius: 28 };
  const POSES = [{ dy: 0, s: 1 }, { dy: -54, s: 0.9 }, { dy: -100, s: 0.8 }] as const;
  const LEAVE = { dx: -64, dy: 40, s: 0.96 };
  const FOOTER_GAP = 30;
  const peek = CARD.height / 2 - POSES[2].dy - (CARD.height / 2) * POSES[2].s;
  const total = (peek + CARD.height / 2 + CARD.height / 2 + FOOTER_GAP) * u + footerHeight(u);
  const stackY = c.centre.y - total / 2 + (peek + CARD.height / 2) * u;
  const cuts = swaps(ph, 520);
  const leaveDx = (c.rtl ? -1 : 1) * LEAVE.dx * u;
  const pieces: Piece[] = [];
  const end = ph.toMs;

  for (let photo = 0; photo < COUNT; photo++) {
    // Rank in segment j: 0 front, 1 middle, 2 back.
    const rank = (j: number) => (photo - j + COUNT) % COUNT;
    const x: [number, number, Ease?][] = [[ph.fromMs, c.centre.x]];
    const y: [number, number, Ease?][] = [];
    const s: [number, number, Ease?][] = [];
    const pose = (r: number) => POSES[r]!;
    const covered = (r: number) => ({ dy: 0, s: pose(r).s });
    const push = (t: number, p: { dy: number; s: number }, ease?: Ease) => {
      y.push(ease ? [t, stackY + p.dy * u, ease] : [t, stackY + p.dy * u]);
      s.push(ease ? [t, p.s, ease] : [t, p.s]);
    };
    // Intro: the front card rises in; the others slide up from behind it once it is opaque.
    if (rank(0) === 0) {
      push(introAt(ph, 0), { dy: 40, s: 0.94 });
      push(introAt(ph, 0.56), pose(0), "outQuint");
    } else {
      push(introAt(ph, 0.56), covered(rank(0)));
      push(introAt(ph, 0.96), pose(rank(0)), "outQuint");
    }
    cuts.forEach((cut, k) => {
      const from = rank(k);
      const to = rank(k + 1);
      if (from === 0) {
        push(atSwap(cut, 0), pose(0));
        push(atSwap(cut, 0.4), LEAVE, "in");
        x.push([atSwap(cut, 0), c.centre.x], [atSwap(cut, 0.4), c.centre.x + leaveDx, "in"], [atSwap(cut, 0.7), c.centre.x]);
        push(atSwap(cut, 0.7), covered(to));
        push(atSwap(cut, 1), pose(to), "outQuint");
      } else {
        push(atSwap(cut, 0.2), pose(from));
        push(atSwap(cut, 0.7), pose(to), "outQuint");
      }
    });
    const last = rank(COUNT - 1);
    if (last === 0) {
      push(outroAt(ph, 0.6), pose(0));
      push(outroAt(ph, 1), { dy: 0, s: 0.94 }, "in");
    } else {
      push(outroAt(ph, 0), pose(last));
      push(outroAt(ph, 0.4), covered(last), "inOut");
    }
    const geometry: Track = { x, y, sx: s, sy: s };

    // One piece per stretch at one rank; a change of rank starts a new piece once the leaving card is gone.
    const spans: { fromMs: number; toMs: number; rank: number; card: Frames; glyph: Frames }[] = [];
    const boundary = (k: number) => atSwap(cuts[k]!, rank(k) === 0 ? 0.4 : 0.4);
    for (let j = 0; j < COUNT; j++) {
      const r = rank(j);
      let fromMs: number;
      let card: Frames;
      let glyph: Frames;
      if (j === 0) {
        fromMs = r === 0 ? ph.fromMs : introAt(ph, 0.56);
        card = r === 0 ? [[introAt(ph, 0), 0], [introAt(ph, 0.28), 1]] : [[fromMs, 1]];
        glyph = r === 0 ? [[introAt(ph, 0.28), 0], [introAt(ph, 0.56), 1]] : [[fromMs, 1]];
      } else {
        const cut = cuts[j - 1]!;
        // A recycled card reappears hidden behind the new front card; the others change z at the handoff.
        fromMs = rank(j - 1) === 0 ? atSwap(cut, 0.7) : boundary(j - 1);
        card = [[fromMs, 1]];
        glyph = [[fromMs, 1]];
      }
      let toMs: number;
      if (j < COUNT - 1) {
        const cut = cuts[j]!;
        toMs = boundary(j);
        if (r === 0) {
          card = [...card, [atSwap(cut, 0.2), 1], [atSwap(cut, 0.4), 0]];
          glyph = [...glyph, [atSwap(cut, 0), 1], [atSwap(cut, 0.2), 0]];
        }
      } else if (r === 0) {
        toMs = end;
        card = [...card, [outroAt(ph, 0.6), 1], [outroAt(ph, 1), 0]];
        glyph = [...glyph, [outroAt(ph, 0.3), 1], [outroAt(ph, 0.6), 0]];
      } else {
        toMs = outroAt(ph, 0.4);
      }
      spans.push({ fromMs, toMs, rank: r, card, glyph });
    }
    spans.forEach((span, j) => {
      if (!(span.toMs > span.fromMs)) return;
      pieces.push(...photoPieces(c, {
        id: `photo${photo + 1}:${j}`,
        index: photo,
        z: Z.photo + 2 * (COUNT - 1 - span.rank),
        fromMs: span.fromMs,
        toMs: span.toMs,
        at: { x: c.centre.x, y: stackY },
        width: CARD.width * u,
        height: CARD.height * u,
        radius: CARD.radius * u,
        card: { ...geometry, o: span.card },
        glyph: { ...geometry, o: span.glyph },
      }));
    });
  }

  pieces.push(...footer(c, { top: stackY + (CARD.height / 2 + FOOTER_GAP) * u, width: CARD.width * u, cuts, enterAt: 0.2 }));
  return { pieces, box: restBox(pieces, c.measure, ph, c.centre) };
}

/**
 * Photos replacing each other in one fixed window. Photo `k` opens at cut `k` above photo `k - 1`
 * (card, then glyph, with an optional punch-in) and the covered photo ends once the new card is opaque.
 */
function windowSequence(c: Ctx, o: { at: Pt; width: number; height: number; radius: number; cuts: readonly { startMs: number; durMs: number }[]; punch: number; cardShare: number }): Piece[] {
  const { ph } = c;
  const pieces: Piece[] = [];
  for (let index = 0; index < COUNT; index++) {
    const z = Z.photo + 2 * index;
    const cut = index > 0 ? o.cuts[index - 1]! : null;
    const next = index < COUNT - 1 ? o.cuts[index]! : null;
    const fromMs = cut ? cut.startMs : ph.fromMs;
    const toMs = next ? atSwap(next, o.cardShare) : ph.toMs;
    const exit: Step | null = next ? null : { move: shrink(0.95), beat: outroSpan(ph, 0.3, 1) };
    const enter: Step = cut
      ? { move: { pose: { scale: o.punch }, ease: "outQuint", fadeShare: 0 }, beat: { startMs: cut.startMs, durMs: cut.durMs } }
      : { move: fadeScale(0.93), beat: introSpan(ph, 0, 0.6) };
    const geometry = moveTrack(o.at, enter, exit);
    const fadeIn: Beat = cut ? { startMs: cut.startMs, durMs: cut.durMs * o.cardShare * 2 } : introSpan(ph, 0, 0.56);
    const fadeOut: Beat = next ? { startMs: toMs, durMs: 0 } : outroSpan(ph, 0.3, 1);
    const tracks = layeredTracks(geometry, fadeIn, fadeOut);
    const card: Track = next ? { ...tracks.backing, o: (tracks.backing.o ?? []).slice(0, 2) } : tracks.backing;
    const glyph: Track = next ? { ...tracks.foreground, o: (tracks.foreground.o ?? []).slice(0, 2) } : tracks.foreground;
    pieces.push(...photoPieces(c, { id: `photo${index + 1}`, index, z, fromMs, toMs, at: o.at, width: o.width, height: o.height, radius: o.radius, card, glyph }));
  }
  return pieces;
}

function imageStory(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const WINDOW = { width: 440, height: 620, radius: 36 };
  const BARS = { height: 8, gap: 10, below: 18 };
  const PLATE = { gap: 24, pad: 20, indexGap: 12 };
  const cuts = swaps(ph, 520);
  const pieces: Piece[] = [];

  const captions = c.captions.map((text) => textBlock({ text, font: c.captionFace, sizePx: 32 * u, minSizePx: 26 * u, maxWidth: (WINDOW.width - 2 * PLATE.pad) * u, maxLines: 2, lineHeight: 1.18 }, c.measure));
  const indexes = c.captions.map((_, index) => textBlock({ text: indexText(index), font: graphicFace(input.fonts.body ?? "Inter"), sizePx: 22 * u, maxWidth: 100 * u }, c.measure));
  const captionH = Math.max(...captions.map((block) => block.height));
  const indexCap = indexes[0]!.font.capHeight * indexes[0]!.sizePx;
  const plateH = 2 * PLATE.pad * u + indexCap + (captionH > 0 ? captionH + PLATE.indexGap * u : 0);
  const total = (BARS.height + BARS.below + WINDOW.height + PLATE.gap) * u + plateH;
  const top = c.centre.y - total / 2;
  const windowAt = { x: c.centre.x, y: top + (BARS.height + BARS.below + WINDOW.height / 2) * u };

  // Story bars: one per photo, filling in the accent as its photo arrives.
  const barWidth = ((WINDOW.width - (COUNT - 1) * BARS.gap) / COUNT) * u;
  const barY = top + (BARS.height / 2) * u;
  const firstHalf = outroSpan(ph, 0, 0.25);
  const secondHalf = outroSpan(ph, 0.25, 0.5);
  for (let index = 0; index < COUNT; index++) {
    const slot = c.rtl ? COUNT - 1 - index : index;
    const x1 = c.centre.x - (WINDOW.width / 2) * u + slot * (barWidth + BARS.gap * u);
    const at = { x: x1 + barWidth / 2, y: barY };
    const path = roundedRectPath(-barWidth / 2, (-BARS.height / 2) * u, barWidth, BARS.height * u, (BARS.height / 2) * u);
    const fadeIn = introSpan(ph, 0.2 + 0.06 * index, 0.42 + 0.06 * index);
    pieces.push({ id: `bar${index + 1}`, kind: "shape", z: Z.bar, fromMs: ph.fromMs, toMs: ph.toMs, track: { x: [[ph.fromMs, at.x]], y: [[ph.fromMs, at.y]], o: fadeFrames(fadeIn, secondHalf) }, path, fill: { colour: c.panel } });
    const fill: Beat = index === 0 ? introSpan(ph, 0.6, 1) : beatOf(cuts[index - 1]!, 0, 1);
    pieces.push({
      id: `bar${index + 1}:fill`,
      kind: "shape",
      z: Z.barFill,
      fromMs: fill.startMs,
      toMs: ph.toMs,
      track: { x: [[fill.startMs, at.x]], y: [[fill.startMs, at.y]], o: [[fill.startMs, 1], [firstHalf.startMs, 1], [firstHalf.startMs + firstHalf.durMs, 0]] },
      clip: wipeClip({ x1: x1 - 2, y1: barY - 20 * u, x2: x1 + barWidth + 2, y2: barY + 20 * u }, c.rtl ? "right" : "left", fill, null, "out"),
      path,
      fill: { colour: c.accent },
    });
  }

  pieces.push(...windowSequence(c, { at: windowAt, width: WINDOW.width * u, height: WINDOW.height * u, radius: WINDOW.radius * u, cuts, punch: 1, cardShare: 0.5 }));

  const plateTop = windowAt.y + (WINDOW.height / 2 + PLATE.gap) * u;
  pieces.push(plate(c, "footer", { x: c.centre.x, y: plateTop + plateH / 2 }, WINDOW.width * u, plateH, introSpan(ph, 0.24, 0.5), outroSpan(ph, 0.5, 1)));
  const x1 = c.centre.x - (WINDOW.width / 2 - PLATE.pad) * u;
  const x2 = c.centre.x + (WINDOW.width / 2 - PLATE.pad) * u;
  captions.forEach((block, index) => {
    const beats = segmentBeats(c, cuts, index, 0.5);
    const caption = segmentText(c, block, { id: `caption${index + 1}`, x1, x2, top: plateTop + PLATE.pad * u, align: "center", fill: c.ink, ...beats });
    const indexTop = plateTop + PLATE.pad * u + (captionH > 0 ? captionH + PLATE.indexGap * u : 0);
    const counter = segmentText(c, indexes[index]!, { id: `index${index + 1}`, x1, x2, top: indexTop, align: "center", fill: mutedText(c.ink, c.panel, 0.4), ...beats });
    // The counter sits under the caption (their ink boxes can meet): every line fades in turn.
    pieces.push(...inTurn([...caption, ...counter], beats.enter, beats.leave ?? c.exit.beat));
  });

  return { pieces, box: restBox(pieces, c.measure, ph, c.centre) };
}

function fastCut(input: GraphicBuildInput): GraphicBuildResult {
  const c = context(input);
  const { u, ph } = c;
  const WINDOW = { width: 720, height: 440, radius: 28 };
  const GAP = 22;
  const cuts = swaps(ph, 320);
  const total = (WINDOW.height + GAP) * u + footerHeight(u);
  const windowAt = { x: c.centre.x, y: c.centre.y - total / 2 + (WINDOW.height / 2) * u };
  const pieces: Piece[] = [
    ...windowSequence(c, { at: windowAt, width: WINDOW.width * u, height: WINDOW.height * u, radius: WINDOW.radius * u, cuts, punch: 1.06, cardShare: 0.2 }),
    ...footer(c, { top: windowAt.y + (WINDOW.height / 2 + GAP) * u, width: WINDOW.width * u, cuts, enterAt: 0.24 }),
  ];
  return { pieces, box: restBox(pieces, c.measure, ph, c.centre) };
}

/** Variant (= template id) → layout and motion branch. */
const VARIANTS: Readonly<Record<string, (input: GraphicBuildInput) => GraphicBuildResult>> = {
  "image-carousel-classic": imageCarousel,
  "card-swap-classic": cardSwap,
  "image-story-classic": imageStory,
  "fast-cut-classic": fastCut,
};

export const imageSequenceProgram: GraphicProgram = {
  family: "image-sequence",
  build: (input) => (VARIANTS[input.variant] ?? imageCarousel)(input),
};
