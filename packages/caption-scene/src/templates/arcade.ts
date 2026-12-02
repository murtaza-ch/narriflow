import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import type { SceneCue } from "../input";
import { EASES, kf, prog } from "../ease";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount } from "../frame-grid";
import { sampleFrames } from "../frames";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, type SceneExtraColour, sceneCase, sceneColour, sceneElements } from "../look";
import { type ColourFrames, type Frames, mixColour, type PathCmd, type Piece, type ShapePiece, type TextPiece, type Track } from "../scene";
import { galleryScene } from "./gallery-layout";

/**
 * Arcade (`samples/templates/m89-arcade.js`, after Motion Array "Glowing Pixel Titles"): neon tube lettering in a heavy pixel
 * face, each cue lit in one neon colour (four colours in turn). A word is a white-hot core over a fat coloured tube outline, with
 * a near and a far blurred glow copy behind. A word flickers on like a sign catching inside its last 80 ms before it is spoken
 * (lit, dark glass, lit), steady on its spoken frame, then its glow surges and settles. The key word is bigger, alone on its
 * row, with a wider glow; after it lands a thin neon frame draws around it (four bars, clockwise) on every other key-word cue,
 * and a pixel arrow glides in beneath it and clicks once: the arrow jumps, the frame and word flash white-hot. A cue holds until
 * the next cue paints; when it has a tail it powers off (dark glass, a last flicker) after its last word has read.
 *
 * Changes from the sample, and why:
 * - **Rows from the words.** The sample's `/` breaks are gone. Ordinary words wrap into balanced rows by measured width in the
 *   sample's 780 px column; every key word has a row of its own in reading order. A cue without a key word takes one row at the
 *   sample's 150 px when it fits (shrunk to 118 px at most), else balanced rows at 118 px; the cue takes the largest of four
 *   scales that packs its ordinary words in two rows, else three. Only the last key word of a cue gets the frame and the arrow.
 * - **Frame on every other key-word cue** (the sample framed its first and third key-word cues of four), counted across the clip.
 * - **Long words and other scripts.** A word too wide for the column shrinks to a floor (56 px, the key word 64 px); below it a
 *   Latin, Greek, Cyrillic or CJK word breaks at grapheme boundaries into the fewest even parts, one row each (at most 10 per
 *   word, 24 per cue). Devanagari and Arabic shrink and never break. Rows space by measured ink, so tall scripts push rows apart;
 *   the frame and arrow are placed from the measured ink of the key word (all its parts) at its click scale.
 * - **Flicker on painted frames.** The sample's 10-16 ms flicker beats were sub-frame at 30 fps; here the lead's export frames
 *   alternate lit and dark glass (at most two dark beats), the first lead frame and the spoken frame always lit. A cue's first
 *   word keeps its tube and core lit through its lead (only the glow flickers), as in the sample. Dark glass dims the core
 *   toward the tube colour and fades the tube (stroke colour is fixed per piece, so the tube fades rather than recolours).
 * - **Power-off on every cue with a tail**, not only the loop's last cue: dark, lit, dark on the exit's frames after the
 *   reading hold, then dark glass until the window ends (never a blank frame before the next cue).
 * - **Timing compressed into the cue.** The frame draw, arrow glide and click (610 ms in the sample) scale into the time before
 *   the exit; under 300 ms the frame and arrow appear whole and still; a decoration that would show for under 167 ms (200 ms in a joined script) is dropped.
 * - **Glow** is the tube colour (the sample's glow hue differed by a few per cent) and the slow 5% glow breath is dropped (no
 *   visible change, many keyframes). The hot core is the core colour tinted 10% toward the tube, flashing to the core colour.
 * - **Arrow** outline is drawn as a round-joined stroke (libass shapes have no mitred joins); the arrow mirrors for right to left
 *   text, as does the frame's draw direction.
 * - **A dark edge** (Sol's port review): an opaque band of the dark glass colour 0.04 em outside the tube, under it and over the
 *   glows, on every word. The sample relied on dark footage; on a bright room the light core, saturated tube and coloured glow
 *   had no dark contour. The edge is part of the word, never an element, so hiding the glow, frame or arrow keeps it; its reach
 *   counts in the fit, the row gaps and the frame's clearance.
 * - **One-frame words** (70 ms words at 24/25 fps) keep their edge and tube as still word parts (`w<n>l9x`, `w<n>l8x`) so the core
 *   is never bare.
 *
 * Colours: core (primary) on every word and the arrow; the four neon tubes are accent, highlight and two extra colours, in turn
 * by cue. A tube or core that does not reach 3:1 against the dark glass falls back to the style's own colour for that slot; the
 * resting core's 10% tube tint is dropped when the tinted colour would not reach 3:1, and the click's flash is drawn only when
 * every step of it does.
 */

export const ARCADE_DEMO: DemoScript = {
  lines: [
    "press:b play:h@560",
    "right:m before:m the:m big:b win:h@600",
    "you:m just:m keep:b going:b",
    "one:b more:b try:h@600",
    "lets:b go:b",
    "level:b complete:h@720",
  ],
  options: { rate: 215, gap: 30, cueGap: 150, tail: 300, lead: 110 },
};

const FACE = "Silkscreen Bold" as const;
const SPACING = -0.03;

/** Type sizes, sample px: body words beside a key word, the key word, a cue of several rows without one, a one-row cue without one. */
const BODY = 100;
const HERO = 156;
const SOLO = 118;
const BIG = 150;
const MINOR = 0.86;
const BODY_FLOOR = 56;
const HERO_FLOOR = 64;
const SCALES = [1, 0.92, 0.84, 0.76] as const;
/** The widest row, sample px; the lane keeps this much room a side for the frame and glow. */
const COLUMN = 780;
const SIDE = 40;
const WORD_GAP = 0.32;
/** Row gaps (the sample's line-box gaps); the space before a key word's row is wider. */
const ROW_GAP = 20;
const HERO_GAP = 64;
/** Where the sample's 1-em line box puts the baseline (Silkscreen: ascent 1, descent 0.25). */
const BOX_ABOVE = 0.875;
const BOX_BELOW = 0.125;
/** A cue whose arrow hangs below its last row sits this much higher (sample px). */
const ARROW_LIFT = 50;

/** Tube outline reach, glow strokes and blurs, em. */
const TUBE = 0.065;
/** The dark edge: an opaque glass-coloured band this far outside the tube (em), so the neon reads on bright footage. */
const EDGE = 0.04;
/** The whole stroked footprint outside the glyph: what fits, clears and frames. */
const OUTER = TUBE + EDGE;
const NEAR_STROKE = 0.06;
const FAR_STROKE = 0.11;
const NEAR_BLUR = 0.065;
const FAR_BLUR = 0.2;
const FAR_BLUR_HERO = 0.26;

/** The neon frame, sample px: bar thickness, clear space to the stroked letters, glow pad and blur. */
const FRAME_T = 7;
const FRAME_CLEAR = 14;
const FRAME_GLOW_PAD = 3;
const FRAME_GLOW_BLUR = 9;
const CORE_INSET = 2;
const CLICK_SCALE = 1.04;
/** Clear space between a decoration and another word's tube, sample px. */
const DECOR_CLEAR = 14;

/** The classic pixel arrow: one bitmap row per string. */
const ARROW = [
  "X", "XX", "XXX", "XXXX", "XXXXX", "XXXXXX", "XXXXXXX", "XXXXXXXX", "XXXXXXXXX", "XXXXXXXXXX", "XXXXXXXXXXX",
  "XXXXXX", "XXX.XXX", "XX..XXX", "X...XXX", "....XXX", ".....XXX",
] as const;
const UNIT = 4.4;
const ARROW_COLS = 11;
const ARROW_OUTLINE = 1.1;
const ARROW_GLOW_STROKE = 1.2;
const ARROW_GLOW_BLUR = 7;
const ARROW_CLEAR = 18;
const ARROW_TIP = 0.74;
const ARROW_GLIDE_X = 70;
const ARROW_GLIDE_Y = 64;
const ARROW_PRESS = 8;

/** Timing, ms. */
const LEAD = 80;
const BARS = [[40, 130], [110, 190], [170, 250], [230, 310]] as const;
const ARROW_AT = 60;
const ARROW_GLIDE = 280;
const CLICK_AT = 380;
const SEQUENCE = 610;
const SEQUENCE_MIN = 300;
/** A decoration shows at least this long or not at all (a joined script reads slower). */
const DECOR_MIN_MS = 167;
const DECOR_MIN_JOINED_MS = 200;
/** The power-off on exit: dark, lit, dark (ms from the exit's start), then dark glass. */
const POWER_OFF = [30, 55, 80] as const;
const HERO_SURGE: Frames = [[0, 1.8], [50, 0.8], [110, 1.6], [170, 0.95], [260, 1.25], [520, 1]];
const BODY_SURGE: Frames = [[0, 1.5], [60, 0.75], [120, 1.25], [200, 1]];

/** Dark glass: the core mixed toward the glass, the tube faded. */
const GLASS = "#0B0612";
const DIM_CORE = 0.5;
const DARK_TUBE_O = 0.55;
const DARK_DECOR_O = 0.5;
const HOT_TINT = 0.1;
/** Glow opacity is sampled this loosely: a blurred halo hides it, and the glow tracks are most of the keyframes. */
const GLOW_TOLERANCE = 0.08;

/** Most parts one token may break into, and most word cells one cue may draw (each is four pieces, two more with a look). */
const MAX_PARTS = 10;
const MAX_CELLS = 24;
const BUDGET = 150;
const DECOR_PIECES = 15;

const NEON3: SceneExtraColour = { id: "neon3", label: "Neon 3", default: "#FF8A14" };
const NEON4: SceneExtraColour = { id: "neon4", label: "Neon 4", default: "#A64BFF" };

const ELEMENTS = sceneElements([
  { id: "glow", label: "Glow" },
  { id: "frame", label: "Neon frame" },
  { id: "arrow", label: "Pixel arrow" },
]);
const { element } = ELEMENTS;

export const ARCADE_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Hot core", accent: "Neon 1", highlight: "Neon 2" },
  extraColours: [NEON3, NEON4],
  // The neon tube is the word's own outline: a user outline would paint over the tube and its hot core.
  locks: ["outline"],
};

/** Scripts a word may be broken in (grapheme by grapheme) when it is wider than the column at the floor. */
const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{M}ー]+$/u;

const JOINED = /[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Thai}]/u;

/** The arrow bitmap's outline as one polygon, bitmap units, clockwise from its tip at (0, 0). */
const ARROW_OUTLINE_POINTS: readonly (readonly [number, number])[] = (() => {
  const filled = (c: number, r: number) => ARROW[r]?.[c] === "X";
  const edges = new Map<string, [number, number]>();
  const key = (x: number, y: number) => `${x},${y}`;
  ARROW.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      if (!filled(c, r)) continue;
      if (!filled(c, r - 1)) edges.set(key(c, r), [c + 1, r]);
      if (!filled(c + 1, r)) edges.set(key(c + 1, r), [c + 1, r + 1]);
      if (!filled(c, r + 1)) edges.set(key(c + 1, r + 1), [c, r + 1]);
      if (!filled(c - 1, r)) edges.set(key(c, r + 1), [c, r]);
    }
  });
  const points: [number, number][] = [[0, 0]];
  let at: [number, number] = [0, 0];
  for (let guard = 0; guard < 400; guard++) {
    const next = edges.get(key(at[0], at[1]))!;
    if (next[0] === 0 && next[1] === 0) break;
    points.push(next);
    at = next;
  }
  // Keep the corners only.
  return points.filter((p, i) => {
    const a = points[(i - 1 + points.length) % points.length]!;
    const b = points[(i + 1) % points.length]!;
    return (p[0] - a[0]) * (b[1] - p[1]) !== (p[1] - a[1]) * (b[0] - p[0]);
  });
})();

/** Key-word cues before each cue, counted once per cue list (the frame goes on every other one). */
const counterCache = new WeakMap<readonly SceneCue[], number[]>();
function heroCuesBefore(cues: readonly SceneCue[]): number[] {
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

/** A word's visible state on one stretch of time. */
interface Segment {
  readonly a: number;
  readonly b: number;
  /** Tube and core lit (else dark glass). */
  readonly lit: boolean;
  /** Glow lit. */
  readonly glow: boolean;
  readonly phase: "lead" | "live" | "exit";
}

/** A number track over segments: each segment sampled on its own, hard steps where the segments meet. */
function stepped(segments: readonly Segment[], value: (segment: Segment, t: number) => number, edges: readonly number[], tolerance: number): Frames {
  const out: [number, number][] = [];
  for (const segment of segments) {
    const part = sampleFrames((t) => value(segment, t), edges, tolerance, { range: [segment.a, segment.b], simplify: true });
    for (const frame of part) out.push([frame[0], frame[1]]);
    if (part.length === 1) out.push([segment.b, part[0]![1]]);
  }
  return tidy(out, (a, b) => Math.abs(a - b) < 1e-6) as Frames;
}

/** Drop repeated frames: a frame equal to both neighbours in value, and a frame equal to the previous in time and value. */
function tidy<V>(frames: readonly [number, V][], same: (a: V, b: V) => boolean): [number, V][] {
  const kept: [number, V][] = [];
  for (const frame of frames) {
    const last = kept.at(-1);
    if (last && last[0] === frame[0] && same(last[1], frame[1])) continue;
    const before = kept.at(-2);
    if (last && before && same(before[1], last[1]) && same(last[1], frame[1])) kept.pop();
    kept.push(frame);
  }
  return kept.every((frame) => same(frame[1], kept[0]![1])) ? [kept[0]!] : kept;
}

interface Cell {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly hero: boolean;
  /** Type size, sample px. */
  readonly size: number;
  /** Advance and ink above/below the baseline, sample px. */
  readonly adv: number;
  readonly top: number;
  readonly bottom: number;
}

interface Placed extends Cell {
  /** Advance centre and baseline, sample px from the block's centre line and its first baseline. */
  readonly x: number;
  readonly baseline: number;
  readonly row: number;
}

export const arcadeProgram = galleryScene("arcade", 1290, (ctx) => {
  const { cue, index, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";
  const side = rtl ? -1 : 1;

  // Colours as received, each slot falling back to the style's own when it does not read on the dark glass.
  const meta = captionSceneMeta("arcade").colours;
  const reads = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const core = reads(input.colours.primary, GLASS) ? input.colours.primary : meta.primary;
  const neons = [
    [input.colours.accent, meta.accent],
    [input.colours.highlight, meta.highlight],
    [sceneColour(input, NEON3), NEON3.default],
    [sceneColour(input, NEON4), NEON4.default],
  ] as const;
  const [chosen, fallback] = neons[cue.index % neons.length]!;
  const tube = reads(chosen, GLASS) ? chosen : fallback;
  // The resting core is tinted toward the tube, unless the tint would no longer read on the glass.
  const tinted = mixColour(core, tube, HOT_TINT);
  const hot = reads(tinted, GLASS) ? tinted : core;
  const dimCore = mixColour(tube, GLASS, DIM_CORE);
  // The click flashes the hot core to the core colour only when every colour on the way reads on the glass.
  let flashReads = true;
  for (let p = 0; p <= 100; p++) if (!reads(mixColour(hot, core, p / 100), GLASS)) flashReads = false;

  // Measurements per 100 sample px.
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
  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)));
  const laneWidth = (bounds.x2 - bounds.x1) / u;
  const column = Math.max(120, Math.min(COLUMN, laneWidth - 2 * SIDE));
  const heroes = words.flatMap((word, at) => (word.role === "hero" ? [at] : []));
  const decorated = heroes.at(-1) ?? -1;
  const noHero = heroes.length === 0;
  /** The stroked footprint per type px. */
  const footPx = (text: string) => metric(text).advance / 100 + 2 * OUTER;
  const cellOf = (word: number, part: number, parts: number, text: string, size: number): Cell => {
    const m = metric(text);
    return { word, part, parts, text, hero: words[word]!.role === "hero", size, adv: (m.advance * size) / 100, top: (m.inkTop * size) / 100, bottom: (m.inkBottom * size) / 100 };
  };

  /** A word broken into the fewest even pieces that fit the column at `size`, never more than `cap`. */
  const chunks = (text: string, size: number, cap: number): string[] => {
    const parts = captionTextClusters(text);
    const split = (room: number) => {
      const out: string[] = [];
      let row = "";
      for (const g of parts) {
        if (row && metric(row + g).advance > room) {
          out.push(row);
          row = "";
        }
        row += g;
      }
      if (row) out.push(row);
      return out;
    };
    const room = (column / size - 2 * OUTER) * 100;
    const count = Math.min(cap, split(room).length);
    let lo = 0;
    let hi = Math.max(room, metric(text).advance + 1);
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (split(mid).length <= count) hi = mid;
      else lo = mid;
    }
    return split(hi);
  };

  const plan = (scale: number, cap: number, big: boolean) => {
    const cells: Cell[] = [];
    words.forEach((word, at) => {
      const hero = word.role === "hero";
      const minor = !hero && word.role === "minor";
      const base = (hero ? HERO : (noHero ? (big ? BIG : SOLO) : BODY) * scale) * (minor ? MINOR : 1);
      const floor = hero ? HERO_FLOOR : BODY_FLOOR;
      const text = texts[at]!;
      if (footPx(text) * base <= column) {
        cells.push(cellOf(at, 0, 1, text, base));
        return;
      }
      const fitted = column / footPx(text);
      if (fitted >= floor || !BREAKABLE.test(text)) {
        cells.push(cellOf(at, 0, 1, text, fitted));
        return;
      }
      const pieces = chunks(text, floor, cap);
      // At the floor or above when the pieces fit the cap; a pathological token keeps its text in `cap` parts.
      const size = Math.min(column / Math.max(...pieces.map(footPx)), Math.max(floor, base));
      for (const [part, piece] of pieces.entries()) cells.push(cellOf(at, part, pieces.length, piece, size));
    });
    // Rows: every key word and every broken word's parts alone; ordinary words in balanced runs between them.
    const rows: Cell[][] = [];
    let run: Cell[] = [];
    let ordinaryRows = 0;
    const flush = () => {
      if (!run.length) return;
      const size = Math.max(...run.map((cell) => cell.size));
      const split = big ? [run.map((_, at) => at)] : balancedRows(run.map((cell) => cell.adv), WORD_GAP * size, column - 2 * OUTER * size);
      for (const row of split) rows.push(row.map((at) => run[at]!));
      ordinaryRows += split.length;
      run = [];
    };
    for (const cell of cells) {
      if (cell.hero || cell.parts > 1) {
        flush();
        rows.push([cell]);
      } else run.push(cell);
    }
    flush();
    return { cells, rows, ordinaryRows };
  };

  let partCap = MAX_PARTS;
  while (partCap > 1 && plan(1, partCap, false).cells.length > MAX_CELLS) partCap--;
  type Plan = ReturnType<typeof plan>;
  let chosenPlan: Plan | null = null;
  let chosenScale = 1;
  const big = noHero ? plan(1, partCap, true) : null;
  if (big && big.cells.every((cell) => cell.parts === 1)) {
    // One row at the large size, shrunk to fit the column but never under the several-row size.
    const width = big.cells.reduce((sum, cell) => sum + cell.adv, 0) + WORD_GAP * BIG * (big.cells.length - 1) + 2 * OUTER * BIG;
    const k = Math.min(1, column / width);
    if (BIG * k >= SOLO) {
      chosenPlan = plan(k, partCap, true);
      chosenScale = k;
    }
  }
  if (!chosenPlan) {
    pick: for (const limit of [2, 3]) {
      for (const scale of SCALES) {
        const candidate = plan(scale, partCap, false);
        if (candidate.ordinaryRows <= limit) {
          chosenPlan = candidate;
          chosenScale = scale;
          break pick;
        }
      }
    }
  }
  if (!chosenPlan) {
    chosenScale = SCALES[SCALES.length - 1]!;
    chosenPlan = plan(chosenScale, partCap, false);
  }
  const { cells, rows } = chosenPlan;
  // Each cell draws an edge, a tube and a core (and a look adds two): glow layers go first when the cue is crowded.
  const perCell = 5;
  const glowLayers = cells.length * (perCell + 2) + DECOR_PIECES <= BUDGET ? 2 : cells.length * (perCell + 1) + DECOR_PIECES <= BUDGET ? 1 : 0;

  // Decorations of the last key word: frame on every other key-word cue, the arrow on each.
  const framed = decorated >= 0 && heroCuesBefore(input.cues)[index]! % 2 === 0;
  const heroRows = new Set(rows.flatMap((row, r) => (row.some((cell) => cell.word === decorated) ? [r] : [])));
  const firstHeroRow = Math.min(...heroRows);
  const lastHeroRow = Math.max(...heroRows);
  const arrowH = ARROW.length * UNIT + 2 * ARROW_OUTLINE * UNIT;

  // Rows, sample px: baselines from the first, centred lines, gaps from the sample's line boxes plus measured ink.
  const rowInfo = rows.map((row) => {
    const size = Math.max(...row.map((cell) => cell.size));
    return {
      size,
      above: Math.max(0.5 * size, ...row.map((cell) => -cell.top)),
      below: Math.max(0, ...row.map((cell) => cell.bottom)),
    };
  });
  const heroInk = (r: number) => rowInfo[r]!.above + rowInfo[r]!.below;
  const placed: Placed[] = [];
  let baseline = 0;
  rows.forEach((row, r) => {
    const info = rowInfo[r]!;
    if (r > 0) {
      const prev = rowInfo[r - 1]!;
      const intoHero = r === firstHeroRow;
      let gap = BOX_BELOW * prev.size + (intoHero ? HERO_GAP : ROW_GAP) * chosenScale + (BOX_ABOVE - 0.625) * info.size;
      if (intoHero) {
        const growth = ((CLICK_SCALE - 1) / 2) * (heroInk(r) + 2 * OUTER * info.size);
        const pad = framed ? FRAME_CLEAR + FRAME_T + FRAME_GLOW_PAD : 0;
        gap = Math.max(gap, OUTER * prev.size + DECOR_CLEAR + pad + growth + OUTER * info.size);
      }
      if (r === lastHeroRow + 1) {
        const prevRow = r - 1;
        const growth = ((CLICK_SCALE - 1) / 2) * (heroInk(prevRow) + 2 * OUTER * prev.size);
        const under = (framed ? FRAME_CLEAR + FRAME_T : 0) + growth + OUTER * prev.size;
        gap = Math.max(gap, under + ARROW_CLEAR + arrowH + ARROW_PRESS + DECOR_CLEAR + OUTER * info.size);
      }
      baseline += prev.below + gap + info.above;
    }
    const gapPx = WORD_GAP * info.size;
    const width = row.reduce((sum, cell) => sum + cell.adv, 0) + gapPx * (row.length - 1);
    let x = -width / 2;
    for (const i of rowVisualOrder(row.map((cell) => cell.text), rtl ? "rtl" : "ltr")) {
      const cell = row[i]!;
      placed.push({ ...cell, x: x + cell.adv / 2, baseline, row: r });
      x += cell.adv + gapPx;
    }
  });
  placed.sort((a, b) => a.word - b.word || a.part - b.part);
  const lastRow = rowInfo.length - 1;
  const spanTop = Math.min(-BOX_ABOVE * rowInfo[0]!.size, -rowInfo[0]!.above - OUTER * rowInfo[0]!.size);
  const lastBaseline = placed.reduce((most, cell) => Math.max(most, cell.baseline), 0);
  const spanBottom = lastBaseline + Math.max(BOX_BELOW * rowInfo[lastRow]!.size, rowInfo[lastRow]!.below + OUTER * rowInfo[lastRow]!.size);
  const arrowBelowLast = decorated >= 0 && lastHeroRow === lastRow;
  const cx = space.x(540);
  const top = space.y(1290) - ((spanTop + spanBottom) / 2 + (arrowBelowLast ? ARROW_LIFT * chosenScale : 0)) * u;
  const X = (x: number) => cx + x * u;
  const Y = (y: number) => top + y * u;

  // Timing: the exit's power-off (on the cue's tail, after the reading hold), shared by every piece.
  const exitFrames = ctx.exit ? exportFrameTimes(ctx.exitAt, to, fps) : [];
  const exitStart = exitFrames.length ? ctx.exitAt : to;
  const exitSegments: Segment[] = exitFrames.map((frame, i) => {
    const a = i === 0 ? ctx.exitAt : (exitFrames[i - 1]! + frame) / 2;
    const b = i === exitFrames.length - 1 ? to : (frame + exitFrames[i + 1]!) / 2;
    const offset = frame - exitFrames[0]!;
    const lit = offset >= POWER_OFF[0] && offset < POWER_OFF[1];
    return { a, b, lit, glow: lit, phase: "exit" };
  });
  const firstWord = words.reduce((best, word, at) => (word.startMs < words[best]!.startMs ? at : best), 0);

  /** A word's entrance and its state segments from `from` to the cue's end. */
  const wordTiming = (at: number) => {
    const word = words[at]!;
    const previous = at > 0 ? words[at - 1]!.startMs : Number.NEGATIVE_INFINITY;
    const from = Math.max(ctx.window.from, word.startMs - LEAD, previous);
    const onset = exportFrameAtOrAfter(word.startMs, fps);
    const lead = exportFrameTimes(from, Math.min(onset, exitStart), fps);
    const segments: Segment[] = [];
    let dark = 0;
    lead.forEach((frame, i) => {
      const a = i === 0 ? from : (lead[i - 1]! + frame) / 2;
      const b = i === lead.length - 1 ? Math.min(exitStart, (frame + onset) / 2) : (frame + lead[i + 1]!) / 2;
      const glow = i % 2 === 0 || dark >= 2;
      if (!glow) dark++;
      segments.push({ a, b, lit: glow || at === firstWord, glow, phase: "lead" });
    });
    const liveFrom = segments.at(-1)?.b ?? from;
    if (liveFrom < exitStart) segments.push({ a: liveFrom, b: exitStart, lit: true, glow: true, phase: "live" });
    for (const segment of exitSegments) if (segment.b > from) segments.push({ ...segment, a: Math.max(segment.a, from) });
    return { from, segments };
  };

  // The key word's sequence: frame draw, arrow glide and click, compressed into the time before the exit.
  // Without room for the sequence, the frame and arrow light whole and still with the key word's first frame.
  const heroWord = decorated >= 0 ? words[decorated]! : null;
  const spoken = heroWord ? Math.max(heroWord.startMs, ctx.window.from) : 0;
  const animated = heroWord !== null && exitStart - spoken >= SEQUENCE_MIN;
  const heroStart = heroWord && !animated ? wordTiming(decorated).from : spoken;
  const minFrames = Math.floor(((texts.some((text) => JOINED.test(text)) ? DECOR_MIN_JOINED_MS : DECOR_MIN_MS) * fps) / 1000);
  const decor = heroWord !== null && heroStart < to && paintedFrameCount(heroStart, to, fps) >= minFrames;
  const k = animated ? Math.min(1, (exitStart - spoken) / SEQUENCE) : 0;
  const clickAt = heroStart + CLICK_AT * k;
  const pulse = (t: number) => (animated ? kf(t, [[clickAt - 1, 0], [clickAt, 1], [clickAt + 50 * k, 0.85], [clickAt + 230 * k, 0]]) : 0);
  const pulseEdges = animated ? [clickAt - 1, clickAt, clickAt + 50 * k, clickAt + 230 * k] : [];

  const pieces: Piece[] = [];
  // The key word's union of ink (all its parts), sample px, about which its parts scale on the click.
  const heroCells = placed.filter((cell) => cell.word === decorated);
  const heroBox = heroCells.length
    ? {
        x1: Math.min(...heroCells.map((cell) => cell.x - cell.adv / 2 - OUTER * cell.size)),
        x2: Math.max(...heroCells.map((cell) => cell.x + cell.adv / 2 + OUTER * cell.size)),
        y1: Math.min(...heroCells.map((cell) => cell.baseline + cell.top - OUTER * cell.size)),
        y2: Math.max(...heroCells.map((cell) => cell.baseline + cell.bottom + OUTER * cell.size)),
      }
    : null;
  const heroCentre = heroBox ? { x: (heroBox.x1 + heroBox.x2) / 2, y: (heroBox.y1 + heroBox.y2) / 2 } : null;

  for (const cell of placed) {
    const word = words[cell.word]!;
    const { from, segments } = wordTiming(cell.word);
    if (from >= to) continue;
    const size = cell.size;
    const faceId = cell.parts > 1 ? `${ctx.id}:w${cell.word}l${cell.part}` : `${ctx.id}:w${cell.word}`;
    const oneFrame = paintedFrameCount(from, to, fps) < 2;
    const clicks = animated && cell.word === decorated;
    // Pivot: the key word's parts scale about its ink centre; other words sit on their baseline centre.
    const pivot = clicks && heroCentre ? { x: heroCentre.x, y: heroCentre.y } : { x: cell.x, y: cell.baseline };
    const origin = { dx: (pivot.x - cell.x) * u, dy: (pivot.y - cell.baseline) * u };
    const scaleFrames: Frames | null = clicks ? sampleFrames((t) => 1 + (CLICK_SCALE - 1) * pulse(t), [from, to, ...pulseEdges], 0.001, { range: [from, to], simplify: true }) : null;
    const base: Track = { x: [[from, X(pivot.x)]], y: [[from, Y(pivot.y)]], ...(scaleFrames && scaleFrames.length > 1 ? { sx: scaleFrames, sy: scaleFrames } : {}) };
    const text = (id: string, z: number, fill: string, track: Track, extra: Partial<TextPiece>): TextPiece => ({
      id, kind: "text", z, fromMs: from, toMs: to, text: cell.text, face: FACE, sizePx: size * u, letterSpacingEm: SPACING, fill,
      anchor: "baseline-center", language: cue.language, origin, track: { ...base, ...track }, ...extra,
    });
    if (oneFrame) {
      // A word that paints once: tube and core lit and still, the tube named as a part of the word so it is never dropped.
      pieces.push(text(`${ctx.id}:w${cell.word}l${90 + cell.part}`, 4, GLASS, {}, { copy: true, stroke: { widthPx: OUTER * size * u, colour: GLASS } }));
      pieces.push(text(`${ctx.id}:w${cell.word}l${80 + cell.part}`, 5, tube, {}, { copy: true, stroke: { widthPx: TUBE * size * u, colour: tube } }));
      pieces.push(text(faceId, 6, hot, {}, {}));
      continue;
    }
    const edges = [from, to, ...segments.map((segment) => segment.a), ...pulseEdges];
    const surge = cell.hero ? HERO_SURGE : BODY_SURGE;
    const glowOf = (segment: Segment, t: number) => {
      if (!segment.glow) return 0;
      const strength = cell.hero ? 1.05 : 0.85;
      if (segment.phase !== "live") return strength;
      return strength * kf(Math.max(0, t - word.startMs), surge) * (1 + 0.9 * pulse(t));
    };
    const glowEdges = [...edges, ...surge.map(([d]) => word.startMs + d)];
    if (glowLayers >= 2) {
      const o = stepped(segments, (segment, t) => Math.min(1, 0.8 * glowOf(segment, t)), glowEdges, GLOW_TOLERANCE);
      pieces.push(text(`${faceId}far`, 1, tube, { o }, { element: element("glow"), copy: true, stroke: { widthPx: FAR_STROKE * size * u, colour: tube }, track: { ...base, o, blur: [[from, (cell.hero ? FAR_BLUR_HERO : FAR_BLUR) * size * u]] } }));
    }
    if (glowLayers >= 1) {
      const o = stepped(segments, (segment, t) => Math.min(1, 0.95 * glowOf(segment, t)), glowEdges, GLOW_TOLERANCE);
      pieces.push(text(`${faceId}near`, 2, tube, { o }, { element: element("glow"), copy: true, stroke: { widthPx: NEAR_STROKE * size * u, colour: tube }, track: { ...base, o, blur: [[from, NEAR_BLUR * size * u]] } }));
    }
    // The dark edge stays opaque through dark glass and exit: the backing that carries the neon on any footage.
    pieces.push(text(`${faceId}edge`, 4, GLASS, {}, { copy: true, stroke: { widthPx: OUTER * size * u, colour: GLASS } }));
    const tubeO = stepped(segments, (segment) => (segment.lit ? 1 : DARK_TUBE_O), edges, 0.01);
    pieces.push(text(`${faceId}tube`, 5, tube, tubeO.length > 1 ? { o: tubeO } : {}, { copy: true, stroke: { widthPx: TUBE * size * u, colour: tube } }));
    // The core: hot while lit (flashing to the core colour on the click), dimmed toward the tube in dark glass.
    const colour: [number, string][] = [];
    for (const segment of segments) {
      if (!segment.lit) colour.push([segment.a, dimCore], [segment.b, dimCore]);
      else if (clicks && flashReads && segment.phase === "live") {
        for (const [t, p] of sampleFrames(pulse, edges, 0.02, { range: [segment.a, segment.b], simplify: true })) colour.push([t, mixColour(hot, core, Math.min(1, Math.max(0, p)))]);
        colour.push([segment.b, mixColour(hot, core, pulse(segment.b))]);
      } else colour.push([segment.a, hot], [segment.b, hot]);
    }
    const colourFrames = tidy(colour, (a, b) => a === b) as ColourFrames;
    pieces.push(text(faceId, 6, hot, colourFrames.length > 1 ? { colour: colourFrames } : {}, {}));
  }

  if (decor && heroBox && heroWord) {
    const decorStates = (start: number): Segment[] => {
      const live: Segment = { a: start, b: exitStart, lit: true, glow: true, phase: "live" };
      return [...(start < exitStart ? [live] : []), ...exitSegments.filter((segment) => segment.b > start).map((segment) => ({ ...segment, a: Math.max(segment.a, start) }))];
    };
    const decorO = (segments: readonly Segment[], lit: number, dark: number, extra?: (t: number) => number) =>
      stepped(segments, (segment, t) => (segment.lit ? lit : dark) * (extra ? extra(t) : 1), [...segments.map((segment) => segment.a), ...pulseEdges], 0.01);
    const growX = ((CLICK_SCALE - 1) / 2) * (heroBox.x2 - heroBox.x1);
    const growY = ((CLICK_SCALE - 1) / 2) * (heroBox.y2 - heroBox.y1);
    const ink = { x1: heroBox.x1 - growX, x2: heroBox.x2 + growX, y1: heroBox.y1 - growY, y2: heroBox.y2 + growY };
    const outer = { x1: ink.x1 - FRAME_CLEAR - FRAME_T, x2: ink.x2 + FRAME_CLEAR + FRAME_T, y1: ink.y1 - FRAME_CLEAR - FRAME_T, y2: ink.y2 + FRAME_CLEAR + FRAME_T };
    const heroId = `${ctx.id}:w${decorated}`;
    if (framed) {
      // Four bars drawn clockwise from the top-left (mirrored for right to left), each a glow, a tube and a hot core.
      const W = outer.x2 - outer.x1;
      const H = outer.y2 - outer.y1;
      const T = FRAME_T;
      type Bar = { x: number; y: number; w: number; h: number; axis: "x" | "y"; pivot: "start" | "end" };
      const top: Bar = { x: outer.x1, y: outer.y1, w: W, h: T, axis: "x", pivot: rtl ? "end" : "start" };
      const right: Bar = { x: outer.x2 - T, y: outer.y1, w: T, h: H, axis: "y", pivot: rtl ? "end" : "start" };
      const bottom: Bar = { x: outer.x1, y: outer.y2 - T, w: W, h: T, axis: "x", pivot: rtl ? "start" : "end" };
      const left: Bar = { x: outer.x1, y: outer.y1, w: T, h: H, axis: "y", pivot: rtl ? "start" : "end" };
      const order = rtl ? [top, left, bottom, right] : [top, right, bottom, left];
      order.forEach((bar, nth) => {
        const [a, b] = BARS[nth]!;
        const start = heroStart + a * k;
        const len = (b - a) * k;
        const draw = (t: number) => Math.max(0.001, animated ? EASES.out(prog(t, start, len)) : 1);
        const states = decorStates(start);
        // The pivot sits on the edge the bar grows from.
        const px = bar.axis === "x" ? (bar.pivot === "start" ? bar.x : bar.x + bar.w) : bar.x + bar.w / 2;
        const py = bar.axis === "y" ? (bar.pivot === "start" ? bar.y : bar.y + bar.h) : bar.y + bar.h / 2;
        const scale = animated ? sampleFrames(draw, [start, to, start + len], 0.01, { range: [start, to], simplify: true }) : ([[start, 1]] as Frames);
        const scaleTrack: Track = bar.axis === "x" ? { sx: scale } : { sy: scale };
        const rect = (suffix: string, z: number, inset: { x: number; y: number }, fill: string, extra: Partial<ShapePiece>, o: Frames): ShapePiece => {
          const w = (bar.w - 2 * inset.x) * u;
          const h = (bar.h - 2 * inset.y) * u;
          const path: PathCmd[] = [["M", 0, 0], ["L", w, 0], ["L", w, h], ["L", 0, h], ["Z"]];
          return {
            id: `${heroId}bar${nth}${suffix}`, kind: "shape", element: element("frame"), z, fromMs: start, toMs: to, path,
            origin: { dx: (px - bar.x - inset.x) * u, dy: (py - bar.y - inset.y) * u }, fill: { colour: fill },
            track: { x: [[start, X(px)]], y: [[start, Y(py)]], ...scaleTrack, ...(o.length > 1 || o[0]![1] !== 1 ? { o } : {}) }, ...extra,
          };
        };
        const glowPiece = rect("glow", 1, { x: -FRAME_GLOW_PAD, y: -FRAME_GLOW_PAD }, tube, {}, decorO(states, 0.9, 0));
        pieces.push({ ...glowPiece, track: { ...glowPiece.track, blur: [[start, FRAME_GLOW_BLUR * u]] } });
        pieces.push(rect("tube", 3, { x: 0, y: 0 }, tube, {}, decorO(states, 1, DARK_DECOR_O)));
        const corePiece = rect("core", 4, bar.axis === "x" ? { x: 0, y: CORE_INSET } : { x: CORE_INSET, y: 0 }, hot, {}, decorO(states, 1, DARK_DECOR_O));
        if (animated && flashReads) {
          const flash = sampleFrames(pulse, [start, to, ...pulseEdges], 0.02, { range: [start, to], simplify: true });
          const colour = tidy(flash.map(([t, p]): [number, string] => [t, mixColour(hot, core, Math.min(1, Math.max(0, p)))]), (a, b) => a === b);
          if (colour.length > 1) corePiece.track = { ...corePiece.track, colour };
        }
        pieces.push(corePiece);
      });
    }
    // The arrow: its tip three quarters along the key word (a quarter for right to left), under the frame or the letters.
    const laneL = (bounds.x1 - cx) / u + 4;
    const laneR = (bounds.x2 - cx) / u - 4;
    const laneB = (bounds.y2 - top) / u - 4;
    const reach = ARROW_OUTLINE * UNIT;
    const bodyW = ARROW_COLS * UNIT;
    const w = heroBox.x2 - heroBox.x1;
    const tipRaw = rtl ? heroBox.x2 - w * ARROW_TIP : heroBox.x1 + w * ARROW_TIP;
    const tipX = rtl ? Math.min(laneR - reach, Math.max(laneL + bodyW + reach, tipRaw)) : Math.max(laneL + reach, Math.min(laneR - bodyW - reach, tipRaw));
    const tipY = (framed ? outer.y2 : ink.y2) + ARROW_CLEAR + reach;
    const arrowBottom = tipY + ARROW.length * UNIT + reach + ARROW_PRESS;
    const glideX = rtl ? -Math.min(ARROW_GLIDE_X, Math.max(0, tipX - bodyW - reach - laneL)) : Math.min(ARROW_GLIDE_X, Math.max(0, laneR - (tipX + bodyW + reach)));
    const glideY = arrowBelowLast ? Math.min(ARROW_GLIDE_Y, Math.max(0, laneB - arrowBottom)) : 0;
    const a0 = animated ? heroStart + ARROW_AT * k : heroStart;
    const glide = (t: number) => (animated ? EASES.outExpo(prog(t, a0, ARROW_GLIDE * k)) : 1);
    const press = (t: number) =>
      animated ? kf(t, [[clickAt - 70 * k, 0], [clickAt, ARROW_PRESS, "out"], [clickAt + 60 * k, ARROW_PRESS], [clickAt + 180 * k, 0, "out"]]) : 0;
    const arrowEdges = [a0, to, a0 + ARROW_GLIDE * k, clickAt - 70 * k, clickAt, clickAt + 60 * k, clickAt + 180 * k];
    const arrowX = sampleFrames((t) => X(tipX + (1 - glide(t)) * glideX), arrowEdges, 0.3, { range: [a0, to], simplify: true });
    const arrowY = sampleFrames((t) => Y(tipY + (1 - glide(t)) * glideY + press(t)), arrowEdges, 0.3, { range: [a0, to], simplify: true });
    // It catches with two dim frames, as the sample's first two 33 ms steps.
    const appearFrames = animated ? exportFrameTimes(a0, to, fps).slice(0, 3) : [];
    const appearEnd = appearFrames.length === 3 ? (appearFrames[1]! + appearFrames[2]!) / 2 : a0;
    const states = decorStates(a0);
    const appear = (t: number) => (t < appearEnd ? 0.55 : 1);
    const path: PathCmd[] = [
      ...ARROW_OUTLINE_POINTS.map(([x, y], i): PathCmd => [i === 0 ? "M" : "L", side * x * UNIT * u, y * UNIT * u]),
      ["Z"],
    ];
    const arrowPiece = (suffix: string, z: number, extra: Partial<ShapePiece>, o: Frames, blur?: number): ShapePiece => ({
      id: `${heroId}arrow${suffix}`, kind: "shape", element: element("arrow"), z, fromMs: a0, toMs: to, path,
      track: { x: arrowX, y: arrowY, ...(o.length > 1 || o[0]![1] !== 1 ? { o } : {}), ...(blur ? { blur: [[a0, blur * u]] } : {}) }, ...extra,
    });
    const withAppear = (lit: number, dark: number) => stepped(states, (segment, t) => (segment.lit ? lit : dark) * appear(t), [...states.map((segment) => segment.a), appearEnd], 0.01);
    pieces.push(arrowPiece("glow", 7, { fill: { colour: tube }, stroke: { widthPx: ARROW_GLOW_STROKE * UNIT * u, colour: tube } }, withAppear(0.95, 0), ARROW_GLOW_BLUR));
    pieces.push(arrowPiece("glass", 8, { fill: { colour: GLASS }, stroke: { widthPx: reach * u, colour: GLASS } }, withAppear(1, DARK_DECOR_O)));
    pieces.push(arrowPiece("", 9, { fill: { colour: core } }, withAppear(1, DARK_DECOR_O)));
  }
  return pieces;
});
