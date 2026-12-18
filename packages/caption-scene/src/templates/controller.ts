import { sceneCueLook } from "../input";
import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, type CaptionFontName, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { EASES, lerp, prog } from "../ease";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount } from "../frame-grid";
import { sampleFrames } from "../frames";
import { rowVisualOrder } from "../layout";
import { type SceneCapabilities, sceneCase, sceneElements } from "../look";
import { type Box, type Clip, type Frames, mixColour, type PathCmd, type Piece, type ShapePiece, type TextPiece, type Track } from "../scene";
import { pathBounds, polygonPath, polylinePath, rectPath } from "../shapes";
import { galleryScene } from "./gallery-layout";

/**
 * Controller (`samples/templates/m88-controller.js`, after Motion Array "Game Titles"): modern editorial gaming captions.
 * Spoken words are wide grotesk caps (Archivo Expanded), heavy for the main words and light for the small ones, with a dark
 * edge; each rises a few pixels into place at full opacity. The key word is a pixel face (Silkscreen Bold): a hollow word with
 * a thick light rim that builds in by hard row steps from the top just before it is spoken, then fills with electric blue row
 * by row from the bottom. A flat console-style glyph of Narriflow's own (diamond, four-point star, chevron, lightning bolt,
 * cycling by cue) pops in beside it like punctuation, and the words after the key word sit on a solid blue bar in small light
 * caps, the bar growing one word at a time. A cue without a key word stacks its words in two rows, with the glyph after the
 * first row. Rows are flush to the reading side inside a centred block. A cue leaves with a two-frame sideways jolt at full opacity, then a hard cut.
 *
 * Changes from the sample, and why:
 * - **Original glyphs.** The sample drew a real console's face-button symbols. Here the glyphs are Narriflow's own shapes,
 *   so the style imitates no console's controls; each keeps the sample's weights (a filled shape with a light rim, or a thick
 *   light stroke under a thinner blue one).
 * - **Rows from the words.** The sample put every word before the key word in one row and scaled the whole block to 860 px.
 *   Here ordinary words wrap into balanced rows by measured width inside that column at the sample's sizes (92 / 64 px, a cue
 *   without a key word 108 / 72 px); a cue without a key word still takes at least two rows, as the sample's halves did. The
 *   key word has a row of its own; the bar takes as many balanced rows as it needs (stacked plates, no gap). Only the first
 *   key word of a cue is the pixel word: the sample's structure (words, key word, bar) has one, and later key words read as
 *   heavy words on the bar.
 * - **Long words and other scripts.** A word too wide for its row shrinks to a floor (heavy 50, light and bar 40, key word
 *   64 px); below it a Latin, Greek, Cyrillic or CJK word breaks at grapheme boundaries into the fewest even parts, one row
 *   each. A joined script (Devanagari, Arabic) never breaks: it shrinks. Rows, the key word's box and the bar plates grow to
 *   the measured ink, so a fallback face sits inside them. Right-to-left cues run flush right, the glyph goes on the mirrored
 *   side, the chevron and the bolt mirror and the bar grows from the right.
 * - **The key word's rim is the word.** The sample drew a filled dark word with a light text stroke. Here the word piece is
 *   the hollow rim (outline only, kept by a Scene Look outline) and the dark interior is a copy under it, so hiding the
 *   template outline never leaves a dark word on the footage. The interior is the edge colour with 7% of the blue (the
 *   sample's #0B1230 beside its #0A0E1F edge).
 * - **Steps on painted frames.** The row build uses the painted frames before the onset (at least two, else the word appears
 *   whole), complete on the onset frame; the blue fill keeps the sample's six rows and eased timing but steps on export
 *   frames over the measured ink (the sample's line box put its first row under the baseline, where nothing showed).
 *   A cue that opens on its key word shows the whole outline on its first frame, as in the sample's last round.
 * - **Real speech handoff.** The jolt plays on the last two painted frames after the last word has read for 150 ms, only
 *   when the cue has them; otherwise the cue cuts on the frame the next one paints. The glyph pops 60 ms (90 ms without a key
 *   word) after its word's onset as in the sample, earlier on a short cue so it stays at least 167 ms (never before its word's
 *   first frame), else it is not drawn. A bar plate that would paint on one frame is drawn still and named as a part of its word.
 * - **Row build fractions.** The sample's three steps covered its padded box, so the first showed only padding; here the
 *   steps divide the rimmed ink.
 * - **Colours as received.** Words must read on their edge, and the bar text and rims on the blue (3:1), else the style's own
 *   colours are used. Without the bar, its words take the grotesk edge and shadow.
 *
 * Extra beats from the sample kept on every cue: the glyph's spring pop with a quarter turn, the stepped bar growth per word,
 * and the cue-exit jolt.
 */

export const CONTROLLER_DEMO: DemoScript = {
  lines: [
    "stop:b waiting:b ready:h@500 is:m a:m myth:b",
    "play:b it:m like:m you:b mean:b it:m",
    "fear:h@470 is:m just:m noise:b",
    "one:b more:b round:h@520",
    "no:b excuses:b",
  ],
  options: { rate: 190, gap: 30, cueGap: 420, tail: 300, lead: 300 },
};

const HEAVY = "Archivo Expanded ExtraBold" as const satisfies CaptionFontName;
const LIGHT = "Archivo Expanded Regular" as const satisfies CaptionFontName;
const PIXEL = "Silkscreen Bold" as const satisfies CaptionFontName;
const ANCHOR = 1290;
const LEAD = 80;

/** Type sizes, sample px: words before the key word, a cue without a key word, the key word, the bar. */
const BODY = 92;
const MINOR = 64;
const SOLO = 108;
const SOLO_MINOR = 72;
const HERO = 150;
const BAR_FS = 64;
const FLOOR = { heavy: 50, light: 40, hero: 64, bar: 40 } as const;
/** A cue may be this wide, sample px (the sample's block). */
const COLUMN = 860;
/** Letter spacing, em. */
const SPACING = { heavy: -0.01, light: 0.01, hero: 0.02, bar: 0.04 } as const;
/** The dark edge outside a grotesk word and the light rim outside the key word, em (the sample's 0.11 and 0.075 em CSS strokes). */
const EDGE = 0.055;
const RIM = 0.0375;
/** The key word's box padding, em (16 px at 150). */
const HERO_PAD = 16 / HERO;
/** Between words (ink to ink, about the sample's 0.28 em margin), between rows, and above the bar, sample px. */
const WORD_GAP = 0.28;
const ROW_GAP = 10;
const BAR_TOP = 8;
const BAR_GAP = 22;
const BAR_PAD_X = 26;
const BAR_PAD_TOP = 12;
const BAR_PAD_BOTTOM = 10;
/** The CSS line box with line height 1: the baseline's depth from its top, em (Archivo and Silkscreen). */
const LINE_ABOVE = 0.845;
const PIXEL_ABOVE = 0.875;
/** The grotesk words' soft drop shadow (the sample's `0 0.05em 0.16em rgba(0,0,0,.5)`). */
const SHADOW = "#000000";
const SHADOW_DY = 0.05;
const SHADOW_BLUR = 0.08;
const SHADOW_ALPHA = 0.5;
/** Glyph size: a share of the key word's size, or sample px beside a cue without one; and its gap to the word, sample px at 150. */
const GLYPH_HERO = 0.64;
const GLYPH_SOLO = SOLO * 0.88;
const GLYPH_GAP_HERO = 18;
const GLYPH_GAP_ROW = 26;
const GLYPHS = ["diamond", "star", "chevron", "bolt"] as const;
type GlyphKind = (typeof GLYPHS)[number];

const ENTER_MS = 220;
const RISE = 18;
const BAR_RISE = 20;
const FILL_DELAY = 30;
const FILL_MS = 320;
const FILL_ROWS = 6;
const GLYPH_DELAY_HERO = 60;
const GLYPH_DELAY = 90;
const GLYPH_MS = 260;
/** A glyph that cannot stay this long is not drawn (it would read as a flash at phone size). */
const GLYPH_MIN_MS = 167;
const GLYPH_TURN = -70;
const JOLT = 7;
/** Most parts one token may break into; the per-cue piece estimate (with every look on) stays under this. */
const MAX_PARTS = 8;
/** Cue scales tried before a row is added (the sample shrank its block to the column instead of wrapping). */
const SCALES = [1, 0.94, 0.88] as const;
const PIECE_LIMIT = 146;

const ELEMENTS = sceneElements([
  { id: "bar", label: "Phrase bar" },
  { id: "glyphs", label: "Button glyphs" },
]);
const { element } = ELEMENTS;

export const CONTROLLER_CAPABILITIES: SceneCapabilities = {
  faces: [
    { id: "text", label: "Text font", faces: [HEAVY, LIGHT] },
    { id: "hero", label: "Key word font", faces: [PIXEL] },
  ],
  elements: ELEMENTS.elements,
  colours: { primary: "Words, rims and bar text", highlight: "Key word fill, glyphs and bar", accent: "Word edges" },
};

/** Scripts a word may be broken in (grapheme by grapheme) when it is wider than its row at the floor. */
const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{M}ー]+$/u;

type Kind = "solo" | "lead" | "hero" | "bar";

interface Style {
  readonly face: CaptionFontName;
  readonly base: number;
  readonly floor: number;
  readonly spacing: number;
  /** Footprint beyond the advance on each side, em (edge or rim plus padding). */
  readonly side: number;
}

interface Cell {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly kind: Kind;
  readonly style: Style;
  /** Type size, sample px. */
  readonly size: number;
  /** Advance and ink (relative to the baseline), sample px. */
  readonly advance: number;
  readonly inkTop: number;
  readonly inkBottom: number;
  /** Footprint width (advance plus edges, rim, padding), sample px. */
  readonly foot: number;
}

interface Row {
  readonly kind: "words" | "hero" | "bar";
  readonly cells: Cell[];
  glyph: "start" | "end" | null;
  glyphSize: number;
  glyphGap: number;
  gap: number;
  w: number;
  above: number;
  below: number;
  top: number;
  baseline: number;
  /** The glyph's centre below the baseline, sample px (negative: above it). */
  glyphY: number;
}

/**
 * The glyph's outline as drawn at unit size (a 100 box, centred), rim (fill and stroke) and blue (fill or stroke); strokes are
 * full widths (the sample's SVG `stroke-width`), joined and capped round. Every rim stays inside 48 of the centre, so the
 * rest glyph sits in its square; the pop's reach is measured from each rim (`glyphReach`).
 */
function glyphPaths(kind: GlyphKind, mirror: boolean): { rim: { path: PathCmd[]; fill: boolean; stroke: number }; blue: { path: PathCmd[]; fill: boolean; stroke: number } } {
  const mx = (x: number) => (mirror ? -x : x);
  const solid = (path: PathCmd[]) => ({ rim: { path, fill: true, stroke: 16 }, blue: { path, fill: true, stroke: 0 } });
  if (kind === "diamond") return solid(polygonPath([[0, -40], [34, 0], [0, 40], [-34, 0]]));
  if (kind === "star") return solid(polygonPath([[0, -40], [12, -12], [40, 0], [12, 12], [0, 40], [-12, 12], [-40, 0], [-12, -12]]));
  if (kind === "chevron") {
    // Points along the reading direction.
    const chevron = polylinePath([[mx(-15), -30], [mx(15), 0], [mx(-15), 30]]);
    return { rim: { path: chevron, fill: false, stroke: 28 }, blue: { path: chevron, fill: false, stroke: 15 } };
  }
  return solid(polygonPath([[mx(-5), -40], [mx(21), -40], [mx(8), -8], [mx(23), -8], [mx(-13), 40], [mx(-5), 6], [mx(-23), 6]]));
}

const glyphScale = (p: number) => Math.max(0.001, EASES.spring(p));
const glyphTurn = (p: number) => lerp(GLYPH_TURN, 0, EASES.out(p));

/** The glyph's largest half extents through its pop, shares of its size: its rim box scaled and turned about its centre. */
const reachCache = new Map<GlyphKind, { hx: number; hy: number }>();
function glyphReach(kind: GlyphKind): { hx: number; hy: number } {
  let hit = reachCache.get(kind);
  if (!hit) {
    const { rim } = glyphPaths(kind, false);
    const b = pathBounds(rim.path);
    const r = rim.stroke / 2 + 1;
    const corners = [[b.x1 - r, b.y1 - r], [b.x2 + r, b.y1 - r], [b.x2 + r, b.y2 + r], [b.x1 - r, b.y2 + r]] as const;
    let hx = 0;
    let hy = 0;
    for (let k = 0; k <= 200; k++) {
      const p = k / 200;
      const s = glyphScale(p);
      const a = (glyphTurn(p) * Math.PI) / 180;
      for (const [x, y] of corners) {
        hx = Math.max(hx, Math.abs(s * (x * Math.cos(a) - y * Math.sin(a))));
        hy = Math.max(hy, Math.abs(s * (x * Math.sin(a) + y * Math.cos(a))));
      }
    }
    hit = { hx: hx / 100, hy: hy / 100 };
    reachCache.set(kind, hit);
  }
  return hit;
}

/** Contiguous rows of `widths` with `gap` between, the fewest (at least `minRows`) that fit `limit(row)`, as even as they can be. */
function partition(widths: readonly number[], gap: number, limit: (row: number) => number, minRows: number): number[][] {
  const n = widths.length;
  if (n === 0) return [];
  const width = (from: number, to: number) => widths.slice(from, to).reduce((sum, w) => sum + w, 0) + gap * (to - from - 1);
  for (let k = Math.min(n, Math.max(1, minRows)); k <= n; k++) {
    const best = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY));
    const cut = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(0));
    best[0]![0] = 0;
    for (let r = 1; r <= k; r++) {
      for (let i = r; i <= n; i++) {
        for (let j = r - 1; j < i; j++) {
          const w = width(j, i);
          if (i - j > 1 && w > limit(r - 1)) continue;
          const cost = best[r - 1]![j]! + w * w;
          if (cost < best[r]![i]!) {
            best[r]![i] = cost;
            cut[r]![i] = j;
          }
        }
      }
    }
    if (!Number.isFinite(best[k]![n]!)) continue;
    const rows: number[][] = [];
    let end = n;
    for (let r = k; r >= 1; r--) {
      const start = cut[r]![end]!;
      rows.unshift(Array.from({ length: end - start }, (_, at) => start + at));
      end = start;
    }
    return rows;
  }
  return widths.map((_, at) => [at]);
}

/** Hard steps through `(time, value)` points: each value holds until just before the next time. */
function steps(points: readonly (readonly [number, number])[]): Frames {
  const out: [number, number][] = [[points[0]![0], points[0]![1]]];
  for (let i = 1; i < points.length; i++) {
    const [t, v] = points[i]!;
    if (v === out.at(-1)![1]) continue;
    out.push([t - 0.001, out.at(-1)![1]], [t, v]);
  }
  return out;
}

export const controllerProgram = galleryScene("controller", ANCHOR, (ctx) => {
  const { cue, from: windowFrom, to, bounds } = ctx.window;
  const { space, fps, input, rtl, side } = ctx;
  const u = space.u;
  const words = cue.words;
  const c = input.colours;
  const { width: cw, height: ch } = input.canvas;
  const far: Box = { x1: -cw, x2: 2 * cw, y1: -ch, y2: 2 * ch };

  // Colours as drawn: words read on their edge; bar text and rims read on the blue.
  const defaults = captionSceneMeta("controller").colours;
  const reads = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const pairOk = reads(c.primary, c.accent);
  const ink = pairOk ? c.primary : defaults.primary;
  const edge = pairOk ? c.accent : defaults.accent;
  const blue = reads(ink, c.highlight) ? c.highlight : defaults.highlight;
  const light = reads(ink, blue) ? ink : defaults.primary;
  const tinted = mixColour(edge, blue, 0.07);
  const hollow = reads(light, tinted) ? tinted : reads(light, edge) ? edge : defaults.accent;
  const barHidden = ELEMENTS.hidden(input, "bar");

  // Measurements per 100 sample px.
  const memo = new Map<string, { advance: number; inkTop: number; inkBottom: number }>();
  const metric = (text: string, style: Style) => {
    const key = `${style.face}\u0000${style.spacing}\u0000${text}`;
    let hit = memo.get(key);
    if (!hit) {
      const m = input.measure(text, style.face, 100 * u, style.spacing);
      hit = { advance: m.advance / u, inkTop: m.inkTop / u, inkBottom: m.inkBottom / u };
      memo.set(key, hit);
    }
    return hit;
  };
  const laneWidth = (bounds.x2 - bounds.x1) / u;
  const column = Math.min(COLUMN, laneWidth - 16 - 2 * JOLT);
  const heroAt = words.findIndex((word) => word.role === "hero");
  const kindOf = (at: number): Kind => (heroAt < 0 ? "solo" : at < heroAt ? "lead" : at === heroAt ? "hero" : "bar");
  const styleOf = (kind: Kind, heavy: boolean): Style => {
    if (kind === "hero") return { face: PIXEL, base: HERO, floor: FLOOR.hero, spacing: SPACING.hero, side: RIM + HERO_PAD };
    if (kind === "bar") return { face: heavy ? HEAVY : LIGHT, base: BAR_FS, floor: FLOOR.bar, spacing: SPACING.bar, side: EDGE };
    const base = kind === "solo" ? (heavy ? SOLO : SOLO_MINOR) : heavy ? BODY : MINOR;
    return { face: heavy ? HEAVY : LIGHT, base, floor: heavy ? FLOOR.heavy : FLOOR.light, spacing: heavy ? SPACING.heavy : SPACING.light, side: EDGE };
  };
  const glyphKind = GLYPHS[sceneCueLook(cue) % GLYPHS.length]!;
  const reach = glyphReach(glyphKind);
  /** The gap between a glyph and the footprint beside it, so the glyph at its largest stays clear of the ink (sample px). */
  const glyphGapFor = (size: number, gap: number, pad: number) => Math.max(gap, reach.hx * size - size / 2 - pad + 0.06 * size);
  const heroGlyphPer = GLYPH_HERO + glyphGapFor(1, GLYPH_GAP_HERO / HERO, HERO_PAD);
  const soloGlyph = GLYPH_SOLO + glyphGapFor(GLYPH_SOLO, GLYPH_GAP_ROW, 0);
  const footPer = (text: string, style: Style, kind: Kind) => metric(text, style).advance / 100 + 2 * style.side + (kind === "hero" ? heroGlyphPer : 0);

  /** A word broken into the fewest even pieces that fit `room` at `size`, never more than `cap` (then they are only even). */
  const chunks = (text: string, style: Style, kind: Kind, size: number, cap: number, room: number): string[] => {
    const parts = captionTextClusters(text);
    const pad = footPer("", style, kind);
    const split = (max: number) => {
      const out: string[] = [];
      let row = "";
      for (const g of parts) {
        if (row && metric(row + g, style).advance > max) {
          out.push(row);
          row = "";
        }
        row += g;
      }
      if (row) out.push(row);
      return out;
    };
    const max = (room / size - pad) * 100;
    const count = Math.min(cap, split(max).length);
    let lo = 0;
    let hi = Math.max(max, metric(text, style).advance + 1);
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (split(mid).length <= count) hi = mid;
      else lo = mid;
    }
    return split(hi);
  };

  /** Cells and rows for a column (sample px): the layout before it is placed. */
  const lay = (column: number) => {
    const roomOf = (kind: Kind, at: number) => (kind === "bar" ? column - 2 * BAR_PAD_X : kind === "solo" && at === 0 ? column - soloGlyph : column);
    const cellOf = (word: number, part: number, parts: number, text: string, kind: Kind, style: Style, size: number): Cell => {
      const m = metric(text, style);
      return {
        word, part, parts, text, kind, style, size,
        advance: (m.advance * size) / 100, inkTop: (m.inkTop * size) / 100, inkBottom: (m.inkBottom * size) / 100,
        foot: (m.advance * size) / 100 + 2 * style.side * size,
      };
    };

    const planCells = (cap: number): Cell[] => {
      const cells: Cell[] = [];
      words.forEach((word, at) => {
        const kind = kindOf(at);
        const style = styleOf(kind, word.role !== "minor");
        const text = sceneCase(input, word.text.normalize("NFC"), (value) => toCaptionUpperCase(value, cue.language)).normalize("NFC");
        const room = roomOf(kind, at);
        const per = footPer(text, style, kind);
        if (per * style.base <= room) {
          cells.push(cellOf(at, 0, 1, text, kind, style, style.base));
          return;
        }
        const fitted = room / per;
        if (fitted >= style.floor || !BREAKABLE.test(text)) {
          cells.push(cellOf(at, 0, 1, text, kind, style, fitted));
          return;
        }
        const pieces = chunks(text, style, kind, style.floor, cap, room);
        // At the floor or above when the pieces fit the cap; a pathological token (hundreds of letters) keeps its text in `cap` parts.
        const size = Math.min(room / Math.max(...pieces.map((piece) => footPer(piece, style, kind))), Math.max(style.floor, style.base));
        for (const [part, piece] of pieces.entries()) cells.push(cellOf(at, part, pieces.length, piece, kind, style, size));
      });
      return cells;
    };
    /** Pieces a cue draws with every look on: a grotesk word, its shadow, outline copy and shade; a key word rim, interior, fill and outline copy. */
    const estimate = (cells: readonly Cell[]) => 4 * cells.length + 2 + cells.filter((cell) => cell.kind === "bar").length;
    let partCap = MAX_PARTS;
    let cells = planCells(partCap);
    while (partCap > 1 && estimate(cells) > PIECE_LIMIT) cells = planCells(--partCap);

    // Rows, in reading order: words (or the words before the key word), the key word, the bar.
    const rows: Row[] = [];
    const newRow = (kind: Row["kind"], list: Cell[]): Row => ({ kind, cells: list, glyph: null, glyphSize: 0, glyphGap: 0, gap: 0, w: 0, above: 0, below: 0, top: 0, baseline: 0, glyphY: 0 });
    const wordRows = (kind: "solo" | "lead") => {
      const group = cells.filter((cell) => cell.kind === kind);
      if (!group.length) return;
      const base = kind === "solo" ? SOLO : BODY;
      const gap = (WORD_GAP - 2 * EDGE) * base;
      const runs: Cell[][] = [];
      for (const cell of group) {
        if (cell.parts > 1) runs.push([cell]);
        else if (runs.at(-1)?.[0]?.parts === 1) runs.at(-1)!.push(cell);
        else runs.push([cell]);
      }
      const broken = group.some((cell) => cell.parts > 1);
      for (const run of runs) {
        const first = rows.length === 0;
        const limit = (row: number) => (kind === "solo" && first && row === 0 ? column - soloGlyph : column);
        const minRows = kind === "solo" && !broken ? Math.min(2, run.length) : 1;
        for (const row of partition(run.map((cell) => cell.foot), gap, limit, minRows)) {
          const r = newRow("words", row.map((at) => run[at]!));
          r.gap = gap;
          rows.push(r);
        }
      }
      if (kind === "solo") {
        rows[0]!.glyph = "end";
        rows[0]!.glyphSize = GLYPH_SOLO;
        rows[0]!.glyphGap = glyphGapFor(GLYPH_SOLO, GLYPH_GAP_ROW, 0);
      }
    };
    wordRows("solo");
    wordRows("lead");
    const heroCells = cells.filter((cell) => cell.kind === "hero");
    heroCells.forEach((cell, at) => {
      const r = newRow("hero", [cell]);
      const glyphHere = heroAt > 0 ? at === 0 : at === heroCells.length - 1;
      if (glyphHere) {
        r.glyph = heroAt > 0 ? "start" : "end";
        r.glyphSize = GLYPH_HERO * cell.size;
        r.glyphGap = glyphGapFor(r.glyphSize, (GLYPH_GAP_HERO / HERO) * cell.size, HERO_PAD * cell.size);
      }
      rows.push(r);
    });
    const barCells = cells.filter((cell) => cell.kind === "bar");
    {
      const runs: Cell[][] = [];
      for (const cell of barCells) {
        if (cell.parts > 1) runs.push([cell]);
        else if (runs.at(-1)?.[0]?.parts === 1) runs.at(-1)!.push(cell);
        else runs.push([cell]);
      }
      for (const run of runs) {
        for (const row of partition(run.map((cell) => cell.foot), BAR_GAP, () => column - 2 * BAR_PAD_X, 1)) {
          const r = newRow("bar", row.map((at) => run[at]!));
          r.gap = BAR_GAP;
          rows.push(r);
        }
      }
    }

    // Row metrics and stacking, sample px from the block's top-left.
    let y = 0;
    rows.forEach((row, r) => {
      const content = row.cells.reduce((sum, cell) => sum + cell.foot, 0) + row.gap * (row.cells.length - 1);
      row.w = content + (row.glyph ? row.glyphGap + row.glyphSize : 0) + (row.kind === "bar" ? 2 * BAR_PAD_X : 0);
      const size = Math.max(...row.cells.map((cell) => cell.size));
      if (row.kind === "words") {
        row.above = Math.max(...row.cells.map((cell) => Math.max(LINE_ABOVE * cell.size, -cell.inkTop + EDGE * cell.size)));
        row.below = Math.max(...row.cells.map((cell) => Math.max((1 - LINE_ABOVE) * cell.size, cell.inkBottom + EDGE * cell.size)));
      } else if (row.kind === "hero") {
        row.above = HERO_PAD * size + Math.max(PIXEL_ABOVE * size, -row.cells[0]!.inkTop + RIM * size);
        row.below = HERO_PAD * size + Math.max((1 - PIXEL_ABOVE) * size, row.cells[0]!.inkBottom + RIM * size);
      } else {
        row.above = BAR_PAD_TOP + Math.max(...row.cells.map((cell) => Math.max(LINE_ABOVE * cell.size, -cell.inkTop + EDGE * cell.size)));
        row.below = BAR_PAD_BOTTOM + Math.max(...row.cells.map((cell) => Math.max((1 - LINE_ABOVE) * cell.size, cell.inkBottom + EDGE * cell.size)));
      }
      if (row.glyph) {
        // The glyph is centred on the row's ink; the row grows to hold it at its largest.
        row.glyphY = row.cells.reduce((sum, cell) => sum + (cell.inkTop + cell.inkBottom) / 2, 0) / row.cells.length;
        const hy = reach.hy * row.glyphSize + 2;
        row.above = Math.max(row.above, hy - row.glyphY);
        row.below = Math.max(row.below, row.glyphY + hy);
      }
      if (r > 0) {
        const previous = rows[r - 1]!;
        y += row.kind === "bar" ? (previous.kind === "bar" ? 0 : ROW_GAP + BAR_TOP) : ROW_GAP;
      }
      row.top = y;
      row.baseline = y + row.above;
      y += row.above + row.below;
    });
    const blockW = Math.max(...rows.map((row) => row.w));
    const blockH = y;
    return { cells, rows, blockW, blockH };
  };
  // The sample scaled its block down to the column rather than wrap; here a cue takes a slightly smaller scale only when that saves
  // a row and no word had to shrink for it (a word never goes under its floor this way).
  let s = 1;
  let laid = lay(column);
  for (const scale of SCALES.slice(1)) {
    const candidate = lay(column / scale);
    if (candidate.rows.length < laid.rows.length && candidate.cells.every((cell) => cell.parts === 1 && cell.size === cell.style.base)) {
      s = scale;
      laid = candidate;
      break;
    }
  }
  const { rows, blockW, blockH } = laid;
  const k = u * s;
  const left0 = space.x(540) - (blockW / 2) * k;
  const top0 = space.y(ANCHOR) - (blockH / 2) * k;
  const X = (x: number) => left0 + x * k;
  const Y = (v: number) => top0 + v * k;

  // Timing: entrances, the exit jolt on the last two painted frames after the reading hold.
  const exitFrames = ctx.exit ? exportFrameTimes(ctx.exitAt, to, fps) : [];
  const jolt = exitFrames.length >= 2 ? exitFrames.slice(-2) : null;
  const xTrack = (from: number, x: number): Frames => {
    if (!jolt) return [[from, x]];
    const points: [number, number][] = [[from, x]];
    for (const [t, v] of [[jolt[0]!, x + side * JOLT * u], [jolt[1]!, x - side * JOLT * u]] as const) {
      if (t <= from) points[0] = [from, v];
      else points.push([t, v]);
    }
    return steps(points);
  };
  const entrances = new Map(words.map((word) => [word, ctx.enter(word, ENTER_MS, LEAD)] as const));

  const pieces: Piece[] = [];
  const faceId = (cell: Cell) => (cell.parts > 1 ? `${ctx.id}:w${cell.word}l${cell.part}` : `${ctx.id}:w${cell.word}`);
  const glyphs: { row: Row; x: number; anchor: number }[] = [];

  for (const row of rows) {
    // Visual order of the row's cells, and the glyph's slot on the reading side.
    const order = rowVisualOrder(row.cells.map((cell) => cell.text), rtl ? "rtl" : "ltr");
    const rowLeft = rtl ? blockW - row.w : 0;
    const glyphLeft = row.glyph !== null && (row.glyph === "end") === rtl;
    let x = rowLeft + (row.kind === "bar" ? BAR_PAD_X : 0);
    if (row.glyph && glyphLeft) {
      glyphs.push({ row, x: x + row.glyphSize / 2, anchor: row.glyph === "end" ? row.cells.at(-1)!.word : row.cells[0]!.word });
      x += row.glyphSize + row.glyphGap;
    }
    const placed: { cell: Cell; centre: number }[] = [];
    order.forEach((i, k) => {
      const cell = row.cells[i]!;
      placed.push({ cell, centre: x + cell.foot / 2 });
      x += cell.foot + (k < order.length - 1 ? row.gap : 0);
    });
    if (row.glyph && !glyphLeft) glyphs.push({ row, x: x + row.glyphGap + row.glyphSize / 2, anchor: row.glyph === "end" ? row.cells.at(-1)!.word : row.cells[0]!.word });

    if (row.kind === "bar") {
      // The plate grows one word at a time from the reading side: a hard step on each word's first frame.
      const reading = [...placed].sort((a, b) => a.cell.word - b.cell.word || a.cell.part - b.cell.part);
      const first = entrances.get(words[reading[0]!.cell.word]!)!.from;
      const plateTop = Y(row.top);
      const plateH = (row.above + row.below) * k;
      const plateLeft = X(rowLeft);
      const plateW = row.w * k;
      const edgeOf = (k: number) => {
        if (k === reading.length - 1) return rtl ? far.x1 : far.x2;
        const p = reading[k]!;
        return rtl ? X(p.centre - p.cell.foot / 2 - BAR_PAD_X) : X(p.centre + p.cell.foot / 2 + BAR_PAD_X);
      };
      const travel = steps(reading.map((p, k) => [Math.max(first, entrances.get(words[p.cell.word]!)!.from), edgeOf(k)] as const));
      const oneFrame = paintedFrameCount(first, to, fps) < 2;
      const clip: Clip = rtl
        ? { x1: travel, x2: [[first, far.x2]], y1: [[first, far.y1]], y2: [[first, far.y2]] }
        : { x1: [[first, far.x1]], x2: travel, y1: [[first, far.y1]], y2: [[first, far.y2]] };
      const plate: ShapePiece = {
        id: oneFrame ? `${ctx.id}:w${reading[0]!.cell.word}l${90 + reading[0]!.cell.part}` : `${ctx.id}:bar${rows.indexOf(row)}`,
        kind: "shape", element: element("bar"), z: 2, fromMs: first, toMs: to,
        path: rectPath(0, 0, plateW, plateH), fill: { colour: blue },
        track: { x: oneFrame ? [[first, plateLeft]] : xTrack(first, plateLeft), y: [[first, plateTop]] },
        ...(oneFrame ? {} : { clip }),
      };
      pieces.push(plate);
    }

    for (const { cell, centre } of placed) {
      const word = words[cell.word]!;
      const { from, settled, motion } = entrances.get(word)!;
      const size = cell.size * k;
      const cx = X(centre);
      const baseline = Y(row.baseline);
      const id = faceId(cell);
      if (cell.kind === "hero") {
        // Hard row build from the top on the painted frames before the onset (a cue that opens on its key word shows it whole).
        const onset = exportFrameAtOrAfter(word.startMs, fps);
        const buildFrames = heroAt > 0 ? exportFrameTimes(from, onset, fps) : [];
        const boxTop = baseline + (cell.inkTop - RIM * cell.size) * k;
        const boxBottom = baseline + (cell.inkBottom + RIM * cell.size) * k;
        let clip: Clip | undefined;
        if (buildFrames.length >= 2) {
          const n = buildFrames.length;
          const edge2 = steps([...buildFrames.map((t, i) => [t, boxTop + ((i + 1) / (n + 0.5)) * (boxBottom - boxTop)] as const), [onset, far.y2]]);
          clip = { x1: [[from, far.x1]], x2: [[from, far.x2]], y1: [[from, far.y1]], y2: edge2 };
        }
        const track: Track = { x: xTrack(from, cx), y: [[from, baseline]] };
        const base = { kind: "text", fromMs: from, toMs: to, text: cell.text, face: cell.style.face, sizePx: size, letterSpacingEm: cell.style.spacing, anchor: "baseline-center", language: cue.language, track } as const;
        pieces.push({ ...base, id: `${id}in`, z: 5, fill: hollow, copy: true, ...(clip ? { clip } : {}) } satisfies TextPiece);
        pieces.push({ ...base, id, z: 6, fill: light, fillAlpha: 0, stroke: { widthPx: RIM * size, colour: light }, ...(clip ? { clip } : {}) } satisfies TextPiece);
        // The blue fill climbs row by row from the bottom after the word lands: six eased rows, stepped on painted frames.
        const inkTop = baseline + cell.inkTop * k;
        const inkBottom = baseline + cell.inkBottom * k;
        const fillStart = word.startMs + FILL_DELAY;
        const levels = exportFrameTimes(fillStart, Math.min(to, fillStart + FILL_MS + 1000 / fps + 1), fps).map((t) => [t, Math.min(FILL_ROWS, Math.floor(EASES.out(prog(t, fillStart, FILL_MS)) * FILL_ROWS + 1e-9))] as const);
        const shown = levels.filter(([, level]) => level > 0);
        if (shown.length) {
          const fillFrom = shown[0]![0];
          const y1 = steps(shown.map(([t, level]) => [t, level >= FILL_ROWS ? far.y1 : inkBottom - (level / FILL_ROWS) * (inkBottom - inkTop)] as const));
          pieces.push({
            ...base, id: `${id}fill`, z: 7, fromMs: fillFrom, fill: blue, copy: true, track: { x: xTrack(fillFrom, cx), y: [[fillFrom, baseline]] },
            clip: { x1: [[fillFrom, far.x1]], x2: [[fillFrom, far.x2]], y1, y2: [[fillFrom, far.y2]] },
          } satisfies TextPiece);
        }
        continue;
      }
      // A grotesk word (or a bar word): rises into place at full opacity.
      const bar = cell.kind === "bar";
      const rise = (bar ? BAR_RISE : RISE) * k;
      const span = Math.max(1, settled - from);
      const yTrack: Frames = motion
        ? sampleFrames((t) => baseline + (1 - EASES.outExpo(prog(t, from, span))) * rise, [from, settled], 0.2, { range: [from, to], simplify: true })
        : [[from, baseline]];
      const edged = !bar || barHidden;
      const plateBottom = Y(row.top + row.above + row.below);
      pieces.push({
        id, kind: "text", z: 6, fromMs: from, toMs: to, text: cell.text, face: cell.style.face, sizePx: size, letterSpacingEm: cell.style.spacing,
        // `light` is checked against the blue only: without the bar a word takes the ordinary pair checked against its edge.
        fill: bar && !barHidden ? light : ink, anchor: "baseline-center", language: cue.language,
        ...(edged ? { stroke: { widthPx: EDGE * size, colour: edge }, shadows: [{ dx: 0, dy: SHADOW_DY * size, blur: SHADOW_BLUR * size, colour: SHADOW, alpha: SHADOW_ALPHA }] } : {}),
        // A bar word rises from inside its plate: cut at the plate's bottom while it travels.
        ...(bar && !barHidden && motion ? { clip: { x1: [[from, far.x1]], x2: [[from, far.x2]], y1: [[from, far.y1]], y2: [[from, plateBottom]] } } : {}),
        track: { x: xTrack(from, cx), y: yTrack },
      } satisfies TextPiece);
    }
  }

  // The console button glyph: pops with a spring and a quarter turn beside its word, in the blue with a light rim.
  for (const glyph of glyphs) {
    const word = words[glyph.anchor]!;
    // After its word lands, as in the sample; earlier on a short cue so it can stay 167 ms, never before its word's first frame.
    const frames = exportFrameTimes(Math.max(windowFrom, entrances.get(word)!.from), to, fps);
    const need = Math.max(2, Math.ceil(((GLYPH_MIN_MS - 1) * fps) / 1000));
    if (frames.length < need) continue;
    const at = Math.max(frames[0]!, Math.min(word.startMs + (heroAt >= 0 ? GLYPH_DELAY_HERO : GLYPH_DELAY), frames[frames.length - need]!));
    const size = glyph.row.glyphSize * k;
    const gx = X(glyph.x);
    const gy = Y(glyph.row.baseline + glyph.row.glyphY);
    const edges = [at, at + GLYPH_MS, to];
    const scale = sampleFrames((t) => glyphScale(prog(t, at, GLYPH_MS)), edges, 0.01, { range: [at, to], simplify: true });
    const turn = sampleFrames((t) => side * glyphTurn(prog(t, at, GLYPH_MS)), edges, 0.5, { range: [at, to], simplify: true });
    const track: Track = { x: xTrack(at, gx), y: [[at, gy]], sx: scale, sy: scale, rz: turn };
    const paths = glyphPaths(glyphKind, rtl);
    const g = size / 100;
    const scaled = (path: readonly PathCmd[]): PathCmd[] =>
      path.map((cmd): PathCmd => (cmd[0] === "Z" ? cmd : cmd[0] === "C" ? ["C", cmd[1] * g, cmd[2] * g, cmd[3] * g, cmd[4] * g, cmd[5] * g, cmd[6] * g] : [cmd[0], cmd[1] * g, cmd[2] * g]));
    const layer = (suffix: string, z: number, spec: { path: PathCmd[]; fill: boolean; stroke: number }, colour: string): ShapePiece => ({
      id: `${ctx.id}:glyph${suffix}`, kind: "shape", element: element("glyphs"), z, fromMs: at, toMs: to, path: scaled(spec.path), track,
      ...(spec.fill ? { fill: { colour } } : {}), ...(spec.stroke > 0 ? { stroke: { widthPx: spec.stroke * g, colour } } : {}),
    });
    pieces.push(layer("rim", 3, paths.rim, light), layer("", 4, paths.blue, blue));
  }
  return pieces;
}, undefined, LEAD);
