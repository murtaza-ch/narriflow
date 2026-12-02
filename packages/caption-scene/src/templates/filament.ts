import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionLowerCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import type { Frames } from "../ease";
import { exportFrameAtOrAfter, paintedFrameCount } from "../frame-grid";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, sceneCase, sceneElements } from "../look";
import { type Piece, SCENE_PIECE_BUDGET, type TextPiece, type Track } from "../scene";
import { galleryScene } from "./gallery-layout";

/**
 * Filament (`samples/templates/m106-filament.js`, after Motion Array "Voxel Typography"): vector-display depth. Broad rounded
 * lowercase (Audiowide) with an ivory face and an ink edge, standing on a short stack of fine contour copies (cyan, then a
 * violet end contour) that fall away diagonally to the lower left over a black under-rim with a soft shadow. Every spoken
 * word appears whole and its two contours close in toward the face. The key word is the signature: its four contours fan out
 * from four rest layers into a long, evenly spaced extrusion while the face lifts a little up and right, then compress back
 * into four orderly layers (three cyan, a violet end). Everything is the word itself drawn at fixed offsets; nothing moves once
 * a word has landed. Cues hard-cut, as in the sample.
 *
 * Changes from the sample, and why:
 * - **A contour is two pieces.** The sample's contour is an ink-filled copy with a centred cyan stroke. Here it is a copy filled
 *   and stroked in the contour colour (the line), under an ink copy at the same offset (the dark gap). Both are shifted half a
 *   line back along the depth, so the visible line and gap fall exactly where the centred stroke drew them. This keeps the
 *   lines under a Scene Look outline, which strips a stroke of another colour than the fill. The four key-word contours of the
 *   approved sample (cut from twelve, then six, so dark gaps stay visible at 230 px wide) are kept: four lines, four gaps.
 * - **Rows from the words.** A cue with no key word sets its words at 118 px in balanced centred rows within 840 px, stepping
 *   down to 0.86 and 0.74 of it only when that saves rows past three. A key word is as large as fits up to 184 px. Words around
 *   one key word sit on its row at 0.62 of its size (92 px at least) when that row fits, as in the sample's four options
 *   (all on one row; the words before above; the words after below; both); otherwise they are wrapped into balanced rows at
 *   92 px above and below it. More than one key word: each takes its own row. Rows keep the sample's line pitch (line height 1,
 *   0.2 em between rows, 0.3 em below a key word row) unless the depth at its deepest pose needs more; words keep the sample's
 *   0.3 em gap (0.45 em on a key word row) unless the depth falling left needs more.
 * - **Long words and other scripts.** Text is lower-cased for the cue's language (`sceneCase`), composed (NFC). A word too wide
 *   shrinks to a floor (64 / 52 / 96 px); below it a Latin, Greek, Cyrillic or CJK word breaks at grapheme clusters into the
 *   fewest even parts, one row each (at most 8); a joined script never breaks, it shrinks. Rows take the measured ink
 *   (Devanagari matras, Nastaliq). Right to left, rows run right to left; the depth still falls to the lower left, since it is
 *   the camera's angle, not the reading direction.
 * - **Timing on the export grid.** A word paints from up to 50 ms before its onset (the sample's one-frame lead, at least one
 *   frame at 24 fps), never before the previous word's onset or its cue's window, and its face is whole and still from that
 *   first frame (the key word's lift is 0.025 em at most). Contour moves start on the word's first painted frame. A move that
 *   would show on fewer than two painted frames is drawn at rest, and a word that paints once keeps its rim and contours as still
 *   parts of the word.
 * - **Budget.** A cue that would pass the piece budget with every look on draws its key words with two contours, then drops the
 *   rim's shadow, then the contours, keeping the rim.
 * - **Colours as received.** The face takes the primary, the contour lines the highlight and the end contour the accent, each
 *   kept at 3:1 on the fixed ink edge, else the style's own. The ink and the shadow are the sample's constants.
 */

export const FILAMENT_DEMO: DemoScript = {
  lines: [
    "stop:b playing:b it:m safe:b",
    "every:b run:b gets:m CLEANER:h@560",
    "LOCK:h@520 in:b",
    "the:m grind:b is:m the:m GAME:h@560",
    "one:b more:b round:b",
  ],
  options: { rate: 215, gap: 40, cueGap: 240, tail: 700, lead: 300 },
};

const FACE = "Audiowide" as const;

/** The sample's fixed colours: the face edge, contour fill and under-rim, and the rim's soft shadow (rgba(4,5,10,0.55)). */
const INK = "#10121B";
const SHADOW = "#04050A";
const SHADOW_ALPHA = 0.55;

/** Sizes, sample px: words of a cue with no key word, rows around a key word, the key word, and the key word's row-mates. */
const SOLO = 118;
const SOLO_FLOOR = 64;
const SUPPORT = 92;
const SUPPORT_FLOOR = 52;
const HERO_MAX = 184;
const HERO_FLOOR = 96;
const INLINE = 0.62;
const SCALES = [1, 0.86, 0.74] as const;
/** Widest row (key word cues leave room for the deeper fan), sample px. */
const MAXW = 780;
const SOLO_MAXW = 840;
/** Word gaps (em of the row's support size) and the gap below a row (em of its size), as the sample's flex rows. */
const WORD_GAP = 0.3;
const HERO_WORD_GAP = 0.45;
const ROW_GAP = 0.2;
const HERO_ROW_GAP = 0.3;
/** Audiowide's baseline in a line-height-1 box: (1 + ascent - descent) / 2 of the size (2027 and 584 of 2048 units). */
const BASELINE = (1 + 2027 / 2048 - 584 / 2048) / 2;
/** Least gap between a row's deepest pose and the next row, and between neighbours' boxes, sample px. */
const CLEAR = 3;
const SIDE_CLEAR = 2;

/** The face's ink edge outside the glyph (the sample's 0.075 em centred stroke), the rim's reach and shadow, em. */
const EDGE = 0.0375;
const RIM = 0.06;
const SHADOW_DY = 0.03;
const SHADOW_BLUR = 0.06;
/** The depth falls down and to the left. */
const DX = -Math.SQRT1_2;
const DY = Math.SQRT1_2;
/** Contour line widths, sample px (ordinary, key word; the end contour is 0.8 px wider). */
const LINE = 3.2;
const HERO_LINE = 3.6;
const END_LINE = 0.8;

/** Ordinary words: contours at one and two steps start 1.8 times deeper and close in. */
const STEP = 0.068;
const OPEN = 1.8;
const CLOSE_MS = 200;
/** The key word: four contours open from rest layers 1-4 to an even fan, hold, then compress back; the face lifts while open. */
const HERO_COPIES = 4;
const LAYER = 0.05;
const PEAK = 0.29;
const FAN_MS = 120;
const SETTLE_AT = 133;
const SETTLE_MS = 250;
const LIFT = 0.035;
const LEAD = 50;

const MAX_PARTS = 8;
const MAX_ITEMS = 16;

const ELEMENTS = sceneElements([{ id: "depth", label: "Contour depth" }]);
const { element } = ELEMENTS;

export const FILAMENT_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words", highlight: "Contour lines", accent: "End contour" },
  // The fine contour lines are the design and the face already carries its ink edge: a wide user outline paints over the nearest
  // contours and merges the lines at phone size.
  locks: ["outline"],
};

const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{S}\p{M}ー]+$/u;

type Kind = "solo" | "support" | "hero";

interface Item {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly kind: Kind;
  /** Size, sample px; advance and ink relative to the baseline at that size. */
  readonly size: number;
  readonly adv: number;
  readonly inkTop: number;
  readonly inkBottom: number;
}

/** Depth levels: how many contours a word draws, whether it keeps the rim, its shadow. */
interface Depth {
  readonly heroCopies: number;
  readonly contours: boolean;
  readonly shadow: boolean;
}
const DEPTHS: readonly Depth[] = [
  { heroCopies: HERO_COPIES, contours: true, shadow: true },
  { heroCopies: 2, contours: true, shadow: true },
  { heroCopies: 2, contours: true, shadow: false },
  { heroCopies: 0, contours: false, shadow: false },
];

/** Where the deepest contour of an item goes at its largest pose, em. */
const deepest = (kind: Kind) => (kind === "hero" ? PEAK : 2 * STEP * OPEN);
const lineOf = (kind: Kind, end: boolean) => (kind === "hero" ? HERO_LINE : LINE) + (end ? END_LINE : 0);

/** How far an item's drawing reaches past its advance and ink at its largest pose, sample px (with no depth: its ink edge). */
function reach(it: Item, flat = false): { left: number; right: number; up: number; down: number } {
  const size = it.size;
  if (flat) return { left: EDGE * size, right: EDGE * size, up: EDGE * size, down: EDGE * size };
  const depth = deepest(it.kind) * size;
  const line = lineOf(it.kind, true);
  const fall = Math.max(depth * Math.SQRT1_2 + RIM * size, (depth - line / 2) * Math.SQRT1_2 + line);
  const lift = it.kind === "hero" ? LIFT * size * Math.SQRT1_2 : 0;
  return { left: Math.max(EDGE * size, fall), right: EDGE * size + lift, up: EDGE * size + lift, down: fall + SHADOW_DY * size };
}

export const filamentProgram = galleryScene("filament", 1290, (ctx) => {
  const { cue, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const c = input.colours;
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";

  // Colours as received, each at 3:1 on the fixed ink, else the style's own.
  const own = captionSceneMeta("filament").colours;
  const pick = (colour: string, fallback: string) => (captionColourContrast(colour, INK) >= CAPTION_SCENE_BRAND_MIN_CONTRAST ? colour : fallback);
  const faceInk = pick(c.primary, own.primary);
  const lineInk = pick(c.highlight, own.highlight);
  const endInk = pick(c.accent, own.accent);
  const depthHidden = ELEMENTS.hidden(input, "depth");
  // With the depth hidden the words are laid out as plain faces: no room kept for contours, no lift.
  const reachOf = (it: Item) => reach(it, depthHidden);

  // Measurements per 100 sample px.
  const memo = new Map<string, { advance: number; inkTop: number; inkBottom: number }>();
  const metric = (text: string) => {
    let hit = memo.get(text);
    if (!hit) {
      const m = input.measure(text, FACE, 100 * u, 0);
      hit = { advance: m.advance / u, inkTop: m.inkTop / u, inkBottom: m.inkBottom / u };
      memo.set(text, hit);
    }
    return hit;
  };
  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionLowerCase(text, cue.language)).normalize("NFC"));
  const laneWidth = (bounds.x2 - bounds.x1) / u;
  const heroes = words.flatMap((word, w) => (word.role === "hero" ? [w] : []));
  /** Row widths count advances and gaps, as the sample's flex rows; the depth hanging left and the edge stay inside the lane. */
  const advPer = (text: string) => metric(text).advance / 100;
  const roomFor = (width: number, kind: Kind, size: number) => {
    const edges = reachOf({ word: 0, part: 0, parts: 1, text: "", kind, size, adv: 0, inkTop: 0, inkBottom: 0 });
    return Math.max(160, Math.min(width, laneWidth - 2 * Math.max(edges.left, edges.right) - 20));
  };

  const chunks = (text: string, size: number, room: number, limit: number): string[] => {
    const clusters = captionTextClusters(text);
    const split = (max: number) => {
      const out: string[] = [];
      let row = "";
      for (const g of clusters) {
        if (row && metric(row + g).advance > max) {
          out.push(row);
          row = "";
        }
        row += g;
      }
      if (row) out.push(row);
      return out;
    };
    const max0 = (room / size) * 100;
    const count = Math.min(limit, split(max0).length);
    let lo = 0;
    let hi = Math.max(max0, metric(text).advance + 1);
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
  /** A word at `base` inside `room`: shrunk to its floor, then broken at clusters (a joined script only shrinks). */
  const itemsOf = (w: number, kind: Kind, base: number, floor: number, room: number, limit: number): Item[] => {
    const text = texts[w]!;
    const largest = (pieces: readonly string[], top: number) => Math.min(top, room / Math.max(...pieces.map(advPer)));
    if (advPer(text) * base <= room) return [make(w, 0, 1, text, kind, base)];
    const shrunk = largest([text], base);
    if (shrunk >= floor || !BREAKABLE.test(text) || captionTextClusters(text).length < 2) return [make(w, 0, 1, text, kind, shrunk)];
    const pieces = chunks(text, floor, room, limit);
    const size = largest(pieces, Math.min(base, floor));
    return pieces.map((piece, part) => make(w, part, pieces.length, piece, kind, size));
  };

  // ---- Sizes and rows. ----
  /** The gap between two neighbours in a row: the sample's, or what keeps the depth falling left off the word before. */
  const gapBetween = (a: Item, b: Item, base: number) => Math.max(base, reachOf(a).right + reachOf(b).left + SIDE_CLEAR);
  const rowWidth = (row: readonly Item[], base: number) => row.reduce((sum, it, i) => sum + it.adv + (i ? gapBetween(row[i - 1]!, it, base) : 0), 0);
  /** Balanced rows of single items at one size within `room` (a broken word takes rows of its own). */
  const wrap = (run: readonly Item[], room: number): Item[][] => {
    if (!run.length) return [];
    const size = run[0]!.size;
    const gap = Math.max(WORD_GAP * size, reachOf(run[0]!).right + reachOf(run[0]!).left + SIDE_CLEAR);
    return balancedRows(run.map((it) => it.adv), gap, room).map((row) => row.map((at) => run[at]!));
  };
  interface Plan {
    readonly items: Item[];
    readonly rows: Item[][];
    /** The base word gap per row (em of its support size), px. */
    readonly gaps: number[];
  }
  const planAt = (scale: number, limit: number): Plan => {
    const items: Item[] = [];
    const rows: Item[][] = [];
    const gaps: number[] = [];
    const push = (row: Item[], gap: number) => {
      rows.push(row);
      gaps.push(gap);
    };
    if (!heroes.length) {
      const size = SOLO * scale;
      const room = roomFor(SOLO_MAXW, "solo", size);
      let run: Item[] = [];
      const flush = () => {
        for (const row of wrap(run, room)) push(row, WORD_GAP * size);
        run = [];
      };
      words.forEach((_, w) => {
        const own = itemsOf(w, "solo", size, Math.min(size, SOLO_FLOOR), room, limit);
        items.push(...own);
        if (own.length > 1) {
          flush();
          for (const it of own) push([it], 0);
        } else run.push(own[0]!);
      });
      flush();
      return { items, rows, gaps };
    }
    const room = roomFor(MAXW, "hero", HERO_MAX);
    // Key words: one size that fits each on its own, between the floor and 184 px.
    const heroFs = Math.max(HERO_FLOOR, Math.min(HERO_MAX, Math.floor(Math.min(...heroes.map((w) => room / advPer(texts[w]!))))));
    const inlineFs = Math.max(SUPPORT, Math.round(heroFs * INLINE));
    const supportItems = (w: number, size: number) => itemsOf(w, "support", size, Math.min(size, SUPPORT_FLOOR), room, limit);
    const heroItems = (w: number) => itemsOf(w, "hero", heroFs, HERO_FLOOR, room, limit);
    /** Words in a stretch of support rows, broken words on rows of their own. */
    const stack = (span: readonly number[]) => {
      let run: Item[] = [];
      const flush = () => {
        for (const row of wrap(run, room)) push(row, WORD_GAP * SUPPORT);
        run = [];
      };
      for (const w of span) {
        const own = supportItems(w, SUPPORT);
        items.push(...own);
        if (own.length > 1) {
          flush();
          for (const it of own) push([it], 0);
        } else run.push(own[0]!);
      }
      flush();
    };
    const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, k) => a + k);
    if (heroes.length === 1) {
      // The sample's options in order: everything on the key word's row, the words before above, the words after below, both.
      const h = heroes[0]!;
      const hero = heroItems(h);
      const before = range(0, h);
      const after = range(h + 1, words.length);
      const inline = (span: readonly number[]) => span.map((w) => supportItems(w, inlineFs));
      for (const [left, right] of [[before, after], [[], after], [before, []], [[], []]] as const) {
        if (hero.length > 1 && (left.length || right.length)) continue;
        const l = inline(left);
        const r = inline(right);
        if ([...l, ...r].some((parts) => parts.length > 1)) continue;
        const row = [...l.flat(), ...hero, ...r.flat()];
        const gap = HERO_WORD_GAP * inlineFs;
        if (row.length > 1 && rowWidth(row, gap) > room) continue;
        stack(left === before ? [] : before);
        if (hero.length > 1) {
          items.push(...hero);
          for (const it of hero) push([it], 0);
        } else {
          items.push(...row);
          push(row, row.length > 1 ? gap : 0);
        }
        stack(right === after ? [] : after);
        return { items, rows, gaps };
      }
    }
    let start = 0;
    for (const h of heroes) {
      stack(range(start, h));
      const own = heroItems(h);
      items.push(...own);
      for (const it of own) push([it], 0);
      start = h + 1;
    }
    stack(range(start, words.length));
    return { items, rows, gaps };
  };
  let limit = MAX_PARTS;
  const planned = (scale: number) => {
    let plan = planAt(scale, limit);
    while (limit > 1 && plan.items.length > MAX_ITEMS) plan = planAt(scale, --limit);
    return plan;
  };
  let plan = planned(SCALES[0]);
  if (!heroes.length) {
    for (const scale of SCALES) {
      plan = planned(scale);
      if (plan.rows.length <= 3) break;
    }
  }
  const { items, rows, gaps } = plan;
  // The budget with every look on (a word's outline copy and shade): past it, key words keep two contours, then the rim loses
  // its shadow, then the contours go.
  const costOf = (it: Item, depth: Depth) => {
    if (depthHidden) return 3;
    const copies = it.kind === "hero" ? depth.heroCopies : 2;
    return 3 + 1 + (depth.shadow ? 1 : 0) + (depth.contours ? 2 * copies : 0);
  };
  const depth = DEPTHS.find((level) => items.reduce((sum, it) => sum + costOf(it, level), 0) <= SCENE_PIECE_BUDGET) ?? DEPTHS.at(-1)!;

  // ---- Placement, sample px relative to the first row's baseline: x across from the centre. ----
  const sizeOf = (row: readonly Item[]) => Math.max(...row.map((it) => it.size));
  const heroRow = (row: readonly Item[]) => row.some((it) => it.kind === "hero");
  const above = (row: readonly Item[]) => Math.max(...row.map((it) => Math.max(0, -it.inkTop) + reachOf(it).up));
  const below = (row: readonly Item[]) => Math.max(...row.map((it) => Math.max(0, it.inkBottom) + reachOf(it).down));
  const pos = new Map<Item, { x: number; y: number }>();
  let y = 0;
  rows.forEach((row, r) => {
    const previous = rows[r - 1];
    if (previous) {
      const size = sizeOf(previous);
      const pitch = size * (1 - BASELINE) + size * (heroRow(previous) ? HERO_ROW_GAP : ROW_GAP) + sizeOf(row) * BASELINE;
      y += Math.max(pitch, below(previous) + CLEAR + above(row));
    }
    const order = rowVisualOrder(row.map((it) => it.text), rtl ? "rtl" : "ltr");
    const visual = order.map((i) => row[i]!);
    const width = rowWidth(visual, gaps[r]!);
    let x = -width / 2;
    visual.forEach((it, i) => {
      if (i) x += gapBetween(visual[i - 1]!, it, gaps[r]!);
      pos.set(it, { x: x + it.adv / 2, y });
      x += it.adv;
    });
  });
  // The block's line boxes centre on the anchor line, as the sample's rows do.
  const top = -sizeOf(rows[0]!) * BASELINE;
  const bottom = y + sizeOf(rows.at(-1)!) * (1 - BASELINE);
  const ox = space.x(540);
  const oy = space.y(1290) - ((top + bottom) / 2) * u;

  // ---- Pieces. ----
  const pieces: Piece[] = [];
  const frame = (t: number) => exportFrameAtOrAfter(t, fps);
  for (const it of items) {
    const word = words[it.word]!;
    const at = pos.get(it)!;
    const x0 = ox + at.x * u;
    const y0 = oy + at.y * u;
    const hero = it.kind === "hero";
    const size = it.size * u;
    // A word paints from up to 50 ms before its onset, never before the previous word's onset or the window.
    const from = Math.max(ctx.window.from, word.startMs - LEAD, it.word > 0 ? words[it.word - 1]!.startMs : -Infinity);
    const oneFrame = paintedFrameCount(from, to, fps) < 2;
    const t0 = frame(from);
    const id = it.parts > 1 ? `${ctx.id}:w${it.word}l${it.part}` : `${ctx.id}:w${it.word}`;
    const base = { kind: "text" as const, fromMs: from, toMs: to, text: it.text, face: FACE, sizePx: size, letterSpacingEm: 0, anchor: "baseline-center" as const, language: cue.language };

    // Offsets along the depth over time, one track per contour (k = 1 nearest); `open` is how far the fan is open (0..1).
    const copies = hero ? depth.heroCopies : 2;
    const fanned = hero && !depthHidden && copies > 0 && !oneFrame && paintedFrameCount(from, Math.min(t0 + FAN_MS, to), fps) >= 2;
    const closing = !hero && !oneFrame && paintedFrameCount(from, Math.min(t0 + CLOSE_MS, to), fps) >= 2;
    /** A contour's depth keyframes (px) for contour k of n. */
    const depthFrames = (k: number): Frames => {
      if (hero) {
        const level = k === copies ? HERO_COPIES : Math.ceil((k * (HERO_COPIES - 1)) / Math.max(1, copies - 1));
        const rest = level * LAYER * size;
        if (!fanned) return [[from, rest]];
        const fan = (k / copies) * PEAK * size;
        return [[t0, rest], [t0 + FAN_MS, fan, "out"], [t0 + SETTLE_AT, fan], [t0 + SETTLE_AT + SETTLE_MS, rest, "out"]];
      }
      const rest = k * STEP * size;
      return closing ? [[t0, rest * OPEN], [t0 + CLOSE_MS, rest, "outExpo"]] : [[from, rest]];
    };
    const along = (frames: Frames, back = 0): Track => ({
      x: frames.map(([t, d, ease]) => (ease ? [t, x0 + (d - back) * DX, ease] : [t, x0 + (d - back) * DX])) as Frames,
      y: frames.map(([t, d, ease]) => (ease ? [t, y0 + (d - back) * DY, ease] : [t, y0 + (d - back) * DY])) as Frames,
    });

    // The face: ivory with its ink edge; the key word lifts up and right while its fan is open.
    const lift = LIFT * size * Math.SQRT1_2;
    const faceTrack: Track = fanned
      ? {
          x: [[t0, x0], [t0 + FAN_MS, x0 + lift, "out"], [t0 + SETTLE_AT, x0 + lift], [t0 + SETTLE_AT + SETTLE_MS, x0, "out"]],
          y: [[t0, y0], [t0 + FAN_MS, y0 - lift, "out"], [t0 + SETTLE_AT, y0 - lift], [t0 + SETTLE_AT + SETTLE_MS, y0, "out"]],
        }
      : { x: [[from, x0]], y: [[from, y0]] };
    pieces.push({ ...base, id, z: 20, fill: faceInk, stroke: { widthPx: EDGE * size, colour: INK }, track: faceTrack } satisfies TextPiece);
    if (depthHidden) continue;

    // The depth, deepest first: the under-rim with its shadow at the end contour, then each contour's line under its ink gap.
    // A word that paints once keeps them still, as parts of the word.
    const role = { copy: true as const, element: element("depth") };
    const partId = (slot: number, suffix: string) => (oneFrame ? `${ctx.id}:w${it.word}l${100 + 10 * slot + it.part}` : `${id}${suffix}`);
    const ends = depth.contours ? copies : 0;
    const rimFrames = ends ? depthFrames(ends) : [[from, (hero ? HERO_COPIES * LAYER : 2 * STEP) * size] as const];
    const shadows = depth.shadow ? [{ dx: 0, dy: SHADOW_DY * size, blur: SHADOW_BLUR * size, colour: SHADOW, alpha: SHADOW_ALPHA }] : undefined;
    pieces.push({ ...base, ...role, id: partId(0, "r"), z: 1, fill: INK, stroke: { widthPx: RIM * size, colour: INK }, ...(shadows ? { shadows } : {}), track: along(rimFrames as Frames) } satisfies TextPiece);
    for (let k = ends; k >= 1; k--) {
      const end = k === ends;
      const line = lineOf(it.kind, end) * u;
      const colour = end ? endInk : lineInk;
      const frames = depthFrames(k);
      const z = 2 + 2 * (HERO_COPIES - k);
      pieces.push(
        { ...base, ...role, id: partId(k, `c${k}`), z, fill: colour, stroke: { widthPx: line, colour }, track: along(frames, line / 2) } satisfies TextPiece,
        { ...base, ...role, id: partId(4 + k, `g${k}`), z: z + 1, fill: INK, track: along(frames, line / 2) } satisfies TextPiece,
      );
    }
  }
  return pieces;
}, undefined, LEAD);
