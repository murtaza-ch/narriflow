import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { EASES, type Frames, lerp, prog } from "../ease";
import { exportFrameAtOrAfter, exportFrameTimes, sceneSampleRate } from "../frame-grid";
import { sampleFrames } from "../frames";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, sceneCase, sceneElements } from "../look";
import type { Clip, Piece, TextPiece, Track } from "../scene";
import { galleryScene } from "./gallery-layout";

/**
 * Rift (`samples/templates/m102-rift.js`, after Motion Array "Fast Glitch RGB Title Reveal"): chromatic misregistration on
 * solid squared caps (Russo One). Every spoken word lands whole and opaque in white with a black rim and a soft drop; its cyan
 * and red under-copies arrive pulled 11 px apart sideways and converge in 140 ms to a thin registration edge (cyan on the
 * left, red on the right). The key word sits big on its own row and glitches: its face stays intact while three narrow
 * horizontal slices of duplicate lettering (cyan, red, cyan) kick sideways in a fixed three-step pattern under the face, and
 * its colour copies split wide and snap back, all inside about 220 ms. Cues hard-swap on the next cue's first word.
 *
 * Changes from the sample, and why:
 * - **Rows from the words.** The sample's break search (fewest rows of at most 820 px, then the most even) is the shared
 *   balanced wrap over measured advances. A cue without a key word sets its words at 122 px, stepping down to 0.86 and 0.74
 *   of it only when it would need more than three rows. In a cue with a key word, the first key word has a row of its own at
 *   up to 210 px (the largest that fits 800 px; it stays whole down to 96 px); the words before it stack above and the words after it below at
 *   94 px. Other key words sit in those rows at 94 px, as in the sample. Rows stack as the sample's line-height-1 boxes do
 *   (Russo One's caps sit 0.12 em under the box top and 0.18 em above its bottom) with the sample's gaps, and a box grows to
 *   any taller measured ink (Devanagari, Nastaliq, a descending Q) plus the rim and drop, so rows never meet.
 * - **Word gap at the widest pose.** Words of a row keep at least the room both neighbours' copies need at their 11 px
 *   arrival offset (the sample's max(32 px, 0.3 em) when that is wider), so arriving copies never touch the next word.
 * - **Entrances on the export grid.** A word appears one sample frame (33 ms, one frame at 24/25/30 fps, two at 60) before its
 *   first spoken frame, never before the previous word's onset or the cue's window; it is opaque, unscaled and in its slot from
 *   that frame on, so only the under-copies move through the onset. A cue's first word paints from the cue's window, which
 *   opens 40 ms before it (the outgoing cue holds until then), so the swap never leaves a blank frame.
 * - **The tear on painted frames.** The sample's two-frame steps become steps of two sample frames on the export grid (two
 *   frames at 24/25/30 fps, four at 60), starting on the key word's first painted frame. When the cue has fewer frames left the
 *   steps shorten to no less than two frames each, and a cue that cannot show two steps keeps the plain convergence. The slices
 *   are face copies cut to bands of the key word's measured ink (top, middle, bottom), drawn under its rim and face, so the
 *   readable word is never painted over; only the part that kicks past the letters shows. The colour copies split 12, 10 and
 *   8 px with the steps, then settle to the 5 px edge by 220 ms (at once when the steps run past that, at 24/25 fps).
 * - **Long words and other scripts.** Text is capitalised for the cue's language and composed (NFC). A word too wide shrinks to
 *   a floor (72 / 60 / 96 px; a key word that still has to break sets its parts at up to 120 px); below it a Latin, Greek, Cyrillic or CJK word breaks at grapheme clusters into the fewest even
 *   parts, one row each (at most 8); a joined script never breaks, it shrinks. A broken key word tears on every part. Right to
 *   left, rows run right to left (the shared bidi order); the registration edge keeps cyan on the left, red on the right, as a
 *   misprint has no reading direction.
 * - **Colours as received.** The face takes the primary, the right copy and middle slice the highlight, the left copy and
 *   outer slices the accent, each kept at 3:1 on the black rim beside it, else the style's own colour for that slot. The rim
 *   and drop stay fixed: they carry the white face on any footage.
 */

export const RIFT_DEMO: DemoScript = {
  lines: [
    "I:m almost:b RAGE:h@560 quit:b",
    "then:b it:m finally:b clicked:b",
    "one:m more:b RUN:h@560",
    "it's:m not:m the:m lag:b it's:m YOU:h@560",
    "just:b keep:b playing:b",
  ],
  options: { rate: 240, gap: 40, cueGap: 200, tail: 600, lead: 300 },
};

const FACE = "Russo One" as const;
const SPACING = 0.02;
/** Rim and drop, fixed: the sample's INK and its `rgba(0,0,0,.6)` text-shadow. */
const INK = "#080B13";
const SHADOW = "#000000";
const SHADOW_ALPHA = 0.6;

/** Sizes, sample px: words of a cue with no key word, words around a key word, the key word (largest and floor). */
const SOLO = 122;
const SOLO_FLOOR = 72;
const SUPPORT = 94;
const SUPPORT_FLOOR = 60;
const HERO_MAX = 210;
const HERO_FLOOR = 120;
/** A key word stays whole down to this size; a word that still has to break sets its parts at up to HERO_FLOOR. */
const HERO_WHOLE = 96;
const SCALES = [1, 0.86, 0.74] as const;
/** Widest text row and widest key word (advance), sample px. */
const MAX_ROW = 820;
const MAX_HERO = 800;
/** Row boxes: Russo One's line-height-1 box above and below the baseline, em; the gaps between boxes, sample px. */
const LINE_ABOVE = 0.8235;
const LINE_BELOW = 0.1765;
const ROW_GAP = { solo: 0.14 * SOLO, support: 0.12 * SUPPORT, hero: 0.2 * SUPPORT } as const;
/** Space between words of a row: the sample's max(32 px, 0.3 em), at least what both neighbours' arriving copies need. */
const WORD_GAP_MIN = 32;
const WORD_GAP_EM = 0.3;

/** Rim outside the glyph (half the sample's 0.1 em centred stroke), em; the drop's offset and blur (Gaussian sigma), em. */
const RIM_EM = 0.05;
const DROP = { dy: 0.05, blur: 0.06 } as const;

/** Registration, sample px: settled offset (the key word one more), arrival offset, convergence ms. */
const REG = 4;
const ENTRY = 11;
const CONVERGE = 140;
const HERO_SETTLE = 220;
/** One sample frame, ms: words appear this far before their onset. The cue's window opens 40 ms before its first word. */
const SAMPLE_FRAME = 1000 / 30;
const CUE_LEAD = 40;
const LEAD_MAX = 100;

/** The tear: slice offsets (sample px) per step, null hides the slice; the colour copies' split per step. */
const TEAR: readonly (readonly (number | null)[])[] = [
  [28, -26, 26],
  [-24, 28, -26],
  [18, -20, null],
];
const SPLIT = [12, 10, 8] as const;
/** The three bands, shares of the key word's ink height from its top. */
const SLICES = [
  [0.06, 0.22, "accent"],
  [0.42, 0.56, "highlight"],
  [0.74, 0.9, "accent"],
] as const;
const TEAR_MAX = 28;

const MAX_PARTS = 8;
const MAX_ITEMS = 24;

const ELEMENTS = sceneElements([
  { id: "split", label: "Colour edges" },
  { id: "tear", label: "Glitch slices" },
]);
const { element } = ELEMENTS;

export const RIFT_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words", highlight: "Right edge and middle slice", accent: "Left edge and outer slices" },
};

const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{S}\p{M}ー]+$/u;

type Kind = "solo" | "support" | "hero";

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

/** How far a word's drawing reaches past its advance on each side at its widest pose, sample px. */
const reachOf = (kind: Kind, size: number) => (kind === "hero" ? Math.max(TEAR_MAX, SPLIT[0] + RIM_EM * size) : ENTRY + RIM_EM * size);
const wordGapOf = (size: number) => Math.max(WORD_GAP_MIN, WORD_GAP_EM * size, 2 * reachOf("solo", size) + 4);

export const riftProgram = galleryScene("rift", 1290, (ctx) => {
  const { cue, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const rate = sceneSampleRate(fps);
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";

  // Colours as drawn: each beside the black rim at 3:1, else the style's own colour for that slot.
  const defaults = captionSceneMeta("rift").colours;
  const reads = (colour: string) => captionColourContrast(colour, INK) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const pick = (slot: "primary" | "highlight" | "accent") => (reads(input.colours[slot]) ? input.colours[slot] : defaults[slot]);
  const colour = { primary: pick("primary"), highlight: pick("highlight"), accent: pick("accent") };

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
  /** A word at `base` whose advance must fit `room` (its reach both sides inside `lane`): shrunk to its floor, then broken. */
  const itemsOf = (w: number, kind: Kind, base: number, floor: number, room: number, cap: number, partTop = floor): Item[] => {
    const text = texts[w]!;
    const limitAt = (size: number) => Math.min(room, laneWidth - 8 - 2 * reachOf(kind, size));
    const fits = (pieces: readonly string[], size: number) => Math.max(...pieces.map((p) => metric(p).advance)) * size / 100 <= limitAt(size);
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
    const pieces = chunks(text, (limitAt(partTop) * 100) / partTop, cap);
    const size = largest(pieces, Math.max(Math.min(base, floor), partTop));
    return pieces.map((piece, part) => make(w, part, pieces.length, piece, kind, size));
  };

  // ---- Sizes and rows. ----
  const planAt = (scale: number, cap: number) => {
    const items: Item[] = [];
    const rows: Item[][] = [];
    /** Words of one size wrapped into balanced rows; a broken word takes rows of its own. */
    const run = (ws: readonly number[], kind: Kind, size: number, floor: number) => {
      let pending: Item[] = [];
      const flush = () => {
        if (!pending.length) return;
        const gap = wordGapOf(pending[0]!.size);
        const width = Math.min(MAX_ROW, laneWidth - 8 - 2 * reachOf(kind, size));
        for (const row of balancedRows(pending.map((it) => it.adv), gap, width)) rows.push(row.map((at) => pending[at]!));
        pending = [];
      };
      for (const w of ws) {
        const own = itemsOf(w, kind, size, Math.min(size, floor), MAX_ROW, cap);
        items.push(...own);
        if (own.length > 1) {
          flush();
          for (const it of own) rows.push([it]);
        } else pending.push(own[0]!);
      }
      flush();
    };
    if (target < 0) {
      run(words.map((_, w) => w), "solo", SOLO * scale, SOLO_FLOOR);
      return { items, rows };
    }
    run(words.slice(0, target).map((_, w) => w), "support", SUPPORT, SUPPORT_FLOOR);
    let heroFs = HERO_MAX;
    const heroLimit = (size: number) => Math.min(MAX_HERO, laneWidth - 8 - 2 * reachOf("hero", size));
    while (heroFs > HERO_WHOLE && (metric(texts[target]!).advance * heroFs) / 100 > heroLimit(heroFs)) heroFs -= 6;
    const hero = itemsOf(target, "hero", Math.max(HERO_WHOLE, heroFs), HERO_WHOLE, MAX_HERO, cap, HERO_FLOOR);
    items.push(...hero);
    for (const it of hero) rows.push([it]);
    run(words.slice(target + 1).map((_, k) => target + 1 + k), "support", SUPPORT, SUPPORT_FLOOR);
    return { items, rows };
  };
  let cap = MAX_PARTS;
  const planned = (scale: number) => {
    let plan = planAt(scale, cap);
    while (cap > 1 && plan.items.length > MAX_ITEMS) plan = planAt(scale, --cap);
    return plan;
  };
  let plan = planned(SCALES[0]);
  if (target < 0) {
    for (const scale of SCALES) {
      plan = planned(scale);
      if (plan.rows.length <= 3) break;
    }
  }
  const { items, rows } = plan;

  // ---- Placement, sample px from the block's centre: x across, y the baseline. ----
  const above = (row: Item[]) => Math.max(...row.map((it) => Math.max(LINE_ABOVE * it.size, -it.inkTop + RIM_EM * it.size)));
  const below = (row: Item[]) => Math.max(...row.map((it) => Math.max(LINE_BELOW * it.size, it.inkBottom + (RIM_EM + DROP.dy) * it.size)));
  const gapAfter = (a: Item[], b: Item[]) => {
    const ka = a[0]!.kind;
    const kb = b[0]!.kind;
    if (ka === "hero" || kb === "hero") return ROW_GAP.hero;
    return ka === "solo" ? ROW_GAP.solo * (a[0]!.size / SOLO) : ROW_GAP.support;
  };
  const pos = new Map<Item, { x: number; y: number }>();
  let y = 0;
  rows.forEach((row, r) => {
    y += r === 0 ? above(row) : below(rows[r - 1]!) + gapAfter(rows[r - 1]!, row) + above(row);
    const order = rowVisualOrder(row.map((it) => it.text), rtl ? "rtl" : "ltr");
    const gap = wordGapOf(row[0]!.size);
    const width = row.reduce((sum, it) => sum + it.adv, 0) + gap * (row.length - 1);
    let x = -width / 2;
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
  const half = 500 / rate;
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

  /** The tear's step boundaries from `from`: steps of two sample frames, shortened to fit, at least two steps of two frames. */
  const tearOf = (from: number) => {
    const frames = exportFrameTimes(from, to, fps);
    let per = 2 * beat;
    if (frames.length < 3 * per) per = Math.max(2, Math.min(per, Math.floor(frames.length / 3)));
    const steps = Math.min(TEAR.length, Math.floor(frames.length / per));
    if (steps < 2) return null;
    const cut = (k: number) => (k === 0 ? from : k * per < frames.length ? frames[k * per]! - half : to);
    return { steps, cut };
  };

  const pieces: Piece[] = [];
  const clipX = { x1: -space.canvas.width, x2: 2 * space.canvas.width };
  for (const it of items) {
    const at = pos.get(it)!;
    const rx = ox + at.x * u;
    const ry = oy + at.y * u;
    const from = appear[it.word]!;
    const size = it.size * u;
    const rim = RIM_EM * size;
    const id = it.parts > 1 ? `${ctx.id}:w${it.word}l${it.part}` : `${ctx.id}:w${it.word}`;
    const base = { kind: "text" as const, fromMs: from, toMs: to, text: it.text, face: FACE, sizePx: size, letterSpacingEm: SPACING, anchor: "baseline-center" as const, language: cue.language };
    const still: Track = { x: [[from, rx]], y: [[from, ry]] };
    const tear = it.word === target ? tearOf(from) : null;

    // The colour copies' offset from the face (sample px) over time.
    let offset: Frames;
    if (tear) {
      const end = tear.cut(tear.steps);
      const frames: [number, number][] = [];
      for (let k = 0; k < tear.steps; k++) {
        frames.push([tear.cut(k), SPLIT[k]!], [k + 1 < tear.steps ? tear.cut(k + 1) : end, SPLIT[k]!]);
      }
      const settleEnd = from + HERO_SETTLE;
      if (end < to) {
        if (exportFrameTimes(end, Math.min(settleEnd, to), fps).length >= 2) {
          const fn = (t: number) => lerp(SPLIT[tear.steps - 1]!, REG + 1, EASES.outExpo(prog(t, end, settleEnd - end)));
          frames.push(...(sampleFrames(fn, [end, settleEnd], 0.15, { range: [end, Math.min(settleEnd, to)], simplify: true }) as [number, number][]));
          if (settleEnd < to) frames.push([settleEnd, REG + 1]);
        } else frames.push([end, REG + 1]);
      }
      offset = frames;
    } else {
      const reg = it.word === target ? REG + 1 : REG;
      const settle = Math.min(from + CONVERGE, to);
      offset = exportFrameTimes(from, settle, fps).length >= 2
        ? sampleFrames((t) => lerp(ENTRY, reg, EASES.outExpo(prog(t, from, CONVERGE))), [from, from + CONVERGE], 0.15, { range: [from, settle], simplify: true })
        : [[from, reg]];
    }
    const shifted = (sign: number): Frames => offset.map(([t, v]) => [t, rx + sign * v * u]);

    pieces.push(
      { ...base, id: `${id}red`, z: 1, copy: true, element: element("split"), fill: colour.highlight, stroke: { widthPx: rim, colour: colour.highlight }, track: { x: shifted(1), y: [[from, ry]] } } satisfies TextPiece,
      { ...base, id: `${id}cyan`, z: 2, copy: true, element: element("split"), fill: colour.accent, stroke: { widthPx: rim, colour: colour.accent }, track: { x: shifted(-1), y: [[from, ry]] } } satisfies TextPiece,
    );
    if (tear) {
      // Three bands of the measured ink, face copies under the rim and face; each steps through its offsets, then hides.
      const top = it.inkTop;
      const height = it.inkBottom - it.inkTop;
      SLICES.forEach(([a, b, slot], k) => {
        let last = 0;
        while (last < tear.steps && TEAR[last]![k] !== null) last++;
        if (last < 2) return;
        const x: [number, number][] = [];
        for (let s = 0; s < last; s++) {
          const v = rx + TEAR[s]![k]! * u;
          x.push([tear.cut(s), v], [tear.cut(s + 1), v]);
        }
        const clip: Clip = { x1: [[from, clipX.x1]], x2: [[from, clipX.x2]], y1: [[from, ry + (top + a * height) * u]], y2: [[from, ry + (top + b * height) * u]] };
        pieces.push({
          ...base, id: `${id}s${k}`, z: 3, fromMs: from, toMs: tear.cut(last), copy: true, element: element("tear"),
          fill: colour[slot], clip, track: { x, y: [[from, ry]] },
        } satisfies TextPiece);
      });
    }
    pieces.push(
      {
        ...base, id: `${id}drop`, z: 4, shade: true, fill: SHADOW, stroke: { widthPx: rim, colour: SHADOW },
        origin: { dx: 0, dy: -DROP.dy * size }, track: { ...still, o: [[from, SHADOW_ALPHA]], blur: [[from, DROP.blur * size]] },
      } satisfies TextPiece,
      { ...base, id, z: 6, fill: colour.primary, stroke: { widthPx: rim, colour: INK }, track: still } satisfies TextPiece,
    );
  }
  return pieces;
}, undefined, CUE_LEAD);
