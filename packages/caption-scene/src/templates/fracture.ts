import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { EASES, type Frames, prog } from "../ease";
import { exportFrameAtOrAfter, exportFrameTimes, sceneSampleRate } from "../frame-grid";
import { sampleFrames } from "../frames";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, sceneCase, sceneElements } from "../look";
import type { Clip, Piece, TextPiece, Track } from "../scene";
import { galleryScene } from "./gallery-layout";

/**
 * Fracture (`samples/templates/m109-fracture.js`, after Motion Array "Damaged Grunge Titles"): distressed horror-game lettering.
 * Support words are narrow bone-white caps (Barlow Condensed Bold) with a black rim and a dried-red hard offset; each appears
 * whole and drops 3 px into place. The key word is set huge in Rubik Glitch, whose own sliced glyphs carry the damage. The
 * complete key word (face, black rim, red offset) is opaque and still from its first frame. As it is spoken it cracks: two
 * narrow horizontal bands of its face, face copies clipped to the top and the bottom of its measured ink, sit over its rim and
 * under its face and pull 8 px up and down, so they show only where they stick out past the silhouette and into the glyph
 * cuts; they hold two frames, then grind back into register by 240 ms, while its red under-copy slams in from 2.6 times its
 * offset and settles. No scratches, fog, shake or props: the broken letters are the whole idea. Cues hard-swap on the next
 * cue's first word.
 *
 * Changes from the sample, and why:
 * - **Rows from the words.** The sample's fixed shapes (a cue with no key word on one row of 150 px words, two when too wide,
 *   each row scaled down to 820 px; around a key word, every word before it on one 100 px row and every word after it on
 *   another) become the shared balanced wrap over measured advances at the same sizes. A cue without a key word keeps its
 *   words at 150 px while they fit two rows of 820 px, else at the largest size that does (floor 90 px, whole pixels), and
 *   only then takes more rows. In a cue
 *   with a key word, the first key word has a row of its own at up to 240 px (the largest that fits 820 px, floor 120); the
 *   words before it stack above and the words after it below at 100 px. Other key words sit in those rows at 100 px, as in
 *   the sample. Rows stack as the sample's line-height-1 boxes do (Barlow Condensed's box sits 0.90 em above the baseline and
 *   0.10 em below, Rubik Glitch's 0.83 and 0.17) with its 3 / 4 px gaps, and a box grows to any taller measured ink
 *   (Devanagari, Nastaliq) plus the rim, the drop, the offset at its slam and the crack at full travel, so rows never meet.
 * - **The rim as its own piece on the key word.** The sample stacks red offset, black rim and face for every word; a support
 *   word here is one face piece with the rim as its outline (the same picture, one piece fewer), while the key word keeps the
 *   rim as a separate copy so its crack bands can paint over the rim and under the face. That rim is named as a part of the
 *   word (`w<n>l90`, `l9<part>` for a broken word) so the shared one-frame filter keeps it: a key word that paints once still
 *   has its dark edge on footage. Its fill is the key word's colour, so the rim is the only dark ink it adds.
 * - **Outline and shadow locked.** The black rim is part of the lettering and the edge every colour is checked against, so a
 *   user outline (or none) cannot replace it. The red under-copy is already the style's shadow, and a look shadow, painted in
 *   the key word's face layer, would cover the protruding crack bands.
 * - **Entrances on the export grid.** A word appears one sample frame (33 ms, one frame at 24/25/30 fps, two at 60) before its
 *   first spoken frame, never before the previous word's onset or the cue's window, as the sample's `FRAME` lead does. A cue's
 *   first word paints from the cue's window, which opens 40 ms before it (the outgoing cue holds until then), so the swap never
 *   leaves a blank frame. The support drop runs 140 ms from that frame (3 px, two percent of the word, so the word is in its
 *   slot at its onset) and is left out when it would cover fewer than two painted frames.
 * - **The crack on painted frames.** The bands open on the key word's first painted frame and hold for two sample frames of the
 *   export grid (two frames at 24/25/30 fps, four at 60) before the `inOut` close, so 24/25 fps keep the beat; the close ends
 *   240 ms after the first frame, or with the cue. A key word on screen for a single frame keeps its still stack (face, rim)
 *   and no crack. A broken key word cracks on every part. The bands' clips travel with them; their sides run off the canvas.
 * - **Long words and other scripts.** Text is capitalised for the cue's language and composed (NFC). A word too wide shrinks to
 *   a floor (90 / 60 / 120 px); below it a Latin, Greek, Cyrillic or CJK word breaks at grapheme clusters into the fewest even
 *   parts, one row each (at most 8); a joined script never breaks, it shrinks. Right to left, rows run right to left (the
 *   shared bidi order); the red offset keeps falling down and right, as a hard shadow has no reading direction.
 * - **Colours as received.** Words take the primary, the key word's face the highlight, each kept at 3:1 on the black rim, else
 *   the style's own colour. The offset takes the accent when it reads at 3:1 against both faces, else the style's dried red,
 *   else the rim's black (both faces read on that by construction), so the user's readable faces always survive. The rim stays
 *   fixed: it carries the light faces on any footage.
 */

export const FRACTURE_DEMO: DemoScript = {
  lines: [
    "it:m went:b DEAD:h@560 quiet:b",
    "then:b the:m lights:b went:b out:b",
    "I:b heard:b it:m BREATHING:h@640",
    "don't:b turn:b around:b",
    "just:b RUN:h@560",
  ],
  options: { rate: 215, gap: 40, cueGap: 240, tail: 700, lead: 300 },
};

const SUPPORT_FACE = "Barlow Condensed Bold" as const;
const HERO_FACE = "Rubik Glitch" as const;
const SUPPORT_SPACING = 0.015;
const HERO_SPACING = 0.01;
/** The black rim, fixed: the sample's INK. */
const INK = "#100D14";

/** Sizes, sample px: words of a cue with no key word, words around a key word, the key word (largest and floor). */
const SOLO = 150;
const SOLO_FLOOR = 90;
const SUPPORT = 100;
const SUPPORT_FLOOR = 60;
const HERO_MAX = 240;
const HERO_FLOOR = 120;
/** Rows a cue without a key word keeps before its words shrink (the sample's one row, two when too wide). */
const MAX_SOLO_ROWS = 2;
/** Widest row (advance), sample px: the sample's MAX_BLOCK. */
const MAX_ROW = 820;
/** Line-height-1 boxes above and below the baseline, em: (ascent - descent + 1) / 2 and the rest, from the faces' metrics. */
const LINE = { support: { above: 0.9005, below: 0.0995 }, hero: { above: 0.833, below: 0.167 } } as const;
/** Gaps between row boxes: 0.02 em of a no-key-word cue's words, 4 px around a key word (the sample's SUPPORT * 0.04). */
const SOLO_ROW_GAP = 0.02;
const ROW_GAP = 0.04 * SUPPORT;
/** Space between words of a row, em (the sample's 0.2 em column gap). */
const WORD_GAP_EM = 0.2;

/** Rim outside the glyph (half the sample's 0.085 em centred stroke), em. */
const RIM_EM = 0.0425;
/** The red offset, em of the word's size: support words and the key word. */
const OFFSET = { support: { x: 0.035, y: 0.05 }, hero: { x: 0.03, y: 0.04 } } as const;
/** The key word's red slam: from 1 + SLAM times its offset to its offset, outExpo, ms. */
const SLAM = 1.6;
const SLAM_MS = 220;
/** Support drop, sample px and ms. */
const DROP_PX = 3;
const DROP_MS = 140;
/** The crack: travel per band (sample px), close end (ms from the first frame), band height (share of ink), clip overhang (px). */
const SPLIT = 8;
const CRACK_MS = 240;
const BAND_SHARE = 0.2;
const BAND_PAD = 2;
/** One sample frame, ms: words appear this far before their onset. The cue's window opens 40 ms before its first word. */
const SAMPLE_FRAME = 1000 / 30;
const CUE_LEAD = 40;
const LEAD_MAX = 100;

const MAX_PARTS = 8;
const MAX_ITEMS = 24;

const ELEMENTS = sceneElements([
  { id: "offset", label: "Red offset" },
  { id: "crack", label: "Cracks" },
]);
const { element } = ELEMENTS;

export const FRACTURE_CAPABILITIES: SceneCapabilities = {
  faces: [
    { id: "text", label: "Font", faces: [SUPPORT_FACE] },
    { id: "hero", label: "Key word font", faces: [HERO_FACE] },
  ],
  elements: ELEMENTS.elements,
  colours: { primary: "Words", highlight: "Key word", accent: "Offset" },
  // Outline: the black rim is part of the lettering and the edge every colour is checked against; a user outline, or none,
  // would strip it. Shadow: the red under-copy is already the style's shadow, and a look shadow would cover the crack bands.
  locks: ["outline", "shadow"],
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

const faceOf = (kind: Kind) => (kind === "hero" ? HERO_FACE : SUPPORT_FACE);
const spacingOf = (kind: Kind) => (kind === "hero" ? HERO_SPACING : SUPPORT_SPACING);
const offsetOf = (kind: Kind) => (kind === "hero" ? OFFSET.hero : OFFSET.support);
/** How far a word's drawing reaches past its advance on each side at its widest pose (the offset at its slam), sample px. */
const reachOf = (kind: Kind, size: number) => (offsetOf(kind).x * (kind === "hero" ? 1 + SLAM : 1) + RIM_EM) * size;
const wordGapOf = (size: number) => Math.max(WORD_GAP_EM * size, reachOf("solo", size) + RIM_EM * size + 4);

export const fractureProgram = galleryScene("fracture", 1270, (ctx) => {
  const { cue, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const rate = sceneSampleRate(fps);
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";

  // Colours as drawn: faces on the black rim at 3:1; the offset against both faces, else the dried red, else the rim's black.
  const defaults = captionSceneMeta("fracture").colours;
  const contrast = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const onRim = (slot: "primary" | "highlight") => (contrast(input.colours[slot], INK) ? input.colours[slot] : defaults[slot]);
  const primary = onRim("primary");
  const highlight = onRim("highlight");
  const accent = [input.colours.accent, defaults.accent, INK].find((c) => contrast(c, primary) && contrast(c, highlight))!;
  const fillOf = (kind: Kind) => (kind === "hero" ? highlight : primary);

  // Measurements per 100 sample px, on composed text.
  const memo = new Map<string, { advance: number; inkTop: number; inkBottom: number }>();
  const metric = (text: string, kind: Kind) => {
    const key = `${kind === "hero" ? "h" : "s"}\0${text}`;
    let hit = memo.get(key);
    if (!hit) {
      const m = input.measure(text, faceOf(kind), 100 * u, spacingOf(kind));
      hit = { advance: m.advance / u, inkTop: m.inkTop / u, inkBottom: m.inkBottom / u };
      memo.set(key, hit);
    }
    return hit;
  };
  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)).normalize("NFC"));
  const laneWidth = (bounds.x2 - bounds.x1) / u;
  const target = words.findIndex((word) => word.role === "hero");

  const chunks = (text: string, kind: Kind, limit0: number, cap: number): string[] => {
    const clusters = captionTextClusters(text);
    const split = (limit: number) => {
      const out: string[] = [];
      let row = "";
      for (const g of clusters) {
        if (row && metric(row + g, kind).advance > limit) {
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
    let hi = Math.max(limit0, metric(text, kind).advance + 1);
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (split(mid).length <= count) hi = mid;
      else lo = mid;
    }
    return split(hi);
  };
  const make = (w: number, part: number, parts: number, text: string, kind: Kind, size: number): Item => {
    const m = metric(text, kind);
    return { word: w, part, parts, text, kind, size, adv: (m.advance * size) / 100, inkTop: (m.inkTop * size) / 100, inkBottom: (m.inkBottom * size) / 100 };
  };
  /** A word at `base` whose advance must fit `room` (its reach both sides inside the lane): shrunk to its floor, then broken. */
  const itemsOf = (w: number, kind: Kind, base: number, floor: number, room: number, cap: number): Item[] => {
    const text = texts[w]!;
    const limitAt = (size: number) => Math.min(room, laneWidth - 8 - 2 * reachOf(kind, size));
    const fits = (pieces: readonly string[], size: number) => Math.max(...pieces.map((p) => metric(p, kind).advance)) * size / 100 <= limitAt(size);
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
    const pieces = chunks(text, kind, (limitAt(floor) * 100) / floor, cap);
    const size = largest(pieces, Math.min(base, floor));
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
    // The sample's floor(min(240, 240 * 820 / width)), also inside the lane at its slam.
    const heroLimit = (size: number) => Math.min(MAX_ROW, laneWidth - 8 - 2 * reachOf("hero", size));
    const heroFs = Math.floor(Math.min(HERO_MAX, (100 * heroLimit(HERO_MAX)) / metric(texts[target]!, "hero").advance));
    const hero = itemsOf(target, "hero", Math.max(HERO_FLOOR, heroFs), HERO_FLOOR, MAX_ROW, cap);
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
  let plan = planned(1);
  if (target < 0 && plan.rows.length > MAX_SOLO_ROWS) {
    // The largest size (down to the floor) that keeps the words on two rows, as the sample scales its rows to fit.
    let lo = SOLO_FLOOR / SOLO;
    let hi = 1;
    plan = planned(lo);
    if (plan.rows.length <= MAX_SOLO_ROWS) {
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (planned(mid).rows.length <= MAX_SOLO_ROWS) lo = mid;
        else hi = mid;
      }
      plan = planned(Math.floor(lo * SOLO) / SOLO);
    }
  }
  const { items, rows } = plan;

  // ---- Placement, sample px from the block's top: x across from the centre, y the baseline. ----
  const line = (it: Item) => (it.kind === "hero" ? LINE.hero : LINE.support);
  /** Ink above the baseline at the widest pose: the rim, the support drop, the top crack band at full travel. */
  const above = (row: Item[]) =>
    Math.max(...row.map((it) => Math.max(line(it).above * it.size, -it.inkTop + (it.kind === "hero" ? Math.max(RIM_EM * it.size, SPLIT) : RIM_EM * it.size + DROP_PX))));
  /** Ink below it: the offset (at its slam) with its rim, the bottom crack band at full travel. */
  const below = (row: Item[]) =>
    Math.max(...row.map((it) => {
      const off = offsetOf(it.kind).y * (it.kind === "hero" ? 1 + SLAM : 1) * it.size + RIM_EM * it.size;
      return Math.max(line(it).below * it.size, it.inkBottom + (it.kind === "hero" ? Math.max(off, SPLIT) : off));
    }));
  const gapAfter = (a: Item[]) => (a[0]!.kind === "solo" ? SOLO_ROW_GAP * a[0]!.size : ROW_GAP);
  const pos = new Map<Item, { x: number; y: number }>();
  let y = 0;
  rows.forEach((row, r) => {
    y += r === 0 ? above(row) : below(rows[r - 1]!) + gapAfter(rows[r - 1]!) + above(row);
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
  const oy = space.y(1270) - (total / 2) * u;

  // ---- Timing. ----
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
  /** `fn` from `from` to `end` as track frames, sampled when it moves on two painted frames, else its value at `end`. */
  const curve = (fn: (t: number) => number, from: number, end: number): Frames =>
    exportFrameTimes(from, Math.min(end, to), fps).length >= 2
      ? sampleFrames(fn, [from, end], 0.15, { range: [from, Math.min(end, to)], simplify: true })
      : [[from, fn(end)]];
  /** The crack's travel (sample px) from the key word's first frame: open, hold two sample frames, `inOut` shut by 240 ms. */
  const crackOf = (from: number): { split: Frames; end: number } | null => {
    const frames = exportFrameTimes(from, Math.min(from + CRACK_MS, to), fps);
    if (frames.length < 2) return null;
    const hold = frames[2 * beat];
    if (hold === undefined) return { split: [[from, SPLIT]], end: Math.min(from + CRACK_MS, to) };
    const close = from + CRACK_MS;
    const fn = (t: number) => SPLIT * (1 - EASES.inOut(prog(t, hold, close - hold)));
    return { split: [[from, SPLIT], ...sampleFrames(fn, [hold, close], 0.1, { range: [hold, Math.min(close, to)], simplify: true })], end: Math.min(close, to) };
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
    const hero = it.kind === "hero";
    const id = it.parts > 1 ? `${ctx.id}:w${it.word}l${it.part}` : `${ctx.id}:w${it.word}`;
    const base = {
      kind: "text" as const, fromMs: from, toMs: to, text: it.text, face: faceOf(it.kind), sizePx: size, letterSpacingEm: spacingOf(it.kind),
      anchor: "baseline-center" as const, language: cue.language,
    };
    const off = offsetOf(it.kind);

    if (!hero) {
      // Whole and sharp from the first frame; the stack drops 3 px into place.
      const drop = curve((t) => ry - DROP_PX * u * (1 - EASES.out(prog(t, from, DROP_MS))), from, from + DROP_MS);
      const shifted = (by: number): Frames => drop.map(([t, v]) => [t, v + by]);
      pieces.push(
        {
          ...base, id: `${id}red`, z: 1, copy: true, element: element("offset"), fill: accent, stroke: { widthPx: rim, colour: accent },
          track: { x: [[from, rx + off.x * size]], y: shifted(off.y * size) },
        } satisfies TextPiece,
        { ...base, id, z: 6, fill: primary, stroke: { widthPx: rim, colour: INK }, track: { x: [[from, rx]], y: drop } } satisfies TextPiece,
      );
      continue;
    }

    // The key word: one complete still stack. Its red under-copy slams in from further out and keeps its small offset.
    const k = (t: number) => 1 + SLAM * (1 - EASES.outExpo(prog(t, from, SLAM_MS)));
    const still: Track = { x: [[from, rx]], y: [[from, ry]] };
    pieces.push(
      {
        ...base, id: `${id}red`, z: 1, copy: true, element: element("offset"), fill: accent, stroke: { widthPx: rim, colour: accent },
        track: { x: curve((t) => rx + off.x * k(t) * size, from, from + SLAM_MS), y: curve((t) => ry + off.y * k(t) * size, from, from + SLAM_MS) },
      } satisfies TextPiece,
      {
        ...base, id: `${ctx.id}:w${it.word}l${90 + it.part}`, z: 2, copy: true, fill: fillOf("hero"), stroke: { widthPx: rim, colour: INK }, track: still,
      } satisfies TextPiece,
    );
    // The crack: two bands of the measured ink (top of the caps, bottom of the letters), face copies over the rim and under the
    // face; each pulls away (up, down) with its clip, so it shows only where it sticks out past the silhouette.
    const crack = crackOf(from);
    if (crack) {
      const bandH = (it.inkBottom - it.inkTop) * BAND_SHARE;
      const bands = [
        { top: it.inkTop - BAND_PAD, bottom: it.inkTop + bandH, dir: -1 },
        { top: it.inkBottom - bandH, bottom: it.inkBottom + BAND_PAD, dir: 1 },
      ];
      bands.forEach(({ top, bottom, dir }, b) => {
        const moved = (edge: number): Frames => crack.split.map(([t, v]) => [t, edge + dir * v * u]);
        const clip: Clip = { x1: [[from, clipX.x1]], x2: [[from, clipX.x2]], y1: moved(ry + top * u), y2: moved(ry + bottom * u) };
        pieces.push({
          ...base, id: `${id}crack${b}`, z: 3, toMs: crack.end, copy: true, element: element("crack"), fill: fillOf("hero"), clip,
          track: { x: [[from, rx]], y: moved(ry) },
        } satisfies TextPiece);
      });
    }
    pieces.push({ ...base, id, z: 6, fill: fillOf("hero"), track: still } satisfies TextPiece);
  }
  return pieces;
}, undefined, CUE_LEAD);
