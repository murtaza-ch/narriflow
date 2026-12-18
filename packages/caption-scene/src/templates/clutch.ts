import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { clamp, EASES, type Frames, kf, prog } from "../ease";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount } from "../frame-grid";
import { type SceneCue, sceneCueLook } from "../input";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, sceneElements } from "../look";
import { type Box, type PathCmd, type Piece, type ShapePiece, SCENE_PIECE_BUDGET, type TextPiece, type Track } from "../scene";
import { polygonPath } from "../shapes";
import { galleryScene } from "./gallery-layout";

/**
 * Clutch (`samples/templates/m90-clutch.js`, after Motion Array "Gaming Stream Titles"): streamer brush-marker lettering
 * (Permanent Marker) in a tight, centred, staggered stack of mixed sizes: small words small, the rest medium, the key word
 * biggest. Every word carries a dark outline and a hard dark offset copy, and slams in with a quick scale-down punch from a
 * larger pose, then a short shake. The key word lands in yellow a few degrees off level, with a harder shake, and either a
 * hard yellow underline swiped in under it or an "!" with three rays bursting from its top corner, like a gamer reacting live.
 * A cue without a key word sets its last ordinary word big so the stack keeps its mixed sizes. Cues hard-cut, as in the sample.
 *
 * Changes from the sample, and why:
 * - **Rows from the words.** The sample's per-cue break table, tilt table, mark table and stagger table are gone. A key
 *   word has a row of its own; the words between key words wrap into balanced rows by their measured widths. Each row is
 *   pushed sideways by a stagger that alternates side row by row (16-36 px, from a hash of the cue). The key word's tilt
 *   (-6, +5, -7, +6 degrees) and its mark (burst, underline, underline, burst) cycle by a counter of key words across the
 *   clip, which replays the sample's demo exactly. Every key word is honoured, not only the first.
 * - **The stack from measured ink.** Rows are stacked as tightly as the painted footprints allow (outline, offset copy,
 *   rest tilt and shake amplitude, and the key word's mark), a few px apart, instead of the sample's line-box arithmetic.
 *   The whole stack shrinks (to 70% at most) only when it is taller than 640 px.
 * - **The punch.** As in the sample, each word takes the largest entrance scale (key word 2.1, small words 1.7, others 1.5)
 *   and the pivot (centre, an edge or a corner) whose turned, shaking footprint clears every word already on screen and
 *   stays inside the lane on every frame. The sample's 120 ms punch ran 50 ms into speech at any size; here the slam is
 *   done in the word's lead, which starts 100 ms before the onset (the sample's 70; the brief's limit, so every rate gets at
 *   least two painted frames of it): the word is at most 1.12x of its rest size (the product rule allows 1.15) and within
 *   3 degrees of its rest tilt on its first spoken frame (the key word's tilt rides the scale's progress, keyframe for
 *   keyframe, so every pose stays between its first and its rest footprint), opaque and in its slot, and the last of the punch eases out over
 *   the next 50 ms (two frames at 24 and 25 fps). A word whose first painted frame is its first spoken frame (a zero-lead handoff) starts at 1.12x. The
 *   punch also ends before the next word appears (one word in motion at a time) and always spans two painted frames or is
 *   dropped. The impact shake starts 60% into the punch and rides into speech (position only). A broken word does not
 *   punch and appears 70 ms early, as in the sample. No word appears before the previous word's onset (a word after one
 *   shorter than 100 ms waits for it). A word is opaque from its first frame and never smaller than its rest size.
 * - **Shake on painted frames.** The sample's shake oscillates faster than a frame, so sampling it on a frame grid aliased
 *   (at 30 fps some words barely moved). The shake is planned per painted frame instead: the sample's amplitudes (9 px key
 *   word, 3 px others, 4 px burst) and 70 ms decay, its direction turning by a golden angle each frame, on the export
 *   frames of the render's own rate, so both renderers paint the same jolt at 24, 25, 30 and 60 fps.
 * - **Outline and shadow as Scene Look roles.** The dark outline is the word's own stroke (the Look's outline replaces it);
 *   the offset copy is a `shade` piece (the Look's shadow replaces it). The sample's same-colour emboldening stroke on
 *   the face is dropped (the outline sits where it was; about 2 px at body size), and so is the blurred soft drop under the
 *   offset copy (a blur on every shaking word costs export time; the hard copy already separates the word from footage).
 * - **Marks with room.** The underline sits a little lower (clear of the offset copy, Sol's taste note) and is wiped in
 *   from the reading start (mirrored right to left); the burst sits at the key word's reading end. A burst that does not
 *   fit the column becomes an underline, and so does a number key word in a right-to-left cue (a burst at its reading
 *   end would read "!18"), and so does a key word that ends a sentence or clause (. , : ; … । ۔), which would read
 *   "FINE.!"; "?" and "!" keep the burst. The burst follows the key word's turn about its ink centre and the "!" is pushed
 *   out until its ink clears the word's turned outline, so a word tilted down at its end never covers the "!"'s dot. The
 *   stack makes room for the "!" only, never for its rays. The rays are the sample's fan when all three clear every word,
 *   mark and the lane, else the first fan swung toward the free side that does, else the sample's rays that clear when at
 *   least two do; one ray alone reads as a stray dash, so a burst draws two, three or none. Where the row above reaches over the sample's raised "!" and would push the
 *   key word down by more than 0.2 em, the "!" drops to stand just above the word's own ink ("JUST GG!" stays one tight
 *   stack); if even that opens the row, the key word takes the underline. Marks start just after the key word is spoken
 *   and are compressed into the time the cue has; with under four painted frames they appear whole, with under two they
 *   are dropped.
 * - **Long words and other scripts.** Text is drawn as spoken (Permanent Marker's lower case is its small caps; no case
 *   transform), composed (NFC). A word wider than the column shrinks to a floor; below it a Latin, Greek, Cyrillic or CJK
 *   word breaks at grapheme clusters into the fewest even parts, one row each (at most 8); a joined script never breaks,
 *   it shrinks. Rows of a right-to-left cue run right to left; the burst mirrors to the key word's left.
 * - **Colours as received.** Words take the primary, the key word and its marks the highlight, each kept at 3:1 on the
 *   accent (the outline and offset copy), else the style's own colours.
 */

export const CLUTCH_DEMO: DemoScript = {
  lines: [
    "get:b rekt:h@540",
    "that's:m a:m clean:b clutch:h@560",
    "we:m never:b quit:b again:b",
    "one:b more:b round:h@520",
    "no:m rage:b just:m gg:h@480",
  ],
  options: { rate: 235, gap: 40, cueGap: 300, tail: 520, lead: 320 },
};

const FACE = "Permanent Marker" as const;

/** Sizes, sample px: small words, ordinary words, the last ordinary word of a cue without a key word, the key word. */
const SMALL = 70;
const BODY = 116;
const BIG = 150;
const HERO = 200;
const FLOOR = { small: 50, body: 64, big: 80, hero: 100 } as const;
/** The stack's column and the widest a row of ordinary words may wrap to, sample px (the sample's x 80 to 1000). */
const COLUMN = 840;
const ROW_MAX = 600;
/** Taller than this the stack shrinks, never below MIN_FIT. */
const LOCK_H = 640;
const MIN_FIT = 0.7;
/** Space between footprints in a row and between rows, sample px. */
const GAP = 10;
const ROW_GAP = 4;
const STAGGER_MIN = 16;
const STAGGER_MAX = 36;
const MAX_PARTS = 8;
const MAX_ITEMS = 24;

/** The dark outline (outside the glyph) and the hard offset copy, shares of the word size. */
const EDGE_EM = 0.075;
const HARD_EM = 0.045;
/** The sample's word padding, a share of the size (it only spaces the marks). */
const PAD_EM = 0.04;

/** A word that punches appears this long before its onset (the brief's limit, so every rate gets at least two painted frames
 * of slam before its first spoken frame); a broken word, which does not punch, appears as early as the sample's words. */
const APPEAR = 100;
const APPEAR_STILL = 70;
/** The punch settles this long after the first spoken frame (the sample's landed 50 ms into speech). */
const SETTLE = 50;
/** The most a word may still be scaled on its first spoken frame (the product rule allows 1.15). */
const ONSET_SCALE = 1.12;
const SHAKE_MS = 300;
const SHAKE_AMP = { body: 3, hero: 9, bang: 4 } as const;
const PUNCH = { hero: 2.1, small: 1.7, body: 1.5 } as const;
/** Space kept between a punching word and the words already on screen, sample px (rows rest ROW_GAP apart). */
const PUNCH_GAP = 2;
const TILTS = [6, 5, 7, 6] as const;
const MARKS = ["burst", "swipe", "swipe", "burst"] as const;
type Mark = (typeof MARKS)[number];

/** Underline: thickness, slanted end inset, dark slab offset, gap under the offset copy, all em of the key word. */
const BAR = { h: 0.1, inset: 0.07, slab: 0.03, gap: 0.03, width: 0.96, tilt: 0.6 } as const;
/** Burst: "!" size (em of the key word), its baseline above the word's, its turn; rays as shares of the "!" size. */
const BANG = { size: 0.85, baseline: -0.254, turn: 10, top: 0.896, over: 0.06 } as const;
const RAY = { angles: [-86, -50, -14], r0: 0.62, len: 0.34, th: 0.07, shadow: 0.024, ox: 0.08, oy: 0.42 } as const;
/** The fan swung toward the free side, tried in order when the sample's fan is blocked (mirrored right to left). */
const SWUNG_FANS = [[-50, -14, 22], [-14, 22, 58]] as const;
/** A key word ending a sentence or clause takes the underline (a burst would read "FINE.!"); "?" and "!" keep the burst. */
const CLOSES = /[.,:;…।॥۔،؛。．、，；：]["'”’»)\]」』]*$/u;
/** The spring's largest value (`EASES.spring` peaks near 1.135). */
const SPRING_MAX = 1.14;
/** The most a burst's "!" may push its row down, a share of the key word's size; more takes the underline. */
const BURST_OPEN = 0.2;

const ELEMENTS = sceneElements([
  { id: "underline", label: "Key word underline" },
  { id: "burst", label: "Exclamation burst" },
]);
const { element } = ELEMENTS;

export const CLUTCH_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words", highlight: "Key word and marks", accent: "Outline and shadow" },
};

const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{S}\p{M}ー]+$/u;

/** A deterministic hash of a cue's index, a salt and its text, 0..1. */
function hash(index: number, salt: number, text: string): number {
  let h = 2166136261 ^ (index * 977 + salt * 131);
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10007) / 10007;
}

/** Key words before each cue, counted once per cue list (the tilt and mark counter). */
const counterCache = new WeakMap<readonly SceneCue[], number[]>();
function heroesBefore(cues: readonly SceneCue[]): number[] {
  let hit = counterCache.get(cues);
  if (!hit) {
    let heroes = 0;
    hit = cues.map((cue) => {
      const before = heroes;
      heroes += cue.words.filter((word) => word.role === "hero").length;
      return before;
    });
    counterCache.set(cues, hit);
  }
  return hit;
}

type Pt = readonly [number, number];
const rotate = ([x, y]: Pt, deg: number): Pt => {
  const a = (deg * Math.PI) / 180;
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
};
const add = (a: Pt, b: Pt): Pt => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const scaleBy = (a: Pt, s: number): Pt => [a[0] * s, a[1] * s];

/** The box of a local rectangle posed about `pivot` (local) placed at `at` (world), scaled and turned, grown by `grow`. */
function poseBox(rect: Box, pivot: Pt, at: Pt, s: number, deg: number, grow = 0): Box {
  const corners: Pt[] = [[rect.x1, rect.y1], [rect.x2, rect.y1], [rect.x1, rect.y2], [rect.x2, rect.y2]];
  const world = corners.map((corner) => add(at, rotate(scaleBy(sub(corner, pivot), s), deg)));
  return {
    x1: Math.min(...world.map((p) => p[0])) - grow, x2: Math.max(...world.map((p) => p[0])) + grow,
    y1: Math.min(...world.map((p) => p[1])) - grow, y2: Math.max(...world.map((p) => p[1])) + grow,
  };
}
/** The four corners of a local rectangle turned by `deg` about `pivot` (local) placed at `at` (world). */
function quad(rect: Box, pivot: Pt, at: Pt, deg: number): Pt[] {
  const corners: Pt[] = [[rect.x1, rect.y1], [rect.x2, rect.y1], [rect.x2, rect.y2], [rect.x1, rect.y2]];
  return corners.map((corner) => add(at, rotate(sub(corner, pivot), deg)));
}
/** Whether two convex quadrilaterals overlap (no edge normal separates them). */
function quadsMeet(p: readonly Pt[], q: readonly Pt[]): boolean {
  for (const poly of [p, q]) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const n: Pt = [a[1] - b[1], b[0] - a[0]];
      const pp = p.map((v) => v[0] * n[0] + v[1] * n[1]);
      const qq = q.map((v) => v[0] * n[0] + v[1] * n[1]);
      if (Math.max(...pp) <= Math.min(...qq) || Math.max(...qq) <= Math.min(...pp)) return false;
    }
  }
  return true;
}
const moveBox = (b: Box, dx: number, dy: number, k = 1): Box => ({ x1: dx + b.x1 * k, x2: dx + b.x2 * k, y1: dy + b.y1 * k, y2: dy + b.y2 * k });
const meets = (a: Box, b: Box, gap = 0) => a.x1 < b.x2 + gap && b.x1 < a.x2 + gap && a.y1 < b.y2 + gap && b.y1 < a.y2 + gap;
const unionOf = (boxes: readonly Box[]): Box => ({
  x1: Math.min(...boxes.map((b) => b.x1)), x2: Math.max(...boxes.map((b) => b.x2)),
  y1: Math.min(...boxes.map((b) => b.y1)), y2: Math.max(...boxes.map((b) => b.y2)),
});

/** The damped shake, sample px, on the `k`-th painted frame `dt` ms after it starts: the sample's 70 ms decay, its direction
 * turning by a golden angle each frame, so every frame jolts the full decayed amplitude at any frame rate. */
function shake(k: number, dt: number, amp: number, phase: number): Pt {
  if (dt < 0) return [0, 0];
  const a = amp * Math.exp(-dt / 70);
  const angle = phase + k * 2.39996;
  return [a * Math.cos(angle), a * Math.sin(angle)];
}

interface Item {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly hero: boolean;
  readonly small: boolean;
  /** Size, sample px (before the stack's fit). */
  readonly size: number;
  readonly adv: number;
  readonly inkTop: number;
  readonly inkBottom: number;
  /** Rest turn, degrees. */
  readonly rot: number;
  readonly amp: number;
  mark: Mark | null;
  /** The burst's "!" lowered to the key word's cap height (the row above crowds the sample's raised one). */
  bangLow: boolean;
}

export const clutchProgram = galleryScene("clutch", 1290, (ctx) => {
  const { cue, index, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const c = input.colours;
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";
  const side = rtl ? -1 : 1;

  // Colours as drawn: each ink at 3:1 on the outline it sits in.
  const defaults = captionSceneMeta("clutch").colours;
  const reads = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const inksOn = (edge: string) => ({ ink: reads(c.primary, edge) ? c.primary : defaults.primary, hi: reads(c.highlight, edge) ? c.highlight : defaults.highlight });
  let edge = c.accent;
  let { ink, hi } = inksOn(edge);
  if (!reads(ink, edge) || !reads(hi, edge)) {
    edge = defaults.accent;
    ({ ink, hi } = inksOn(edge));
  }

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
  const laneWidth = (bounds.x2 - bounds.x1) / u;
  const column = Math.max(120, Math.min(COLUMN, laneWidth - 24));
  const heroCount = words.filter((word) => word.role === "hero").length;
  const lastBody = heroCount ? -1 : words.reduce((last, word, w) => (word.role === "body" ? w : last), -1);
  const counter = heroesBefore(input.cues)[index] ?? 0;
  const texts = words.map((word) => word.text.normalize("NFC"));

  /** The footprint width per px of size: the advance, its outline both sides and the offset copy. */
  const footPer = (text: string) => metric(text).advance / 100 + 2 * EDGE_EM + HARD_EM;
  const chunks = (text: string, size: number, cap: number): string[] => {
    const clusters = captionTextClusters(text);
    const split = (room: number) => {
      const out: string[] = [];
      let row = "";
      for (const g of clusters) {
        if (row && metric(row + g).advance > room) {
          out.push(row);
          row = "";
        }
        row += g;
      }
      if (row) out.push(row);
      return out;
    };
    const room = (column / size - 2 * EDGE_EM - HARD_EM) * 100;
    const count = Math.min(cap, split(room).length);
    let lo = 0;
    let hi2 = Math.max(room, metric(text).advance + 1);
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi2) / 2;
      if (split(mid).length <= count) hi2 = mid;
      else lo = mid;
    }
    return split(hi2);
  };

  let heroNth = 0;
  const heroTilt = new Map<number, { tilt: number; mark: Mark }>();
  words.forEach((word, w) => {
    if (word.role !== "hero") return;
    const n = counter + heroNth++;
    heroTilt.set(w, { tilt: (n % 2 ? 1 : -1) * TILTS[n % 4]!, mark: MARKS[n % 4]! });
  });

  const itemsAt = (cap: number): Item[] => {
    const items: Item[] = [];
    words.forEach((word, w) => {
      const hero = word.role === "hero";
      const small = word.role === "minor";
      const kind = hero ? "hero" : small ? "small" : w === lastBody ? "big" : "body";
      const base = kind === "hero" ? HERO : kind === "small" ? SMALL : kind === "big" ? BIG : BODY;
      const floor = Math.min(base, FLOOR[kind]);
      const text = texts[w]!;
      const rot = hero ? heroTilt.get(w)!.tilt : ((w * 7 + sceneCueLook(cue) * 3) % 5) - 2;
      const make = (part: number, parts: number, piece: string, size: number): Item => {
        const m = metric(piece);
        return {
          word: w, part, parts, text: piece, hero, small, size, adv: (m.advance * size) / 100, inkTop: (m.inkTop * size) / 100, inkBottom: (m.inkBottom * size) / 100,
          rot: parts > 1 ? 0 : rot, amp: hero ? SHAKE_AMP.hero : SHAKE_AMP.body, mark: null, bangLow: false,
        };
      };
      const natural = footPer(text) * base;
      if (natural <= column) {
        items.push(make(0, 1, text, base));
        return;
      }
      const fitted = column / footPer(text);
      if (fitted >= floor || !BREAKABLE.test(text) || captionTextClusters(text).length < 2) {
        items.push(make(0, 1, text, fitted));
        return;
      }
      const pieces = chunks(text, floor, cap);
      const size = Math.min(column / Math.max(...pieces.map(footPer)), Math.max(floor, base));
      for (const [part, piece] of pieces.entries()) items.push(make(part, pieces.length, piece, size));
    });
    return items;
  };
  let partCap = MAX_PARTS;
  let items = itemsAt(partCap);
  while (partCap > 1 && items.length > MAX_ITEMS) items = itemsAt(--partCap);

  // ---- Local geometry, sample px, relative to an item's anchor (baseline centre). ----
  const rectOf = (it: Item): Box => {
    const e = EDGE_EM * it.size;
    const h = HARD_EM * it.size;
    return { x1: -it.adv / 2 - e, x2: it.adv / 2 + e + h, y1: it.inkTop - e, y2: it.inkBottom + e + h };
  };
  const centreOf = (it: Item): Pt => [0, (it.inkTop + it.inkBottom) / 2];
  /** The rest footprint relative to the anchor: turned about the ink centre, grown by the shake. */
  const restBox = (it: Item) => poseBox(rectOf(it), centreOf(it), centreOf(it), 1, it.rot, it.amp);

  // Marks, relative to the key word's anchor (they do not turn with the word).
  const barOf = (it: Item) => {
    const s = it.size;
    const boxW = it.adv + 2 * PAD_EM * s;
    const w = BAR.width * boxW;
    const h = BAR.h * s;
    const cy = it.inkBottom + (EDGE_EM + HARD_EM + BAR.gap) * s + h / 2;
    const angle = BAR.tilt * it.rot;
    const slab = BAR.slab * s;
    const box = poseBox({ x1: -w / 2, x2: w / 2 + slab, y1: -h / 2, y2: h / 2 + slab }, [0, 0], [0, cy], 1, angle);
    return { w, h, cy, angle, slab, inset: BAR.inset * s, box };
  };
  const bangMetric = metric("!");
  const burstOf = (it: Item, fan: readonly number[] = RAY.angles) => {
    const s = it.size;
    // The burst follows the key word's turn about its ink centre (its own 10 degrees stay screen-relative), so a word tilted
    // down at its reading end never draws its last letter's edge over the "!".
    const C: Pt = [0, (it.inkTop + it.inkBottom) / 2];
    const turned = (q: Pt): Pt => add(C, rotate(sub(q, C), it.rot));
    const bs = BANG.size * s;
    const adv = (bangMetric.advance * bs) / 100;
    const inkTop = (bangMetric.inkTop * bs) / 100;
    const inkBottom = (bangMetric.inkBottom * bs) / 100;
    const boxEdge = it.adv / 2 + PAD_EM * s;
    let bx = boxEdge + 0.02 * s;
    // Raised as in the sample, or lowered so the "!" stands BANG.over above the word's own ink top.
    const baseline = it.bangLow ? Math.max(BANG.baseline * s, it.inkTop - BANG.over * s - inkTop) : BANG.baseline * s;
    // Pushed out along the word until the "!" ink clears the word's turned outline: its dot always shows.
    const wordQuad = quad(rectOf(it), C, C, it.rot);
    const inkQuad = (x: number) => quad({ x1: -adv / 2, x2: adv / 2, y1: inkTop, y2: inkBottom }, [0, (inkTop + inkBottom) / 2], add(turned([side * (x + PAD_EM * bs + adv / 2), baseline]), [0, (inkTop + inkBottom) / 2]), side * BANG.turn);
    for (let step = 0; step < 12 && quadsMeet(inkQuad(bx), wordQuad); step++) bx += 0.02 * s;
    const anchor = turned([side * (bx + PAD_EM * bs + adv / 2), baseline]);
    const turn = side * BANG.turn;
    const e = EDGE_EM * bs;
    const hard = HARD_EM * bs;
    const rect: Box = { x1: -adv / 2 - e, x2: adv / 2 + e + hard, y1: inkTop - e, y2: inkBottom + e + hard };
    const centre: Pt = [0, (inkTop + inkBottom) / 2];
    const pivot: Pt = [-side * (adv / 2), inkBottom];
    const pivotAt = add(anchor, add(centre, rotate(sub(pivot, centre), turn)));
    const top = baseline - BANG.top * bs;
    const origin = turned([side * (bx + RAY.ox * bs), top + RAY.oy * bs]);
    const rays = fan.map((a) => {
      const angle = rtl ? 180 - a : a;
      const start = add(origin, rotate([RAY.r0 * bs, 0], angle));
      const th = RAY.th * bs;
      const len = RAY.len * bs;
      const sh = RAY.shadow * bs;
      const box = poseBox({ x1: 0, x2: len, y1: -th / 2, y2: th / 2 }, [0, 0], start, 1, angle);
      return { angle, start, th, len, sh, box: { ...box, x2: box.x2 + sh, y2: box.y2 + sh } };
    });
    const bangBox = poseBox(rect, pivot, pivotAt, SPRING_MAX, turn, SHAKE_AMP.bang);
    return { bs, adv, inkTop, inkBottom, e, hard, anchor, turn, pivot, pivotAt, rays, bangBox };
  };
  /** The mark's footprint the stack makes room for: the underline, or the burst's "!" (its rays are drawn only where they are clear). */
  const markBox = (it: Item): Box | null => (it.mark === "swipe" ? barOf(it).box : it.mark === "burst" ? burstOf(it).bangBox : null);

  // ---- Rows: every key word piece and every broken-word piece alone; ordinary words in balanced runs between them. ----
  const rowsOf: Item[][] = [];
  let run: Item[] = [];
  const flush = () => {
    if (!run.length) return;
    const widths = run.map((it) => {
      const b = restBox(it);
      return b.x2 - b.x1;
    });
    for (const row of balancedRows(widths, GAP, Math.min(ROW_MAX, column))) rowsOf.push(row.map((at) => run[at]!));
    run = [];
  };
  for (const it of items) {
    if (it.hero || it.parts > 1) {
      flush();
      rowsOf.push([it]);
    } else run.push(it);
  }
  flush();
  // The key word's mark (on the last part of a broken one): its counter's kind, a burst that does not fit becomes an underline.
  for (const it of items) {
    if (!it.hero || it.part !== it.parts - 1) continue;
    let mark = heroTilt.get(it.word)!.mark;
    if (mark === "burst") {
      const b = unionOf([restBox(it), burstOf(it).bangBox]);
      // A number in a right-to-left cue would read "!18" with the burst at its reading end.
      if (b.x2 - b.x1 > column || (rtl && !/\p{L}/u.test(it.text)) || CLOSES.test(it.text)) mark = "swipe";
    }
    it.mark = mark;
  }

  // Place items in their rows (reading order), each row centred on its stagger, kept inside the column.
  interface Placed {
    readonly it: Item;
    readonly row: number;
    x: number;
    y: number;
  }
  const boxesOf = (it: Item) => [restBox(it), ...(markBox(it) ? [markBox(it)!] : [])];
  const startSign = hash(sceneCueLook(cue), 1, texts.join(" ")) < 0.5 ? -1 : 1;
  const placeRows = (): Placed[] => {
    const placed: Placed[] = [];
    const rowY: number[] = [];
    rowsOf.forEach((row, r) => {
      const order = rowVisualOrder(row.map((it) => it.text), rtl ? "rtl" : "ltr");
      let cursor = 0;
      const here: Placed[] = [];
      for (const i of order) {
        const it = row[i]!;
        const ext = unionOf(boxesOf(it));
        const p: Placed = { it, row: r, x: cursor - ext.x1, y: 0 };
        cursor = p.x + ext.x2 + GAP;
        here.push(p);
      }
      const span = unionOf(here.flatMap((p) => boxesOf(p.it).map((b) => moveBox(b, p.x, 0))));
      const stagger = rowsOf.length > 1 ? startSign * (r % 2 ? -1 : 1) * (STAGGER_MIN + (STAGGER_MAX - STAGGER_MIN) * hash(sceneCueLook(cue), r + 2, texts.join(" "))) : 0;
      let dx = stagger - (span.x1 + span.x2) / 2;
      dx = Math.min(Math.max(dx, -column / 2 - span.x1), column / 2 - span.x2);
      for (const p of here) p.x += dx;
      // Baseline: as high as the footprints of every row above allow.
      const rowSize = Math.max(...row.map((it) => it.size));
      let y = r === 0 ? 0 : rowY[r - 1]! + 0.35 * rowSize;
      for (const p of here) {
        for (const b of boxesOf(p.it)) {
          for (const q of placed) {
            for (const a of boxesOf(q.it)) {
              const ax = moveBox(a, q.x, q.y);
              if (ax.x1 < b.x2 + p.x + GAP && b.x1 + p.x < ax.x2 + GAP) y = Math.max(y, ax.y2 + ROW_GAP - b.y1);
            }
          }
        }
      }
      for (const p of here) p.y = y;
      rowY.push(y);
      placed.push(...here);
    });
    return placed.sort((a, b) => a.it.word - b.it.word || a.it.part - b.it.part);
  };
  // A burst whose "!" opens its row (the row above reaching over it) by more than BURST_OPEN of the key word's size lowers the
  // "!" to the word's cap height, and if that still opens it, takes the underline: the stack stays tight.
  let placed = placeRows();
  for (const it of items) {
    if (it.mark !== "burst") continue;
    const yOf = () => placeRows().find((p) => p.it === it)!.y;
    it.mark = null;
    const without = yOf();
    it.mark = "burst";
    if (yOf() - without > BURST_OPEN * it.size) {
      it.bangLow = true;
      if (yOf() - without > BURST_OPEN * it.size) {
        it.bangLow = false;
        it.mark = "swipe";
      }
    }
    placed = placeRows();
  }
  const all = unionOf(placed.flatMap((p) => boxesOf(p.it).map((b) => moveBox(b, p.x, p.y))));
  const fit = Math.min(1, Math.max(MIN_FIT, LOCK_H / (all.y2 - all.y1)));
  const U = u * fit;
  const ox = space.x(540) - ((all.x1 + all.x2) / 2) * U;
  const oy = space.y(1290) - ((all.y1 + all.y2) / 2) * U;
  const world = (p: Pt): Pt => [ox + p[0] * U, oy + p[1] * U];
  const lane: Box = { x1: bounds.x1 + 4, x2: bounds.x2 - 4, y1: bounds.y1 + 4, y2: bounds.y2 - 4 };
  const inside = (b: Box) => b.x1 >= lane.x1 && b.x2 <= lane.x2 && b.y1 >= lane.y1 && b.y2 <= lane.y2;

  // ---- Timing: each word's entrance; its punch is at most ONSET_SCALE on the first spoken frame, settles SETTLE ms later, and
  // before the next word's entrance. ----
  // Never before the previous word's onset (a word under 100 ms is not followed early).
  const fromOf = placed.map((p) => {
    const start = words[p.it.word]!.startMs;
    const previous = p.it.word > 0 ? words[p.it.word - 1]!.startMs : Number.NEGATIVE_INFINITY;
    return Math.max(ctx.window.from, Math.min(start, Math.max(start - (p.it.parts === 1 ? APPEAR : APPEAR_STILL), previous)));
  });
  // The burst's rays: the sample's fan when all three clear every word, mark and the lane, else the first fan swung toward
  // the free side that does, else the sample's rays that clear when at least two do (one ray reads as a stray dash), else none.
  type Ray = ReturnType<typeof burstOf>["rays"][number];
  const raysKept = new Map<Item, Ray[]>();
  for (const p of placed) {
    if (p.it.mark !== "burst") continue;
    const others = placed.flatMap((q) => (q === p ? [] : boxesOf(q.it).map((b) => moveBox(b, q.x, q.y))));
    const own = moveBox(restBox(p.it), p.x, p.y);
    const clear = (ray: Ray) => {
      const b = moveBox(ray.box, p.x, p.y);
      return !meets(b, own, GAP) && !others.some((o) => meets(b, o, GAP)) && inside(moveBox(b, ox, oy, U));
    };
    const fans = [RAY.angles, ...SWUNG_FANS].map((fan) => burstOf(p.it, fan).rays);
    const whole = fans.find((rays) => rays.every(clear));
    const some = fans[0]!.filter(clear);
    raysKept.set(p.it, whole ?? (some.length >= 2 ? some : []));
  }
  const nextFrom = placed.map((p, i) => {
    const later = placed.findIndex((q, j) => j > i && q.it.word !== p.it.word);
    return later < 0 ? to : Math.min(to, fromOf[later]!);
  });

  // ---- The punch: the largest scale and a pivot whose posed footprint clears the words on screen and stays in the lane. ----
  const PIVOTS: readonly Pt[] = [[0.5, 0.5], [0, 0.5], [1, 0.5], [0.5, 0], [0.5, 1], [0, 0], [1, 0], [0, 1], [1, 1]];
  const obstacles: Box[] = [];
  const poses = placed.map((p, i) => {
    const it = p.it;
    const rect = rectOf(it);
    const C = centreOf(it);
    const anchorW: Pt = [p.x, p.y];
    const restBoxW = moveBox(restBox(it), p.x, p.y);
    const from = fromOf[i]!;
    const onset = exportFrameAtOrAfter(words[it.word]!.startMs, fps);
    // At least two frames of settle, so a word with no lead (a zero-lead handoff) still shows its last punch on two frames.
    const end = Math.max(from, Math.min(onset + Math.max(SETTLE, 2000 / fps), nextFrom[i]!, to));
    const motion = it.parts === 1 && paintedFrameCount(from, end, fps) >= 2;
    const want = it.hero ? PUNCH.hero : it.small ? PUNCH.small : PUNCH.body;
    const enterRot = it.rot + (it.hero ? -3 : 0);
    let s0 = 1;
    let pivot: Pt = C;
    if (motion) {
      search: for (let sc = want; sc > 1.0001; sc -= 0.04) {
        for (const [fx, fy] of PIVOTS) {
          // Pivots on the footprint's own edges, so a punch about an edge grows nothing past it.
          const P: Pt = [rect.x1 + fx * (rect.x2 - rect.x1), rect.y1 + fy * (rect.y2 - rect.y1)];
          const at = add(add(anchorW, C), rotate(sub(P, C), it.rot));
          // Scale and tilt ease together (one progress on the same keyframes), so every pose lies between its first and its rest footprint.
          const first = poseBox(rect, P, at, sc, enterRot, it.amp);
          if (obstacles.some((o) => meets(first, o, PUNCH_GAP))) continue;
          const w1 = moveBox(first, ox, oy, U);
          const w0 = moveBox(restBoxW, ox, oy, U);
          if (!inside(unionOf([w1, w0]))) continue;
          s0 = sc;
          pivot = P;
          break search;
        }
      }
    }
    obstacles.push(restBoxW);
    const mb = markBox(it);
    if (mb) obstacles.push(moveBox(mb, p.x, p.y));
    if (it.mark === "burst") {
      for (const ray of raysKept.get(it)!) obstacles.push(moveBox(ray.box, p.x, p.y));
    }
    const pivotAt = add(add(anchorW, C), rotate(sub(pivot, C), it.rot));
    // The slam in the lead, at most ONSET_SCALE on the first spoken frame, then the last of it after the onset.
    const onScale = Math.min(s0, ONSET_SCALE);
    const sc: Frames = onset <= from
      ? [[from, onScale], [end, 1, "out"]]
      : end > onset
        ? [[from, s0], [onset, onScale, "out"], [end, 1, "out"]]
        : [[from, s0], [end, 1, "out"]];
    // A punch shows on at least two painted frames (an eased tail at 1.001x is not a frame of punch), or the word appears settled.
    const visible = exportFrameTimes(from, end, fps).filter((t) => kf(t, sc) > 1.01).length >= 2;
    // The key word's tilt rides the same progress as the scale, keyframe for keyframe.
    const tiltAt = (scale: number) => it.rot + (enterRot - it.rot) * (s0 > 1 ? (scale - 1) / (s0 - 1) : 0);
    const rz: Frames = sc.map(([t, scale, ease]) => (ease ? [t, tiltAt(scale), ease] : [t, tiltAt(scale)]));
    return { from, end, motion: motion && s0 > 1 && visible, sc, rz, pivot, pivotAt, enterRot };
  });

  const pieces: Piece[] = [];
  /** Position frames: the rest point, and the shake on every painted frame of its window. */
  const shaken = (rest: Pt, start: number, amp: number, phase: number): { x: Frames; y: Frames } => {
    const stop = Math.min(start + SHAKE_MS, to);
    const frames = exportFrameTimes(start, stop, fps);
    if (frames.length < 2) return { x: [[start, rest[0]]], y: [[start, rest[1]]] };
    const x: [number, number][] = [];
    const y: [number, number][] = [];
    for (const [k, t] of frames.entries()) {
      // The decay counts from the first painted jolt, so every rate shows the full amplitude once.
      const [dx, dy] = shake(k, t - frames[0]!, amp, phase);
      x.push([t, rest[0] + dx * U]);
      y.push([t, rest[1] + dy * U]);
    }
    x.push([stop, rest[0]]);
    y.push([stop, rest[1]]);
    return { x, y };
  };

  placed.forEach((p, i) => {
    const { it } = p;
    const pose = poses[i]!;
    const { from } = pose;
    const id = it.parts > 1 ? `${ctx.id}:w${it.word}l${it.part}` : `${ctx.id}:w${it.word}`;
    const pivotW = world(pose.pivotAt);
    // The impact shake starts 60% into the punch (the sample's beat), or as a word without a punch appears.
    const shakeStart = pose.motion ? from + 0.6 * (pose.end - from) : from;
    const pos = shaken(pivotW, shakeStart, it.amp, i * 2.3);
    // The rest point at the entrance, unless the first jolt falls on it.
    const x: Frames = pos.x[0]![0] <= from ? pos.x : [[from, pivotW[0]], ...pos.x];
    const y: Frames = pos.y[0]![0] <= from ? pos.y : [[from, pivotW[1]], ...pos.y];
    const sc: Frames = pose.motion ? pose.sc : [[from, 1]];
    const rz: Frames = pose.motion && it.hero ? pose.rz : [[from, it.rot]];
    const track: Track = { x, y, sx: sc, sy: sc, rz };
    const size = it.size * U;
    const e = EDGE_EM * size;
    const hard = HARD_EM * size;
    const origin = { dx: pose.pivot[0] * U, dy: pose.pivot[1] * U };
    const base = { kind: "text" as const, fromMs: from, toMs: to, text: it.text, face: FACE, sizePx: size, letterSpacingEm: 0, anchor: "baseline-center" as const, language: cue.language, track };
    const shade: TextPiece = { ...base, id: `${id}shade`, z: 2, shade: true, fill: edge, stroke: { widthPx: e, colour: edge }, origin: { dx: origin.dx - hard, dy: origin.dy - hard } };
    const face: TextPiece = { ...base, id, z: 6, fill: it.hero ? hi : ink, stroke: { widthPx: e, colour: edge }, origin };
    pieces.push(shade, face);
  });

  // ---- Marks. ----
  const markPieces: Piece[][] = [];
  placed.forEach((p) => {
    const it = p.it;
    if (!it.mark) return;
    const own: Piece[] = [];
    const hs = Math.max(words[it.word]!.startMs, ctx.window.from);
    const anchorW: Pt = [p.x, p.y];
    if (it.mark === "swipe") {
      const bar = barOf(it);
      const start = hs + 30;
      if (paintedFrameCount(start, to, fps) < 2) return;
      const dur = Math.min(150, to - start);
      const still = paintedFrameCount(start, start + dur, fps) < 4;
      const centre = world(add(anchorW, [0, bar.cy]));
      const box = moveBox(moveBox(bar.box, p.x, p.y), ox, oy, U);
      const path = polygonPath([[-bar.w / 2, -bar.h / 2], [bar.w / 2, -bar.h / 2], [bar.w / 2 - bar.inset, bar.h / 2], [-bar.w / 2 + bar.inset, bar.h / 2]].map(([px, py]) => [px! * U, py! * U] as const));
      const canvas = input.canvas;
      const lead = rtl ? box.x2 : box.x1;
      const tail = rtl ? box.x1 : box.x2;
      const moving: Frames = still ? [[start, tail]] : [[start, lead], [start + dur, tail, "outExpo"]];
      const far = (v: number): Frames => [[start, v]];
      const clip = rtl
        ? { x1: moving, x2: far(canvas.width * 2), y1: far(-canvas.height), y2: far(canvas.height * 2) }
        : { x1: far(-canvas.width), x2: moving, y1: far(-canvas.height), y2: far(canvas.height * 2) };
      const track: Track = { x: [[start, centre[0]]], y: [[start, centre[1]]], rz: [[start, bar.angle]] };
      const slab = bar.slab * U;
      const shape = (suffix: string, z: number, colour: string, origin: { dx: number; dy: number }): ShapePiece => ({
        id: `${ctx.id}:w${it.word}${suffix}`, kind: "shape", element: element("underline"), z, fromMs: start, toMs: to, path, origin, track, clip, fill: { colour },
      });
      own.push(shape("bar0", 0, edge, { dx: -slab, dy: -slab }), shape("bar", 1, hi, { dx: 0, dy: 0 }));
    } else {
      const burst = burstOf(it);
      const avail = to - hs;
      if (avail < 60) return;
      const f = Math.min(1, avail / 300);
      const bangStart = hs + 50 * f;
      if (paintedFrameCount(bangStart, to, fps) < 2) return;
      const bangDur = 260 * f;
      const stillBang = paintedFrameCount(bangStart, bangStart + bangDur, fps) < 4;
      const scale: Frames = stillBang ? [[bangStart, 1]] : sampleSpring(bangStart, bangDur);
      const pivotW = world(add(anchorW, burst.pivotAt));
      const pos = shaken(pivotW, hs + 140 * f, SHAKE_AMP.bang, 1.3);
      const track: Track = { x: [[bangStart, pivotW[0]], ...pos.x.filter(([t]) => t > bangStart)], y: [[bangStart, pivotW[1]], ...pos.y.filter(([t]) => t > bangStart)], sx: scale, sy: scale, rz: [[bangStart, burst.turn]] };
      const bs = burst.bs * U;
      const origin = { dx: burst.pivot[0] * U, dy: burst.pivot[1] * U };
      const hard = burst.hard * U;
      const bang = { kind: "text" as const, element: element("burst"), fromMs: bangStart, toMs: to, text: "!", face: FACE, sizePx: bs, letterSpacingEm: 0, anchor: "baseline-center" as const, language: cue.language, track };
      own.push(
        { ...bang, id: `${ctx.id}:w${it.word}bang0`, z: 4, fill: edge, stroke: { widthPx: burst.e * U, colour: edge }, origin: { dx: origin.dx - hard, dy: origin.dy - hard } },
        { ...bang, id: `${ctx.id}:w${it.word}bang`, z: 5, fill: hi, stroke: { widthPx: burst.e * U, colour: edge }, origin },
      );
      // Rays with two painted frames before the cue leaves; never exactly one.
      const timed = raysKept.get(it)!.filter((_, n) => paintedFrameCount(hs + (90 + 28 * n) * f, to, fps) >= 2);
      (timed.length >= 2 ? timed : []).forEach((ray, n) => {
        const start = hs + (90 + 28 * n) * f;
        const dur = 120 * f;
        const still = paintedFrameCount(start, start + dur, fps) < 3;
        const grow: Frames = still ? [[start, 1]] : [[start, 0.02], [start + dur, 1, "outExpo"]];
        const at = world(add(anchorW, ray.start));
        const path: PathCmd[] = [["M", 0, (-ray.th / 2) * U], ["L", ray.len * U, (-ray.th / 2) * U], ["L", ray.len * U, (ray.th / 2) * U], ["L", 0, (ray.th / 2) * U], ["Z"]];
        const sh = ray.sh * U;
        const shape = (suffix: string, z: number, colour: string, dx: number): ShapePiece => ({
          id: `${ctx.id}:w${it.word}ray${n}${suffix}`, kind: "shape", element: element("burst"), z, fromMs: start, toMs: to, path,
          track: { x: [[start, at[0] + dx]], y: [[start, at[1] + dx]], sx: grow, rz: [[start, ray.angle]] }, fill: { colour },
        });
        own.push(shape("s", 3, edge, sh), shape("", 4, hi, 0));
      });
    }
    markPieces.push(own);
  });
  // The cue's budget with every look on (an outline copy and a shade per word): later key words' marks go first.
  const room = SCENE_PIECE_BUDGET - pieces.length - 2 * placed.length;
  let used = 0;
  for (const own of markPieces) {
    if (used + own.length > room) break;
    used += own.length;
    pieces.push(...own);
  }
  return pieces;
}, undefined, APPEAR);

/** The "!" spring (0 to its overshoot and back to 1) as keyframes. */
function sampleSpring(start: number, dur: number): Frames {
  const frames: [number, number][] = [];
  const steps = 10;
  for (let k = 0; k <= steps; k++) {
    const t = start + (dur * k) / steps;
    frames.push([t, clamp(EASES.spring(prog(t, start, dur)), 0, 1.4)]);
  }
  return frames;
}
