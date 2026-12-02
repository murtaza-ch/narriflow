import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { EASES, type Frames, kf, prog } from "../ease";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount, sceneSampleRate } from "../frame-grid";
import { sampleFrames } from "../frames";
import type { SceneWord } from "../input";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, sceneCase, sceneElements } from "../look";
import { mixColour, type PathCmd, type Piece, type ShapePiece, type TextPiece, type Track } from "../scene";
import { arcPath } from "../shapes";
import { galleryScene } from "./gallery-layout";

/**
 * Headshot (`samples/templates/m94-headshot.js`, after Motion Array "Simple Game Titles"): shooter-HUD captions in square
 * tactical caps (Chakra Petch Bold), white with a dark edge and a soft drop. Every word snaps in with a sideways jolt: it
 * appears displaced toward the words not spoken yet, kicks back a hair, and rests. Small words are hollow: a white rim over a
 * smoked interior. The key word is the signature: it sits big on its own row, and a thin white crosshair reticle slides in
 * beside it from above, spins and contracts to lock on, then squeezes and springs back as a red hit-marker X flashes inside
 * it while the word takes a two-beat shake. The reticle never touches a letter. Cues hard-cut, as in the sample.
 *
 * Changes from the sample, and why:
 * - **No damage number.** The sample's yellow "+100" floating off the hit is dropped: a score popup implies game state the
 *   video does not have (owner rule, after Bonus's "+1" was rejected). The game feel stays in the reticle, the hit marker
 *   and the jolts. The accent slot is the dark edge instead of the score's yellow.
 * - **Rows from the words.** A cue without a key word sets its words at 128 px in balanced centred rows (the sample's one or
 *   two rows), stepping down to 110 or 95 px only when it would need more than three rows. In a cue with a key word the key
 *   word has a row of its own at up to 176 px with the reticle beside it at its reading end; the words before it stack above
 *   and the words after it below, at 80 px (0.94 or 0.88 of it when that saves a row), in balanced rows inside the text
 *   column, so the reticle's column stays free of text. The sample scaled a wide row down to the key word's width instead;
 *   Sol's taste note asked for more weight. The column is the key word's width, or up to 560 px when the other words need
 *   it and the reticle leaves room; every row aligns on the reticle's side, so text and reticle lock together as one block.
 *   Only the first key word of a cue gets the reticle; another key word keeps the big size on its own row. Rows stack by
 *   measured ink at the sample's cap gaps.
 * - **The jolt, before the onset.** The sample shows a word one frame early, displaced, and overshoots on the spoken frame.
 *   Here both beats play on the painted frames before the onset (one frame each at 24/25/30 fps, two at 60), no earlier than
 *   100 ms before it nor before the previous word's onset, so every word is opaque, whole and at rest on its first spoken
 *   frame. With fewer than two lead frames the word simply appears at rest. A cue's first word paints from the window's
 *   first frame (its jolted pose held longer), so a handoff never leaves a blank frame. The key word jolts away from the
 *   reticle; a word with a word already on screen on its jolt side (a Latin run in a right-to-left row) jolts the other way.
 * - **Reticle room as measured.** Bounds are a piece's local box turned and scaled, so the spinning reticle's box is up to
 *   1.4 times its ink. The slide starts far enough out toward its side (at least that, up to the sample's 110 px when the
 *   lane has room) that this box clears the text column on every frame, and drops from up to 150 px above as the lane
 *   allows; the block is sized and, when needed, moved away from the reticle so the box stays in the lane and the shared fit
 *   never shrinks the cue. Where a key word would have to break or a lane is too tight for the spin, the reticle slides in
 *   without the spin and the 1.25 scale. The gap to the key word (0.45 R + 18 px, the sample's 0.4 R + 14) also clears its
 *   shake and the spring after the hit.
 * - **Hit timing.** The sequence (260 ms slide, squeeze into the hit at 340 ms, spring back by 440 ms) is compressed so the
 *   hit lands within the cue. The hit marker holds 167 ms of painted frames (the sample's 150, raised so it reads at phone
 *   size) from the key word's first spoken frame on, else it is dropped and the reticle only locks on; the shake starts the
 *   frame after the onset.
 * - **Shake and hit on painted frames.** The key word's ±7 px shake steps on export frames at the render's rate. The reticle
 *   and the hit marker are filled shapes (ring, butt-ended ticks, centre dot, four diagonal strokes) with a dark rim drawn as
 *   a wider copy underneath, as in the sample; the centre dot gets the same rim.
 * - **Hollow words** are a white rim piece over a copy with the smoked interior and the dark edge, so a Scene Look outline
 *   never leaves a dark word on footage. libass draws a rim only outside the glyph, so it is 0.06 em wide (the sample's
 *   stroke is 0.06 em centred on the outline) over a 0.08 em edge, which keeps the sample's 0.02 em of dark outside it and
 *   lands within 5% of the sample's white. A word that paints once keeps that copy as a word part.
 * - **Hidden crosshair.** With the Scene Look's crosshair off, the cue drops the reticle's column and centres like a cue
 *   without a key word, and the hit marker goes with it (it would flash alone); the key word keeps its size and shake.
 * - **Long words and other scripts.** Text is capitalised for the cue's language, composed (NFC). A word too wide shrinks to a
 *   floor (64 / 56 / 96 px); below it a Latin, Greek, Cyrillic or CJK word breaks at grapheme clusters into the fewest even
 *   parts, one row each (at most 8); a joined script never breaks, it shrinks. Small words in Arabic script are drawn solid:
 *   Nastaliq's thin strokes cannot carry a rim at 80 px and read as grey marks at phone size (Devanagari's can). Right to
 *   left, rows run right to left, the column aligns right, the reticle sits at the key word's left and slides and spins
 *   mirrored.
 * - **Colours as received.** Words and the reticle take the primary, the hit marker the highlight, each kept at 3:1 on the
 *   accent (the dark edge and every rim), else the style's own colour; if an ink still fails on the user's edge, the edge
 *   resets to the style's own and both inks are chosen again. The hollow interior is cut back until the rim reads on it at 3:1.
 */

export const HEADSHOT_DEMO: DemoScript = {
  lines: [
    "aim:b for:m the:m HEAD:h@600",
    "never:b stop:b moving:b",
    "BOSS:h@560 down:b",
    "one:b shot:b one:m KILL:h@600",
    "stay:b sharp:b out:m there:b",
  ],
  options: { rate: 215, gap: 40, cueGap: 240, tail: 700, lead: 300 },
};

const FACE = "Chakra Petch" as const;
const SPACING = 0.01;

/** Sizes, sample px: words of a cue with no key word, words around a key word, the key word (largest and floor). */
const SOLO = 128;
const SOLO_FLOOR = 64;
const SUPPORT = 80;
const SUPPORT_FLOOR = 56;
const HERO_MAX = 176;
const HERO_FLOOR = 96;
const SCALES = [1, 0.86, 0.74] as const;
const SUPPORT_SCALES = [1, 0.94, 0.88] as const;
/** The caption block's width (the sample's 860) and the text column's widest when the key word is narrower. */
const COLUMN = 860;
const MIN_COL = 560;
/** Space between words of a row (em), and between rows' ink (em of the smaller row, or of the key word next to it). */
const WORD_GAP = { solo: 0.24, support: 0.26, hero: 0.26 } as const;
const ROW_GAP = { solo: 0.42, support: 0.36, hero: 0.26 } as const;
/** The cap height a row keeps even when its ink is lower (digits, punctuation). */
const CAP = 0.7;

/** The dark edge outside the glyph (the sample's 0.1 em centred stroke), the hollow rim and the edge under it, em. */
const EDGE_EM = 0.05;
const RIM_EM = 0.06;
const HOLLOW_EDGE_EM = 0.08;
/** The hollow interior: the edge seen through the sample's 32% white fill. */
const HOLLOW_TINT = 0.32;
/** The soft drop under every word (the sample's `0 0.04em 0.1em rgba(0,0,0,.6)`), em; blur as a Gaussian sigma. */
const DROP = { dy: 0.04, blur: 0.05, alpha: 0.6 } as const;
const DROP_INK = "#000000";

/** The jolt: displacement (em, at most 30 px), the kick back (share of it), one beat's length (the sample's one frame). */
const JOLT = { em: 0.2, max: 30, back: 0.22, beatMs: 34 } as const;
const LEAD = 100;

/** The reticle, shares of its ring radius R (half the key word's size) unless px. */
const RET = { r: 0.5, half: 1.3, tick: 0.62, sw: 0.075, swMin: 4, rimPx: 3, dot: 0.05, dotMin: 3, gap: 0.45, gapPx: 18 } as const;
/** Its entrance: start scale, squeeze, slide, hit and settle times (ms after it starts), spin (degrees), reach and drop (px). */
const LOCK = { s0: 1.25, squeeze: 0.86, slideMs: 260, hitMs: 340, settleMs: 440, spin: 70, reach: 110, drop: 150 } as const;
/** The hit marker: four diagonal strokes from r0 to r1 (shares of R), red and rim widths, hold and pop. */
const HIT = { r0: 0.14, r1: 0.46, w: 0.11, rim: 0.2, ms: 167, pop: 1.35, popMs: 60 } as const;
const SHAKE_PX = 7;

const MAX_PARTS = 8;
const MAX_ITEMS = 24;

const ELEMENTS = sceneElements([
  { id: "reticle", label: "Crosshair" },
  { id: "hit", label: "Hit marker" },
]);
const { element } = ELEMENTS;

export const HEADSHOT_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words and crosshair", highlight: "Hit marker", accent: "Dark edge" },
};

/** Nastaliq strokes are too thin to carry a rim at body size: small words in Arabic script are drawn solid. */
const ARABIC = /\p{Script=Arabic}/u;
const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{S}\p{M}ー]+$/u;

type Kind = "solo" | "support" | "hero";
type Pt = readonly [number, number];

interface Item {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly kind: Kind;
  readonly hollow: boolean;
  /** Size, sample px. */
  readonly size: number;
  readonly adv: number;
  readonly inkTop: number;
  readonly inkBottom: number;
}

const jolt = (size: number) => Math.min(JOLT.max, JOLT.em * size);
const radiusOf = (size: number) => RET.r * size;
const gapOf = (size: number) => RET.gap * radiusOf(size) + RET.gapPx;
/** Clearance the reticle keeps from the text column during its slide: the last word of a row may jolt toward it. */
const SLIDE_CLEAR = JOLT.em * SUPPORT + 8;

/** Half the reticle's box during the slide at progress `p`, as `pieceBounds` measures it (its local box turned and scaled). */
function slideHalf(R: number, p: number, spin: boolean): number {
  const half = RET.half * R;
  if (!spin) return half;
  const a = (LOCK.spin * (1 - p) * Math.PI) / 180;
  return (LOCK.s0 - (LOCK.s0 - 1) * p) * half * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
}
/** How far out the slide must start (sample px) so the turned, scaled box clears the text column, and how far past the resting box it then reaches. */
const slideMemo = new Map<string, { reach: number; right: number }>();
function slideRoom(R: number, gap: number, spin: boolean): { reach: number; right: number } {
  const key = `${R}:${gap}:${spin}`;
  let hit = slideMemo.get(key);
  if (!hit) {
    const half = RET.half * R;
    let reach = 0;
    for (let k = 0; k < 99; k++) reach = Math.max(reach, (slideHalf(R, k / 100, spin) - (gap + half) + SLIDE_CLEAR) / (1 - k / 100));
    hit = { reach, right: reachPast(R, reach, spin) };
    slideMemo.set(key, hit);
  }
  return hit;
}
/** How far past the resting box the slide's box reaches when it starts `reach` out (the spring after the hit overshoots ~1.5%). */
function reachPast(R: number, reach: number, spin: boolean): number {
  let right = 0.015 * RET.half * R;
  for (let k = 0; k <= 100; k++) right = Math.max(right, reach * (1 - k / 100) + slideHalf(R, k / 100, spin) - RET.half * R);
  return right;
}

/** A polygon's points wound clockwise on screen (positive area with y down), so overlapping parts of one path add up. */
function clockwise(points: Pt[]): Pt[] {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i]!;
    const [x2, y2] = points[(i + 1) % points.length]!;
    area += x1 * y2 - x2 * y1;
  }
  return area >= 0 ? points : points.slice().reverse();
}
const loop = (points: Pt[]): PathCmd[] => [["M", points[0]![0], points[0]![1]], ...points.slice(1).map(([x, y]) => ["L", x, y] as const), ["Z"]];
/** A bar from `a` to `b` (butt ends), `w` wide. */
function bar(a: Pt, b: Pt, w: number): Pt[] {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const nx = (-(b[1] - a[1]) / len) * (w / 2);
  const ny = ((b[0] - a[0]) / len) * (w / 2);
  return clockwise([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]);
}

/** A circle as four Bézier arcs, wound with the bars (positive area on screen) or against them (a hole). */
const arcCircle = (r: number, hole = false): PathCmd[] => [...arcPath(0, 0, r, 0, hole ? -360 : 360), ["Z"]];

/** The reticle, centred on (0, 0), canvas px: ring, four ticks crossing it, centre dot, every stroke grown by `grow` a side. */
function reticlePath(R: number, sw: number, dot: number, grow: number): PathCmd[] {
  const ticks = ([[0, -1], [0, 1], [-1, 0], [1, 0]] as const).map(([dx, dy]) => bar([dx * RET.tick * R, dy * RET.tick * R], [dx * RET.half * R, dy * RET.half * R], sw + 2 * grow));
  return [...arcCircle(R + sw / 2 + grow), ...arcCircle(Math.max(0, R - sw / 2 - grow), true), ...ticks.flatMap(loop), ...arcCircle(dot + grow)];
}

/** The hit marker's four diagonal strokes, centred on (0, 0), canvas px. */
function hitPath(R: number, w: number): PathCmd[] {
  return ([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).flatMap(([dx, dy]) => loop(bar([dx * HIT.r0 * R, dy * HIT.r0 * R], [dx * HIT.r1 * R, dy * HIT.r1 * R], w)));
}

/** A step track: `rest` from `from`, each entry's value from its painted frame on; a change lands halfway before that frame. */
function steps(from: number, first: number, changes: readonly (readonly [number, number])[], rate: number): Frames {
  const frames: [number, number][] = [[from, first]];
  let value = first;
  for (const [at, next] of changes) {
    if (next === value) continue;
    const cut = Math.max(from, at - 500 / rate);
    frames.push([cut, value], [cut, next]);
    value = next;
  }
  return frames;
}

export const headshotProgram = galleryScene("headshot", 1290, (ctx) => {
  const { cue, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const rate = sceneSampleRate(fps);
  const c = input.colours;
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";
  const side = rtl ? -1 : 1;

  // Colours as drawn: words, reticle and hit marker all sit on the edge colour (word edge, reticle rim, hit rim). Each ink is
  // the user's when it reads at 3:1 on the edge, else the style's own; when either ink still fails on the user's edge, the
  // edge resets to the style's own and both inks are chosen again against it.
  const defaults = captionSceneMeta("headshot").colours;
  const reads = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const inksOn = (rim: string) => ({ ink: reads(c.primary, rim) ? c.primary : defaults.primary, hitInk: reads(c.highlight, rim) ? c.highlight : defaults.highlight });
  let edge = c.accent;
  let { ink, hitInk } = inksOn(edge);
  if (!reads(ink, edge) || !reads(hitInk, edge)) {
    edge = defaults.accent;
    ({ ink, hitInk } = inksOn(edge));
  }
  let tint = HOLLOW_TINT;
  while (tint > 0 && !reads(ink, mixColour(edge, ink, tint))) tint = Math.max(0, tint - 0.02);
  const smoke = mixColour(edge, ink, tint);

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
  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)).normalize("NFC"));
  const laneWidth = (bounds.x2 - bounds.x1) / u;
  const column = Math.max(160, Math.min(COLUMN, laneWidth - 20));
  const target = words.findIndex((word) => word.role === "hero");
  const heroes = words.flatMap((word, w) => (word.role === "hero" ? [w] : []));

  /** Footprint width per px of size: the advance and the dark edge both sides. */
  const footPer = (text: string) => metric(text).advance / 100 + 2 * HOLLOW_EDGE_EM;
  const chunks = (text: string, size: number, room: number, cap: number): string[] => {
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
    const limit0 = (room / size - 2 * HOLLOW_EDGE_EM) * 100;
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
    return {
      word: w, part, parts, text, kind, hollow: kind !== "hero" && words[w]!.role === "minor" && !ARABIC.test(texts[w]!), size,
      adv: (m.advance * size) / 100, inkTop: (m.inkTop * size) / 100, inkBottom: (m.inkBottom * size) / 100,
    };
  };
  /** A word at `base` inside `room`: shrunk to its floor, then broken at clusters (a joined script only shrinks). */
  const itemsOf = (w: number, kind: Kind, base: number, floor: number, room: number | ((size: number) => number), cap: number): Item[] => {
    const text = texts[w]!;
    const roomAt = typeof room === "number" ? () => room : room;
    const fits = (pieces: readonly string[], size: number) => Math.max(...pieces.map(footPer)) * size <= roomAt(size);
    /** The largest size up to `top` at which the pieces fit (rooms shrink as sizes grow). */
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
    const pieces = chunks(text, floor, roomAt(floor), cap);
    const size = largest(pieces, Math.min(base, floor));
    return pieces.map((piece, part) => make(w, part, pieces.length, piece, kind, size));
  };

  // ---- Sizes and rows. ----
  // With the crosshair hidden its column is not reserved: the cue centres like one without a key word, and no hit marker flashes.
  const reticleOn = !ELEMENTS.hidden(input, "reticle");
  /** Room for key word text beside the reticle: the resting block within the column, and with the key word's jolt and the
   * reticle's slide (its box turned and scaled) within the lane. */
  const heroRoom = (size: number, spin: boolean) => {
    if (!reticleOn) return Math.min(column, laneWidth - 8 - 2 * jolt(size));
    const R0 = radiusOf(size);
    const g = gapOf(size);
    return Math.min(column, laneWidth - 8 - jolt(size) - slideRoom(R0, g, spin).right) - g - 2 * RET.half * R0;
  };
  interface Plan {
    readonly items: Item[];
    readonly rows: Item[][];
    readonly colW: number;
    readonly spin: boolean;
  }
  const planAt = (scale: number, cap: number, spin: boolean): Plan => {
    const room = (size: number) => heroRoom(size, spin);
    const items: Item[] = [];
    const rows: Item[][] = [];
    const runs = (run: Item[], gapEm: number, width: number) => {
      if (!run.length) return;
      const widths = run.map((it) => it.adv + 2 * HOLLOW_EDGE_EM * it.size);
      for (const row of balancedRows(widths, gapEm * run[0]!.size, width)) rows.push(row.map((at) => run[at]!));
    };
    if (target < 0) {
      const size = SOLO * scale;
      const width = column - (1 + JOLT.back) * jolt(size);
      let run: Item[] = [];
      words.forEach((_, w) => {
        const own = itemsOf(w, "solo", size, Math.min(size, SOLO_FLOOR), width, cap);
        items.push(...own);
        if (own.length > 1) {
          runs(run, WORD_GAP.solo, width);
          run = [];
          for (const it of own) rows.push([it]);
        } else run.push(own[0]!);
      });
      runs(run, WORD_GAP.solo, width);
      return { items, rows, colW: column, spin };
    }
    // The key word's size: the largest that fits every key word beside the reticle, else the floor.
    let heroFs = HERO_MAX;
    while (heroFs > HERO_FLOOR && heroes.some((w) => footPer(texts[w]!) * heroFs > room(heroFs))) heroFs -= 4;
    heroFs = Math.max(heroFs, HERO_FLOOR);
    const heroItems = new Map(heroes.map((w) => [w, itemsOf(w, "hero", heroFs, HERO_FLOOR, room, cap)] as const));
    const heroWidth = Math.max(...[...heroItems.values()].flat().map((it) => it.adv + 2 * HOLLOW_EDGE_EM * it.size));
    const targetSize = heroItems.get(target)![0]!.size;
    const supportNatural = words.reduce((sum, word, w) => (word.role === "hero" ? sum : sum + footPer(texts[w]!) * SUPPORT + WORD_GAP.support * SUPPORT), -WORD_GAP.support * SUPPORT);
    const colW = Math.max(heroWidth, Math.min(MIN_COL, room(targetSize), Math.max(0, supportNatural)));
    // The words around the key word: at 80 px, or 0.94 / 0.88 of it when that saves a row.
    const supportAt = (k: number) => {
      const out: Item[] = [];
      const rowsOut: Item[][] = [];
      let run: Item[] = [];
      const flush = () => {
        if (!run.length) return;
        const widths = run.map((it) => it.adv + 2 * HOLLOW_EDGE_EM * it.size);
        for (const row of balancedRows(widths, WORD_GAP.support * run[0]!.size, colW)) rowsOut.push(row.map((at) => run[at]!));
        run = [];
      };
      words.forEach((word, w) => {
        const own = word.role === "hero" ? heroItems.get(w)! : itemsOf(w, "support", SUPPORT * k, Math.min(SUPPORT * k, SUPPORT_FLOOR), colW, cap);
        out.push(...own);
        if (word.role === "hero" || own.length > 1) {
          flush();
          for (const it of own) rowsOut.push([it]);
        } else run.push(own[0]!);
      });
      flush();
      return { items: out, rows: rowsOut };
    };
    const ladder = SUPPORT_SCALES.map(supportAt);
    const fewest = Math.min(...ladder.map((option) => option.rows.length));
    const chosen = ladder.find((option) => option.rows.length === fewest)!;
    items.push(...chosen.items);
    rows.push(...chosen.rows);
    return { items, rows, colW, spin };
  };
  let cap = MAX_PARTS;
  const planned = (scale: number, spin = true) => {
    let plan = planAt(scale, cap, spin);
    while (cap > 1 && plan.items.length > MAX_ITEMS) plan = planAt(scale, --cap, spin);
    return plan;
  };
  let plan = planned(SCALES[0]);
  // A key word that would have to shrink under its floor or break to leave room for the spin gets a plain slide instead.
  const squeezed = (option: Plan) => option.items.some((it) => it.kind === "hero" && (it.parts > 1 || it.size < HERO_FLOOR - 0.01));
  if (target >= 0 && squeezed(plan)) plan = planned(SCALES[0], false);
  if (target < 0) {
    for (const scale of SCALES) {
      plan = planned(scale);
      if (plan.rows.length <= 3) break;
    }
  }
  const { items, rows, colW } = plan;
  const targetItems = items.filter((it) => it.word === target);
  const targetLast = targetItems.at(-1);
  const R = targetLast && reticleOn ? radiusOf(targetLast.size) : 0;
  const gap = targetLast && reticleOn ? gapOf(targetLast.size) : 0;

  // ---- Placement, sample px relative to the block's centre: x across, y the baseline. ----
  // The resting block (text column, gap, reticle) is centred, then moved away from the reticle as far as its slide needs.
  const blockW = target < 0 ? 0 : colW + gap + 2 * RET.half * R;
  const slideRight = targetLast && reticleOn ? slideRoom(R, gap, plan.spin).right : 0;
  const lane = laneWidth - 8;
  const shift = targetLast && reticleOn ? Math.max(0, Math.min(blockW / 2 + slideRight - lane / 2, lane / 2 - blockW / 2 - jolt(targetLast.size))) : 0;
  const reticleX = side * (blockW / 2 - RET.half * R - shift);
  const colLeft = (rtl ? -blockW / 2 + 2 * RET.half * R + gap : -blockW / 2) - side * shift;
  const colRight = colLeft + colW;
  const pos = new Map<Item, { x: number; y: number }>();
  const above = (row: Item[]) => Math.max(...row.map((it) => Math.max(-it.inkTop, CAP * it.size)));
  const below = (row: Item[]) => Math.max(0, ...row.map((it) => it.inkBottom));
  const rowGap = (a: Item[], b: Item[]) => {
    const ka = a[0]!;
    const kb = b[0]!;
    if (ka.kind === "hero" || kb.kind === "hero") return ROW_GAP.hero * Math.max(ka.kind === "hero" ? ka.size : 0, kb.kind === "hero" ? kb.size : 0);
    return ROW_GAP[ka.kind] * Math.min(ka.size, kb.size);
  };
  let y = 0;
  rows.forEach((row, r) => {
    y += r === 0 ? above(row) : below(rows[r - 1]!) + rowGap(rows[r - 1]!, row) + above(row);
    const order = rowVisualOrder(row.map((it) => it.text), rtl ? "rtl" : "ltr");
    const wordGap = WORD_GAP[row[0]!.kind] * row[0]!.size;
    const widths = order.map((i) => row[i]!.adv + 2 * HOLLOW_EDGE_EM * row[i]!.size);
    const width = widths.reduce((sum, w) => sum + w, 0) + wordGap * (order.length - 1);
    // A cue without a key word centres its rows; with one, every row aligns on the reticle's side, so text and reticle lock as one block.
    let x = target < 0 || !reticleOn ? -width / 2 : rtl ? colLeft : colRight - width;
    order.forEach((i, k) => {
      pos.set(row[i]!, { x: x + widths[k]! / 2, y });
      x += widths[k]! + wordGap;
    });
  });
  const textH = y + below(rows.at(-1)!);
  // A word jolts toward the words not spoken yet: toward the reading end unless a word already on screen sits there in its
  // row (a Latin run inside a right-to-left row), then the other way, else not at all. The key word jolts away from the reticle.
  const visualRows = rows.map((row) => [...row].sort((a, b) => pos.get(a)!.x - pos.get(b)!.x));
  const joltSide = (it: Item): number => {
    if (it.word === target) return -side;
    const row = visualRows.find((r) => r.includes(it))!;
    const at = row.indexOf(it);
    const free = (dir: number) => {
      const next = row[at + dir];
      return !next || next.word > it.word;
    };
    return free(side) ? side : free(-side) ? -side : 0;
  };
  const ox = space.x(540);
  const oy = space.y(1290) - (textH / 2) * u;
  const world = (p: { x: number; y: number }): Pt => [ox + p.x * u, oy + p.y * u];

  // ---- Timing. ----
  const frame = 1000 / rate;
  const beat = Math.max(1, Math.round((JOLT.beatMs * rate) / 1000));
  /** When a word appears and its jolt frames: both beats on the painted frames before its onset, else it appears at rest. */
  const entranceOf = (word: SceneWord, w: number) => {
    const onset = exportFrameAtOrAfter(word.startMs, fps);
    const lo = Math.max(ctx.window.from, word.startMs - LEAD, w > 0 ? words[w - 1]!.startMs : -Infinity);
    const lead = exportFrameTimes(lo, onset, fps);
    const b = Math.min(beat, Math.floor(lead.length / 2));
    // A cue's first word paints from the window's first frame (the outgoing cue holds until then), its jolted pose held longer.
    const opener = w === 0;
    if (b < 1) return { from: opener ? lo : (lead.at(-1) ?? lo), jolt: null };
    const first = opener ? lead[0]! : lead[lead.length - 2 * b]!;
    return { from: opener ? lo : first, jolt: { first, back: lead[lead.length - b]!, onset } };
  };

  // The reticle: starts 260 ms before the key word (never before the window). The hit marker holds 167 ms of painted frames from
  // the key word's first spoken frame on, else it is dropped; the slide is compressed to land the hit in that time.
  const holdFrames = Math.ceil((166 * rate) / 1000);
  const lock = (() => {
    if (!targetLast) return null;
    const word = words[target]!;
    const onset = exportFrameAtOrAfter(word.startMs, fps);
    const t0 = Math.max(ctx.window.from, word.startMs - LOCK.slideMs);
    const spoken = exportFrameTimes(onset, to, fps);
    const hitOn = spoken.length >= holdFrames;
    const latest = hitOn ? spoken[spoken.length - holdFrames]! : to - frame;
    const hitAt = Math.max(onset, Math.min(t0 + LOCK.hitMs, latest));
    const held = exportFrameTimes(hitAt, to, fps);
    const hitEnd = hitOn ? Math.min(to, Math.max(hitAt + HIT.ms, held[holdFrames - 1]! + frame / 2)) : hitAt;
    const k = Math.max(0, Math.min(1, (hitAt - t0) / LOCK.hitMs));
    const slide = paintedFrameCount(t0, t0 + LOCK.slideMs * k, fps) >= 2 ? LOCK.slideMs * k : 0;
    return { t0, k, slide, hitAt, hitEnd, hitOn };
  })();

  const pieces: Piece[] = [];
  items.forEach((it) => {
    const word = words[it.word]!;
    const at = pos.get(it)!;
    const [rx, ry] = world(at);
    const { from, jolt: beats } = entranceOf(word, it.word);
    const oneFrame = paintedFrameCount(from, to, fps) < 2;
    // The jolt: toward the words not spoken yet (the key word away from the reticle), a kick back, then rest on the onset.
    const dir = joltSide(it);
    const j = jolt(it.size) * u * dir;
    const changes: [number, number][] = [];
    if (beats && dir !== 0 && !oneFrame) changes.push([beats.back, rx - JOLT.back * j], [beats.onset, rx]);
    if (lock?.hitOn && it.word === target && !oneFrame) {
      const shake = exportFrameTimes(Math.max(lock.hitAt, exportFrameAtOrAfter(word.startMs, fps) + 1), to, fps);
      const b = Math.min(beat, Math.floor(shake.length / 2));
      if (b >= 1) changes.push([shake[0]!, rx + side * SHAKE_PX * u], [shake[b]!, rx - side * SHAKE_PX * u], ...(shake[2 * b] !== undefined ? [[shake[2 * b]!, rx] as [number, number]] : []));
    }
    const x = steps(from, beats && dir !== 0 && !oneFrame ? rx + j : rx, changes, rate);
    const track: Track = { x, y: [[from, ry]] };
    const id = it.parts > 1 ? `${ctx.id}:w${it.word}l${it.part}` : `${ctx.id}:w${it.word}`;
    const size = it.size * u;
    const base = { kind: "text" as const, fromMs: from, toMs: to, text: it.text, face: FACE, sizePx: size, letterSpacingEm: SPACING, anchor: "baseline-center" as const, language: cue.language, track };
    const edgeW = (it.hollow ? HOLLOW_EDGE_EM : EDGE_EM) * size;
    pieces.push({
      ...base, id: `${id}drop`, z: 1, shade: true, fill: DROP_INK, stroke: { widthPx: edgeW, colour: DROP_INK },
      origin: { dx: 0, dy: -DROP.dy * size }, track: { ...track, o: [[from, DROP.alpha]], blur: [[from, DROP.blur * size]] },
    } satisfies TextPiece);
    if (it.hollow) {
      // The smoked interior and the dark edge under the rim; a word that paints once keeps it as a still part of the word.
      const under = oneFrame ? `${ctx.id}:w${it.word}l${80 + it.part}` : `${id}in`;
      pieces.push({ ...base, id: under, z: 5, fill: smoke, stroke: { widthPx: edgeW, colour: edge }, ...(oneFrame ? {} : { copy: true }) } satisfies TextPiece);
      pieces.push({ ...base, id, z: 6, fill: ink, fillAlpha: 0, stroke: { widthPx: RIM_EM * size, colour: ink } } satisfies TextPiece);
    } else {
      pieces.push({ ...base, id, z: 6, fill: ink, stroke: { widthPx: edgeW, colour: edge } } satisfies TextPiece);
    }
  });

  // ---- The reticle and the hit marker. ----
  if (lock && targetLast && reticleOn) {
    const at = pos.get(targetLast)!;
    const centreY = at.y + (Math.min(targetLast.inkTop, -CAP * targetLast.size) + targetLast.inkBottom) / 2;
    const [cx, cy] = world({ x: reticleX, y: centreY });
    const Rpx = R * u;
    const sw = Math.max(RET.swMin, RET.sw * R) * u;
    const rim = RET.rimPx * u;
    const dot = Math.max(RET.dotMin, RET.dot * R) * u;
    const { t0, k, slide } = lock;
    // The slide starts out toward the reticle's side far enough that its turned box clears the text, further (up to the sample's
    // 110 px) when the lane has room, and drops in from above as far as the lane leaves (up to 150 px); bounds as measured.
    const roomOut = (rtl ? cx - (bounds.x1 + 4) : bounds.x2 - 4 - cx) / u - RET.half * R;
    const roomUp = (cy - (bounds.y1 + 4)) / u;
    // A lane too tight for the turned box (a second speaker's lane, a shifted cue) gets the plain slide.
    const spin = plan.spin && reachPast(R, slideRoom(R, gap, true).reach, true) <= roomOut + 0.5 && Array.from({ length: 100 }, (_, i) => slideHalf(R, i / 100, true)).every((h) => h <= roomUp);
    const need = slideRoom(R, gap, spin).reach;
    let reachS = need;
    if (reachPast(R, LOCK.reach, spin) <= roomOut) reachS = Math.max(need, LOCK.reach);
    else if (reachPast(R, need, spin) < roomOut) {
      let lo = need;
      let hi: number = LOCK.reach;
      for (let i = 0; i < 16; i++) {
        const mid = (lo + hi) / 2;
        if (reachPast(R, mid, spin) <= roomOut) lo = mid;
        else hi = mid;
      }
      reachS = lo;
    }
    let dropS: number = LOCK.drop;
    for (let i = 0; i < 99; i++) dropS = Math.min(dropS, (roomUp - slideHalf(R, i / 100, spin)) / (1 - i / 100));
    const reach = reachS * u;
    const drop = Math.max(0, dropS) * u;
    const p = (t: number) => (slide > 0 ? EASES.outExpo(prog(t, t0, slide)) : 1);
    // Slide in at 1.25, settle, then squeeze to 0.86 into the hit and spring back (only with the hit and frames to show it).
    const settled = t0 + slide;
    const squeezeIn = Math.min(80 * k, lock.hitAt - settled);
    const springOut = Math.min(100 * k, to - lock.hitAt);
    const squeeze = lock.hitOn && squeezeIn > 0 && springOut > 0 && paintedFrameCount(lock.hitAt - squeezeIn, lock.hitAt + springOut, fps) >= 3;
    const scaleFrames: Frames = [
      ...(slide > 0 && spin ? ([[t0, LOCK.s0], [settled, 1, "outExpo"]] as const) : ([[t0, 1]] as const)),
      ...(squeeze ? ([[lock.hitAt - squeezeIn, 1], [lock.hitAt, LOCK.squeeze, "out"], [lock.hitAt + springOut, 1, "outBack"]] as const) : []),
    ];
    const edges = [t0, t0 + slide, ...scaleFrames.map((f) => f[0]), lock.hitAt];
    const sample = (fn: (t: number) => number, tolerance: number) => sampleFrames(fn, edges, tolerance, { range: [t0, to], simplify: true });
    const scale = sample((t) => kf(t, scaleFrames), 0.004);
    const track: Track = slide > 0
      ? {
        x: sample((t) => cx + side * reach * (1 - p(t)), 0.3),
        y: sample((t) => cy - drop * (1 - p(t)), 0.3),
        ...(spin ? { rz: sample((t) => side * LOCK.spin * (1 - p(t)), 0.4) } : {}),
        sx: scale, sy: scale,
        o: sample((t) => Math.min(1, prog(t, t0, slide) * 5), 0.02),
      }
      : { x: [[t0, cx]], y: [[t0, cy]], sx: scale, sy: scale };
    const shape = (suffix: string, z: number, path: PathCmd[], colour: string, fromMs: number, toMs: number, own: Track, id: "reticle" | "hit"): ShapePiece => ({
      id: `${ctx.id}:w${target}${suffix}`, kind: "shape", element: element(id), z, fromMs, toMs, path, track: own, fill: { colour },
    });
    pieces.push(
      shape("ret0", 3, reticlePath(Rpx, sw, dot, rim), edge, t0, to, track, "reticle"),
      shape("ret", 4, reticlePath(Rpx, sw, dot, 0), ink, t0, to, track, "reticle"),
    );
    if (lock.hitOn) {
      const { hitAt, hitEnd } = lock;
      // The pop starts on the hit's first painted frame, so two frames fall inside its 60 ms at every rate.
      const popAt = exportFrameAtOrAfter(hitAt, fps);
      const pop: Frames = [[popAt, HIT.pop], [popAt + HIT.popMs, 1, "out"]];
      const popFrames = sampleFrames((t) => kf(t, pop), [popAt, popAt + HIT.popMs], 0.01, { range: [hitAt, hitEnd], simplify: true });
      const hitTrack: Track = { x: [[hitAt, cx]], y: [[hitAt, cy]], sx: popFrames, sy: popFrames };
      pieces.push(
        shape("hit0", 7, hitPath(Rpx, HIT.rim * Rpx), edge, hitAt, hitEnd, hitTrack, "hit"),
        shape("hit", 8, hitPath(Rpx, HIT.w * Rpx), hitInk, hitAt, hitEnd, hitTrack, "hit"),
      );
    }
  }
  return pieces;
}, undefined, LEAD);
