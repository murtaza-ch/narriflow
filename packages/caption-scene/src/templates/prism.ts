import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, textDirection, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { EASES, type Frames, kf, prog } from "../ease";
import { exportFrameAfter, exportFrameAtOrAfter, paintedFrameCount, sceneSampleRate } from "../frame-grid";
import { sampleFrames } from "../frames";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, sceneCase, sceneElements } from "../look";
import { type Box, type ColourFrames, type Piece, SCENE_PERSPECTIVE_PX, type TextPiece, type Track } from "../scene";
import { galleryScene } from "./gallery-layout";

/**
 * Prism (`samples/templates/m111-prism.js`, after Motion Array "Techno Chrome Title & Logo"): techno chrome-rim lettering. Big
 * extended Goldman caps with a forward shear, a pale mint face edged by a navy hairline, two concentric rims (ivory inside,
 * lilac outside) and a hard navy under-rim dropped below. Every spoken word appears whole and readable, turned 22 degrees on Y
 * (its reading start nearer), and swings flat in 220 ms while it settles from 105%; the rims are separate copies that lag the
 * turn, so they kick sideways for a moment and close back onto the face. The key word is set much bigger and gets the
 * signature swing: it enters turned +32 degrees, swings through to -14 and settles front by 330 ms while it punches down from
 * 110% and its rims trail up to 14 px; at the far end of the swing its face flashes ivory once. Never edge-on. Cues hard-cut.
 *
 * Changes from the sample, and why:
 * - **Swing under the renderers' camera.** The sample turns `rotateY` under `perspective(1100px)` (900 for the key word); the
 *   renderers' camera is 312.5 px away, so each turn is an `ry` and an `sx` that put every point where the sample's does (Alloy's
 *   and Flap's mapping, on Y): the key word's 32 degrees there is 12.8 degrees and 0.87 here, a word's 22 is 6.8 and 0.93, so
 *   the near letters grow and the far ones shrink exactly as much as in the sample. The shear is applied after that `sx`, so
 *   its angle follows it and the lean stays the sample's 8 degrees on screen.
 * - **Rims as pieces.** CSS strokes straddle the glyph edge; a scene stroke sits outside it, so each rim is half the sample's
 *   width outside the glyph (hairline 0.0225 em, ivory 0.05, lilac 0.105, navy 0.15). The hairline is the face's own outline,
 *   so a word draws four pieces, not five. The rims trail on the position track, by the sample's lag and gain.
 * - **Entrance in the lead.** The sample shows a word one 30 fps frame before its start. Here a word paints from up to 100 ms
 *   before its onset (never before the previous word's onset or its cue's window), on the export grid at the render's rate,
 *   so most of the swing is seen before it is spoken; it is opaque and whole from its first frame. The move always starts at
 *   least one frame before the onset, so on its first spoken frame the key word is within 7 degrees of front and 1.07x of its
 *   size. A cue's first word paints from the window's first frame, so a handoff never leaves a blank frame. A word that paints
 *   once appears at rest and keeps its rims as still word parts. The flash starts on a painted frame and lasts at least two.
 * - **Clearance at the widest pose.** The sample spaced words by 0.34 em, measured on Goldman's ink. Here words and rows are
 *   placed by every word's footprint (advance and rims) projected at its widest frame of the swing, rims' trail included, with
 *   4 px between words and 8 px between rows at that frame (26 px between rows at rest, as the sample), so the near side of a
 *   turning word never meets its neighbour and the block is fitted to its lane by the size it really reaches.
 * - **Rows from the words.** A cue without a key word sets its words at 150 px in balanced centred rows, stepping down until
 *   they take at most two rows (the sample's split in two, then shrink). The first key word takes its own row at up to 232 px,
 *   the largest whose widest pose (its first frame's near half) fits 940 px (the sample capped it at 680 px of advance); the words before it stack
 *   above and the words after it below at 108 px (at most 0.82 of the key word, so it stays the largest), in one row each
 *   where they fit. Other key words sit in those rows, as in the sample.
 * - **Long words and other scripts.** Text is capitalised for the cue's language, composed (NFC). A word too wide shrinks to a
 *   floor (72 / 60 px; a key word stays whole down to 72 px, so real long key words such as ACCIDENTALLY or ORIENTATIONS
 *   never break, and a word that still must breaks into parts at up to 120 px); below it a Latin, Greek,
 *   Cyrillic or CJK word breaks at grapheme clusters into the fewest even parts, one row each (at most 8); a joined script never
 *   breaks, it shrinks. Right to left, rows run right to left; each word turns and trails by its own script (an Arabic-script word mirrors, an
 *   English word or a number in an Urdu cue does not), so its reading start is always the near side. Only
 *   Latin, Greek, Cyrillic and digits lean: libass shears outlines without shaped glyph vertical offsets, so Nastaliq drifts
 *   even without a font change. The turn works for every script. See apps/media/src/caption-scene-transforms.md for evidence
 *   and the conditions for widening this tested shear allowlist.
 * - **Outline locked.** The navy hairline is the face's outline and the edge every colour is checked against; a user outline
 *   would replace it on the face only and set the mint face straight onto the ivory rim. The shadow stays open.
 * - **Colours as received.** The face takes the primary, the inner rim and the key word's flash the highlight, the outer rim
 *   the accent, each kept at 3:1 on the fixed navy edge, else the style's own. Navy is the sample's constant.
 */

export const PRISM_DEMO: DemoScript = {
  lines: [
    "watch:b this:b play:b",
    "he:m never:b saw:b it:m COMING:h@600",
    "full:b send:b",
    "that's:m how:b you:m CLUTCH:h@580",
    "no:b mercy:h@560",
  ],
  options: { rate: 215, gap: 40, cueGap: 220, tail: 700, lead: 300 },
};

const FACE = "Goldman Bold" as const;
const SPACING = 0.07;

/** The sample's dark edge: the hairline round the face and the under-rim. */
const NAVY = "#17162F";

/** Sizes, sample px: words of a cue with no key word, words around a key word, the key word. */
const SOLO = 150;
const SOLO_FLOOR = 72;
const SUPPORT = 108;
const SUPPORT_SHARE = 0.82;
const SUPPORT_FLOOR = 60;
const HERO_MAX = 232;
const HERO_WHOLE = 72;
const HERO_PART = 120;
const SCALES = [1, 0.9, 0.8, 0.72, 0.65] as const;
/** The widest footprint of a row at its widest pose, sample px; the sample's 800 px of words plus their rims. */
const COLUMN = 880;
/** The key word's: its widest pose (the near half of its first frame) lasts a frame or two, so it may use most of the safe width. */
const HERO_COLUMN = 940;
/** The sample's space between word boxes (em), and the clearances kept at the widest pose and at rest (sample px). */
const WORD_GAP = 0.34;
const WORD_CLEAR = 4;
const ROW_CLEAR = 8;
const ROW_GAP = 26;

/** Rims outside the glyph, em (half the sample's centred strokes), and the under-rim's drop. */
const HAIR = 0.0225;
const IVORY_RIM = 0.05;
const LILAC_RIM = 0.105;
const NAVY_RIM = 0.15;
const DROP_X = 0.014;
const DROP_Y = 0.06;
/** Forward lean, degrees (CSS `skewX`). */
const SHEAR = -8;

/** The turns, as the sample: angles on Y in degrees under the sample's perspective (px), scale punch, rim trail (px). */
const WORD_TURN = { angle: 22, ms: 220, scale: 1.05, scaleMs: 200, persp: 1100, trail: 8, gain: 0.9 } as const;
const HERO_TURN = { angle: 32, swingTo: -14, swingMs: 150, ms: 330, scale: 1.1, scaleMs: 260, persp: 900, trail: 14, gain: 1.1 } as const;
/** The rims' lag (ms) and share of the trail: ivory, lilac, navy. */
const RIM_LAG = [[40, 0.45], [70, 0.8], [100, 1]] as const;
/** The key word's ivory flash, ms after the move starts. */
const FLASH = { at: 120, ms: 100 } as const;
const LEAD = 100;
/** The most a word may be turned on its first spoken frame, degrees under the renderers' camera. */
const FIRST_TURN = 7.5;

const MAX_PARTS = 8;
/** Items a cue may draw: four pieces each plus the look's shade, inside the 150-piece budget. */
const MAX_ITEMS = 28;

const ELEMENTS = sceneElements([{ id: "rims", label: "Ivory and lilac rims" }]);
const { element } = ELEMENTS;

export const PRISM_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words", highlight: "Inner rim and key word flash", accent: "Outer rim" },
  // The navy hairline is the face's outline and the edge every colour is checked against: a user outline would strip it from
  // the face only and set the face straight onto the ivory rim.
  locks: ["outline"],
};

/** Validated shear scripts. Positioned glyphs need a whole-run affine transform, which ASS text cannot express. See apps/media/src/caption-scene-transforms.md. */
const LEANS = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}\p{N}\p{P}\p{S}\s]+$/u;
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

const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** The sample's angle on Y (degrees, before mirroring) `dt` ms into a move. */
export function prismAngle(hero: boolean, dt: number): number {
  if (!hero) return WORD_TURN.angle * (1 - EASES.outExpo(prog(dt, 0, WORD_TURN.ms)));
  return kf(dt, [[0, HERO_TURN.angle], [HERO_TURN.swingMs, HERO_TURN.swingTo, "out"], [HERO_TURN.ms, 0, "inOut"]]);
}

/** The scale punch `dt` ms into a move. */
function punch(hero: boolean, dt: number): number {
  const turn = hero ? HERO_TURN : WORD_TURN;
  return turn.scale + (1 - turn.scale) * EASES.outExpo(prog(dt, 0, turn.scaleMs));
}

/** The navy rim's trail `dt` ms into a move (sample px, before mirroring): how far the angle moved over the last 100 ms. */
function trail(hero: boolean, dt: number, lag: number, share: number): number {
  const turn = hero ? HERO_TURN : WORD_TURN;
  const d = prismAngle(hero, Math.max(0, dt - lag)) - prismAngle(hero, dt);
  const max = turn.trail * share;
  return Math.max(-max, Math.min(max, d * turn.gain * share));
}

/**
 * The sample's `rotateY(a)` under `perspective(p)` (p in canvas px) as this camera's `ry` and an X factor `c`
 * (`c cos ry = cos a`, `c sin ry / 312.5 = sin a / p`): every point lands where the sample's does.
 */
function turnPose(a: number, p: number): { ry: number; c: number } {
  const depth = (SCENE_PERSPECTIVE_PX / p) * Math.sin(rad(a));
  return { ry: deg(Math.atan2(depth, Math.cos(rad(a)))), c: Math.hypot(Math.cos(rad(a)), depth) };
}

type Pt = { readonly x: number; readonly y: number };
/** The corners of `local` (relative to the pivot: top left, top right, bottom right, bottom left) scaled by `s`, sheared by
 * `lean` degrees and turned `a` degrees on Y under the perspective `p`, as CSS `perspective(p) rotateY(a) skewX(lean) scale(s)`. */
export function prismQuad(local: Box, s: number, lean: number, a: number, p: number): readonly [Pt, Pt, Pt, Pt] {
  const t = Math.tan(rad(lean));
  const at = (x: number, y: number): Pt => {
    const x1 = s * x + t * s * y;
    const k = p / (p + x1 * Math.sin(rad(a)));
    return { x: x1 * Math.cos(rad(a)) * k, y: s * y * k };
  };
  return [at(local.x1, local.y1), at(local.x2, local.y1), at(local.x2, local.y2), at(local.x1, local.y2)];
}

const boxOf = (quad: readonly Pt[]): Box => ({
  x1: Math.min(...quad.map((q) => q.x)),
  y1: Math.min(...quad.map((q) => q.y)),
  x2: Math.max(...quad.map((q) => q.x)),
  y2: Math.max(...quad.map((q) => q.y)),
});
/** Where the edge from `a` to `b` crosses the height `y`. */
const edgeX = (a: Pt, b: Pt, y: number) => (b.y === a.y ? Math.max(a.x, b.x) : a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));

export const prismProgram = galleryScene("prism", 1290, (ctx) => {
  const { cue, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";
  /** The side a word turns and trails to: its own script's (a number reads left to right), not the cue's. */
  const dirOf = (text: string) => (textDirection(text, "ltr") === "rtl" ? -1 : 1);

  // Colours as received, each at 3:1 on the navy edge, else the style's own.
  const defaults = captionSceneMeta("prism").colours;
  const c = input.colours;
  const pick = (colour: string, own: string) => (captionColourContrast(colour, NAVY) >= CAPTION_SCENE_BRAND_MIN_CONTRAST ? colour : own);
  const ink = pick(c.primary, defaults.primary);
  const rimIn = pick(c.highlight, defaults.highlight);
  const rimOut = pick(c.accent, defaults.accent);
  const rimsHidden = ELEMENTS.hidden(input, "rims");

  // Measurements per 100 px of size, at the canvas scale.
  const memo = new Map<string, { advance: number; inkTop: number; inkBottom: number }>();
  const metric = (text: string) => {
    let hit = memo.get(text);
    if (!hit) {
      const m = input.measure(text, FACE, 100 * space.u, SPACING);
      hit = { advance: m.advance / space.u, inkTop: m.inkTop / space.u, inkBottom: m.inkBottom / space.u };
      memo.set(text, hit);
    }
    return hit;
  };
  /** The cap height a row keeps even when its ink is lower (digits, punctuation), em. */
  const cap = Math.max(0.5, -metric("H").inkTop / 100);
  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)).normalize("NFC"));
  const heroAt = words.findIndex((word) => word.role === "hero");
  const leans = (text: string) => LEANS.test(text);

  /** Where an item's pivot sits above its baseline (sample px): the middle of its ink, at least cap height tall. */
  const lift = (it: Pick<Item, "size" | "inkTop" | "inkBottom">) => -(Math.min(it.inkTop, -cap * it.size) + it.inkBottom) / 2;
  /** The footprint of an item's rims at rest, relative to its pivot (sample px). */
  const restLocal = (it: Pick<Item, "size" | "adv" | "inkTop" | "inkBottom">): Box => {
    const h = lift(it);
    const top = Math.min(it.inkTop, -cap * it.size);
    return {
      x1: -it.adv / 2 - Math.max(LILAC_RIM, NAVY_RIM - DROP_X) * it.size,
      x2: it.adv / 2 + (NAVY_RIM + DROP_X) * it.size,
      y1: top + h - Math.max(LILAC_RIM, NAVY_RIM - DROP_Y) * it.size,
      y2: it.inkBottom + h + (NAVY_RIM + DROP_Y) * it.size,
    };
  };
  /** The footprint's corners `dt` ms into its move (rims' trail included), relative to the pivot's x and the baseline. Sample px
   * throughout: the sample's camera scales with the canvas, so it is `persp` sample px at any size. */
  const poseQuad = (it: Pick<Item, "text" | "kind" | "size" | "adv" | "inkTop" | "inkBottom">, dt: number): readonly Pt[] => {
    const hero = it.kind === "hero";
    const dir = dirOf(it.text);
    const quad = prismQuad(restLocal(it), punch(hero, dt), leans(it.text) ? SHEAR : 0, dir * prismAngle(hero, dt), (hero ? HERO_TURN : WORD_TURN).persp);
    const shift = dir * trail(hero, dt, RIM_LAG[2][0], RIM_LAG[2][1]);
    const h = lift(it);
    // The rims trail one way: the trailing side moves out, the other keeps the face's edge.
    return quad.map((q, i) => ({ x: q.x + ((i === 1 || i === 2) === shift > 0 ? shift : 0), y: q.y - h }));
  };
  const poseBox = (it: Pick<Item, "text" | "kind" | "size" | "adv" | "inkTop" | "inkBottom">, dt: number): Box => {
    const b = boxOf(poseQuad(it, dt));
    const h = lift(it);
    return { x1: b.x1, x2: b.x2, y1: b.y1 + h, y2: b.y2 + h };
  };
  /** The footprint at rest and the union over every frame of the move, relative to the pivot. */
  const reachMemo = new Map<string, { rest: Box; widest: Box }>();
  const reach = (it: Pick<Item, "text" | "kind" | "size" | "adv" | "inkTop" | "inkBottom">) => {
    const key = `${it.kind === "hero" ? "h" : "w"}|${it.size}|${it.text}`;
    const hit = reachMemo.get(key);
    if (hit) return hit;
    const rest = poseBox(it, Infinity);
    const widest = { ...rest };
    for (let dt = 0; dt <= (it.kind === "hero" ? HERO_TURN : WORD_TURN).ms; dt += 10) {
      const b = poseBox(it, dt);
      widest.x1 = Math.min(widest.x1, b.x1);
      widest.x2 = Math.max(widest.x2, b.x2);
      widest.y1 = Math.min(widest.y1, b.y1);
      widest.y2 = Math.max(widest.y2, b.y2);
    }
    const out = { rest, widest };
    reachMemo.set(key, out);
    return out;
  };

  // When each word paints and starts its move: from up to 100 ms before its onset (never before the previous word's onset or the
  // window), the move on the first painted frame, and far enough before the onset that the first spoken frame is within 7.5
  // degrees of front under this camera (a word with no lead starts its move partway, already that close).
  const frame = 1000 / sceneSampleRate(fps);
  const timings = new Map<number, { from: number; t0: number }[]>();
  const timingAt = (pu: number) => {
    let hit = timings.get(pu);
    if (hit) return hit;
    const firstDt = (hero: boolean) => {
      const turn = hero ? HERO_TURN : WORD_TURN;
      let dt = 0;
      while (dt < turn.ms && Math.abs(turnPose(prismAngle(hero, dt), turn.persp * pu).ry) > FIRST_TURN) dt++;
      return dt;
    };
    hit = words.map((word, w) => {
      const from = Math.max(ctx.window.from, word.startMs - LEAD, w > 0 ? words[w - 1]!.startMs : -Infinity);
      const t0 = Math.min(exportFrameAtOrAfter(from, fps), exportFrameAtOrAfter(word.startMs, fps) - firstDt(w === heroAt), to);
      return { from, t0 };
    });
    timings.set(pu, hit);
    return hit;
  };
  /** How far apart two neighbours' pivots must be (`a` before `b` on screen) so their slanted footprints keep a gap on every
   * frame: the most `a`'s right edge passes `b`'s left edge at any height they share. */
  const apart = (a: Item, b: Item, pu: number) => {
    const ta = timingAt(pu)[a.word]!;
    const tb = timingAt(pu)[b.word]!;
    const over = (qa: readonly Pt[], qb: readonly Pt[]) => {
      const y1 = Math.max(Math.min(qa[1]!.y, qa[2]!.y), Math.min(qb[0]!.y, qb[3]!.y));
      const y2 = Math.min(Math.max(qa[1]!.y, qa[2]!.y), Math.max(qb[0]!.y, qb[3]!.y));
      if (y1 > y2) return -Infinity;
      return Math.max(...[y1, y2].map((y) => edgeX(qa[1]!, qa[2]!, y) - edgeX(qb[0]!, qb[3]!, y)));
    };
    let need = over(poseQuad(a, Infinity), poseQuad(b, Infinity));
    const stop = Math.max(ta.t0 + (a.kind === "hero" ? HERO_TURN : WORD_TURN).ms, tb.t0 + (b.kind === "hero" ? HERO_TURN : WORD_TURN).ms);
    for (let t = Math.max(ta.from, tb.from); t <= stop; t += 5) need = Math.max(need, over(poseQuad(a, Math.max(0, t - ta.t0)), poseQuad(b, Math.max(0, t - tb.t0))));
    return need + WORD_CLEAR;
  };

  // ---- Sizes and rows, sample px, for a canvas scale `pu` (shrunk below the canvas's when the block must fit its lane). ----
  interface Plan {
    readonly items: Item[];
    readonly rows: Item[][];
    readonly pos: Map<Item, { x: number; y: number }>;
    readonly top: number;
    readonly bottom: number;
  }
  const make = (w: number, part: number, parts: number, text: string, kind: Kind, size: number): Item => {
    const m = metric(text);
    return { word: w, part, parts, text, kind, size, adv: (m.advance * size) / 100, inkTop: (m.inkTop * size) / 100, inkBottom: (m.inkBottom * size) / 100 };
  };
  const planAt = (pu: number, step: number, limit: number): Plan => {
    const lane = (bounds.x2 - bounds.x1) / pu - 16;
    const column = Math.max(160, Math.min(COLUMN, lane));
    const columnOf = (kind: Kind) => (kind === "hero" ? Math.max(160, Math.min(HERO_COLUMN, lane)) : column);
    const footOf = (text: string, kind: Kind, size: number) => {
      const r = reach(make(0, 0, 1, text, kind, size)).widest;
      return r.x2 - r.x1;
    };
    /** The largest size up to `top` whose widest footprint fits `room`. */
    const largest = (pieces: readonly string[], kind: Kind, top: number, room: number) => {
      const fits = (size: number) => pieces.every((piece) => footOf(piece, kind, size) <= room);
      if (fits(top)) return top;
      // The footprint grows faster than the size (the near side's perspective), so bisect rather than scale.
      let lo = 0;
      let hi = top;
      for (let i = 0; i < 14; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      return lo;
    };
    const chunks = (text: string, kind: Kind, size: number): string[] => {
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
      const fits = (max: number) => split(max).every((piece) => footOf(piece, kind, size) <= columnOf(kind));
      // The widest advance (per 100 px) that fits at `size`, then the fewest even parts at that count.
      let lo = 0;
      let hi = metric(text).advance + 1;
      for (let i = 0; i < 16; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
      const count = Math.min(limit, split(Math.max(lo, 1)).length);
      lo = 0;
      hi = Math.max(1, metric(text).advance + 1);
      for (let i = 0; i < 16; i++) {
        const mid = (lo + hi) / 2;
        if (split(mid).length <= count) hi = mid;
        else lo = mid;
      }
      return split(hi);
    };
    /** A word at `base`: shrunk to `floor`, then broken at clusters into parts at up to `partTop` (a joined script only shrinks). */
    const itemsOf = (w: number, kind: Kind, base: number, floor: number, partTop: number): Item[] => {
      const text = texts[w]!;
      const whole = largest([text], kind, base, columnOf(kind));
      if (whole >= base - 0.01) return [make(w, 0, 1, text, kind, base)];
      if (whole >= floor || !BREAKABLE.test(text) || captionTextClusters(text).length < 2) return [make(w, 0, 1, text, kind, whole)];
      const pieces = chunks(text, kind, partTop);
      const size = largest(pieces, kind, partTop, columnOf(kind));
      return pieces.map((piece, part) => make(w, part, pieces.length, piece, kind, size));
    };

    const items: Item[] = [];
    const rows: Item[][] = [];
    const run = (ws: readonly number[], kind: Kind, size: number, floor: number) => {
      let line: Item[] = [];
      const flush = () => {
        if (!line.length) return;
        const widths = line.map((it) => {
          const r = reach(it).widest;
          return r.x2 - r.x1;
        });
        for (const row of balancedRows(widths, WORD_CLEAR, column)) rows.push(row.map((at) => line[at]!));
        line = [];
      };
      for (const w of ws) {
        const own = itemsOf(w, kind, size, Math.min(size, floor), Math.min(size, floor));
        items.push(...own);
        if (own.length > 1) {
          flush();
          for (const it of own) rows.push([it]);
        } else line.push(own[0]!);
      }
      flush();
    };
    if (heroAt < 0) {
      run(words.map((_, w) => w), "solo", SOLO * step, SOLO_FLOOR);
    } else {
      const text = texts[heroAt]!;
      const heroFs = Math.max(HERO_WHOLE, largest([text], "hero", HERO_MAX, columnOf("hero")));
      const hero = itemsOf(heroAt, "hero", heroFs, HERO_WHOLE, HERO_PART);
      const support = Math.min(SUPPORT, Math.round(hero[0]!.size * SUPPORT_SHARE)) * step;
      run(words.slice(0, heroAt).map((_, w) => w), "support", support, SUPPORT_FLOOR);
      items.push(...hero);
      for (const it of hero) rows.push([it]);
      run(words.slice(heroAt + 1).map((_, k) => heroAt + 1 + k), "support", support, SUPPORT_FLOOR);
    }

    // Place: x across from the block's centre, y the baseline from the block's top line.
    const pos = new Map<Item, { x: number; y: number }>();
    const edge = (row: Item[], side: "y1" | "y2", which: "rest" | "widest") =>
      side === "y1" ? Math.min(...row.map((it) => reach(it)[which].y1 - lift(it))) : Math.max(...row.map((it) => reach(it)[which].y2 - lift(it)));
    let y = 0;
    rows.forEach((row, r) => {
      const previous = rows[r - 1];
      if (!previous) y = -edge(row, "y1", "widest");
      else {
        y += Math.max(edge(previous, "y2", "rest") + ROW_GAP - edge(row, "y1", "rest"), edge(previous, "y2", "widest") + ROW_CLEAR - edge(row, "y1", "widest"));
      }
      const order = rowVisualOrder(row.map((it) => it.text), rtl ? "rtl" : "ltr");
      const xs: number[] = [];
      let x = 0;
      order.forEach((i, k) => {
        const it = row[i]!;
        if (k > 0) {
          const prev = row[order[k - 1]!]!;
          const byInk = apart(prev, it, pu);
          const byGap = prev.adv / 2 + WORD_GAP * Math.max(prev.size, it.size) + it.adv / 2;
          x += Math.max(byInk, byGap);
        }
        xs.push(x);
      });
      const left = xs[0]! + reach(row[order[0]!]!).widest.x1;
      const right = xs.at(-1)! + reach(row[order.at(-1)!]!).widest.x2;
      const mid = (left + right) / 2;
      for (const [k, i] of order.entries()) pos.set(row[i]!, { x: xs[k]! - mid, y });
    });
    const bottom = y + edge(rows.at(-1)!, "y2", "widest");
    return { items, rows, pos, top: 0, bottom };
  };
  const planned = (pu: number) => {
    let plan = planAt(pu, SCALES[0], MAX_PARTS);
    // At most two rows of words per group, the sample's split in two before it shrinks: a cue without a key word is one group,
    // the words before and after a key word are one each.
    const groups = heroAt < 0 ? 2 : 2 * ((heroAt > 0 ? 1 : 0) + (heroAt < words.length - 1 ? 1 : 0));
    const fits = (p: Plan) => p.rows.filter((row) => row[0]!.kind !== "hero").length <= groups;
    for (const step of heroAt < 0 ? SCALES : SCALES.slice(0, 3)) {
      plan = planAt(pu, step, MAX_PARTS);
      if (fits(plan)) break;
    }
    let limit = MAX_PARTS;
    while (limit > 1 && plan.items.length > MAX_ITEMS) plan = planAt(pu, SCALES.at(-1)!, --limit);
    return plan;
  };
  // Fit the block's widest frame to its lane: shrink the canvas scale the layout is planned at.
  let pu = space.u;
  let plan = planned(pu);
  const room = bounds.y2 - bounds.y1 - 8;
  for (let tries = 0; tries < 6 && (plan.bottom - plan.top) * pu > room; tries++) {
    pu *= Math.min(0.98, (room / ((plan.bottom - plan.top) * pu)) * 0.99);
    plan = planned(pu);
  }
  const { items, pos } = plan;
  const ox = space.x(540);
  // Centred on the anchor, then kept inside the lane at its widest frame (the shared shift reads boxes without perspective).
  const centreY = space.y(1290) - ((plan.bottom + plan.top) / 2) * pu;
  const oy = Math.min(Math.max(centreY, bounds.y1 + 4 - plan.top * pu), bounds.y2 - 4 - plan.bottom * pu);

  // ---- Pieces. ----
  const pieces: Piece[] = [];
  for (const it of items) {
    const at = pos.get(it)!;
    const hero = it.kind === "hero";
    const turn = hero ? HERO_TURN : WORD_TURN;
    const size = it.size * pu;
    const h = lift(it) * pu;
    const px = ox + at.x * pu;
    const py = oy + (at.y - lift(it)) * pu;
    const lean = leans(it.text) ? SHEAR : 0;
    const persp = turn.persp * pu;
    const dir = dirOf(it.text);
    const { from, t0 } = timingAt(pu)[it.word]!;
    const oneFrame = paintedFrameCount(from, to, fps) < 2;
    const end = Math.min(t0 + turn.ms, to);
    const motion = !oneFrame && paintedFrameCount(from, end, fps) >= 2;

    const poseAt = (t: number) => {
      const dt = motion ? Math.max(0, t - t0) : turn.ms;
      const { ry, c: k } = turnPose(dir * prismAngle(hero, dt), persp);
      const s = punch(hero, dt);
      return { ry, sx: k * s, sy: s, skx: deg(Math.atan(k * Math.tan(rad(lean)))) };
    };
    const rest = poseAt(Infinity);
    const edges = hero ? [t0, t0 + HERO_TURN.swingMs, end] : [t0, end];
    const sample = (fn: (t: number) => number, tolerance: number): Frames =>
      sampleFrames(fn, edges.filter((e) => e <= end), tolerance, { range: [t0, end], simplify: true });
    const turned: Track = motion
      ? { ry: sample((t) => poseAt(t).ry, 0.08), sx: sample((t) => poseAt(t).sx, 0.003), sy: [[t0, turn.scale], [t0 + turn.scaleMs, 1, "outExpo"]], skx: sample((t) => poseAt(t).skx, 0.05) }
      : { sx: [[from, rest.sx]], skx: [[from, rest.skx]] };
    const y: Frames = [[from, py]];
    const rimX = (lag: number, share: number): Frames =>
      motion ? sample((t) => px + dir * trail(hero, Math.max(0, t - t0), lag, share) * pu, 0.25) : [[from, px]];

    const id = it.parts > 1 ? `${ctx.id}:w${it.word}l${it.part}` : `${ctx.id}:w${it.word}`;
    const base = { kind: "text" as const, fromMs: from, toMs: to, text: it.text, face: FACE, sizePx: size, letterSpacingEm: SPACING, anchor: "baseline-center" as const, language: cue.language };
    const centred = { dx: 0, dy: -h };
    // A word that paints once keeps its rims as still parts of the word.
    const rimId = (suffix: string, part: number) => (oneFrame ? `${ctx.id}:w${it.word}l${part + it.part}` : `${id}${suffix}`);
    const [ivoryLag, lilacLag, navyLag] = RIM_LAG;
    pieces.push({
      ...base,
      id: rimId("n", 90),
      z: 1,
      copy: true,
      fill: NAVY,
      stroke: { widthPx: NAVY_RIM * size, colour: NAVY },
      origin: { dx: -DROP_X * size, dy: -h - DROP_Y * size },
      track: { x: rimX(...navyLag), y, ...turned },
    } satisfies TextPiece);
    if (!rimsHidden) {
      pieces.push(
        { ...base, id: rimId("k", 80), z: 2, copy: true, element: element("rims"), fill: rimOut, stroke: { widthPx: LILAC_RIM * size, colour: rimOut }, origin: centred, track: { x: rimX(...lilacLag), y, ...turned } } satisfies TextPiece,
        { ...base, id: rimId("i", 70), z: 3, copy: true, element: element("rims"), fill: rimIn, stroke: { widthPx: IVORY_RIM * size, colour: rimIn }, origin: centred, track: { x: rimX(...ivoryLag), y, ...turned } } satisfies TextPiece,
      );
    }
    // The key word's face flashes ivory at the far end of its swing, on painted frames, for at least two of them; a key word with
    // less time left flashes as late as it still can, never on its first frame.
    let colour: ColourFrames | undefined;
    if (hero && motion) {
      const span = Math.max(FLASH.ms, 2 * frame);
      const on = Math.max(exportFrameAtOrAfter(Math.min(t0 + FLASH.at, to - span), fps), exportFrameAfter(exportFrameAtOrAfter(from, fps), fps));
      const off = Math.min(exportFrameAtOrAfter(on + span, fps), to);
      // The steps sit half a ms before their frames, so the frame itself takes the new colour.
      if (paintedFrameCount(on, off, fps) >= 2) colour = [[from, ink], [on - 0.5, ink], [on - 0.5, rimIn], [off - 0.5, rimIn], [off - 0.5, ink]];
    }
    pieces.push({
      ...base,
      id,
      z: 6,
      fill: ink,
      stroke: { widthPx: HAIR * size, colour: NAVY },
      origin: centred,
      track: { x: [[from, px]], y, ...turned, ...(colour ? { colour } : {}) },
    } satisfies TextPiece);
  }
  return pieces;
}, undefined, LEAD);
