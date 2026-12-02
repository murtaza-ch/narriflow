import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { EASES, type Frames, kf, prog } from "../ease";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount, sceneSampleRate } from "../frame-grid";
import { sampleFrames } from "../frames";
import type { SceneCue } from "../input";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, sceneCase, sceneElements } from "../look";
import { type Piece, SCENE_PIECE_BUDGET, type TextPiece, type Track } from "../scene";
import { galleryScene, rotatePoint } from "./gallery-layout";

/**
 * Popout (`samples/templates/m105-popout.js`, after Motion Array "Pop Out Type"): toy-like 3D block captions in Rubik Mono One
 * caps. Every spoken word is a cream block cap with a charcoal rim over a solid charcoal side running down and to the right
 * (a stack of charcoal copies), so it reads as a rigid letter block standing off the footage. A word appears one sample frame
 * before it is spoken, already readable at 95%, and settles to full size in 180 ms. The key word is the signature: it turns
 * cyan or yellow (alternating per key-word cue) and pops out of the page. Its letters ease a few px apart with small alternating
 * turns while their faces lift toward the viewer and their sides deepen to about 18 px (the back of the side stays put), then
 * the word snaps back together and its side returns to rest, all within 510 ms of its onset. Cues hard-swap on the next cue's
 * first word.
 *
 * Changes from the sample, and why:
 * - **Rows from the words.** The sample's greedy rows are the shared balanced wrap over measured advances (gap 0.3 em, rows at
 *   most 820 px). A cue without a key word sets its words at 112 px, stepping down to 0.86 and 0.74 of it only past three
 *   rows. In a cue with a key word, the first key word has a row of its own at up to 200 px (the largest that fits 820 px with
 *   its full spread and deepest side, floor 100; a longer key word pops whole, shrinking to 72 px before it breaks); the words before it stack above and the words after it below at 88 px, each
 *   run shrinking to 72 px to stay on one row before it wraps at 88 px, as in the sample. Other key words sit in those rows,
 *   as in the sample. Rows stack as the sample's line-height-1 boxes do (Rubik Mono One's caps sit 0.11 em under the box top
 *   and 0.19 em above its bottom) with the sample's 0.2 em gaps, and a box grows to taller measured ink (Devanagari, Nastaliq,
 *   accents), its rim and side, and the key word's lift at the height of its pop, so rows never meet.
 * - **Entrances on the export grid.** A word appears one sample frame (33 ms, one frame at 24/25/30 fps, two at 60) before its
 *   first spoken frame, never before the previous word's onset or the cue's window; it is opaque from that frame on, at 95% or
 *   more, so it reads on its first spoken frame. A cue's first word paints from the cue's window, which opens 40 ms before it
 *   (the outgoing cue holds until then), so the swap never leaves a blank frame. A settle that would show on fewer than two
 *   painted frames is dropped (the word appears at full size).
 * - **The pop on painted frames.** The pop runs from the key word's onset in the sample's shape (out 130 ms, hold 60 ms, back
 *   320 ms), compressed into the time its cue has left so it always completes before the cut. A key word with under 60% of
 *   that time left gets a pop planned frame by frame on the painted grid (out on its first spoken frame, held a third, easing
 *   back by the cut); only one with fewer than two painted frames after its onset stays still. With the sides hidden the pop
 *   is the spread and turn alone (no lift), and the layout keeps no room for the side. Only Latin, Greek, Cyrillic and digit key words of at
 *   most 18 letters (grapheme clusters, so accents stay on their letter) spread letter by letter; a joined script, a longer
 *   word or a key word broken into parts pops whole (its face lifts and its side deepens, no spread or turn).
 * - **Long words and other scripts.** Text is capitalised for the cue's language and composed (NFC). A word too wide shrinks to
 *   a floor (72 px for a cue's words and its key word, 60 px around a key word); below it a Latin, Greek, Cyrillic or CJK word breaks at grapheme clusters into the fewest even
 *   parts, one row each (at most 8); a joined script never breaks, it shrinks. Right to left, rows run right to left (the
 *   shared bidi order); the side still falls down and to the right, as a block's depth has no reading direction.
 * - **Side copies within the budget.** The side is the sample's stack of rimmed charcoal copies at most 2.2 sample px apart
 *   (the count is set in sample px, so a larger size spaces them further with a thicker rim). A cue that would pass 150 pieces
 *   under the heaviest look spaces the key word's copies out (at least 4), then pops the key word whole, then spaces the other
 *   words' copies out (at least 2), never dropping text.
 * - **One-frame words.** A word that paints on a single export frame (back-to-back 70 ms words) is drawn still with its side,
 *   the side copies named as parts of the word (`w<n>l1xx`), the one name the shared one-frame filter keeps: no bare cream
 *   word on the footage.
 * - **Locked look.** The outline and shadow are locked: the charcoal rim is the edge every face colour is guarded against and it
 *   closes the block sides, and the charcoal side is the style's own shadow (a user shadow would paint over it).
 * - **Colours as received.** The words take the primary, the key word the highlight on the 1st, 3rd... key-word cue and the
 *   accent on the 2nd, 4th..., each kept at 3:1 on the charcoal rim, else the style's own colour for that slot. The charcoal
 *   rim and side stay fixed: they carry every face on any footage.
 */

export const POPOUT_DEMO: DemoScript = {
  lines: [
    "one:b more:b TRY:h@520",
    "i:m almost:b had:b it:m",
    "that:m jump:b was:m INSANE:h@600",
    "okay:b we:m go:b again:b right:b now:b",
    "LEGEND:h@680",
  ],
  options: { rate: 230, gap: 40, cueGap: 220, tail: 700, lead: 300 },
};

const FACE = "Rubik Mono One" as const;
const SPACING = 0;
/** The charcoal rim and extruded side (the sample's SIDE). */
const SIDE = "#17181D";

/** Sizes, sample px: words of a cue with no key word, words around a key word (and their one-row floor), the key word. */
const SOLO = 112;
const SOLO_FLOOR = 72;
const SUPPORT = 88;
const SUPPORT_MIN = 72;
const SUPPORT_FLOOR = 60;
const KEY_MAX = 200;
const KEY_FLOOR = 100;
/** Below the spread's floor a key word shrinks whole to this before it breaks (a 13-letter word stays one word). */
const KEY_BREAK_FLOOR = 72;
const KEY_STEP = 4;
const SCALES = [1, 0.86, 0.74] as const;
/** Widest row of faces, sample px. */
const MAX_W = 820;

/** Rubik Mono One's line-height-1 box above and below the baseline (ascent 0.932, descent 0.306), em. */
const LINE_ABOVE = 0.813;
const LINE_BELOW = 0.187;
/** The sample's transform origin, 55% down the line box: this far above the baseline, em. */
const PIVOT_UP = LINE_ABOVE - 0.55;
/** Gap between row boxes (share of the larger size) and between words of a row (share of their size). */
const ROW_GAP_EM = 0.2;
const WORD_GAP_EM = 0.3;

/** Rim outside the glyph (half the sample's 0.09 em centred stroke), em. */
const RIM = 0.045;
/** Resting side depth, em; the key word's side at the height of the pop: at least 18 sample px or 0.1 em. */
const DEPTH = 0.075;
const POP_DEPTH = 18;
const POP_DEPTH_EM = 0.1;
/** Extra space between neighbouring key letters at the height of the pop, sample px, and their alternating turn, degrees. */
const SEP = 8;
const TURN = 4;
/** How far a turned letter's corners move up or down, em (half a 0.85 em cell times sin 4 degrees, rounded up). */
const TURN_REACH = 0.035;
/** Most sample px between side copies; the fewest copies an ordinary word and the key word keep under the budget. */
const STEP = 2.2;
const MIN_COPIES = 2;
const KEY_MIN_COPIES = 4;

/** Entrance: one sample frame before the onset, at 95%, settling to 100% in 180 ms. */
const SAMPLE_FRAME = 1000 / 30;
const CUE_LEAD = 40;
const LEAD_MAX = 100;
const SETTLE = 180;
const START_SCALE = 0.95;
/** The pop: out by 130 ms, held to 190 ms, back together by 510 ms after the onset; the least room it runs in. */
const POP_OUT = 130;
const POP_HOLD = 190;
const POP_END = 510;
/** Below this much of the full pop's time the pop is planned frame by frame on the painted grid. */
const POP_SHORT = 0.6;

const MAX_PARTS = 8;
const MAX_ITEMS = 24;
const MAX_LETTERS = 18;
/** Pieces the heaviest look adds per word face (an outline copy and a shade). */
const LOOK_PER_FACE = 2;

const ELEMENTS = sceneElements([{ id: "sides", label: "Block sides" }]);
const { element } = ELEMENTS;

export const POPOUT_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words", highlight: "Key word", accent: "Alternate key word" },
  // The charcoal rim is the edge every face colour is guarded against, and it closes the block sides; the charcoal side is the
  // style's shadow, and a user shadow would paint over it.
  locks: ["outline", "shadow"],
};

const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{S}\p{M}ー]+$/u;
const SPLITTABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}\p{P}\p{M}]+$/u;

type Kind = "solo" | "support" | "key";

interface Item {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly kind: Kind;
  /** Size, sample px. */
  readonly size: number;
  readonly adv: number;
  readonly inkTop: number;
  readonly inkBottom: number;
}

/** Key-word cues before each cue, counted once per cue list (the key colour alternates per key-word cue). */
const counterCache = new WeakMap<readonly SceneCue[], number[]>();
function keyCuesBefore(cues: readonly SceneCue[]): number[] {
  let hit = counterCache.get(cues);
  if (!hit) {
    let count = 0;
    hit = cues.map((cue) => {
      const before = count;
      if (cue.words.some((word) => word.role === "hero")) count++;
      return before;
    });
    counterCache.set(cues, hit);
  }
  return hit;
}

/** Side copies for a depth in sample px. */
const copiesFor = (depth: number, least: number) => Math.max(least, Math.ceil(depth / STEP - 1e-9));
const popDepthOf = (size: number) => Math.max(POP_DEPTH, POP_DEPTH_EM * size);

export const popoutProgram = galleryScene("popout", 1290, (ctx) => {
  const { cue, index, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const rate = sceneSampleRate(fps);
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";
  const sidesHidden = ELEMENTS.hidden(input, "sides");

  // Colours as drawn: every face at 3:1 on the charcoal rim, else the style's own colour for that slot.
  const defaults = captionSceneMeta("popout").colours;
  const reads = (colour: string) => captionColourContrast(colour, SIDE) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const pick = (slot: "primary" | "highlight" | "accent") => (reads(input.colours[slot]) ? input.colours[slot] : defaults[slot]);
  const wordFill = pick("primary");
  const keyFill = keyCuesBefore(input.cues)[index]! % 2 === 0 ? pick("highlight") : pick("accent");

  // Measurements per 100 sample px, on composed text.
  const memo = new Map<string, { advance: number; inkTop: number; inkBottom: number }>();
  const metric = (text: string) => {
    let hit = memo.get(text);
    if (!hit) {
      const m = input.measure(text, FACE, 100 * u, SPACING);
      hit = { advance: m.advance / u, inkTop: m.inkTop / u, inkBottom: m.inkBottom / u };
      memo.set(text, hit);
    }
    return hit;
  };
  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)).normalize("NFC"));
  const laneWidth = (bounds.x2 - bounds.x1) / u;
  const target = words.findIndex((word) => word.role === "hero");
  /** How far a resting word's drawing reaches past its advance (rim both sides, side to the right), sample px. */
  // Hidden sides give their room back: no extrusion depth, no lift into it, no half-side centring nudge.
  const depthOf = (size: number) => (sidesHidden ? 0 : DEPTH * size);
  const popDepth = (size: number) => (sidesHidden ? 0 : popDepthOf(size));
  const reachOf = (size: number) => depthOf(size) + 2 * RIM * size;

  const chunks = (text: string, limit0: number, cap: number): string[] => {
    const clusters = captionTextClusters(text);
    const split = (limit: number) => {
      const out: string[] = [];
      let row = "";
      for (const g of clusters) {
        if (row && metric(row + g).advance > limit) {
          out.push(row);
          row = "";
        }
        row += g;
      }
      if (row) out.push(row);
      return out;
    };
    const count = Math.min(cap, split(limit0).length);
    // The fewest parts that fit, cut where the running advance is nearest each even share (monospace caps come out equal).
    const widths = clusters.map((g) => metric(g).advance);
    const total = widths.reduce((sum, w) => sum + w, 0);
    const out: string[] = [];
    let row = "";
    let run = 0;
    clusters.forEach((g, at) => {
      const target = (total * (out.length + 1)) / count;
      if (row && out.length < count - 1 && Math.abs(run - target) <= Math.abs(run + widths[at]! - target)) {
        out.push(row);
        row = "";
      }
      row += g;
      run += widths[at]!;
    });
    out.push(row);
    if (out.every((part) => metric(part).advance <= limit0)) return out;
    // A cut half a letter past the even share overflows: the tightest greedy split into the same count instead.
    let lo = 0;
    let hi = Math.max(limit0, metric(text).advance + 1);
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (split(mid).length <= count) hi = mid;
      else lo = mid;
    }
    return split(hi);
  };
  const make = (w: number, part: number, parts: number, text: string, kind: Kind, size: number): Item => {
    const m = metric(text);
    return { word: w, part, parts, text, kind, size, adv: (m.advance * size) / 100, inkTop: (m.inkTop * size) / 100, inkBottom: (m.inkBottom * size) / 100 };
  };
  /** A word at `base` whose drawing must fit `limitAt(size)`: shrunk to its floor, then broken at grapheme clusters. */
  const itemsOf = (w: number, kind: Kind, base: number, floor: number, limitAt: (size: number) => number, cap: number): Item[] => {
    const text = texts[w]!;
    const fits = (pieces: readonly string[], size: number) => (Math.max(...pieces.map((p) => metric(p).advance)) * size) / 100 <= limitAt(size);
    const largest = (pieces: readonly string[], top: number) => {
      if (fits(pieces, top)) return top;
      let lo = 1;
      let hi = top;
      for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        if (fits(pieces, mid)) lo = mid;
        else hi = mid;
      }
      return lo;
    };
    if (fits([text], base)) return [make(w, 0, 1, text, kind, base)];
    const shrunk = largest([text], base);
    if (shrunk >= floor || !BREAKABLE.test(text) || captionTextClusters(text).length < 2) return [make(w, 0, 1, text, kind, shrunk)];
    const pieces = chunks(text, (limitAt(floor) * 100) / floor, cap);
    const size = largest(pieces, Math.min(base, floor));
    return pieces.map((piece, part) => make(w, part, pieces.length, piece, kind, size));
  };
  const ordinaryLimit = (size: number) => Math.min(MAX_W, laneWidth - 8 - reachOf(size));

  // ---- Sizes and rows. ----
  const splittable = (text: string) => SPLITTABLE.test(text) && captionTextClusters(text).length <= MAX_LETTERS && captionTextClusters(text).length > 1;
  const planAt = (scale: number, cap: number, letters: boolean) => {
    const items: Item[] = [];
    const rows: Item[][] = [];
    const runAt = (ws: readonly number[], kind: Kind, size: number, floor: number) => {
      const own: Item[][] = ws.map((w) => itemsOf(w, kind, size, Math.min(size, floor), ordinaryLimit, cap));
      const out: Item[][] = [];
      let pending: Item[] = [];
      const flush = () => {
        if (!pending.length) return;
        const gap = WORD_GAP_EM * pending[0]!.size;
        for (const row of balancedRows(pending.map((it) => it.adv), gap, ordinaryLimit(pending[0]!.size))) out.push(row.map((at) => pending[at]!));
        pending = [];
      };
      for (const parts of own) {
        if (parts.length > 1) {
          flush();
          for (const it of parts) out.push([it]);
        } else pending.push(parts[0]!);
      }
      flush();
      return { items: own.flat(), rows: out };
    };
    const push = (run: { items: Item[]; rows: Item[][] }) => {
      items.push(...run.items);
      rows.push(...run.rows);
    };
    if (target < 0) {
      push(runAt(words.map((_, w) => w), "solo", SOLO * scale, SOLO_FLOOR));
      return { items, rows, letters: false };
    }
    /** Words around the key word: one row, shrinking from 88 to 72 px if it needs to, else balanced rows at 88 px. */
    const supportRun = (ws: readonly number[]) => {
      if (!ws.length) return { items: [], rows: [] };
      for (let size = SUPPORT; size >= SUPPORT_MIN; size -= 4) {
        const run = runAt(ws, "support", size, SUPPORT_FLOOR);
        if (run.rows.length === 1) return run;
      }
      return runAt(ws, "support", SUPPORT, SUPPORT_FLOOR);
    };
    push(supportRun(words.slice(0, target).map((_, w) => w)));
    // The key word fits with its full spread and deepest side.
    const text = texts[target]!;
    const spread = letters && splittable(text) ? (captionTextClusters(text).length - 1) * SEP : 0;
    const keyLimit = (size: number) => Math.min(MAX_W, laneWidth - 8 - 2 * RIM * size) - popDepth(size);
    const advAt = (size: number) => (metric(text).advance * size) / 100;
    let fs = KEY_MAX;
    while (fs > KEY_FLOOR && advAt(fs) > keyLimit(fs) - spread) fs -= KEY_STEP;
    // With its spread at 100 px or more it pops letter by letter; otherwise it pops whole, shrunk to 72 px, then broken into parts.
    const spreadFits = advAt(fs) <= keyLimit(fs) - spread;
    const key = spreadFits ? [make(target, 0, 1, text, "key", fs)] : itemsOf(target, "key", fs, KEY_BREAK_FLOOR, keyLimit, cap);
    items.push(...key);
    for (const it of key) rows.push([it]);
    push(supportRun(words.slice(target + 1).map((_, k) => target + 1 + k)));
    return { items, rows, letters: spreadFits && spread > 0 };
  };
  let cap = MAX_PARTS;
  const planned = (scale: number, letters: boolean) => {
    let plan = planAt(scale, cap, letters);
    while (cap > 1 && plan.items.length > MAX_ITEMS) plan = planAt(scale, --cap, letters);
    return plan;
  };
  let plan = planned(SCALES[0], true);
  if (target < 0) {
    for (const scale of SCALES) {
      plan = planned(scale, true);
      if (plan.rows.length <= 3) break;
    }
  }

  // ---- Copies within the piece budget under the heaviest look. ----
  const keyClusters = (it: Item) => (plan.letters && it.kind === "key" ? captionTextClusters(it.text) : null);
  let ordinaryCap = Number.POSITIVE_INFINITY;
  let keyCap = Number.POSITIVE_INFINITY;
  const ordinaryCopies = (it: Item) => (sidesHidden ? 0 : Math.min(ordinaryCap, copiesFor(DEPTH * it.size, MIN_COPIES)));
  const keyCopies = (it: Item) => (sidesHidden ? 0 : Math.min(keyCap, copiesFor(popDepthOf(it.size), KEY_MIN_COPIES)));
  const cost = () =>
    plan.items.reduce((sum, it) => {
      if (it.kind !== "key") return sum + ordinaryCopies(it) + 1 + LOOK_PER_FACE;
      const cells = keyClusters(it)?.length ?? 1;
      return sum + cells * (keyCopies(it) + 1 + LOOK_PER_FACE);
    }, 0);
  const keyItem = plan.items.find((it) => it.kind === "key");
  if (cost() > SCENE_PIECE_BUDGET && keyItem) {
    for (keyCap = keyCopies(keyItem) - 1; keyCap > KEY_MIN_COPIES && cost() > SCENE_PIECE_BUDGET; keyCap--);
    if (cost() > SCENE_PIECE_BUDGET && plan.letters) plan = planned(SCALES[0], false);
  }
  if (cost() > SCENE_PIECE_BUDGET) {
    const most = Math.max(MIN_COPIES, ...plan.items.filter((it) => it.kind !== "key").map(ordinaryCopies));
    for (ordinaryCap = most - 1; ordinaryCap > MIN_COPIES && cost() > SCENE_PIECE_BUDGET; ordinaryCap--);
  }
  const { items, rows } = plan;

  // ---- Placement, sample px from the block's top: x across (item centre), y the baseline. ----
  const popUp = (it: Item) => (it.kind === "key" ? popDepth(it.size) - depthOf(it.size) + (keyClusters(it) ? TURN_REACH * it.size : 0) : 0);
  const above = (row: Item[]) => Math.max(...row.map((it) => Math.max(LINE_ABOVE * it.size, -it.inkTop + RIM * it.size + popUp(it))));
  const below = (row: Item[]) =>
    Math.max(...row.map((it) => Math.max(LINE_BELOW * it.size, it.inkBottom + RIM * it.size + depthOf(it.size) + (keyClusters(it) ? TURN_REACH * it.size : 0))));
  const sizeOf = (row: Item[]) => Math.max(...row.map((it) => it.size));
  const pos = new Map<Item, { x: number; y: number }>();
  let y = 0;
  rows.forEach((row, r) => {
    y += r === 0 ? above(row) : below(rows[r - 1]!) + ROW_GAP_EM * Math.max(sizeOf(rows[r - 1]!), sizeOf(row)) + above(row);
    const order = rowVisualOrder(row.map((it) => it.text), rtl ? "rtl" : "ltr");
    const gap = WORD_GAP_EM * row[0]!.size;
    const width = row.reduce((sum, it) => sum + it.adv, 0) + gap * (row.length - 1);
    // Rows centred, nudged left by half the side so the ink with its side centres (the sample's nudge).
    let x = -width / 2 - depthOf(sizeOf(row)) / 2;
    for (const i of order) {
      const it = row[i]!;
      pos.set(it, { x: x + it.adv / 2, y });
      x += it.adv + gap;
    }
  });
  const total = y + below(rows.at(-1)!);
  const ox = space.x(540);
  const oy = space.y(1290) - (total / 2) * u;

  // ---- Timing. ----
  const beat = Math.max(1, Math.round((SAMPLE_FRAME * rate) / 1000));
  /** A word's first painted ms: one sample frame before its onset frame, not before the previous word's onset or 100 ms early. */
  const appearOf = (w: number) => {
    if (w === 0) return ctx.window.from;
    const word = words[w]!;
    const onset = exportFrameAtOrAfter(word.startMs, fps);
    const lo = Math.max(ctx.window.from, word.startMs - LEAD_MAX, words[w - 1]!.startMs);
    const lead = exportFrameTimes(lo, onset, fps);
    return lead.length >= beat ? lead[lead.length - beat]! : onset;
  };
  const appear = words.map((_, w) => appearOf(w));

  /**
   * The key word's pop, 0 (rest) to 1 (out), back to rest by the cut. With 60% or more of its 510 ms it is the sample's curve
   * compressed into the time left; with less it is planned on the painted frames from the onset: out on the first (rising on it
   * from four frames up), held about a third, then easing back, so a key word with two or more painted frames always shows it.
   * Null with fewer than two painted frames.
   */
  const popOf = (w: number) => {
    const s = Math.max(words[w]!.startMs, appear[w]!);
    const k = Math.min(1, (to - s) / POP_END);
    let frames: Frames;
    if (k >= POP_SHORT) {
      frames = [[s, 0], [s + POP_OUT * k, 1, "out"], [s + POP_HOLD * k, 1], [s + POP_END * k, 0, "inOut"]];
    } else {
      const painted = exportFrameTimes(s, to, fps);
      const count = painted.length;
      if (count < 2) return null;
      const rise = count >= 4 ? 1 : 0;
      const hold = Math.max(1, Math.round((count - rise) * 0.35));
      const back = count - rise - hold;
      // Easing back to a fifth by the last painted frame, or to half when only one frame is left for it (two frames still read).
      const value = (i: number) => (i < rise ? 0.75 : i < rise + hold ? 1 : back === 1 ? 0.5 : 1 - (0.8 * (i - rise - hold + 1)) / back);
      const first = painted[0]!;
      frames = [...(first > s ? [[s, 0] as const] : []), ...painted.map((t, i) => [t, value(i)] as const), [to, 0]];
    }
    return { fn: (t: number) => kf(t, frames), edges: frames.map((frame) => frame[0]) };
  };

  const pieces: Piece[] = [];
  const PART = 100;
  for (const it of items) {
    const at = pos.get(it)!;
    const from = appear[it.word]!;
    const size = it.size * u;
    const rim = RIM * size;
    const id = it.parts > 1 ? `${ctx.id}:w${it.word}l${it.part}` : `${ctx.id}:w${it.word}`;
    const oneFrame = paintedFrameCount(from, to, fps) < 2;
    // Side copies of a one-frame word are parts of it (`l1xx`), so the shared one-frame filter keeps them with the face.
    const copyId = (cell: number, j: number) => (oneFrame ? `${ctx.id}:w${it.word}l${PART + (it.part + cell) * 20 + j}` : `${id}${cell ? `c${cell}` : ""}s${j}`);
    const base = { kind: "text" as const, toMs: to, face: FACE, sizePx: size, letterSpacingEm: SPACING, anchor: "baseline-center" as const, language: cue.language };
    const fill = it.kind === "key" ? keyFill : wordFill;
    const wx = ox + at.x * u;
    const wy = oy + (at.y - PIVOT_UP * it.size) * u;
    const anchorDy = -PIVOT_UP * size;

    // The settle, 95% to 100% from the first painted frame; none when it would show on fewer than two frames.
    const settleEnd = Math.min(to, from + SETTLE);
    const settles = !oneFrame && paintedFrameCount(from, settleEnd, fps) >= 2;
    const scaleOf = (t: number) => (settles ? START_SCALE + (1 - START_SCALE) * EASES.out(prog(t, from, SETTLE)) : 1);
    const scale: Frames = settles ? sampleFrames(scaleOf, [from, from + SETTLE], 0.002, { range: [from, settleEnd], simplify: true }) : [[from, 1]];

    if (it.kind !== "key") {
      // An ordinary word: a fixed side under the face, all scaling about the word's pivot together.
      const track: Track = { x: [[from, wx]], y: [[from, wy]], sx: scale, sy: scale };
      const n = ordinaryCopies(it);
      const d0 = DEPTH * size;
      for (let j = 0; j < n; j++) {
        const o = (d0 * (n - j)) / n;
        pieces.push({
          ...base, id: copyId(0, j), z: 2, fromMs: from, text: it.text, copy: true, element: element("sides"), fill: SIDE,
          stroke: { widthPx: rim, colour: SIDE }, origin: { dx: -o, dy: anchorDy - o }, track,
        } satisfies TextPiece);
      }
      pieces.push({ ...base, id, z: 6, fromMs: from, text: it.text, fill, stroke: { widthPx: rim, colour: SIDE }, origin: { dx: 0, dy: anchorDy }, track } satisfies TextPiece);
      continue;
    }

    // The key word: per-letter cells (or one whole cell), every side under every face.
    const pop = oneFrame ? null : popOf(it.word);
    const clusters = keyClusters(it);
    const cells = clusters
      ? (() => {
          let prefix = "";
          return clusters.map((text) => {
            const start = prefix ? (metric(prefix).advance * it.size) / 100 : 0;
            prefix += text;
            const adv = (metric(text).advance * it.size) / 100;
            return { text, dx: start + adv / 2 - it.adv / 2 };
          });
        })()
      : [{ text: it.text, dx: 0 }];
    const c = (cells.length - 1) / 2;
    const n = keyCopies(it);
    const d0 = depthOf(it.size) * u;
    const dPop = popDepth(it.size) * u;
    // One time grid for every track of the word, from its two drivers (the pop and the settle) scaled to the word's reach in px,
    // so every track is exact at the same few times and the shared bounds pass sees those times only. Between them every track
    // is linear in the drivers to well under the tolerance (the turn is 4 degrees).
    const reach = Math.max(1, ...cells.map((cell) => Math.abs(cell.dx * u))) + c * SEP * u + dPop;
    const edges = [from, settleEnd, to, ...(pop?.edges ?? [])];
    const grid = oneFrame
      ? [from]
      : [...new Set([...(pop ? [(t: number) => reach * pop.fn(t)] : []), (t: number) => reach * scaleOf(t)]
          .flatMap((fn) => sampleFrames(fn, edges, 0.15, { range: [from, to] }).map((frame) => frame[0])))].sort((x, y) => x - y);
    const A = grid.map((t) => (pop ? pop.fn(t) : 0));
    const S = grid.map(scaleOf);
    /** Keyframes on the grid, dropping those the line between their kept neighbours passes within `tolerance` (the driver edges stay). */
    const pinned = new Set(edges);
    const onGrid = (values: readonly number[], tolerance: number): Frames => {
      const kept: [number, number][] = [[grid[0]!, values[0]!]];
      let last = 0;
      for (let k = 1; k < grid.length; k++) {
        const next = k + 1;
        let drop = next < grid.length && !pinned.has(grid[k]!);
        for (let m = last + 1; drop && m < next; m++) {
          const along = (grid[m]! - grid[last]!) / (grid[next]! - grid[last]!);
          drop = Math.abs(values[m]! - (values[last]! + (values[next]! - values[last]!) * along)) <= tolerance;
        }
        if (drop) continue;
        kept.push([grid[k]!, values[k]!]);
        last = k;
      }
      return kept.every((frame) => Math.abs(frame[1] - kept[0]![1]) <= tolerance) ? [kept[0]!] : kept;
    };
    const keyScale = onGrid(S, 0.0005);
    cells.forEach((cell, i) => {
      const turn = clusters ? (i % 2 === 0 ? -TURN : TURN) : 0;
      const spread = clusters ? (i - c) * SEP * u : 0;
      const cx = cell.dx * u;
      const R = A.map((v) => turn * v);
      const rot = clusters && pop ? onGrid(R, 0.01) : undefined;
      /** Copy `j` of `n` (the face at `j = n`) runs from the fixed back plane at the resting depth to just behind the lifted face,
       * offset down-right inside its cell, under the cell's spread and turn and the word's settle. */
      const trackOf = (j: number): Track => {
        const xs: number[] = [];
        const ys: number[] = [];
        for (let k = 0; k < grid.length; k++) {
          const lift = (dPop - d0) * A[k]!;
          const o = j === n ? -lift : -lift + ((d0 + lift) * (n - j)) / n;
          const [rx, ry] = rotatePoint(o, o, R[k]!);
          xs.push(wx + S[k]! * (cx + spread * A[k]! + rx));
          ys.push(wy + S[k]! * ry);
        }
        return { x: onGrid(xs, 0.05), y: onGrid(ys, 0.05), sx: keyScale, sy: keyScale, ...(rot ? { rz: rot } : {}) };
      };
      const common = { ...base, fromMs: from, text: cell.text, origin: { dx: 0, dy: anchorDy } };
      for (let j = 0; j < n; j++) {
        pieces.push({
          ...common, id: copyId(clusters ? i : 0, j), z: 3, copy: true, element: element("sides"), fill: SIDE, stroke: { widthPx: rim, colour: SIDE }, track: trackOf(j),
        } satisfies TextPiece);
      }
      pieces.push({ ...common, id: clusters ? `${ctx.id}:w${it.word}l${i}` : id, z: 6, fill, stroke: { widthPx: rim, colour: SIDE }, track: trackOf(n) } satisfies TextPiece);
    });
  }
  return pieces;
}, undefined, CUE_LEAD);
