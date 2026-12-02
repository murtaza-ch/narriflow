import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { EASES, type Frames, kf, prog } from "../ease";
import { exportFrameAtOrAfter, paintedFrameCount, sceneSampleRate } from "../frame-grid";
import { sampleFrames } from "../frames";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, type SceneExtraColour, sceneCase, sceneColour, sceneElements } from "../look";
import { type Clip, type Piece, SCENE_PERSPECTIVE_PX, SCENE_PIECE_BUDGET, type TextPiece, type Track } from "../scene";
import { galleryScene } from "./gallery-layout";

/**
 * Alloy (`samples/templates/m104-alloy.js`, after Motion Array "Retro Chrome Titles"): retro chrome slab lettering. Heavy
 * squared caps (Orbitron Black) in pale silver, each with a dark rim and a hard dark-purple slab of depth underneath. Every
 * spoken word appears whole and readable, close to its final pose, then rises 10 px and straightens from a small X tilt in
 * 200 ms. The key word is bigger and carries the one chrome face: six fixed hard bands (silver, sky blue, a midnight horizon
 * line, plum, pink, pale pink) placed on its measured ink, over a plum extrusion. It starts at a 12 degree X tilt, rises 18 px
 * while its depth grows from 4 to 14 px at any size (so a fitted long key word keeps the full slab), and settles by 300 ms.
 * The change comes from the angle and the depth, never a moving reflection. Cues hard-cut, as in the sample.
 *
 * Changes from the sample, and why:
 * - **Depth as two pieces.** The sample stacks three (seven for the key word) offset copies of the slab under the rim. The
 *   union of the word at rest and the word at full depth already covers the swept slab (Orbitron's strokes are far thicker
 *   than 14 px), so a word draws an outer dark edge and one slab copy, both at full depth, then its face. The rim is the
 *   face's own outline (the sample's centred 0.11 em stroke shows 0.055 em outside the glyph).
 * - **Chrome as clipped copies.** CSS paints the banded gradient inside the glyphs; here the key word is its dark rim piece
 *   (the word) with one copy per band on top, each cut by a clip to its band of the measured ink box. The first band's clip
 *   reaches far up and the last one's far down. While the word rises and straightens, every band edge rides the projected
 *   height of its line (the tilt's perspective included), so the bands stay on the glyphs on every frame.
 * - **Tilt under the renderers' camera.** The sample turns `rotateX` under `perspective(1200px)`; the renderers' camera is
 *   312.5 px away, so the turn is an `rx` and a `sy` that put every point where the sample's does (Flap's mapping): 12 degrees
 *   there is about 3.3 degrees and 0.98 here.
 * - **Entrance in the lead.** The sample shows a word one 30 fps frame before its start. Here a word paints from up to 100 ms
 *   before its onset (never before the previous word's onset or its cue's window), on the export grid at the render's rate,
 *   so most of the rise is seen before it is spoken; it is opaque and whole from its first frame, and on its first spoken frame
 *   it is within a few px and a degree of rest. The move always starts at least one frame before the onset, so a word with no
 *   lead frame (a cue opening on a zero-lead handoff) is first seen one frame into it. A cue's first word paints from the
 *   window's first frame, so a handoff never leaves a blank frame. A word that paints once appears at rest, and keeps its
 *   depth as still word parts.
 * - **Rows from the words.** A cue without a key word sets its words at 104 px in balanced centred rows (the sample's split
 *   into the fewest rows within 840 px), stepping down to 0.86 and 0.74 of it only when that saves rows past three. Every key
 *   word takes its own row at up to 168 px, fitted to the column; the words before it stack above and the words after it
 *   below at 0.62 of the key word's size (78 px at most), as in the sample. Rows stack by measured ink (rim above, rim plus
 *   full depth below) at the sample's 30 px gaps, 38 px around a key word row.
 * - **Long words and other scripts.** Text is capitalised for the cue's language, composed (NFC). A word too wide shrinks to a
 *   floor (64 / 52 / 96 px); below it a Latin, Greek, Cyrillic or CJK word breaks at grapheme clusters into the fewest even
 *   parts, one row each (at most 8); a joined script never breaks, it shrinks. Right to left, rows run right to left. A key
 *   word outside the template's face (Latin, digits, punctuation) is drawn in a thin-stroked fallback face, where a stroke
 *   running level inside the dark midnight and plum horizon would vanish into the rim: it keeps the four light bands, sky
 *   down to the middle and pink from there.
 * - **Outline locked.** The dark rim is part of the lettering and the edge every colour is checked against; the shared look
 *   would strip it from the plain words only and leave silver on the user's outline colour. The shadow stays open.
 * - **Budget.** A cue that would pass the piece budget with every look on draws its key words in plain silver instead of chrome.
 * - **Colours as received.** Words take the primary, and the chrome's silver, sky and pink bands the primary, accent and
 *   highlight, each kept at 3:1 on the dark rim, else the style's own colours. The midnight, plum and pale pink bands, the rim and
 *   the depth tones are the sample's constants; the two depth tones are extra colours.
 */

export const ALLOY_DEMO: DemoScript = {
  lines: [
    "this:m combo:b is:m INSANE:h@560",
    "nobody:b saw:b it:m coming:b",
    "watch:b the:m REPLAY:h@600",
    "run:b it:m back:b",
    "that:m was:m LEGENDARY:h@720",
  ],
  options: { rate: 230, gap: 40, cueGap: 200, tail: 700, lead: 200 },
};

const FACE = "Orbitron Black" as const;
const SPACING = 0.01;

/** The sample's fixed colours. */
const MIDNIGHT = "#142051";
const PLUM = "#57285C";
const BLUSH = "#FFD9EC";
const EDGE = "#0A0B1C";
const DEPTH: SceneExtraColour = { id: "depth", label: "Depth", default: "#33174A" };
const KEY_DEPTH: SceneExtraColour = { id: "key-depth", label: "Key word depth", default: PLUM };

/** Sizes, sample px: words of a cue with no key word, words around a key word (share of the key word's size), the key word. */
const SOLO = 104;
const SOLO_FLOOR = 64;
const SUPPORT = 78;
const SUPPORT_SHARE = 0.62;
const SUPPORT_FLOOR = 52;
const HERO_MAX = 168;
const HERO_FLOOR = 96;
const SCALES = [1, 0.86, 0.74] as const;
/** The widest footprint of a row (the sample's 840 px of type plus its rims), sample px. */
const COLUMN = 860;
/** Space between word boxes (em), and ink gaps between rows (sample px). */
const WORD_GAP = 0.3;
const ROW_GAP = 30;
const HERO_ROW_GAP = 38;

/** The rim outside the glyph, the outer edge's extra reach (the sample's +5 px centred), em. */
const RIM = 0.055;
const OUTER = 0.024;
const REACH = RIM + OUTER;
/** Depth of an ordinary word (em), and of the key word as it grows (sample px at any size, as the sample's `setDepth`). */
const SLAB = 0.075;
const HERO_DEPTH = [4, 14] as const;

/** Entrances: rise (sample px), X tilt (degrees under the sample's 1200 px perspective), length. */
const WORD_MOVE = { rise: 10, tilt: 9, ms: 200 } as const;
const HERO_MOVE = { rise: 18, tilt: 12, ms: 300 } as const;
const SAMPLE_PERSPECTIVE = 1200;
const LEAD = 100;

const MAX_PARTS = 8;
const MAX_ITEMS = 24;
/** Pieces an item costs with every look on: outer edge, slab, face, plus the look's outline copy and shade; chrome adds six bands. */
const COST = { plain: 5, chrome: 11 } as const;

const ELEMENTS = sceneElements([
  { id: "depth", label: "Depth" },
  { id: "chrome", label: "Key word chrome" },
]);
const { element } = ELEMENTS;

export const ALLOY_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words and chrome top", highlight: "Chrome pink band", accent: "Chrome sky band" },
  extraColours: [DEPTH, KEY_DEPTH],
  // The dark rim is part of the lettering and the edge every colour is checked against: a user outline would strip it from the
  // plain words only (their stroke differs from their fill) and leave silver on the user's colour.
  locks: ["outline"],
};

/** Text drawn in the template's own face (Orbitron: Latin, digits, punctuation): its heavy strokes carry the dark horizon bands. */
const OWN_FACE = /^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\s]+$/u;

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

/** The sample's `rotateX(a)` under its perspective as this camera's `rx` and `sy` (`sy cos rx = cos a`, `sy sin rx = k sin a`). */
function tiltPose(degrees: number, u: number): { rx: number; sy: number } {
  const a = (degrees * Math.PI) / 180;
  const depth = (SCENE_PERSPECTIVE_PX / (SAMPLE_PERSPECTIVE * u)) * Math.sin(a);
  return { rx: (Math.atan2(depth, Math.cos(a)) * 180) / Math.PI, sy: Math.hypot(Math.cos(a), depth) };
}

/** Where a line `local` px below the pivot (negative: above) lands on screen, relative to the pivot, under `sy` and `rx`. */
function projected(local: number, sy: number, rxDeg: number): number {
  const a = (rxDeg * Math.PI) / 180;
  const y = local * sy;
  return (y * Math.cos(a) * SCENE_PERSPECTIVE_PX) / (SCENE_PERSPECTIVE_PX - y * Math.sin(a));
}

export const alloyProgram = galleryScene("alloy", 1290, (ctx) => {
  const { cue, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const c = input.colours;
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";

  // Colours as received, each at 3:1 on the dark rim, else the style's own.
  const defaults = captionSceneMeta("alloy").colours;
  const pick = (colour: string, own: string) => (captionColourContrast(colour, EDGE) >= CAPTION_SCENE_BRAND_MIN_CONTRAST ? colour : own);
  const ink = pick(c.primary, defaults.primary);
  const bands: readonly (readonly [number, number, string])[] = [
    [0, 0.17, ink],
    [0.17, 0.47, pick(c.accent, defaults.accent)],
    [0.47, 0.53, MIDNIGHT],
    [0.53, 0.61, PLUM],
    [0.61, 0.85, pick(c.highlight, defaults.highlight)],
    [0.85, 1, BLUSH],
  ];
  // Another script falls back to a thin-stroked face, where a stroke running level inside the dark horizon would vanish into
  // the rim: it keeps the four light bands, sky down to the middle and pink from there.
  const lightBands: readonly (readonly [number, number, string])[] = [bands[0]!, [0.17, 0.54, bands[1]![2]], [0.54, 0.85, bands[4]![2]], bands[5]!];
  const depthHidden = ELEMENTS.hidden(input, "depth");
  const chromeHidden = ELEMENTS.hidden(input, "chrome");
  const slabTone = sceneColour(input, DEPTH);
  const heroTone = sceneColour(input, KEY_DEPTH);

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
  /** The cap height a row keeps even when its ink is lower (digits, punctuation), em. */
  const cap = Math.max(0.5, -metric("H").inkTop / 100);
  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)).normalize("NFC"));
  const laneWidth = (bounds.x2 - bounds.x1) / u;
  const column = Math.max(160, Math.min(COLUMN, laneWidth - 20));
  const heroes = words.flatMap((word, w) => (word.role === "hero" ? [w] : []));

  /** Footprint width per px of size: the advance and the outer edge both sides. */
  const footPer = (text: string) => metric(text).advance / 100 + 2 * REACH;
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
    const max0 = (room / size - 2 * REACH) * 100;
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
    const largest = (pieces: readonly string[], top: number) => Math.min(top, room / Math.max(...pieces.map(footPer)));
    if (footPer(text) * base <= room) return [make(w, 0, 1, text, kind, base)];
    const shrunk = largest([text], base);
    if (shrunk >= floor || !BREAKABLE.test(text) || captionTextClusters(text).length < 2) return [make(w, 0, 1, text, kind, shrunk)];
    const pieces = chunks(text, floor, room, limit);
    const size = largest(pieces, Math.min(base, floor));
    return pieces.map((piece, part) => make(w, part, pieces.length, piece, kind, size));
  };

  // ---- Sizes and rows. ----
  interface Plan {
    readonly items: Item[];
    readonly rows: Item[][];
  }
  const planAt = (scale: number, limit: number): Plan => {
    const items: Item[] = [];
    const rows: Item[][] = [];
    let run: Item[] = [];
    const flush = () => {
      if (!run.length) return;
      const size = run[0]!.size;
      for (const row of balancedRows(run.map((it) => it.adv), WORD_GAP * size, column - 2 * REACH * size)) rows.push(row.map((at) => run[at]!));
      run = [];
    };
    // Key words: one size that fits each on its own row (the sample's fit to 840 px), at least the floor.
    const heroFs = heroes.length ? Math.max(HERO_FLOOR, Math.min(HERO_MAX, Math.floor(Math.min(...heroes.map((w) => column / footPer(texts[w]!)))))) : 0;
    const supportFs = heroes.length ? Math.min(SUPPORT, Math.round(heroFs * SUPPORT_SHARE)) : SOLO * scale;
    const kind: Kind = heroes.length ? "support" : "solo";
    const floor = heroes.length ? Math.min(supportFs, SUPPORT_FLOOR) : Math.min(supportFs, SOLO_FLOOR);
    words.forEach((word, w) => {
      const hero = word.role === "hero";
      const own = hero ? itemsOf(w, "hero", heroFs, HERO_FLOOR, column, limit) : itemsOf(w, kind, supportFs, floor, column, limit);
      items.push(...own);
      if (hero || own.length > 1) {
        flush();
        for (const it of own) rows.push([it]);
      } else run.push(own[0]!);
    });
    flush();
    return { items, rows };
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
  const { items, rows } = plan;
  // The budget with every look on: past it, key words draw plain silver.
  const chrome = !chromeHidden && items.reduce((sum, it) => sum + (it.kind === "hero" ? COST.chrome : COST.plain), 0) <= SCENE_PIECE_BUDGET;

  // ---- Placement, sample px relative to the block's top: x across from the centre, y the baseline. ----
  const depthOf = (it: Item) => (it.kind === "hero" ? HERO_DEPTH[1] : SLAB * it.size);
  const above = (row: Item[]) => Math.max(...row.map((it) => Math.max(-it.inkTop, cap * it.size) + RIM * it.size));
  const below = (row: Item[]) => Math.max(...row.map((it) => Math.max(0, it.inkBottom) + depthOf(it) + REACH * it.size));
  const pos = new Map<Item, { x: number; y: number }>();
  let y = 0;
  rows.forEach((row, r) => {
    const previous = rows[r - 1];
    const gap = previous && (previous[0]!.kind === "hero" || row[0]!.kind === "hero") ? HERO_ROW_GAP : ROW_GAP;
    y += previous ? below(previous) + gap + above(row) : above(row);
    const order = rowVisualOrder(row.map((it) => it.text), rtl ? "rtl" : "ltr");
    const wordGap = WORD_GAP * row[0]!.size;
    const width = order.reduce((sum, i) => sum + row[i]!.adv, 0) + wordGap * (order.length - 1);
    let x = -width / 2;
    for (const i of order) {
      pos.set(row[i]!, { x: x + row[i]!.adv / 2, y });
      x += row[i]!.adv + wordGap;
    }
  });
  const textH = y + below(rows.at(-1)!);
  const ox = space.x(540);
  const oy = space.y(1290) - (textH / 2) * u;

  // ---- Pieces. ----
  const pieces: Piece[] = [];
  for (const it of items) {
    const word = words[it.word]!;
    const at = pos.get(it)!;
    const rx0 = ox + at.x * u;
    const ry0 = oy + at.y * u;
    const hero = it.kind === "hero";
    // A word paints from up to 100 ms before its onset, never before the previous word's onset or the window.
    const from = Math.max(ctx.window.from, word.startMs - LEAD, it.word > 0 ? words[it.word - 1]!.startMs : -Infinity);
    const oneFrame = paintedFrameCount(from, to, fps) < 2;
    const move = hero ? HERO_MOVE : WORD_MOVE;
    // The move starts on the first painted frame, and at least one frame before the onset: a word with no lead frame (a cue
    // opening on a handoff) is first seen one frame into its move, close to rest.
    const onset = exportFrameAtOrAfter(word.startMs, fps);
    const t0 = Math.min(exportFrameAtOrAfter(from, fps), onset - 1000 / sceneSampleRate(fps), to);
    const t1 = t0 + move.ms;
    const motion = !oneFrame && paintedFrameCount(from, Math.min(t1, to), fps) >= 2;
    const size = it.size * u;
    const tilt = tiltPose(move.tilt, u);
    const track: Track = motion
      ? { x: [[from, rx0]], y: [[t0, ry0 + move.rise * u], [t1, ry0, "outQuint"]], sy: [[t0, tilt.sy], [t1, 1, "outQuint"]], rx: [[t0, tilt.rx], [t1, 0, "outQuint"]] }
      : { x: [[from, rx0]], y: [[from, ry0]] };
    const id = it.parts > 1 ? `${ctx.id}:w${it.word}l${it.part}` : `${ctx.id}:w${it.word}`;
    const plainFace = !hero || !chrome || oneFrame;
    const base = { kind: "text" as const, fromMs: from, toMs: to, text: it.text, face: FACE, sizePx: size, letterSpacingEm: SPACING, anchor: "baseline-center" as const, language: cue.language };

    // The depth: an outer dark edge and the slab, both at full depth (the key word's grows from 4 to 14 px as it rises).
    // A word that paints once keeps them as still parts of the word.
    if (!depthHidden) {
      const depthId = (suffix: string, part: number) => (oneFrame ? `${ctx.id}:w${it.word}l${part + it.part}` : `${id}${suffix}`);
      const role = { copy: true as const, element: element("depth") };
      let depthTrack: Track;
      let origin: { dx: number; dy: number } | undefined;
      if (hero && motion) {
        const end = Math.min(t1, to);
        const fn = (t: number) => kf(t, track.y!) + u * (HERO_DEPTH[0] + (HERO_DEPTH[1] - HERO_DEPTH[0]) * EASES.out(prog(t, t0, move.ms)));
        depthTrack = { ...track, y: sampleFrames(fn, [t0, end], 0.3, { range: [t0, end], simplify: true }) };
      } else {
        depthTrack = track;
        origin = { dx: 0, dy: -depthOf(it) * u };
      }
      const tone = hero ? heroTone : slabTone;
      pieces.push(
        { ...base, ...role, id: depthId("o", 80), z: 1, fill: EDGE, stroke: { widthPx: REACH * size, colour: EDGE }, track: depthTrack, ...(origin ? { origin } : {}) } satisfies TextPiece,
        { ...base, ...role, id: depthId("d", 90), z: 2, fill: tone, stroke: { widthPx: RIM * size, colour: tone }, track: depthTrack, ...(origin ? { origin } : {}) } satisfies TextPiece,
      );
    }

    // The face: silver with its dark rim; a chrome key word is its rim piece with one clipped copy per band on top.
    pieces.push({ ...base, id, z: 6, fill: plainFace ? ink : EDGE, stroke: { widthPx: RIM * size, colour: EDGE }, track } satisfies TextPiece);
    if (plainFace) continue;
    const half = it.adv * u / 2 + REACH * size + 4 * u;
    const top = it.inkTop * u;
    const height = (it.inkBottom - it.inkTop) * u;
    const end = Math.min(t1, to);
    const edgeAt = (share: number): Frames => {
      const local = top + height * share;
      if (!motion) return [[from, ry0 + local]];
      const fn = (t: number) => kf(t, track.y!) + projected(local, kf(t, track.sy!), kf(t, track.rx!));
      return sampleFrames(fn, [t0, end], 0.25, { range: [t0, end], simplify: true });
    };
    const far = 3 * size;
    const drawn = OWN_FACE.test(it.text) ? bands : lightBands;
    drawn.forEach(([a, b, colour], band) => {
      const clip: Clip = {
        x1: [[from, rx0 - half]],
        x2: [[from, rx0 + half]],
        y1: band === 0 ? [[from, ry0 - far]] : edgeAt(a),
        y2: band === drawn.length - 1 ? [[from, ry0 + far]] : edgeAt(b),
      };
      pieces.push({ ...base, id: `${id}b${band}`, z: 7, copy: true, element: element("chrome"), fill: colour, track, clip } satisfies TextPiece);
    });
  }
  return pieces;
}, undefined, LEAD);
