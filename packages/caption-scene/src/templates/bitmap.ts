import { sceneCueLook } from "../input";
import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount, SCENE_DEFAULT_FPS } from "../frame-grid";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, type SceneExtraColour, sceneCase, sceneColour, sceneElements } from "../look";
import type { Frames, PathCmd, Piece, ShapePiece, TextPiece } from "../scene";
import { JERSEY15_PIXELS, JERSEY15_PIXELS_PER_EM } from "./bitmap-glyphs";
import { galleryScene } from "./gallery-layout";

/**
 * Bitmap (`samples/templates/m96-bitmap.js`, after Motion Array "Pixelated Titles" and "Retro Pixel Titles"): crisp white pixel
 * caps (Jersey 15) set straight on the footage with no label or box, each with a hard dark offset shadow, stacked in a zigzag
 * (rows alternately flush to the reading start and to the other side; a one-row cue is centred). Every word resolves out of
 * blocky pixel noise in its lead: a few big blocks over its letters split into smaller and smaller ones that converge on the
 * letters, then the real type takes over on its spoken frame. The key word is larger, on its own row, with a dark rim; it
 * resolves the same way, then picks up a short stepped 3D pixel depth in two muted pinks, and a small cream pixel icon (heart,
 * arrow, star, by cue) pops beside it in three hard steps. Cues hard-cut, as in the sample.
 *
 * Changes from the sample, and why:
 * - **Blocks from the font's own pixels.** The sample measured each word's coverage on a canvas. Jersey 15 is a true pixel
 *   font (every contour on a 50-unit grid, 27 pixels per em), so the port carries its Latin glyphs as bitmaps
 *   (`bitmap-glyphs.ts`, generated from the vendored font) and builds the block drawings from them with the sample's rules
 *   (coverage thresholds, keep and noise odds, horizontal runs, a dark copy 4 px down and right). The block sizes are 8, 4 and
 *   2 font pixels (31, 15 and 8 px at the body size, the sample's 32, 16 and 8), so they scale with the type. A word with a
 *   letter the table lacks (a joined script, CJK, a rare symbol) has no pixels to converge on (noise over its ink box filled
 *   solid at the fine sizes, a white slab on the real Urdu clip), so it appears settled instead. The face is locked in the Scene
 *   Look for the same reason: another face would resolve from Jersey's pixels into a silhouette that does not match.
 * - **The resolve on painted frames.** The sample's 35 ms drawings were under a frame at 24-30 fps. Here the word's lead (100 ms
 *   at most, never before the previous word's onset or the cue's window) is counted in export frames and every drawing holds
 *   two of them: three drawings over six frames (60 fps), two over three to five (30 fps; over three, the coarse one held a frame
 *   longer under the fine one), one over two (24 and 25 fps, or 30 fps by frame phase), none under two frames (the word then
 *   appears settled). A lone drawing is the 4-pixel one: the 2-pixel drawing is almost the letters, so alone it showed no
 *   resolve at 24 and 25 fps. The real type takes over on the spoken
 *   frame, never later. A cue's first word right after another cue opens on the finest drawing (the letters' own pixels), as
 *   the sample's last round did, so no frame between cues shows only coarse fragments.
 * - **Rows from the words.** Body words wrap into balanced rows by measured width in the sample's column (x 104 to 972, narrowed
 *   for a narrower lane); each key word has a row of its own, in reading order, and every key word gets the depth and an icon.
 *   Rows space by measured ink, so tall scripts push rows apart. The zigzag starts at the reading start: right to left, the top
 *   row is flush right, and the arrow icon mirrors and sits left of its word.
 * - **Long words and other scripts.** Text is composed (NFC) and capitalised for the cue's language. A word wider than the column
 *   shrinks to a floor (64 px, the key word 112 px); below it a Latin, Greek, Cyrillic or CJK word breaks at grapheme clusters
 *   into the fewest even parts, one row each (at most 8 per word, 20 per cue). A joined script never breaks; it shrinks.
 * - **The key word's edge.** The dark rim (an under-copy with a wider outline and a hard shadow) is a `shade` piece (the Scene
 *   Look's shadow replaces it). A key word that paints on a single frame takes the body words' own hard shadow instead (its rim
 *   would be dropped as a one-frame decoration and leave bare white type on the footage).
 * - **Depth and icon on painted frames, with room.** The pink copies arrive on the first frames 50 and 90 ms after the onset,
 *   earlier when the cue would show them for under 167 ms. The icon's three steps (0.55, 1.3, 1) hold at least two painted
 *   frames and 50 ms each from 140 ms after the onset; with under six frames left it appears whole, and a cue that would show it
 *   for under 167 ms (200 ms in a joined script) drops it. The gap to the icon grows (26 to 35 px) so the 1.3 step clears
 *   the key word's depth and shadow.
 * - **Piece budget.** A cue keeps every text cluster and stays within 150 layers under its worst Scene Look (outline without a
 *   user shadow): it drops the coarse resolve drawings first, then the depth repeated on a broken key word's earlier parts, then
 *   the icons, then all depth. Words shrunk under their floor (pathological tokens) appear without a resolve.
 *
 * Colours: primary on every face and drawing; highlight and accent are the near and far pink depth; the dark shadow and rim and
 * the cream icon are extra colours. Faces keep 3:1 on the dark shadow, each depth pink 3:1 on it and 1.5:1 apart from the
 * face, the icon 3:1 on its shadow; hidden depth is not checked. A picked colour that reads is kept: a depth pink that fails
 * takes its own style pink, then the other pink (picked, then the style's), then the style's white (a one-tone or white depth
 * beside a mid-tone face such as orange); the icon takes the style's cream, then the face colour. Only when the face cannot
 * read on the edge, or no depth candidate fits a custom edge, do the face, the edge and every slot restart from the style's.
 */

export const BITMAP_DEMO: DemoScript = {
  lines: [
    "stop:b waiting:b for:m permission:h@560",
    "nobody:b is:m watching:b",
    "start:h@500",
    "messy:b beats:b perfect:b and:m never:b",
    "first:b drafts:b can:m be:m bad:h@520",
  ],
  options: { rate: 190, gap: 25, cueGap: 340, tail: 130, lead: 220 },
};

const FACE = "Jersey 15" as const;
const ANCHOR = 1290;

/** Type sizes and floors, sample px. */
const BODY = 104;
const HERO = 190;
const BODY_FLOOR = 64;
const HERO_FLOOR = 112;
/** The column, sample px: left and right edges (the right leaves room for shadows and depth). */
const X0 = 104;
const X1 = 972;
const ROW_GAP = 22;
/** Extra room under a key word's row for its depth and shadow, and beside it before the column edge. */
const HERO_ROOM = 18;
const WORD_GAP = 0.34;
/** Jersey 15's line box, em (21 and 6 of its 27 pixels). */
const ASC = 21 / 27;
const DESC = 6 / 27;
/** The sample's stem-fattening stroke (0.036 em wide, half outside the contour), em. */
const FATTEN = 0.018;
/** Offsets, sample px: the faces' hard shadow, the drawings' dark copy, the key word's rim, the depth copies. */
const SHADOW = 5;
const BLOCK_SHADOW = 4;
const RIM = 5;
const DEPTH = [6, 12] as const;
const DEPTH_AT = [50, 90] as const;
/** The icon: 7 cells of 11 px (never over 0.6 em of its key word), 26 px away; it pops at +140 ms in steps of 50 ms. */
const ICON = 77;
const ICON_GAP = 26;
const ICON_AT = 140;
const ICON_STEP = 50;
const ICON_SCALES = [0.55, 1.3, 1] as const;
/** A decoration shorter than this reads as a flash at phone size (simple scripts, joined scripts). */
const MIN_SHOW = 167;
const MIN_SHOW_JOINED = 200;
const LEAD = 100;

/** The sample's four drawings, by block size in font pixels. */
const STAGES = {
  8: { min: 0.06, keep: 0.62, noise: 0 },
  4: { min: 0.16, keep: 0.86, noise: 0.1 },
  2: { min: 0.34, keep: 1, noise: 0.05 },
  1: { min: 0.5, keep: 1, noise: 0 },
} as const;
type Grid = keyof typeof STAGES;
/** A lone drawing is the 4-pixel one: the 2-pixel drawing is almost the letters themselves, so alone it read as no resolve. */
const SEQUENCE: Record<number, readonly Grid[]> = { 1: [4], 2: [4, 2], 3: [8, 4, 2] };

const MAX_PARTS = 8;
const MAX_TOTAL_PARTS = 20;
const BUDGET = 150;

const INK: SceneExtraColour = { id: "ink", label: "Shadow and rim", default: "#0B0910" };
const CREAM: SceneExtraColour = { id: "icon", label: "Icons", default: "#FFF1D2" };

const ELEMENTS = sceneElements([
  { id: "blocks", label: "Pixel build" },
  { id: "depth", label: "Key word depth" },
  { id: "icon", label: "Icons" },
]);
const { element } = ELEMENTS;

export const BITMAP_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words", highlight: "Key word depth, near", accent: "Key word depth, far" },
  extraColours: [INK, CREAM],
  // The resolve blocks are Jersey 15's own pixels: the pixel font is the design, and another face would resolve into a mismatched silhouette.
  locks: ["faces"],
};

const ICONS = {
  heart: [".##.##.", "#######", "#######", "#######", ".#####.", "..###..", "...#..."],
  arrow: ["...#...", "....#..", ".....#.", "#######", ".....#.", "....#..", "...#..."],
  star: ["...#...", "...#...", "#######", ".#####.", "..###..", ".##.##.", ".#...#."],
} as const;
const ICON_ORDER = ["heart", "arrow", "star"] as const;

/** Scripts a word may be broken in (grapheme by grapheme) when it is wider than the column at the floor. */
const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{S}\p{M}ー]+$/u;
/** Scripts whose letters stand apart, so a drawing can follow them letter by letter. */
const JOINED = /[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Thai}]/u;

/** The sample's seeded generator (mulberry32). */
function rng(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** A glyph's pixels: left edge from the pen and top above the baseline, in font pixels, and its rows top down. */
interface Glyph {
  readonly left: number;
  readonly top: number;
  readonly rows: readonly number[];
}
const glyphCache = new Map<string, Glyph | null>();
function glyphOf(text: string): Glyph | null {
  let hit = glyphCache.get(text);
  if (hit === undefined) {
    const raw = JERSEY15_PIXELS[text];
    if (raw) {
      const [left, top, rows] = raw.split(",");
      hit = { left: Number(left), top: Number(top), rows: rows!.split(".").map((row) => Number.parseInt(row, 36)) };
    } else hit = null;
    glyphCache.set(text, hit);
  }
  return hit;
}

/** A word part's lit pixels on its font-pixel grid; (0, 0) is the top-left of its box. */
interface Mask {
  readonly cols: number;
  readonly rows: number;
  /** Rows of the box above the baseline. */
  readonly above: number;
  readonly on: Uint8Array;
}

/** Rectangles on a `g`-pixel grid, merged into horizontal runs, as one path in font pixels (the sample's `blockPath`). */
function blockRuns(mask: Mask, g: Grid, seed: number): [number, number, number, number][] {
  const stage = STAGES[g];
  const r = rng(seed);
  const cols = Math.ceil(mask.cols / g);
  const rows = Math.ceil(mask.rows / g);
  const runs: [number, number, number, number][] = [];
  for (let cy = 0; cy < rows; cy++) {
    let start = -1;
    const flush = (end: number) => {
      if (start < 0) return;
      const x = start * g;
      runs.push([x, cy * g, Math.min(end * g, mask.cols) - x, Math.min(g, mask.rows - cy * g)]);
      start = -1;
    };
    for (let cx = 0; cx < cols; cx++) {
      let lit = 0;
      for (let y = cy * g; y < Math.min((cy + 1) * g, mask.rows); y++) {
        for (let x = cx * g; x < Math.min((cx + 1) * g, mask.cols); x++) lit += mask.on[y * mask.cols + x]!;
      }
      const cover = lit / (g * g);
      const on = cover > stage.min ? r() < stage.keep : cover > 0 && r() < stage.noise;
      if (on) {
        if (start < 0) start = cx;
      } else flush(cx);
    }
    flush(cols);
  }
  return runs;
}

/** The stages a word's lead holds, each on at least two painted frames: `[firstFrame, endFrame)` indexes into the lead's frames. */
export function resolvePlan(frames: number, finest: boolean, maxStages: number): { grid: Grid; from: number; to: number }[] {
  if (frames < 2 || maxStages < 1) return [];
  if (finest) return [{ grid: 1, from: 0, to: frames }];
  const count = Math.min(maxStages, frames >= 6 ? 3 : frames >= 3 ? 2 : 1);
  const grids = SEQUENCE[count]!;
  // Three frames, two drawings: the coarse one holds a frame longer under the fine one (each still paints twice).
  if (frames < 2 * count) return [{ grid: grids[0]!, from: 0, to: 2 }, { grid: grids[1]!, from: 1, to: 3 }];
  return grids.map((grid, k) => ({ grid, from: Math.round((k * frames) / count), to: Math.round(((k + 1) * frames) / count) }));
}

interface Part {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly hero: boolean;
  /** Type size, sample px. */
  readonly size: number;
  /** Advance at that size, sample px. */
  readonly advance: number;
  /** Shrunk under its floor: drawn without a resolve. */
  readonly squeezed: boolean;
}

export const bitmapProgram = galleryScene(
  "bitmap",
  ANCHOR,
  (ctx) => {
    const { cue, to, bounds } = ctx.window;
    const { space, input } = ctx;
    const fps = input.fps ?? SCENE_DEFAULT_FPS;
    const u = space.u;
    const words = cue.words;
    const rtl = cueDirection(cue) === "rtl";
    const joined = words.some((word) => JOINED.test(word.text));

    // Colours as drawn.
    const defaults = captionSceneMeta("bitmap").colours;
    const reads = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
    // The whole palette is checked as drawn, fallbacks included, and a readable pick is kept: each depth pink takes the first of
    // the picked and the style's two pinks (its own first) and the style's face colour that reads on the edge and stands apart from
    // the face (a one-tone or white depth for a mid-tone face); hidden depth is not checked; the icon falls back to the style's
    // cream, then the face colour. Only when the face itself cannot read on the edge (or no depth candidate fits a custom edge) do
    // the face, the edge and every slot start again from the style's.
    const darkPicked = sceneColour(input, INK);
    const creamPicked = sceneColour(input, CREAM);
    const depthHidden = ELEMENTS.hidden(input, "depth");
    const paletteOn = (ink: string, dark: string) => {
      const depthOk = (colour: string) => depthHidden || (reads(colour, dark) && captionColourContrast(colour, ink) >= 1.5);
      const slot = (ok: (colour: string) => boolean, ...candidates: string[]) => candidates.find(ok) ?? null;
      const { highlight, accent } = input.colours;
      const near = slot(depthOk, highlight, defaults.highlight, accent, defaults.accent, defaults.primary);
      const far = slot(depthOk, accent, defaults.accent, highlight, defaults.highlight, defaults.primary);
      const cream = slot((colour) => reads(colour, dark), creamPicked, CREAM.default, ink);
      return reads(ink, dark) && near && far && cream ? { ink, dark, near, far, cream } : null;
    };
    const { ink, dark, near, far, cream } = paletteOn(input.colours.primary, darkPicked) ?? paletteOn(defaults.primary, INK.default)!;
    const hidden = (id: "blocks" | "depth" | "icon") => ELEMENTS.hidden(input, id);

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
    const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)));

    // The column, sample px: the sample's x 104 to 972, narrowed (and recentred) for a narrower lane.
    const laneLeft = 540 + (bounds.x1 - space.x(540)) / u;
    const laneRight = 540 + (bounds.x2 - space.x(540)) / u;
    const column = Math.min(X1 - X0, laneRight - laneLeft - 60);
    const colCentre = Math.min(laneRight - 30 - column / 2, Math.max(laneLeft + 30 + column / 2, (X0 + X1) / 2));
    const left0 = colCentre - column / 2;
    const right0 = colCentre + column / 2;

    /** The icon beside a key word of `size`: its side, and the gap that keeps its 1.3 step clear of the depth and shadow. */
    const iconSize = (size: number) => Math.min(ICON, 0.6 * size);
    const iconGap = (size: number) => {
      const overshoot = ((ICON_SCALES[1] - 1) / 2) * iconSize(size);
      const reach = rtl ? FATTEN * size + RIM + SHADOW : DEPTH[1] + FATTEN * size + SHADOW;
      return Math.max(ICON_GAP, reach + overshoot + 3);
    };
    const iconRoom = (size: number) => (hidden("icon") ? 0 : iconGap(size) + iconSize(size));
    const foot = (text: string, size: number) => (metric(text).advance * size) / 100 + 2 * FATTEN * size;

    const chunks = (text: string, size: number, room: number, cap: number): string[] => {
      const parts = captionTextClusters(text);
      const split = (limit: number) => {
        const out: string[] = [];
        let row = "";
        for (const g of parts) {
          if (row && foot(row + g, size) > limit) {
            out.push(row);
            row = "";
          }
          row += g;
        }
        if (row) out.push(row);
        return out;
      };
      const count = Math.min(cap, split(room).length);
      let lo = 0;
      let hi = Math.max(room, foot(text, size) + 1);
      for (let i = 0; i < 16; i++) {
        const mid = (lo + hi) / 2;
        if (split(mid).length <= count) hi = mid;
        else lo = mid;
      }
      return split(hi);
    };

    const plan = (cap: number): Part[] => {
      const parts: Part[] = [];
      words.forEach((word, at) => {
        const hero = word.role === "hero";
        const text = texts[at]!;
        const base = hero ? HERO : BODY;
        const floor = hero ? HERO_FLOOR : BODY_FLOOR;
        const room = (size: number) => column - (hero ? HERO_ROOM + iconRoom(size) : 0);
        const fitAt = (t: string) => {
          // The largest size up to `base` whose footprint (with the icon's room) fits the column.
          let size = base;
          for (let i = 0; i < 3; i++) size = Math.min(base, (size * room(size)) / foot(t, size));
          return size;
        };
        const whole = fitAt(text);
        if (whole >= base - 0.01 || whole >= floor || !BREAKABLE.test(text)) {
          parts.push({ word: at, part: 0, parts: 1, text, hero, size: whole, advance: (metric(text).advance * whole) / 100, squeezed: whole < floor - 0.01 });
          return;
        }
        const pieces = chunks(text, floor, room(floor), cap);
        const size = Math.min(base, ...pieces.map(fitAt));
        for (const [part, piece] of pieces.entries()) {
          parts.push({ word: at, part, parts: pieces.length, text: piece, hero, size, advance: (metric(piece).advance * size) / 100, squeezed: size < floor - 0.01 });
        }
      });
      return parts;
    };
    let partCap = MAX_PARTS;
    let parts = plan(partCap);
    while (partCap > 1 && parts.length > MAX_TOTAL_PARTS) parts = plan(--partCap);

    // Budget against the worst Scene Look (outline without a user shadow: the face's own shadow becomes a shade piece beside the
    // outline copy), counting each `shadows` entry: a body face 3 layers, a key word face with its rim 4, its depth 3, an icon 2,
    // a resolve drawing 2. Over 150, drop in turn the coarse resolve drawings, the depth repeated on a broken key word's earlier
    // parts, the icons, then all depth (20 parts at 4 layers stay inside). Every text cluster is kept.
    const lastPart = (part: Part) => part.part === part.parts - 1;
    const drawable = (part: Part) => !part.squeezed && captionTextClusters(part.text).every((text) => glyphOf(text) !== null);
    const resolving = parts.filter(drawable).length;
    const cost = (stages: number, depth: "all" | "last" | "none", icons: boolean) =>
      parts.reduce((sum, part) => {
        if (!part.hero) return sum + 3;
        const deep = depth === "all" || (depth === "last" && lastPart(part));
        return sum + 4 + (deep ? 3 : 0) + (icons && lastPart(part) ? 2 : 0);
      }, 0) + resolving * 2 * stages;
    let maxStages = 3;
    while (maxStages > 0 && cost(maxStages, "all", true) > BUDGET) maxStages--;
    const depthPlan: "all" | "last" | "none" = cost(0, "all", true) <= BUDGET ? "all" : cost(0, "last", true) <= BUDGET ? "last" : cost(0, "last", false) <= BUDGET ? "last" : "none";
    const iconsOn = !hidden("icon") && cost(0, depthPlan, true) <= BUDGET;
    if (hidden("blocks")) maxStages = 0;

    // Rows: every key word piece and every broken-word piece alone; body words in balanced rows between them.
    const rows: Part[][] = [];
    let run: Part[] = [];
    const flush = () => {
      if (!run.length) return;
      const size = Math.max(...run.map((part) => part.size));
      for (const row of balancedRows(run.map((part) => part.advance + 2 * FATTEN * part.size), WORD_GAP * size, column)) rows.push(row.map((at) => run[at]!));
      run = [];
    };
    for (const part of parts) {
      if (part.hero || part.parts > 1) {
        flush();
        rows.push([part]);
      } else run.push(part);
    }
    flush();

    // Geometry, sample px.
    interface Cell extends Part {
      readonly x: number;
      readonly baseline: number;
      readonly icon: boolean;
    }
    const metrics = rows.map((row) => {
      const size = Math.max(...row.map((part) => part.size));
      const above = Math.max(ASC * size, ...row.map((part) => (-metric(part.text).inkTop * part.size) / 100 + FATTEN * part.size));
      const below = Math.max(DESC * size, ...row.map((part) => (metric(part.text).inkBottom * part.size) / 100 + FATTEN * part.size + SHADOW)) + (row.some((part) => part.hero) ? HERO_ROOM : 0);
      return { size, above, below };
    });
    const total = metrics.reduce((sum, row) => sum + row.above + row.below, 0) + ROW_GAP * (rows.length - 1);
    const cells: Cell[] = [];
    let y = ANCHOR - total / 2;
    rows.forEach((row, r) => {
      const { size, above, below } = metrics[r]!;
      const gap = WORD_GAP * size;
      const last = row.length === 1 && row[0]!.hero && lastPart(row[0]!) && iconsOn;
      const icon = last ? iconRoom(row[0]!.size) : 0;
      const width = row.reduce((sum, part) => sum + part.advance, 0) + gap * (row.length - 1) + icon;
      // One row is centred; more zigzag, the top row flush to the reading start.
      const startSide = rows.length === 1 ? null : (r % 2 === 0) !== rtl ? "left" : "right";
      let x = startSide === null ? (left0 + right0) / 2 - width / 2 : startSide === "left" ? left0 : right0 - width;
      if (rtl) x += icon;
      for (const i of rowVisualOrder(row.map((part) => part.text), rtl ? "rtl" : "ltr")) {
        const part = row[i]!;
        cells.push({ ...part, x: x + part.advance / 2, baseline: y + above, icon: last });
        x += part.advance + gap;
      }
      y += above + below + ROW_GAP;
    });
    cells.sort((a, b) => a.word - b.word || a.part - b.part);

    // A cue's first word right after another cue opens on its finest drawing.
    const previous = input.cues[ctx.window.index - 1];
    const previousEnd = previous ? Math.max(previous.endMs, ...previous.words.map((word) => word.endMs + 150)) : Number.NEGATIVE_INFINITY;
    const handoff = previousEnd >= ctx.window.from - 1000 / fps;
    const showFor = joined ? MIN_SHOW_JOINED : MIN_SHOW;

    const pieces: Piece[] = [];
    for (const cell of cells) {
      const word = words[cell.word]!;
      const at = cell.word;
      const id = cell.parts > 1 ? `${ctx.id}:w${at}l${cell.part}` : `${ctx.id}:w${at}`;
      const size = cell.size;
      const px = space.x(cell.x);
      const py = space.y(cell.baseline);
      const sizePx = size * u;
      const start = word.startMs;
      const leadFrom = Math.max(ctx.window.from, start - LEAD, at > 0 ? words[at - 1]!.startMs : Number.NEGATIVE_INFINITY);
      const lead = exportFrameTimes(leadFrom, start, fps);
      const stages = drawable(cell) ? resolvePlan(lead.length, handoff && at === 0, maxStages) : [];
      const faceFrom = stages.length || at > 0 ? Math.max(leadFrom, start) : leadFrom;
      const oneFrame = paintedFrameCount(faceFrom, to, fps) < 2;
      const rimmed = cell.hero && !oneFrame;
      const shadow = (dx: number) => [{ dx: dx * u, dy: dx * u, blur: 0, colour: dark, alpha: 1 }];
      const text = (suffix: string, z: number, from: number, fill: string, dx: number, extra: Partial<TextPiece>): TextPiece => ({
        id: `${id}${suffix}`, kind: "text", z, fromMs: from, toMs: to, text: cell.text, face: FACE, sizePx, letterSpacingEm: 0, fill,
        stroke: { widthPx: FATTEN * sizePx, colour: fill }, anchor: "baseline-center", language: cue.language,
        track: { x: [[from, px + dx * u]], y: [[from, py + dx * u]] }, ...extra,
      });
      pieces.push(text("", 8, faceFrom, ink, 0, rimmed ? {} : { shadows: shadow(SHADOW) }));

      // The resolve: hard swaps of block drawings over the letters, each with its dark copy.
      if (stages.length) {
        const mask = maskOf(cell, input.measure, u);
        const p = sizePx / JERSEY15_PIXELS_PER_EM;
        const left = px - (cell.advance * u) / 2;
        const top = py - mask.above * p;
        for (const [k, stage] of stages.entries()) {
          const runs = blockRuns(mask, stage.grid, sceneCueLook(ctx.window.cue) * 101 + at * 13 + 7 + cell.part * 577 + k * 31);
          if (!runs.length) continue;
          const path: PathCmd[] = runs.flatMap(([x, y0, w, h]): PathCmd[] => [["M", x * p, y0 * p], ["L", (x + w) * p, y0 * p], ["L", (x + w) * p, (y0 + h) * p], ["L", x * p, (y0 + h) * p], ["Z"]]);
          const from = lead[stage.from]!;
          const until = stage.to < lead.length ? lead[stage.to]! : start;
          const block = (suffix: string, z: number, colour: string, dx: number): ShapePiece => ({
            id: `${id}b${k}${suffix}`, kind: "shape", element: element("blocks"), z, fromMs: from, toMs: until, path, fill: { colour },
            track: { x: [[from, left + dx * u]], y: [[from, top + dx * u]] },
          });
          pieces.push({ ...block("s", 6, dark, BLOCK_SHADOW), shade: true }, block("", 7, ink, 0));
        }
      }
      if (!rimmed) continue;

      // The key word's dark rim, then its stepped pink depth.
      pieces.push(text("rim", 2, faceFrom, dark, 0, { shade: true, stroke: { widthPx: FATTEN * sizePx + RIM * u, colour: dark }, shadows: shadow(SHADOW) }));
      if (!hidden("depth") && (depthPlan === "all" || (depthPlan === "last" && lastPart(cell)))) {
        const onset = exportFrameAtOrAfter(Math.max(faceFrom, start), fps);
        const arrive = (delay: number) => exportFrameAtOrAfter(start + delay, fps);
        let a = arrive(DEPTH_AT[0]);
        let b = Math.max(arrive(DEPTH_AT[1]), exportFrameAtOrAfter(a + 1, fps));
        if (to - b < showFor) b = a;
        if (to - a < showFor) a = b = onset;
        if (to - a >= showFor || paintedFrameCount(a, to, fps) >= 2) {
          pieces.push(text("dA", 4, a, near, DEPTH[0], { copy: true, element: element("depth") }));
          pieces.push(text("dB", 5, b, far, DEPTH[1], { copy: true, element: element("depth"), shadows: shadow(SHADOW) }));
        }
      }
      if (cell.icon) {
        const icon = iconTiming(Math.max(faceFrom, start), to, fps, showFor);
        if (icon) {
          const s = iconSize(size);
          const gap = iconGap(size);
          const cx = rtl ? cell.x - cell.advance / 2 - gap - s / 2 : cell.x + cell.advance / 2 + gap + s / 2;
          const cy = cell.baseline - 0.7 * size + s / 2;
          const cellPx = (s / 7) * u;
          const kind = ICON_ORDER[(sceneCueLook(cue) + cells.filter((other) => other.icon && other.word < at).length) % ICON_ORDER.length]!;
          const map = ICONS[kind].map((row) => (rtl && kind === "arrow" ? [...row].reverse().join("") : row));
          const path: PathCmd[] = [];
          map.forEach((row, ry) => {
            for (let x = 0; x < row.length; ) {
              if (row[x] !== "#") {
                x++;
                continue;
              }
              let e = x;
              while (e < row.length && row[e] === "#") e++;
              const [x1, x2, y1, y2] = [(x - 3.5) * cellPx, (e - 3.5) * cellPx, (ry - 3.5) * cellPx, (ry - 2.5) * cellPx];
              path.push(["M", x1, y1], ["L", x2, y1], ["L", x2, y2], ["L", x1, y2], ["Z"]);
              x = e;
            }
          });
          pieces.push({
            id: `${id}icon`, kind: "shape", element: element("icon"), z: 9, fromMs: icon.from, toMs: to, path, fill: { colour: cream },
            shadows: shadow(SHADOW), origin: { dx: 0, dy: 0 },
            track: { x: [[icon.from, space.x(cx)]], y: [[icon.from, space.y(cy)]], ...(icon.scale ? { sx: icon.scale, sy: icon.scale } : {}) },
          });
        }
      }
    }
    return pieces;
  },
  undefined,
  LEAD,
);

/** When the icon shows and its three hard steps (scale frames), or null when it would show for too short a time. */
function iconTiming(onset: number, to: number, fps: number, showFor: number): { from: number; scale: Frames | null } | null {
  let from = exportFrameAtOrAfter(onset + ICON_AT, fps);
  if (to - from < showFor) from = exportFrameAtOrAfter(onset, fps);
  if (to - from < showFor) return null;
  // Each step holds two painted frames and 50 ms at least; with too few frames left the icon appears whole.
  const frames = exportFrameTimes(from, to, fps);
  const next = (k: number) => {
    const after = frames.findIndex((t) => t >= frames[k]! + ICON_STEP);
    return after < 0 ? frames.length : Math.max(k + 2, after);
  };
  const i1 = next(0);
  const i2 = i1 < frames.length ? next(i1) : frames.length;
  if (i2 + 2 > frames.length) return { from, scale: null };
  // A step lands on its frame: the two keyframes sit half a millisecond before it (`kf` holds the earlier value at the shared time).
  const [t1, t2] = [frames[i1]! - 0.5, frames[i2]! - 0.5];
  const [s0, s1, s2] = ICON_SCALES;
  return { from, scale: [[from, s0], [t1, s0], [t1, s1], [t2, s1], [t2, s2]] };
}

/** A part's lit font pixels, from Jersey 15's own bitmaps letter by letter (every cluster has one: `drawable`). */
function maskOf(cell: Part, measure: (text: string, face: typeof FACE, size: number, spacing: number) => { advance: number }, u: number): Mask {
  const sizePx = cell.size * u;
  const p = sizePx / JERSEY15_PIXELS_PER_EM;
  const clusters = captionTextClusters(cell.text);
  const glyphs = clusters.map((text) => glyphOf(text)!);
  const above = Math.max(Math.round(ASC * JERSEY15_PIXELS_PER_EM), ...glyphs.map((g) => g.top));
  const below = Math.max(Math.round(DESC * JERSEY15_PIXELS_PER_EM), ...glyphs.map((g) => g.rows.length - g.top));
  const cols = Math.max(1, Math.ceil(measure(cell.text, FACE, sizePx, 0).advance / p) + 1);
  const rows = above + below;
  const on = new Uint8Array(cols * rows);
  let prefix = "";
  clusters.forEach((text, k) => {
    const pen = prefix ? Math.round(measure(prefix, FACE, sizePx, 0).advance / p) : 0;
    prefix += text;
    const glyph = glyphs[k]!;
    glyph.rows.forEach((bits, ry) => {
      const y = above - glyph.top + ry;
      for (let bx = 0; bits >> bx; bx++) {
        const x = pen + glyph.left + bx;
        if (bits & (1 << bx) && x >= 0 && x < cols) on[y * cols + x] = 1;
      }
    });
  });
  return { cols, rows, above, on };
}
