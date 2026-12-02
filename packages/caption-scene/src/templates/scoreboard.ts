import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { exportFrameAfter, exportFrameAtOrAfter, exportFrameAtOrBefore, exportFrameTimes, paintedFrameCount } from "../frame-grid";
import type { SceneCue } from "../input";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, type SceneExtraColour, sceneCase, sceneColour, sceneElements } from "../look";
import { type Clip, type ColourFrames, type Frames, mixColour, type PathCmd, type Piece, SCENE_PIECE_BUDGET, type ShapePiece, type TextPiece } from "../scene";
import { roundedRectPath } from "../shapes";
import { galleryScene } from "./gallery-layout";
import { SILKSCREEN_BULB_LOW_ROW, SILKSCREEN_BULBS } from "./scoreboard-bulbs";

/**
 * Scoreboard (`samples/templates/m93-scoreboard.js`, after Motion Array "Pixel CRT Titles"): a stadium LED board. Every word is
 * its own dark module of round bulbs, the unlit bulbs faintly visible. A spoken word lights with a hard column sweep in the
 * 80 ms before it is spoken; a cue's first word is lit whole on the frame the board swaps. The key word lights amber (red on
 * every other key-word cue) with bigger bulbs and a white-hot core, then blinks twice: the halo dips and the bulbs dim, then the
 * halo overdrives and the module flushes toward the key colour. Cues hand over on one frame, like a board refresh.
 *
 * How the bulbs are built (the sample drew circles from its own 5x7 table and had no font):
 * - **Every word is text in Silkscreen Bold, cut into bulbs.** Silkscreen Bold is drawn on an exact pixel grid (125 of its
 *   1000 units, so a bulb pitch of 1/8 em). The word is one text piece; over it, a lattice in the module's colour (the module
 *   rectangle with a round hole on every grid cell) trims each lit pixel to a round bulb, and the faint unlit bulbs sit under
 *   the text. Circles drawn per glyph from a bitmap table cannot carry a spoken word: the readability, occlusion and handoff
 *   checks, the Scene Look and the real-width measurer all key on a word's text piece (`carriesWord`), and the words would
 *   have no fallback face. No dot-matrix face is vendored. With text, both renderers measure and draw the real word, a user's
 *   case is kept (Silkscreen's lower case is on the same grid), and every script falls back as every caption word does.
 * - **A bulb table from the face itself** (`scoreboard-bulbs.ts`, generated from the font by
 *   `apps/media/scripts/scoreboard-bulbs.ts`) says which cells each character lights. It decides whether a word is drawn in
 *   bulbs (every character in the table), sizes its grid, and places the key word's white-hot cores.
 * - **Silkscreen's letters, not the sample's 5x7.** Caps are 5 bulbs tall with two-bulb stems, letters one bulb apart (the
 *   face's own two-pixel gap tightened by one cell). The bulbs are a little bigger (body pitch 18 px, key word 24, against the
 *   sample's 16 and 22) and read better at phone size. As in the sample, the grid covers the ink's columns and a capital's
 *   rows (accents and descenders add rows), inside a pitch of plain module. An unlit bulb is a hole of the lattice over a faint
 *   field, at the lit bulb's size with the same light as the sample's smaller dots (one rectangle instead of a path of dots).
 *   Two letters are corrected with unlit bulbs over the font's pixels (`BULB_MASKS`): the W, a solid block once cut into
 *   bulbs, gets two prongs and two feet; the M's inner stems break under its V, so it no longer reads as the N.
 * - **Words with no bulb glyphs** (Devanagari, Arabic, CJK, Latin letters the face lacks such as Ł) are drawn in the fallback
 *   face on the same dark module over the same unlit grid, with the same sweep, colours, glow and blink, and no lattice; the
 *   module grows to their measured ink.
 *
 * Changes from the sample, and why:
 * - **Opaque modules.** The sample's housing was 84% opaque. The lattice must be the exact colour of what is around it to stay
 *   invisible, so the module is opaque (its colour, the sample's near black, is a user colour).
 * - **Rows from the words.** Words before a key word, each key word, words after it, each run wrapped into balanced rows by
 *   measured module width (the sample's greedy 900 px wrap). A visual row of modules shares one height, so the board reads as
 *   one panel; Devanagari and Nastaliq grow their row.
 * - **Long words.** A word too wide for the 900 px column shrinks its pitch down to 10 px (so a 15-letter key word stays
 *   whole). Below that a Latin, Greek, Cyrillic or CJK word breaks at grapheme clusters into the fewest modules of even width
 *   (at most 10), one row each; a joined script only shrinks. Pitches under 2.5 canvas px draw the pixel text without
 *   lattice or grid (a 1080-character token stays inside the band and the piece budget). A cue over 150 pieces drops glows,
 *   then cores, then a fallback word's dot grid; text, modules and lattices stay.
 * - **Sweep on painted frames.** The columns step on the last export frames before the word's spoken frame (as many as
 *   80 ms holds, at least two), chosen by frame, not by a millisecond lead: never more than 100 ms early, before the cue's
 *   window or before the previous word's onset frame. The word is whole on its first spoken frame; with fewer than two such
 *   frames it is simply lit. The glow and cores sweep with it; the module and unlit grid are up from the sweep's first frame.
 * - **Blink over the time on screen.** The sample's whole-30-fps-frame phases become phases of at least 67 ms and two painted
 *   frames at 24/25/30/60 fps, from 133 ms after the onset, planned against the word's whole time on screen (it often stays
 *   after it is spoken): two blinks, else one, else one from the frame after the spoken frame. The bulbs dim only away from
 *   the word's last spoken frame and its 150 ms reading hold, and keep 3:1 on their module; there a dim phase drops only the
 *   halo and the cores, so the beat still shows.
 * - **The key word stays the largest.** When a long key word shrinks to fit, the ordinary words of its cue shrink with it (at
 *   the port's 18:24 ratio, down to their floor).
 * - **One-frame words** keep their module, grid and lattice as still word parts (`w<n>l8x`).
 * - **No exit.** As in the sample, a cue holds until the next cue swaps in, or until its own end after a pause (a hard cut, a
 *   board refresh).
 * - **Hidden modules.** Without the board, the pixel text takes a half-bulb dark outline in the module colour, so it still
 *   carries its own edge on footage.
 *
 * Colours: primary = bulbs, highlight = key-word bulbs, accent = key-word bulbs on every other key-word cue; the module is an
 * extra colour, and the unlit bulbs (mixed toward the bulb colour, so they show on a light module too), the key word's tinted
 * and flushed module and its cores are mixed from it and the bulb colours. A readable pick survives: the module is kept
 * whenever the picked bulbs (else the style's) read on it, and only then the palette resets to the style's near black; a key
 * colour is kept when it reads on the module, else the style's, then the other key colour, then the bulbs'. The key word's
 * tint and flush, and its dim, get shallower until it keeps 3:1 at the value drawn.
 */

export const SCOREBOARD_DEMO: DemoScript = {
  lines: [
    "nobody:b is:m coming:b to:m save:b you:b",
    "so:m start:b right:m now:h@560",
    "just:m one:b percent:b better:b",
    "consistency:b beats:b talent:h@600",
    "make:b it:m count:h@520",
    "win:h@480 today:b",
  ],
  options: { rate: 200, gap: 22, cueGap: 210, tail: 300, lead: 330 },
};

const FACE = "Silkscreen Bold" as const;
/** Silkscreen Bold's pixel, a share of the type size (125 of 1000 units): the bulb pitch. */
const CELL = 0.125;
/** One cell less between letters than the face's own two: letters one unlit bulb apart, as on the sample's board. */
const SPACING = -CELL;
/** Bulb pitch, sample px: ordinary words, the key word, and the floors a long word may shrink to before it breaks. */
const P_BODY = 18;
const P_HERO = 24;
const FLOOR_BODY = 10;
const FLOOR_HERO = 10;
/** Module padding past the bulb grid (the ink's columns and rows), in pitches: the face's own blank cell beside the ink. A fallback word's padding past its ink. */
const PAD = 1;
const FALLBACK_PAD = 1.5;
/** The widest row, the gaps between modules and rows (sample px), and the line the block centres on. */
const COLUMN = 900;
const GAP_X = 16;
const GAP_Y = 14;
const ANCHOR = 1290;
/** Bulb radii in pitches: lit (ordinary, key word), unlit, and the key word's core as a share of its lit radius. */
const LIT_BODY = 0.4;
const LIT_HERO = 0.44;
const UNLIT_R = 0.3;
const CORE_R = 0.46;
/** The lattice reaches this far past the grid (pitches), so no lit pixel's edge meets the lattice's edge. */
const LATTICE_BLEED = 0.15;
const CORNER = 0.7;
/** Ms: a word's columns light in this lead before its onset; a cue's first word is lit whole this early (the swap). */
const SWEEP = 80;
const FIRST_LEAD = 30;
/** A word is never readable more than this long before it is spoken. */
const LEAD_LIMIT = 100;
/** The blink: from this long after the onset, phases of at least this long (and two painted frames). */
const BLINK_AT = 133;
const BLINK_PHASE = 67;
/** Glow: blur in pitches, and its opacity for an ordinary word, a key word, a dim and a hot blink phase. */
const GLOW_BLUR = 0.42;
const GLOW = 0.6;
const GLOW_HERO = 0.75;
const GLOW_LOW = 0.12;
const GLOW_HIGH = 1;
/** The lowest bulb opacity in a dim phase (raised until the dimmed bulb keeps 3:1 on its module). */
const DIM = 0.65;
/** The key word's module, and its flushed blink phase, mixed this far toward the key colour. */
const HOUSING_TINT = 0.07;
const FLASH_TINT = 0.2;
/** Unlit bulbs: the module mixed this far toward the bulb colour (a fallback word's dots, of radius `UNLIT_R`), so they show on a
 * light module as on a dark one. The core: the key colour this far toward white. */
const UNLIT_ALPHA = 0.11;
/** A masked bulb's share of its word's colour: the glow its lit neighbours spill on an unlit bulb. */
const MASK_SPILL = 0.15;
const CORE_TINT = "#FFFFFF";
const CORE_MIX = 0.78;
/** Bulbs smaller than this pitch (canvas px) are not drawn: the word is its pixel text. */
const MIN_PITCH_PX = 2.5;
/** Most modules one token may break into, and one cue may draw (a module is at most 6 pieces). */
const MAX_PARTS = 10;
const MAX_MODULES = 24;

const MODULE: SceneExtraColour = { id: "module", label: "Modules", default: "#0B0A10" };

const ELEMENTS = sceneElements([
  { id: "modules", label: "LED modules" },
  { id: "glow", label: "Bulb glow" },
]);
const { element } = ELEMENTS;

export const SCOREBOARD_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Bulbs", highlight: "Key word bulbs", accent: "Alternate key word bulbs" },
  extraColours: [MODULE],
  // faces: the bulbs are cut from Silkscreen Bold's own pixel grid. outline, shadow: they would show in the unlit bulbs around the
  // lit ones; the module is the bulbs' edge.
  locks: ["faces", "outline", "shadow"],
};

/** Scripts a word may be broken in (grapheme by grapheme) when it is wider than the column at the floor. */
const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{M}ー]+$/u;

/** A word's bulb grid: its advance in cells, its lit cells (column, row above the baseline), and its lowest and highest lit rows. */
export interface ScoreboardGrid {
  readonly cols: number;
  /** The first lit column and one past the last (the face leaves a blank cell each side). */
  readonly inkFrom: number;
  readonly inkTo: number;
  readonly lit: readonly (readonly [number, number])[];
  /** Cells the font lights that are drawn unlit (`BULB_MASKS`). */
  readonly masked: readonly (readonly [number, number])[];
  readonly minRow: number;
  readonly maxRow: number;
}

/**
 * Cells (column, row above the baseline, in the glyph's own grid) drawn as unlit bulbs over the font's pixels. Cut into round
 * bulbs, Silkscreen Bold's W is a block (only a notch on top) and its M and N run together at phone size: the W gets two prongs
 * and two feet, and the M's inner stems break under its V, so it no longer shares the N's solid middle row (the N keeps it: a
 * masked N broke the same row and looked more like the M). With the modules hidden the font's own letters stay.
 */
const BULB_MASKS: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  W: [[3, 3], [4, 3], [3, 0], [4, 0]],
  M: [[2, 2], [5, 2]],
};
const maskOf = (ch: string) => BULB_MASKS[ch.toUpperCase()] ?? [];

const masks = new Map<string, readonly number[]>();
function glyphMasks(ch: string): readonly number[] | null {
  const hit = masks.get(ch);
  if (hit) return hit;
  const data = SILKSCREEN_BULBS[ch];
  if (data === undefined) return null;
  const decoded = Array.from({ length: data.length / 2 }, (_, at) => Number.parseInt(data.slice(2 * at, 2 * at + 2), 36));
  masks.set(ch, decoded);
  return decoded;
}

const grids = new Map<string, ScoreboardGrid | null>();
/** The bulb grid of `text` set in Silkscreen Bold with one cell less between letters, or null when a character has no bulbs. */
export function scoreboardGrid(text: string): ScoreboardGrid | null {
  if (grids.has(text)) return grids.get(text)!;
  const chars = [...text];
  let grid: ScoreboardGrid | null = null;
  if (chars.length > 0 && chars.every((ch) => glyphMasks(ch) !== null)) {
    const lit = new Map<number, readonly [number, number]>();
    let col = 0;
    let minRow = Number.POSITIVE_INFINITY;
    let maxRow = Number.NEGATIVE_INFINITY;
    const masked = new Map<number, readonly [number, number]>();
    chars.forEach((ch, at) => {
      const columns = glyphMasks(ch)!;
      if (at > 0) col -= 1;
      for (const [c, row] of maskOf(ch)) masked.set((col + c) * 16 + row - SILKSCREEN_BULB_LOW_ROW, [col + c, row]);
      columns.forEach((mask, c) => {
        for (let bit = 0; bit < 10; bit++) {
          if (!(mask & (1 << bit))) continue;
          const row = bit + SILKSCREEN_BULB_LOW_ROW;
          lit.set((col + c) * 16 + bit, [col + c, row]);
          minRow = Math.min(minRow, row);
          maxRow = Math.max(maxRow, row);
        }
      });
      col += columns.length;
    });
    const columns = [...lit.values()].map(([at]) => at);
    for (const key of masked.keys()) if (!lit.delete(key)) masked.delete(key);
    grid = { cols: col, inkFrom: columns.length ? Math.min(...columns) : 0, inkTo: columns.length ? Math.max(...columns) + 1 : col, lit: [...lit.values()], masked: [...masked.values()], minRow: Number.isFinite(minRow) ? minRow : 0, maxRow: Number.isFinite(maxRow) ? maxRow : 0 };
  }
  grids.set(text, grid);
  return grid;
}

/** Key-word cues before each cue, counted once per cue list (key words alternate amber and red by it, as the sample's did). */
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

/** Bulb paths are rounded to 0.1 px: a long word's lattice is hundreds of circles, and the export writes every digit. */
const tenth = (v: number) => Math.round(v * 10) / 10;
/** A circle, clockwise on screen, or against that direction (`hole`: a hole in the clockwise lattice rectangle under the non-zero and the even-odd rule alike). */
function circlePath(cx: number, cy: number, r: number, hole = false): PathCmd[] {
  const k = tenth(0.5522847498307936 * r);
  const x = tenth(cx);
  const y = tenth(cy);
  const d = tenth(r);
  const s = hole ? -1 : 1;
  return [
    ["M", x + d, y],
    ["C", x + d, y + s * k, x + k, y + s * d, x, y + s * d],
    ["C", x - k, y + s * d, x - d, y + s * k, x - d, y],
    ["C", x - d, y - s * k, x - k, y - s * d, x, y - s * d],
    ["C", x + k, y - s * d, x + d, y - s * k, x + d, y],
    ["Z"],
  ].map((cmd) => cmd.map((v) => (typeof v === "number" ? tenth(v) : v)) as unknown as PathCmd);
}

/** Hard steps: a value holds until 1 ms before its time and jumps there (the exporter samples on frames, so a step lands on one). */
function stairs(points: readonly (readonly [number, number])[]): Frames {
  const out: [number, number][] = [];
  for (const [at, value] of points) {
    const last = out.at(-1);
    if (!last) out.push([at, value]);
    else if (last[1] !== value) out.push([at - 1, last[1]], [at, value]);
  }
  return out;
}
function colourStairs(points: readonly (readonly [number, string])[]): ColourFrames {
  const out: [number, string][] = [];
  for (const [at, value] of points) {
    const last = out.at(-1);
    if (!last) out.push([at, value]);
    else if (last[1] !== value) out.push([at - 1, last[1]], [at, value]);
  }
  return out;
}

interface Module {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly hero: boolean;
  /** Bulb pitch, sample px. */
  readonly p: number;
  /** The bulb grid, or null for a word drawn in the fallback face. */
  readonly grid: ScoreboardGrid | null;
  /** Module width, sample px. */
  readonly w: number;
  /** The text's left edge from the module's, sample px. */
  readonly inset: number;
  /** The module's own top and bottom about the baseline, sample px (negative up). */
  readonly top: number;
  readonly bottom: number;
}

export const scoreboardProgram = galleryScene("scoreboard", ANCHOR, (ctx) => {
  const { cue, index, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";
  const c = input.colours;

  // Colours as drawn: every bulb colour reads on its module, the key word's also on its flushed module and dimmed in the blink.
  const defaults = captionSceneMeta("scoreboard").colours;
  const reads = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const chosenModule = sceneColour(input, MODULE);
  // The picked module is kept whenever a bulb colour reads on it (the picked one, else the style's); only then the palette resets.
  const housing = reads(c.primary, chosenModule) || reads(defaults.primary, chosenModule) ? chosenModule : MODULE.default;
  const ink = reads(c.primary, housing) ? c.primary : defaults.primary;
  const alternate = heroCuesBefore(input.cues)[index]! % 2 === 1;
  // A key colour is kept when it reads on the module; a slot with none takes the other key colour, then the bulbs' own. The key
  // word's tint and its flush then get shallower until they read, each checked at the value drawn (along a mix the luminance is
  // not always monotonic, a blue module toward amber), as the dim does.
  const heroInk =
    (alternate ? [c.accent, defaults.accent, c.highlight, defaults.highlight] : [c.highlight, defaults.highlight, c.accent, defaults.accent]).find((colour) => reads(colour, housing)) ?? ink;
  const tintThatReads = (most: number) => {
    let tint = most;
    while (tint > 0 && !reads(heroInk, mixColour(housing, heroInk, tint))) tint = Math.max(0, tint - 0.01);
    return tint;
  };
  const heroHousing = mixColour(housing, heroInk, tintThatReads(HOUSING_TINT));
  const heroFlash = mixColour(housing, heroInk, tintThatReads(FLASH_TINT));
  let dim = DIM;
  while (dim < 1 && !reads(mixColour(heroHousing, heroInk, dim), heroHousing)) dim = Math.min(1, dim + 0.05);
  const unlit = mixColour(housing, ink, UNLIT_ALPHA);
  // The field behind the lattice's holes shows each unlit bulb at the lit size: the same light per bulb as the sample's smaller dots.
  const field = mixColour(housing, ink, UNLIT_ALPHA * (UNLIT_R / LIT_BODY) ** 2);
  const core = mixColour(heroInk, CORE_TINT, CORE_MIX);
  const modulesHidden = ELEMENTS.hidden(input, "modules");
  const glowHidden = ELEMENTS.hidden(input, "glow");

  // Text per word: the template's capitals, NFC; a word is drawn in bulbs when the table has every one of its characters.
  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)).normalize("NFC"));
  const bulb = texts.map((text) => scoreboardGrid(text) !== null);

  // Fallback measurements per 100 sample px of type size.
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
  /** A module's width per pitch: the bulb grid (or the fallback advance, 8 pitches to the em) and its padding. */
  const perPitch = (text: string, inBulbs: boolean) => {
    const grid = inBulbs ? scoreboardGrid(text) : null;
    return grid ? grid.inkTo - grid.inkFrom + 2 * PAD : (metric(text).advance / 100) * (1 / CELL) + 2 * FALLBACK_PAD;
  };
  const laneWidth = (bounds.x2 - bounds.x1) / u;
  const column = Math.min(COLUMN, laneWidth - 16);

  const moduleOf = (word: number, part: number, parts: number, text: string, hero: boolean, p: number, inBulbs: boolean): Module => {
    const grid = inBulbs ? scoreboardGrid(text) : null;
    if (grid) {
      // The grid covers the ink's columns and at least a capital's rows (so a row of modules is even), as the sample's 5x7 did.
      const high = Math.max(4, grid.maxRow);
      const low = Math.min(0, grid.minRow);
      return { word, part, parts, text, hero, p, grid, w: (grid.inkTo - grid.inkFrom + 2 * PAD) * p, inset: (PAD - grid.inkFrom) * p, top: -(high + 1 + PAD) * p, bottom: (PAD - low) * p };
    }
    const m = metric(text);
    const size = p / CELL;
    return {
      word, part, parts, text, hero, p, grid: null, w: (m.advance / 100) * size + 2 * FALLBACK_PAD * p, inset: FALLBACK_PAD * p,
      top: Math.min((m.inkTop / 100) * size - FALLBACK_PAD * p, -(5 + PAD) * p), bottom: Math.max((m.inkBottom / 100) * size + FALLBACK_PAD * p, PAD * p),
    };
  };

  /** A word broken into the fewest even pieces that fit the column at pitch `p`, never more than `cap` (then they are only even). */
  const chunks = (text: string, p: number, inBulbs: boolean, cap: number): string[] => {
    const clusters = captionTextClusters(text);
    const split = (room: number) => {
      const out: string[] = [];
      let row = "";
      for (const cluster of clusters) {
        if (row && perPitch(row + cluster, inBulbs) * p > room) {
          out.push(row);
          row = "";
        }
        row += cluster;
      }
      if (row) out.push(row);
      return out;
    };
    const count = Math.min(cap, split(column).length);
    let lo = 0;
    let hi = Math.max(column, perPitch(text, inBulbs) * p + 1);
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (split(mid).length <= count) hi = mid;
      else lo = mid;
    }
    return split(hi);
  };

  const plan = (cap: number): Module[] => {
    const modules: Module[] = [];
    words.forEach((word, at) => {
      const hero = word.role === "hero";
      const text = texts[at]!;
      const inBulbs = bulb[at]!;
      const base = hero ? P_HERO : P_BODY;
      const floor = hero ? FLOOR_HERO : FLOOR_BODY;
      const per = perPitch(text, inBulbs);
      if (per * base <= column) {
        modules.push(moduleOf(at, 0, 1, text, hero, base, inBulbs));
        return;
      }
      const fitted = column / per;
      if (fitted >= floor || !BREAKABLE.test(text)) {
        modules.push(moduleOf(at, 0, 1, text, hero, fitted, inBulbs));
        return;
      }
      const pieces = chunks(text, floor, inBulbs, cap);
      // At the floor or above when the pieces fit the cap; a pathological token keeps all its text in `cap` modules.
      const p = Math.min(base, column / Math.max(...pieces.map((piece) => perPitch(piece, inBulbs))));
      for (const [part, piece] of pieces.entries()) modules.push(moduleOf(at, part, pieces.length, piece, hero, p, inBulbs));
    });
    return modules;
  };
  let partCap = MAX_PARTS;
  while (partCap > 1 && plan(partCap).length > MAX_MODULES) partCap--;
  // The key word stays the largest: when a long key word shrinks, ordinary words shrink with it (at the sample's ratio, never
  // under their floor), so CONSISTENCY as a key word is never smaller than the words around it.
  const planned = plan(partCap);
  const heroPitch = Math.min(...planned.filter((module) => module.hero).map((module) => module.p));
  const bodyCap = Math.max(FLOOR_BODY, heroPitch * (P_BODY / P_HERO));
  const modules = planned.map((module) => (!module.hero && module.p > bodyCap ? moduleOf(module.word, module.part, module.parts, module.text, false, bodyCap, module.grid !== null) : module));

  // Rows: every key word and every broken word's piece alone; the ordinary words between them in balanced rows.
  const rows: Module[][] = [];
  let run: Module[] = [];
  const flush = () => {
    if (!run.length) return;
    for (const row of balancedRows(run.map((module) => module.w), GAP_X, column)) rows.push(row.map((at) => run[at]!));
    run = [];
  };
  for (const module of modules) {
    if (module.hero || module.parts > 1) {
      flush();
      rows.push([module]);
    } else run.push(module);
  }
  flush();

  // Geometry, sample px from the block's top centre. A row's modules share its height (one even panel).
  interface Placed {
    readonly module: Module;
    readonly left: number;
    readonly top: number;
    readonly bottom: number;
    readonly baseline: number;
  }
  const placed: Placed[] = [];
  let y = 0;
  rows.forEach((row, r) => {
    if (r > 0) y += GAP_Y;
    const top = Math.min(...row.map((module) => module.top));
    const bottom = Math.max(...row.map((module) => module.bottom));
    const baseline = y - top;
    const width = row.reduce((sum, module) => sum + module.w, 0) + GAP_X * (row.length - 1);
    let x = -width / 2;
    for (const i of rowVisualOrder(row.map((module) => module.text), rtl ? "rtl" : "ltr")) {
      const module = row[i]!;
      placed.push({ module, left: x, top: y, bottom: y + bottom - top, baseline });
      x += module.w + GAP_X;
    }
    y += bottom - top;
  });
  placed.sort((a, b) => a.module.word - b.module.word || a.module.part - b.module.part);
  const cx = space.x(540);
  const cy = space.y(ANCHOR) - (y / 2) * u;
  const X = (sx: number) => cx + sx * u;
  const Y = (sy: number) => cy + sy * u;
  const far = 4 * Math.max(space.canvas.width, space.canvas.height);

  // Timing per word: its module's first frame, and the lead frames its columns step on.
  // A later word's sweep takes the last export frames before its spoken frame (as many as 80 ms holds, at least two), none
  // earlier than 100 ms before it is spoken, than the cue's window or than the previous word's onset frame.
  // With fewer than two such frames the word is lit whole, from the latest of those limits.
  const sweepFrames = Math.max(2, Math.round((SWEEP * Math.min(fps, 60)) / 1000));
  const timing = words.map((word, at) => {
    const onset = exportFrameAtOrAfter(word.startMs, fps);
    if (at === 0) return { from: ctx.window.from, onset, lead: [] as number[], oneFrame: paintedFrameCount(ctx.window.from, to, fps) < 2 };
    const earliest = Math.max(ctx.window.from, word.startMs - LEAD_LIMIT, exportFrameAtOrAfter(words[at - 1]!.startMs, fps));
    const lead = exportFrameTimes(earliest, onset, fps).slice(-sweepFrames);
    const swept = lead.length >= 2 && paintedFrameCount(lead[0]!, to, fps) >= 2;
    const from = swept ? lead[0]! : Math.max(earliest, word.startMs - SWEEP);
    return { from, onset, lead: swept ? lead : [], oneFrame: paintedFrameCount(from, to, fps) < 2 };
  });

  /**
   * The blink over the word's painted lifetime: phase boundaries (dim, hot, dim, hot; or one dim and hot) of `step` painted frames
   * each from 133 ms after the onset (or from the frame after the spoken frame, for a word on screen too briefly for that), the
   * last ending by the window's end, and per dim phase whether the bulbs may dim. They dim
   * only away from the word's last frame before its spoken end and its 150 ms reading hold; elsewhere a dim phase keeps the bulbs
   * full and only drops the halo and the cores (still a visible beat). Null when not even one blink fits on screen.
   */
  const blinkOf = (at: number): { edges: number[]; dims: boolean[] } | null => {
    const word = words[at]!;
    const step = Math.max(2, Math.round((BLINK_PHASE * Math.min(fps, 60)) / 1000));
    const lastRead = exportFrameAtOrBefore(Math.min(word.endMs, cue.endMs) - 1, fps);
    const holdEnd = word.endMs + 150;
    // Two blinks from 133 ms, else one; a word that leaves too soon for that blinks once from the frame after its spoken frame.
    for (const [blinks, startAt] of [[2, word.startMs + BLINK_AT], [1, word.startMs + BLINK_AT], [1, exportFrameAfter(exportFrameAtOrAfter(word.startMs, fps), fps)]] as const) {
      const frames = exportFrameTimes(startAt, to, fps);
      if (frames.length < 2 * blinks * step) continue;
      const edges = Array.from({ length: 2 * blinks + 1 }, (_, i) => frames[i * step] ?? to);
      const dims = Array.from({ length: blinks }, (_, k) => edges[2 * k + 1]! <= lastRead || edges[2 * k]! >= holdEnd);
      return { edges, dims };
    }
    return null;
  };

  const pieces: Piece[] = [];
  const drops: { readonly kind: "glow" | "core" | "grid"; readonly piece: Piece }[] = [];
  for (const { module, left, top, bottom, baseline } of placed) {
    const { from, onset, lead, oneFrame } = timing[module.word]!;
    const { p, grid, hero } = module;
    const pu = p * u;
    const size = (p / CELL) * u;
    const fill = hero ? heroInk : ink;
    const plate = hero ? heroHousing : housing;
    const drawBulbs = grid !== null && pu >= MIN_PITCH_PX;
    const id = module.parts > 1 ? `${ctx.id}:w${module.word}l${module.part}` : `${ctx.id}:w${module.word}`;
    // A module that paints on a single frame keeps its backing as still parts of its word (`w<n>l8x`), the one name the shared
    // one-frame filter leaves: the word is never bare ink on the footage.
    const backing = (suffix: string, n: number) => (oneFrame ? `${ctx.id}:w${module.word}l${80 + module.part * 8 + n}` : `${id}${suffix}`);
    const textLeft = X(left + module.inset);
    const base = Y(baseline);
    const at = (value: number): Frames => [[from, value]];

    // The column sweep: a clip whose reading edge steps on the lead frames, then opens for good on the spoken frame.
    let clip: Clip | undefined;
    if (lead.length > 0) {
      const inkFrom = grid ? grid.inkFrom : 0;
      const inkTo = grid ? grid.inkTo : Math.max(3, Math.round((module.w - 2 * module.inset) / p));
      const span = inkTo - inkFrom;
      const colX = (k: number) => (grid ? textLeft + (inkFrom + k) * pu : textLeft + (k / span) * (module.w - 2 * module.inset) * u);
      const edge = (k: number) => (rtl ? colX(span - k) : colX(k));
      const steps = lead.map((t, i) => [t, edge(Math.max(1, Math.min(span - 1, Math.round(((i + 1) / (lead.length + 1)) * span))))] as const);
      const travelling = stairs([[from, steps[0]![1]], ...steps.slice(1), [onset, rtl ? -far : far]]);
      clip = rtl
        ? { x1: travelling, x2: at(far), y1: at(-far), y2: at(far) }
        : { x1: at(-far), x2: travelling, y1: at(-far), y2: at(far) };
    }

    // The key word's blink: dim (bulbs dim, halo dips, cores off), then hot (halo overdrives, module flushes), on painted frames.
    const beat = hero && !oneFrame ? blinkOf(module.word) : null;
    const blink = beat?.edges ?? null;
    const phases = blink ? blink.slice(0, -1).map((t, i) => ({ t, kind: i % 2 === 0 ? ("low" as const) : ("high" as const), dims: beat!.dims[i >> 1]! })) : [];
    const end = blink ? blink.at(-1)! : 0;
    /** A track through the blink; `bulbs` marks the text's own opacity, which a dim phase lowers only where it may. */
    const stepped = (rest: number, low: number, high: number, bulbs = false): Frames =>
      blink ? stairs([[from, rest], ...phases.map(({ t, kind, dims }) => [t, kind === "low" ? (bulbs && !dims ? rest : low) : high] as const), [end, rest]]) : at(rest);
    const plateColour: ColourFrames | undefined = blink
      ? colourStairs([[from, plate], ...phases.map(({ t, kind }) => [t, kind === "high" ? heroFlash : plate] as const), [end, plate]])
      : undefined;

    const shape = (suffix: string, n: number, z: number, path: readonly PathCmd[], x: number, y2: number, colour: string, extra: Partial<ShapePiece> = {}): ShapePiece => ({
      id: backing(suffix, n), kind: "shape", z, fromMs: from, toMs: to, path, fill: { colour }, track: { x: at(x), y: at(y2) }, ...extra,
    });

    // The module.
    const moduleTop = Y(top);
    const housingPiece = shape("plate", 0, 1, roundedRectPath(0, 0, module.w * u, (bottom - top) * u, CORNER * pu), X(left), moduleTop, plate, { element: element("modules") });
    if (plateColour && !oneFrame) housingPiece.track.colour = plateColour;
    pieces.push(housingPiece);

    // The bulb grid, in the text's coordinates (origin on its left edge at the baseline): cells of the face's pixels, or cells
    // centred in a fallback word's module.
    const cells: (readonly [number, number])[] = [];
    if (grid) {
      const high = Math.floor(-(top - baseline + PAD * p) / p + 1e-6) - 1;
      const low = Math.ceil(-(bottom - baseline - PAD * p) / p - 1e-6);
      for (let col = grid.inkFrom; col < grid.inkTo; col++) for (let row = low; row <= high; row++) cells.push([(col + 0.5) * pu, -(row + 0.5) * pu]);
    } else {
      const innerW = module.w - 2 * PAD * p;
      const innerH = bottom - top - 2 * PAD * p;
      const cols = Math.max(1, Math.floor(innerW / p));
      const rowCount = Math.max(1, Math.floor(innerH / p));
      const x0 = -module.inset + PAD * p + (innerW - cols * p) / 2;
      const y0 = top - baseline + PAD * p + (innerH - rowCount * p) / 2;
      for (let col = 0; col < cols; col++) for (let row = 0; row < rowCount; row++) cells.push([(x0 + (col + 0.5) * p) * u, (y0 + (row + 0.5) * p) * u]);
    }
    // The unlit bulbs. A bulb word's are the lattice's holes over a faint field (one rectangle, a little inside the lattice's
    // edge); a fallback word, with no lattice, gets a grid of faint dots.
    const xs = cells.map(([gx]) => gx);
    const ys = cells.map(([, gy]) => gy);
    const reach = (extra: number) => ({ x1: Math.min(...xs) - extra * pu, x2: Math.max(...xs) + extra * pu, y1: Math.min(...ys) - extra * pu, y2: Math.max(...ys) + extra * pu });
    if (drawBulbs) {
      const f = reach(0.5);
      pieces.push(shape("grid", 1, 2, [["M", f.x1, f.y1], ["L", f.x2, f.y1], ["L", f.x2, f.y2], ["L", f.x1, f.y2], ["Z"]], textLeft, base, field, { element: element("modules") }));
    } else if (grid === null) {
      const gridPiece = shape("grid", 1, 2, cells.flatMap(([gx, gy]) => circlePath(gx, gy, UNLIT_R * pu)), textLeft, base, unlit, { element: element("modules") });
      if (!oneFrame) drops.push({ kind: "grid", piece: gridPiece });
      pieces.push(gridPiece);
    }

    // The word: Silkscreen pixels (the lattice above trims them to bulbs), or the fallback face.
    const textPiece: TextPiece = {
      id, kind: "text", z: 6, fromMs: from, toMs: to, text: module.text, face: FACE, sizePx: size, letterSpacingEm: grid ? SPACING : 0,
      fill, anchor: "baseline-left", language: cue.language,
      track: { x: at(textLeft), y: at(base), ...(beat?.dims.some(Boolean) ? { o: stepped(1, dim, 1, true) } : {}) },
      ...(clip ? { clip } : {}),
      ...(modulesHidden ? { stroke: { widthPx: (CELL / 2) * size, colour: housing } } : {}),
    };
    pieces.push(textPiece);

    // The lattice: the grid's rectangle in the module colour with a round hole on every cell.
    if (drawBulbs) {
      const lit = (hero ? LIT_HERO : LIT_BODY) * pu;
      const { x1, x2, y1, y2 } = reach(0.5 + LATTICE_BLEED);
      const path: PathCmd[] = [["M", x1, y1], ["L", x2, y1], ["L", x2, y2], ["L", x1, y2], ["Z"], ...cells.flatMap(([gx, gy]) => circlePath(gx, gy, lit, true))];
      const lattice = shape("dots", 2, 7, path, textLeft, base, plate, { element: element("modules") });
      if (plateColour && !oneFrame) lattice.track.colour = plateColour;
      pieces.push(lattice);
      // Masked cells (`BULB_MASKS`): an unlit bulb drawn over the lit pixel showing in the hole, above the glow (which would
      // light it again), in the shade an unlit bulb takes from its lit neighbours' glow (none when the glow is hidden). It sweeps
      // with the word, so it never shows ahead of the columns.
      if (grid.masked.length > 0) {
        const unlitBulbs = grid.masked.flatMap(([col, row]) => circlePath((col + 0.5) * pu, -(row + 0.5) * pu, lit + 0.03 * pu));
        const shade = mixColour(mixColour(plate, ink, UNLIT_ALPHA * (UNLIT_R / LIT_BODY) ** 2), fill, glowHidden ? 0 : MASK_SPILL);
        pieces.push(shape("mask", 4, 10, unlitBulbs, textLeft, base, shade, { element: element("modules"), ...(clip ? { clip } : {}) }));
      }
    }

    if (oneFrame) continue;
    // The glow: a blurred copy of the word over the lattice, so it spills around the bulbs.
    const { stroke: _stroke, ...unstroked } = textPiece;
    const glow: TextPiece = {
      ...unstroked, id: `${id}glow`, z: 8, copy: true, element: element("glow"),
      track: { x: at(textLeft), y: at(base), blur: at(GLOW_BLUR * pu), o: stepped(hero ? GLOW_HERO : GLOW, GLOW_LOW, GLOW_HIGH) },
    };
    drops.push({ kind: "glow", piece: glow });
    pieces.push(glow);
    // The key word's white-hot cores, one per lit bulb.
    if (hero && grid && drawBulbs) {
      // The cores skip masked cells only while the mask is drawn (with the modules hidden the font's own letter shows whole).
      const coreCells = modulesHidden ? [...grid.lit, ...grid.masked] : grid.lit;
      const corePiece = shape("core", 3, 9, coreCells.flatMap(([col, row]) => circlePath((col + 0.5) * pu, -(row + 0.5) * pu, CORE_R * LIT_HERO * pu)), textLeft, base, core, {
        element: element("glow"), ...(clip ? { clip } : {}),
      });
      if (blink) corePiece.track.o = stepped(1, 0, 1);
      drops.push({ kind: "core", piece: corePiece });
      pieces.push(corePiece);
    }
  }

  // The piece budget: drop glows, then cores, then unlit grids, until the cue fits (text, modules and lattices stay).
  let count = pieces.length;
  const dropped = new Set<Piece>();
  for (const kind of ["glow", "core", "grid"] as const) {
    for (const drop of drops) {
      if (count <= SCENE_PIECE_BUDGET) break;
      if (drop.kind !== kind) continue;
      dropped.add(drop.piece);
      count--;
    }
  }
  return dropped.size ? pieces.filter((piece) => !dropped.has(piece)) : pieces;
}, undefined, FIRST_LEAD);
