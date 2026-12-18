import { sceneCueLook } from "../input";
import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { EASES, type Frames, kf, lerp, prog } from "../ease";
import { exportFrameAtOrAfter, paintedFrameCount } from "../frame-grid";
import { sampleFrames } from "../frames";
import { balancedRows, rowVisualOrder } from "../layout";
import { type SceneCapabilities, type SceneExtraColour, sceneCase, sceneColour, sceneElements } from "../look";
import { mixColour, type PathCmd, type Piece, SCENE_PIECE_BUDGET, type Shadow, type ShapePiece, type TextPiece, type Track } from "../scene";
import { galleryScene } from "./gallery-layout";

/**
 * Momentum (`samples/templates/m91-momentum.js`, after Motion Array "Esports Momentum"): esports promo captions. Heavy
 * condensed caps (Anton) with a dark edge, stacked in a tight centred block and framed by two pairs of flat angular chevrons
 * that slide in from both sides of the caption zone (">>  ...  <<"); the big outer pair lands solid and goes hollow. Every
 * spoken word punches in from a little larger and jolts the chevrons outward. The key word is the signature: it sits in near
 * black on its own row, on an acid-green waveform band that whips out from behind it, runs past the word on both sides into
 * needle points and keeps jittering at 12 fps while the word holds. A cue with no key word is the chevron frame around white
 * and yellow caps.
 *
 * Changes from the sample, and why:
 * - **Rows from the words.** The sample's greedy wrap at a 660 px row becomes balanced rows by measured width at the same 660 px
 *   (less where the lane is narrower), every key word on a row of its own in reading order; a block whose frame is wider than the
 *   lane shrinks as a whole, as the sample's did. A single word fits a narrower column that leaves room for the tallest frame,
 *   so a fitted long word never shrinks its cue below the floor. A cue takes the largest of four sizes that packs its
 *   ordinary words in two rows, else three. Every key word is honoured (the sample banded only the first).
 * - **Row pitch from measured ink.** Rows keep the sample's cap gaps (30 px, 100 px next to a key word) but never closer than
 *   their largest pose allows: the entrance punch, the dark edge, and for a key word the band's tallest peak and its offset
 *   copy, so Devanagari matras and Nastaliq grow the block instead of colliding.
 * - **Long words and other scripts.** A word too wide for the column shrinks to a floor (70 px; a key word first shortens its band's
 *   overhang from 0.49 to 0.25 em, then shrinks to 80 px, so ordinary long words such as COMFORTABLE stay whole); below it
 *   a Latin, Greek, Cyrillic or CJK word breaks between grapheme clusters into the fewest even parts, one row each (at most 10,
 *   and fewer while the cue's parts, with the text, look and band layers each always costs, would pass the 150-layer budget: a
 *   pathological token then shrinks to keep all its text). A joined script never breaks, it shrinks. Right-to-left rows run right
 *   to left (the frame and the band are symmetric). The capitals go through the language's upper case, or the user's case.
 * - **The band covers the key word on every frame it shows.** It whips out at least 140 ms before the word is spoken and on at
 *   least two painted frames before the word's first, at 24, 25, 30 and 60 fps (the sample's 140 ms lead held two frames only at
 *   30 fps); a key word that opens its cue has no room and gets its band with it. From the word's first frame the band's scale
 *   never drops below what keeps the word's whole punched ink on its solid core. The key word punches from the sample's 1.2
 *   (as far as the chevrons allow, and at most 1.14 on its first spoken frame); while it is enlarged the band's steps shorten
 *   their overhang, so the band is never wider than at rest and still clears the inner chevrons. The band's height follows the word's measured
 *   ink, its overhang, padding and peaks scale with the word's size.
 * - **Jitter on painted frames.** Each 12 fps redraw is its own piece, its steps moved onto export frames and merged so every
 *   step paints at least two frames at 24, 25, 30 and 60 fps (a one-frame step would be dropped and leave dark ink on the
 *   footage). A key word whose band paints only once gets one still band named as a part of the word (`w<n>l90`). The
 *   layers left after every part's text, look and first band step share at most 36 further steps among a cue's bands, by how
 *   long each shows; a band past its share takes longer steps.
 * - **Real speech handoff and exit.** The sample held a cue until the next one's first word; here the shared windows hand
 *   over on the frame after the outgoing cue's last, and after the last word has read for 150 ms (only with two painted
 *   frames left) the chevrons slide back out while the words and band fade and shrink 4%. Words are opaque from their first
 *   frame, 80 ms before they are spoken (the sample's 60 ms was under two frames at 24 fps). The punch may run on into speech,
 *   but on the first spoken frame a word is at most 1.14 of its rest size (a word with no lead starts from there).
 * - **Shadows and edges.** The dark edge is an outside stroke (the sample's 0.12 em `-webkit-text-stroke` behind the fill is
 *   0.06 em outside); the two text shadows are kept (a hard 0.045 em drop and a soft one). The filled chevrons' 5 px miter
 *   stroke is folded into their polygons; the hollow pair keeps a round-joined 5 px outline over a fading fill.
 * - **Colours as received.** Words keep 3:1 against their dark edge, the key word's ink 3:1 on the band, else the style's own
 *   colours. The band's offset copy is the sample's dark green for the default band, else the band darkened. With the band
 *   hidden the key word turns light with the dark edge and shadows of the other words.
 *
 * Recurring beats are the sample's own: every spoken word jolts the chevrons outward (the inner pair 8 px, the outer pair
 * half that) and the band keeps jittering under every key word.
 */

export const MOMENTUM_DEMO: DemoScript = {
  lines: [
    "ready:b to:m win:h@520",
    "one:m more:b round:b",
    "grind:h@560 beats:b talent:b",
    "never:m quit:h@480 again:b",
    "no:m excuses:b",
    "play:b like:m a:m legend:h@620",
  ],
  options: { rate: 170, gap: 25, cueGap: 110, tail: 330, lead: 170 },
};

const FACE = "Anton" as const;
const SPACING = 0.01;
const HERO_SPACING = 0.03;

/** Sample px: small and ordinary words around a key word, the same in a cue without one, the key word. */
const MINOR = 92;
const BODY = 112;
const SOLO = 158;
const SOLO_MINOR = 112;
const HERO = 196;
const SCALES = [1, 0.9, 0.8, 0.7] as const;
const BODY_FLOOR = 70;
const HERO_FLOOR = 80;
const MAX_ROW = 660;
const MAX_PARTS = 10;
const WORD_GAP = 40;
const ROW_GAP = 30;
const HERO_GAP = 100;
/** Least room kept between two rows' largest poses, sample px. */
const CLEAR = 6;

/** The dark edge outside the glyph, em (the sample's 0.12 em and 0.04 em strokes painted behind the fill). */
const STROKE = 0.06;
const HERO_STROKE = 0.02;

/** The band, shares of the key word's size (the sample's px at 196): overhang past the word, padding, peaks, offset copy. */
const OVERHANG = 96 / HERO;
/** A key word too wide for the column first shortens its band's overhang to this, before it shrinks. */
const MIN_OVERHANG = 0.25;
const PAD_X = 6 / HERO;
const PAD_Y = 12 / HERO;
const PEAK_MIN = 10 / HERO;
const PEAK_SPAN = 40 / HERO;
const PEAK_STEP = 21 / HERO;
const BAND_DROP = { dx: 7 / HERO, dy: 10 / HERO } as const;

/** Chevrons, sample px. */
const CHEV_GAP = 34;
const CHEV_SPACE = 12;
const CHEV_STROKE = 5;
const HC_MIN = 170;
const HC_MAX = 320;
const KICK = 8;
const KICK_MS = 200;
const SLIDE_MS = 280;
const INNER_DELAY = 40;
const HOLLOW_AT = 230;
const HOLLOW_MS = 320;
const HOLLOW_TO = 0.16;

const APPEAR = 80;
const PUNCH = 1.09;
const HERO_PUNCH = 1.2;
const PUNCH_MS = 170;
const HERO_PUNCH_MS = 220;
const WHIP_LEAD = 140;
const JITTER_MS = 1000 / 12;
/** Band redraws one cue may hold before they lengthen (each draws two layers, with its offset copy). */
const BAND_STEPS = 36;
/**
 * Layers a word part costs under the worst look, and a key word part's band at least one step with its offset copy more, and the
 * six chevron layers. A part with the two template shadows costs 4: with an outline alone the look keeps both shadows as shade
 * pieces and adds the outline copy. A dark key word on its band has no shadows: its text, outline copy and shade, 3.
 */
const PART_LAYERS = 4;
const HERO_PART_LAYERS = 3;
const BAND_LAYERS = 2;
const CHEVRON_LAYERS = 6;
/** The largest scale a word may have on its first spoken frame (finding 16: within 0.85 to 1.15 of rest, a margin kept). */
const ONSET_SCALE = 1.14;
/** While the key word punches, the band's steps shorten their overhang (never under this share of its size) so the band at the
 * punch is no wider than at rest: the key word punches as hard as the sample's 1.2 and the band still clears the chevrons. */
const PUNCH_OVERHANG = 0.1;

const HERO_FACE = "#0A0A0C";
const EDGE = "#0B0B14";
const WORD_SHADOW = "#000000";
const SAMPLE_WAVE = "#39FF14";
const SAMPLE_WAVE_SHADOW = "#0B6B12";
const CHEVRON_A: SceneExtraColour = { id: "chevron-a", label: "Chevron colour 1", default: "#19F0FF" };
const CHEVRON_B: SceneExtraColour = { id: "chevron-b", label: "Chevron colour 2", default: "#FF2FD6" };

const ELEMENTS = sceneElements([
  { id: "chevrons", label: "Chevrons" },
  { id: "band", label: "Waveform band" },
]);
const { element } = ELEMENTS;

export const MOMENTUM_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words", highlight: "Key word band", accent: "Small words" },
  extraColours: [CHEVRON_A, CHEVRON_B],
};

/** Scripts a word may be broken in (between grapheme clusters) when it is wider than the column at the floor. */
const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{M}ー]+$/u;

/** A deterministic 0..1 from two integers (the sample's peak hash). */
function hash(a: number, b: number): number {
  let h = (Math.imul(a + 1, 374761393) ^ Math.imul(b + 7, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** One chevron pointing right with its tip at x = w, local px (mirrored, pointing left). */
function chevronPath(w: number, h: number, mirror: boolean): PathCmd[] {
  const tw = w * 0.6;
  const points: [number, number][] = [[0, 0], [tw, 0], [w, h / 2], [tw, h], [0, h], [w - tw, h / 2]];
  const at = points.map(([x, y]) => [mirror ? w - x : x, y] as const);
  return [["M", at[0]![0], at[0]![1]], ...at.slice(1).map(([x, y]) => ["L", x, y] as const), ["Z"]];
}

/**
 * The waveform band, local px centred on the key word: a solid core `hw` by `core` either side of the middle, zigzag peaks on
 * both edges (alternating top and bottom), tapering to needle points `overhang` past the core. `f` re-rolls the peaks.
 */
function bandPath(hw: number, core: number, overhang: number, size: number, f: number): PathCmd[] {
  const half = hw + overhang;
  const n = Math.max(8, Math.round((2 * half) / (PEAK_STEP * size)));
  const top: [number, number][] = [];
  const bottom: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const x = -half + (2 * half * i) / n;
    const env = Math.min(1, Math.max(0, (half - Math.abs(x)) / overhang)) ** 0.85;
    const swell = 0.62 + 0.38 * Math.sin(i * 0.55 + f * 0.9);
    const peakT = i % 2 === 0 ? (PEAK_MIN + PEAK_SPAN * hash(f, i) * swell) * size : 0;
    const peakB = i % 2 === 1 ? (PEAK_MIN + PEAK_SPAN * hash(f + 91, i) * swell) * size : 0;
    top.push([x, -(core + peakT) * env]);
    bottom.push([x, (core + peakB) * env]);
  }
  const points = [...top, ...bottom.reverse()];
  return [["M", points[0]![0], points[0]![1]], ...points.slice(1).map(([x, y]) => ["L", x, y] as const), ["Z"]];
}

const scalePath = (path: readonly PathCmd[], k: number): PathCmd[] =>
  path.map((cmd): PathCmd => (cmd[0] === "Z" ? cmd : cmd[0] === "C" ? ["C", cmd[1] * k, cmd[2] * k, cmd[3] * k, cmd[4] * k, cmd[5] * k, cmd[6] * k] : [cmd[0], cmd[1] * k, cmd[2] * k]));

interface Cap {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly hero: boolean;
  readonly minor: boolean;
  /** Sample px. */
  readonly size: number;
  readonly advance: number;
  readonly inkTop: number;
  readonly inkBottom: number;
  /** A key word's band overhang past the word, share of its size. */
  readonly overhang: number;
  /** The row footprint at rest: the word and its edge, a key word with its band. */
  readonly w: number;
}

export const momentumProgram = galleryScene("momentum", 1290, (ctx) => {
  const { cue, to, bounds, from: windowFrom } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const c = input.colours;
  const words = cue.words;

  // Colours as drawn: words on their dark edge, the key word's ink on the band.
  const defaults = captionSceneMeta("momentum").colours;
  const reads = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const white = reads(c.primary, EDGE) ? c.primary : defaults.primary;
  const yellow = reads(c.accent, EDGE) ? c.accent : defaults.accent;
  const wave = reads(HERO_FACE, c.highlight) ? c.highlight : defaults.highlight;
  const waveShadow = wave.toUpperCase() === SAMPLE_WAVE ? SAMPLE_WAVE_SHADOW : mixColour(wave, "#000000", 0.6);
  const bandHidden = ELEMENTS.hidden(input, "band");
  const chevA = sceneColour(input, CHEVRON_A);
  const chevB = sceneColour(input, CHEVRON_B);
  const [outerColour, innerColour] = sceneCueLook(cue) % 2 ? [chevB, chevA] : [chevA, chevB];

  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)));

  // Measurements per 100 sample px.
  const memo = new Map<string, { advance: number; inkTop: number; inkBottom: number }>();
  const metric = (text: string, hero: boolean) => {
    const key = `${hero ? 1 : 0}${text}`;
    let hit = memo.get(key);
    if (!hit) {
      const m = input.measure(text, FACE, 100 * u, hero ? HERO_SPACING : SPACING);
      hit = { advance: m.advance / u, inkTop: m.inkTop / u, inkBottom: m.inkBottom / u };
      memo.set(key, hit);
    }
    return hit;
  };

  // The column: the lane less the widest chevron frame (outer chevrons of the tallest frame, the gap, the inner pair, the kick).
  const clipX1 = bounds.x1 + 4;
  const clipX2 = bounds.x2 - 4;
  const zone = (bounds.x2 - bounds.x1) / u - 8;
  const sideOf = (hc: number) => CHEV_GAP + hc * 0.62 * 0.25 + CHEV_SPACE + hc * 0.25 + KICK + CHEV_STROKE / 2;
  // A single word fits inside the tallest frame's column, so a fitted long word never shrinks the block; rows of ordinary
  // words wrap at the sample's 660 px, and a block wider than the lane then shrinks as a whole (as the sample's did).
  const column = Math.max(120, Math.min(MAX_ROW, zone - 2 * sideOf(HC_MAX)));
  const rowColumn = Math.max(column, Math.min(MAX_ROW, zone - 2 * sideOf(HC_MIN)));

  const hasHero = words.some((word) => word.role === "hero");
  /** Footprint per px of size: what must fit the column (a key word with its band, `overhang` a share of its size). */
  const perPx = (text: string, hero: boolean, overhang = OVERHANG) => metric(text, hero).advance / 100 + (hero ? 2 * (PAD_X + overhang) : 2 * STROKE);
  const capOf = (word: number, part: number, parts: number, text: string, hero: boolean, size: number, overhang = OVERHANG): Cap => {
    const m = metric(text, hero);
    const advance = (m.advance * size) / 100;
    return {
      word, part, parts, text, hero, minor: words[word]!.role === "minor", size, advance,
      inkTop: (m.inkTop * size) / 100, inkBottom: (m.inkBottom * size) / 100, overhang,
      w: advance + (hero ? 2 * (PAD_X + overhang) * size : 2 * STROKE * size),
    };
  };

  /** A word broken between clusters into the fewest even parts that fit the column at `size`, never more than `cap`. */
  const chunks = (text: string, size: number, hero: boolean, cap: number): string[] => {
    const clusters = captionTextClusters(text);
    const split = (room: number) => {
      const out: string[] = [];
      let row = "";
      for (const g of clusters) {
        if (row && metric(row + g, hero).advance > room) {
          out.push(row);
          row = "";
        }
        row += g;
      }
      if (row) out.push(row);
      return out;
    };
    const room = (column / size - (hero ? 2 * (PAD_X + MIN_OVERHANG) : 2 * STROKE)) * 100;
    const count = Math.min(cap, split(room).length);
    let lo = 0;
    let hi = Math.max(room, metric(text, hero).advance + 1);
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (split(mid).length <= count) hi = mid;
      else lo = mid;
    }
    // The fewest parts found, cut where the clusters' running width passes each even share.
    const parts = split(hi).length;
    const widths = clusters.map((g) => metric(g, hero).advance);
    const sum = widths.reduce((a, b) => a + b, 0);
    const out: string[] = [];
    let row = "";
    let run = 0;
    clusters.forEach((g, at) => {
      const share = (sum * (out.length + 1)) / parts;
      if (row && out.length < parts - 1 && run + widths[at]! / 2 > share) {
        out.push(row);
        row = "";
      }
      row += g;
      run += widths[at]!;
    });
    if (row) out.push(row);
    return out;
  };

  const plan = (scale: number, cap: number) => {
    const caps: Cap[] = [];
    words.forEach((word, at) => {
      const hero = word.role === "hero";
      const minor = word.role === "minor";
      const base = hero ? HERO : (hasHero ? (minor ? MINOR : BODY) : minor ? SOLO_MINOR : SOLO) * scale;
      const floor = hero ? HERO_FLOOR : BODY_FLOOR;
      const text = texts[at]!;
      if (perPx(text, hero) * base <= column) {
        caps.push(capOf(at, 0, 1, text, hero, base));
        return;
      }
      // A key word first shortens its band's overhang, at its full size.
      const overhang = hero ? Math.max(MIN_OVERHANG, (column / base - metric(text, hero).advance / 100) / 2 - PAD_X) : OVERHANG;
      if (hero && overhang < OVERHANG && perPx(text, hero, overhang) * base <= column + 0.01) {
        caps.push(capOf(at, 0, 1, text, hero, base, overhang));
        return;
      }
      const short = hero ? MIN_OVERHANG : OVERHANG;
      const fitted = column / perPx(text, hero, short);
      if (fitted >= Math.min(floor, base) || !BREAKABLE.test(text)) {
        caps.push(capOf(at, 0, 1, text, hero, fitted, short));
        return;
      }
      const pieces = chunks(text, Math.min(floor, base), hero, cap);
      // At the floor when the parts fit `cap`; a pathological token keeps all its text in `cap` smaller parts.
      const size = Math.min(base, floor, column / Math.max(...pieces.map((piece) => perPx(piece, hero, short))));
      for (const [part, piece] of pieces.entries()) caps.push(capOf(at, part, pieces.length, piece, hero, size, short));
    });
    const rows: Cap[][] = [];
    let run: Cap[] = [];
    let ordinaryRows = 0;
    const flush = () => {
      if (!run.length) return;
      const split = balancedRows(run.map((cap) => cap.w), WORD_GAP * scale, rowColumn);
      for (const row of split) rows.push(row.map((at) => run[at]!));
      ordinaryRows += split.length;
      run = [];
    };
    for (const cap of caps) {
      if (cap.hero || cap.parts > 1) {
        flush();
        rows.push([cap]);
      } else run.push(cap);
    }
    flush();
    return { caps, rows, ordinaryRows, scale };
  };
  const choose = (cap: number) => {
    for (const limit of [2, 3]) {
      for (const scale of SCALES) {
        const candidate = plan(scale, cap);
        if (candidate.ordinaryRows <= limit) return candidate;
      }
    }
    return plan(SCALES[SCALES.length - 1]!, cap);
  };
  // The cue's layers a part always costs (its text and look, a key word's band) stay within the budget with the chevrons: the
  // per-token part cap comes down until they do, and long tokens shrink to keep every grapheme in fewer parts.
  const mandatory = (caps: readonly Cap[]) => caps.reduce((sum, cap) => sum + (cap.hero && !bandHidden ? HERO_PART_LAYERS + BAND_LAYERS : PART_LAYERS), 0);
  let partCap = MAX_PARTS;
  let chosen = choose(partCap);
  while (partCap > 1 && mandatory(chosen.caps) + CHEVRON_LAYERS > SCENE_PIECE_BUDGET) chosen = choose(--partCap);
  const { rows, scale } = chosen;
  const gap = WORD_GAP * scale;

  // Horizontal layout, sample px from the block's centre.
  interface Placed {
    readonly cap: Cap;
    readonly row: number;
    readonly x: number;
    readonly halfW: number;
    punch: number;
  }
  const rowWidths = rows.map((row) => row.reduce((sum, cap) => sum + cap.w, 0) + gap * (row.length - 1));
  const rowHalf = Math.max(...rowWidths) / 2;
  const innerX = rowHalf + CHEV_GAP;
  /** How far a word's largest pose may reach from the centre: clear of the inner chevrons' outline. */
  const reach = innerX - CHEV_STROKE / 2 - 4;
  const placed: Placed[] = [];
  rows.forEach((row, r) => {
    const order = rowVisualOrder(row.map((cap) => cap.text), ctx.rtl ? "rtl" : "ltr");
    let x = -rowWidths[r]! / 2;
    const inRow: Placed[] = [];
    for (const i of order) {
      const cap = row[i]!;
      inRow.push({ cap, row: r, x: x + cap.w / 2, halfW: cap.w / 2, punch: 1 });
      x += cap.w + gap;
    }
    inRow.forEach((p, i) => {
      // The punch grows a word about its middle: never into a neighbour (which may punch too) or past the chevrons.
      const room = Math.min(
        i > 0 ? gap / 2 - 2 : reach - (p.x + p.halfW),
        i < inRow.length - 1 ? gap / 2 - 2 : reach + (p.x - p.halfW),
        reach - (Math.abs(p.x) + p.halfW),
      );
      const reachHalf = p.halfW + Math.max(0, room);
      const heroHalf = p.halfW - (p.cap.overhang - PUNCH_OVERHANG) * p.cap.size;
      p.punch = Math.max(1, p.cap.hero && !bandHidden ? Math.min(HERO_PUNCH, reachHalf / heroHalf) : Math.min(p.cap.hero ? HERO_PUNCH : PUNCH, reachHalf / p.halfW));
    });
    placed.push(...inRow);
  });

  // Vertical layout: the sample's cap gaps, never closer than the rows' largest poses.
  interface RowMetric {
    readonly inkTop: number;
    readonly inkBottom: number;
    readonly above: number;
    readonly below: number;
    baseline: number;
  }
  const rowMetrics: RowMetric[] = rows.map((row, r) => {
    const inkTop = Math.min(...row.map((cap) => cap.inkTop));
    const inkBottom = Math.max(...row.map((cap) => cap.inkBottom));
    const mid = (inkTop + inkBottom) / 2;
    const half = (inkBottom - inkTop) / 2;
    const punch = Math.max(...placed.filter((p) => p.row === r).map((p) => p.punch));
    const cap = row[0]!;
    if (cap.hero && !bandHidden) {
      const extent = (half + HERO_STROKE * cap.size + PAD_Y * cap.size + (PEAK_MIN + PEAK_SPAN) * cap.size) * punch;
      return { inkTop, inkBottom, above: -mid + extent, below: mid + extent + BAND_DROP.dy * cap.size, baseline: 0 };
    }
    const stroke = Math.max(...row.map((one) => STROKE * one.size));
    const extent = half * punch + stroke;
    return { inkTop, inkBottom, above: -mid + extent, below: mid + extent, baseline: 0 };
  });
  rowMetrics.forEach((row, r) => {
    if (r === 0) return;
    const prev = rowMetrics[r - 1]!;
    const heroNear = rows[r]![0]!.hero || rows[r - 1]![0]!.hero;
    const capGap = heroNear ? HERO_GAP : ROW_GAP;
    row.baseline = Math.max(prev.baseline + prev.inkBottom + capGap - row.inkTop, prev.baseline + prev.below + CLEAR + row.above);
  });
  const capTop = rowMetrics[0]!.baseline + rowMetrics[0]!.inkTop;
  const capBottom = rowMetrics.at(-1)!.baseline + rowMetrics.at(-1)!.inkBottom;
  const middle = (capTop + capBottom) / 2;
  for (const row of rowMetrics) row.baseline -= middle;
  const total = capBottom - capTop;

  // Chevron frame, sized to the block; the whole block shrinks only when the lane is narrower than the frame.
  const hc = Math.min(HC_MAX, Math.max(HC_MIN, total + 24));
  const wo = hc * 0.25;
  const hi = hc * 0.62;
  const wi = hi * 0.25;
  const span = 2 * (innerX + wi + CHEV_SPACE + wo + KICK + CHEV_STROKE / 2);
  const k = Math.min(1, zone / span);
  const ku = k * u;
  const cx = space.x(540);
  const cy = space.y(1290);
  const X = (x: number) => cx + x * ku;
  const Y = (y: number) => cy + y * ku;

  // Timing.
  const exitAt = ctx.exitAt;
  const exitOn = ctx.exit;
  const exitFade = (t: number) => (exitOn ? EASES.in(prog(t, exitAt, to - exitAt)) : 0);
  const fadeFrames = (from: number): Frames => (exitOn ? [[from, 1], [exitAt, 1], [to, 0, "in"]] : [[from, 1]]);
  const withExit = (frames: Frames, from: number): Frames => (exitOn ? [...frames, [Math.max(exitAt, from), 1], [to, 0.96, "in"]] : frames);

  const pieces: Piece[] = [];
  const pivotOf = (p: Placed) => {
    const row = rowMetrics[p.row]!;
    const mid = (p.cap.inkTop + p.cap.inkBottom) / 2;
    return { x: X(p.x), y: Y(row.baseline + mid), mid, baseline: row.baseline };
  };

  interface Band {
    readonly p: Placed;
    readonly from: number;
    readonly heroFrom: number;
    readonly scaleFrames: Frames;
  }
  const bands: Band[] = [];

  for (const p of placed) {
    const { cap } = p;
    const word = words[cap.word]!;
    const size = cap.size;
    const darkInk = cap.hero && !bandHidden;
    const timing = ctx.enter(word, cap.hero ? HERO_PUNCH_MS : PUNCH_MS, APPEAR);
    const { from, settled, motion } = timing;
    // The punch may run on past the onset, but the word is near its rest size on its first spoken frame.
    const onset = exportFrameAtOrAfter(word.startMs, fps);
    const done = motion ? EASES.outExpo(prog(onset, from, settled - from)) : 1;
    const punch = done < 1 ? Math.min(p.punch, (ONSET_SCALE - done) / (1 - done)) : p.punch;
    const scaleFrames: Frames = motion && punch > 1 ? [[from, punch], [settled, 1, "outExpo"]] : [[from, 1]];
    const s = withExit(scaleFrames, settled);
    const { x, y, mid } = pivotOf(p);
    const shadows: Shadow[] | undefined = darkInk
      ? undefined
      : [
          { dx: 0, dy: 0.045 * size * ku, blur: 0, colour: WORD_SHADOW, alpha: 0.5 },
          { dx: 0, dy: 0.04 * size * ku, blur: 0.07 * size * ku, colour: WORD_SHADOW, alpha: 0.5 },
        ];
    const id = cap.parts > 1 ? `${ctx.id}:w${cap.word}l${cap.part}` : `${ctx.id}:w${cap.word}`;
    const text: TextPiece = {
      id, kind: "text", z: 6, fromMs: from, toMs: to, text: cap.text, face: FACE, sizePx: size * ku,
      letterSpacingEm: cap.hero ? HERO_SPACING : SPACING,
      fill: darkInk ? HERO_FACE : cap.minor ? yellow : white,
      stroke: { widthPx: (darkInk ? HERO_STROKE : STROKE) * size * ku, colour: EDGE },
      ...(shadows ? { shadows } : {}),
      anchor: "baseline-center", language: cue.language,
      origin: { dx: 0, dy: mid * ku },
      track: { x: [[from, x]], y: [[from, y]], sx: s, sy: s, o: fadeFrames(from) },
    };
    pieces.push(text);
    if (darkInk) bands.push({ p, from, heroFrom: from, scaleFrames: s });
  }

  // The bands: each a run of jitter steps sharing one track. Every band's first step is in the reserved layers; the rest of the
  // budget (at most BAND_STEPS steps a cue) is shared by the bands in proportion to how long they show.
  const spare = Math.max(0, Math.floor((SCENE_PIECE_BUDGET - mandatory(chosen.caps) - CHEVRON_LAYERS) / BAND_LAYERS));
  const extraSteps = Math.min(spare, Math.max(0, BAND_STEPS - bands.length));
  // The whip is planned on the export grid: it starts no later than 140 ms before the onset and half a frame before the second
  // painted frame ahead of the word's first, so it shows on at least two frames at any rate (about 0.6 then 0.95 wide), clamped
  // to the cue's window. With fewer than two frames of room the band appears with its word.
  const frameMs = 1000 / fps;
  const plans = bands.map((band) => {
    const word = words[band.p.cap.word]!;
    const wordFrame = exportFrameAtOrAfter(band.heroFrom, fps);
    const f1 = exportFrameAtOrAfter(wordFrame - 2 * frameMs - 1, fps);
    const whipStart = Math.min(word.startMs - WHIP_LEAD, f1 - frameMs / 2);
    const bf = Math.max(windowFrom, whipStart);
    const first = paintedFrameCount(bf, band.heroFrom, fps) < 2;
    return { band, bf: first ? band.heroFrom : bf, first, whipStart, whipMs: wordFrame - whipStart + frameMs };
  });
  const totalSpan = plans.reduce((sum, plan) => sum + Math.max(1, to - plan.bf), 0);
  for (const { band, bf, first, whipStart, whipMs } of plans) {
    const allow = 1 + Math.floor((extraSteps * Math.max(1, to - bf)) / totalSpan);
    const stride = Math.max(1, Math.ceil((to - bf) / JITTER_MS / allow));
    const { p, heroFrom } = band;
    const { cap } = p;
    const size = cap.size;
    const { x, y } = pivotOf(p);
    const halfInkX = cap.advance / 2 + HERO_STROKE * size;
    const halfInkY = (cap.inkBottom - cap.inkTop) / 2 + HERO_STROKE * size;
    const hw = cap.advance / 2 + PAD_X * size;
    const core = (cap.inkBottom - cap.inkTop) / 2 + PAD_Y * size + HERO_STROKE * size;
    const overhang = cap.overhang * size;
    const coverX = halfInkX / hw;
    const coverY = halfInkY / core;
    const hs = (t: number) => kf(t, band.scaleFrames);
    const whipX = (t: number) => (first ? 1 : EASES.outExpo(prog(t, whipStart, whipMs)));
    const whipY = (t: number) => (first ? 1 : lerp(0.15, 1, EASES.outExpo(prog(t, whipStart, whipMs - frameMs))));
    const sx = (t: number) => (t < heroFrom ? Math.max(0.001, whipX(t)) : hs(t) * Math.max(whipX(t), coverX));
    const sy = (t: number) => (t < heroFrom ? Math.max(0.05, whipY(t)) : hs(t) * Math.max(whipY(t), coverY));
    const edges = [bf, heroFrom, whipStart + whipMs - frameMs, whipStart + whipMs, ...band.scaleFrames.map((frame) => frame[0]), exitAt, to];
    const sampled = (fn: (t: number) => number) => {
      const after = sampleFrames(fn, edges, 0.004, { range: [heroFrom, to], simplify: true });
      if (heroFrom <= bf) return after;
      const before = sampleFrames(fn, edges, 0.004, { range: [bf, heroFrom - 0.01], simplify: true });
      return [...before, ...after];
    };
    const track: Track = { x: [[bf, x]], y: [[bf, y]], sx: sampled(sx), sy: sampled(sy), o: fadeFrames(bf) };
    const shadow: Shadow = { dx: BAND_DROP.dx * size * ku, dy: BAND_DROP.dy * size * ku, blur: 0, colour: waveShadow, alpha: 1 };
    /** A step's overhang: shortened while the word is punched so the band is never wider than at rest. */
    const overhangFor = (a: number, b: number) => {
      if (b <= heroFrom) return overhang;
      const largest = hs(Math.max(a, heroFrom));
      return Math.max(PUNCH_OVERHANG * size, Math.min(overhang, (hw + overhang) / largest - hw));
    };
    const pathAt = (f: number, reach = overhang) => scalePath(bandPath(hw, core, reach, size, f), ku);
    const bandPiece = (id: string, fromMs: number, toMs: number, f: number, own: Track): ShapePiece => ({
      id, kind: "shape", element: element("band"), z: 2, fromMs, toMs, path: pathAt(f, overhangFor(fromMs, toMs)), fill: { colour: wave }, shadows: [shadow], track: own,
    });
    const wordId = cap.parts > 1 ? `w${cap.word}l` : `w${cap.word}`;
    if (paintedFrameCount(bf, to, fps) < 2) {
      // A key word that paints once: one still band in its settled pose, named as a part of the word so it stays under it.
      const still: Track = { x: [[bf, x]], y: [[bf, y]], sx: [[bf, Math.max(1, coverX)]], sy: [[bf, Math.max(1, coverY)]] };
      pieces.push(bandPiece(`${ctx.id}:w${cap.word}l${90 + cap.part}`, bf, to, Math.floor(bf / JITTER_MS), still));
      continue;
    }
    // Step edges on the 12 fps grid, moved onto export frames, every step at least two painted frames.
    const step = JITTER_MS * stride;
    const cuts: number[] = [bf];
    for (let g = (Math.floor(bf / step) + 1) * step; g < to; g += step) {
      const at = exportFrameAtOrAfter(g, fps);
      if (at < to && at > cuts.at(-1)!) cuts.push(at);
    }
    cuts.push(to);
    const segments: [number, number][] = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      const seg: [number, number] = [cuts[i]!, cuts[i + 1]!];
      const last = segments.at(-1);
      if (last && paintedFrameCount(last[0], last[1], fps) < 2) last[1] = seg[1];
      else segments.push(seg);
    }
    const tail = segments.at(-1)!;
    if (segments.length > 1 && paintedFrameCount(tail[0], tail[1], fps) < 2) {
      segments.pop();
      segments.at(-1)![1] = tail[1];
    }
    // Never more steps than the band's share: the shortest neighbouring pair joins until it fits.
    while (segments.length > allow) {
      let best = 0;
      for (let i = 1; i < segments.length - 1; i++) if (segments[i + 1]![1] - segments[i]![0] < segments[best + 1]![1] - segments[best]![0]) best = i;
      segments.splice(best, 2, [segments[best]![0], segments[best + 1]![1]]);
    }
    segments.forEach(([a, b], n) => {
      pieces.push(bandPiece(`${ctx.id}:${wordId}${cap.parts > 1 ? cap.part : ""}band${n}`, a, b, Math.floor(a / JITTER_MS), track));
    });
  }

  // The chevrons slide in from the lane's edges (cut there), jolt outward with every spoken word, and slide back out on exit.
  const from = windowFrom;
  const midY = Y(0);
  const starts = words.map((word) => word.startMs).filter((at) => at >= from && at < to);
  const kick = (t: number) => {
    let best = 0;
    for (const at of starts) if (t >= at) best = Math.max(best, KICK * (1 - prog(t - at, 0, KICK_MS)) ** 2);
    return best;
  };
  const clip = { x1: [[from, clipX1]] as Frames, x2: [[from, clipX2]] as Frames, y1: [[from, -input.canvas.height]] as Frames, y2: [[from, 2 * input.canvas.height]] as Frames };
  const chevron = (key: string, left: boolean, w: number, h: number, restLeft: number, delay: number, nudge: number, colour: string, hollow: boolean) => {
    const pad = CHEV_STROKE / 2;
    const body = scalePath(chevronPath(w + 2 * pad, h + 2 * pad, !left), ku);
    const width = (w + 2 * pad) * ku;
    const rest = X(restLeft - pad);
    const start = left ? clipX1 - width - 2 : clipX2 + 2;
    const slide = (t: number) => EASES.outExpo(prog(t, from + delay, SLIDE_MS));
    const xAt = (t: number) => rest + (start - rest) * (1 - slide(t) + exitFade(t)) + (left ? -1 : 1) * nudge * kick(t) * ku;
    const edges = [from, from + delay, from + delay + SLIDE_MS, ...starts, ...starts.map((at) => at + KICK_MS), exitAt, to];
    const x = sampleFrames(xAt, edges, 0.3, { range: [from, to], simplify: true });
    const y: Frames = [[from, midY - ((h + 2 * pad) / 2) * ku]];
    const base = { kind: "shape" as const, element: element("chevrons"), z: 1, fromMs: from, toMs: to, path: body, clip };
    if (!hollow) {
      pieces.push({ ...base, id: `${ctx.id}:chev${key}`, fill: { colour }, track: { x, y } });
      return;
    }
    const outline = scalePath(chevronPath(w, h, !left), ku);
    const fillO: Frames = [[from, 1], [from + HOLLOW_AT, 1], [from + HOLLOW_AT + HOLLOW_MS, HOLLOW_TO, "inOut"]];
    const yOutline: Frames = [[from, midY - (h / 2) * ku]];
    const xOutline = x.map((frame): readonly [number, number] => [frame[0], frame[1] + pad * ku]);
    pieces.push({ ...base, id: `${ctx.id}:chev${key}`, path: outline, fill: { colour }, track: { x: xOutline, y: yOutline, o: fillO } });
    pieces.push({ ...base, id: `${ctx.id}:chev${key}line`, path: outline, stroke: { widthPx: CHEV_STROKE * ku, colour }, track: { x: xOutline, y: yOutline } });
  };
  const outerLeft = -(innerX + wi + CHEV_SPACE + wo);
  chevron("lo", true, wo, hc, outerLeft, 0, 0.5, outerColour, true);
  chevron("li", true, wi, hi, -(innerX + wi), INNER_DELAY, 1, innerColour, false);
  chevron("ri", false, wi, hi, innerX, INNER_DELAY, 1, innerColour, false);
  chevron("ro", false, wo, hc, innerX + wi + CHEV_SPACE, 0, 0.5, outerColour, true);
  return pieces;
}, undefined, APPEAR);
