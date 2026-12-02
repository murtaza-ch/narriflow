import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { type Frames, kf } from "../ease";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount } from "../frame-grid";
import { sampleFrames } from "../frames";
import { balancedRows, rowVisualOrder } from "../layout";
import { type SceneCapabilities, type SceneExtraColour, sceneCase, sceneColour } from "../look";
import type { Piece, TextPiece } from "../scene";
import { galleryScene } from "./gallery-layout";

/**
 * Ruckus (`samples/templates/m110-ruckus.js`, after Motion Array "Big Game Grunge"): big-game sports lettering. Every red word
 * is a towering compressed cap (Teko Bold stretched 1.12 taller) with a heavy black edge and a hard violet drop under it; small
 * connective words are ivory caps tucked beside the red ones, stacked two high like a lockup (the first on the red cap line,
 * the second on the red baseline). Every spoken word appears whole and settles from 96% to 100% width. The key word is the
 * signature: it lands huge on a row of its own, its letters kick out of line (alternating shear and uneven baseline jumps, like
 * hand-cut sports type) and snap back straight by about 280 ms, while its violet drop pumps 10% wider and back like an
 * accordion. No plates, chevrons, texture or ornaments: the lettering does the work. Cues hard-cut, as in the sample.
 *
 * Sizes, and the preset's 200 px limit. The program draws in sample px times the user's size scale, and that scale is the
 * preset's `fontSize / bodyPx` (`registry.ts`). The catalogue's `bodyPx` is 172: the font size of the red words around a key
 * word (124 px cap after the stretch), the size most words of real speech take, since nearly every planned cue has a key word.
 * The preset's default `fontSize` is `bodyPx`, so it must be at most 200; 172 keeps the default scale at 1 and lets the user
 * enlarge to 200/172 = 1.16. Everything else is a multiple of that body, not a second size the preset has to hold: a cue with
 * no key word sets its red words at 264 px (190 px cap, 1.53x the body), and the key word at up to 417 px (300 px cap, 2.42x),
 * limited to 730 px of letters, so DONE, WILD and OWN land at 330-417 px and WRONG at about 250 px, as in the approved sample.
 * Were `bodyPx` the key word's size it could not be a preset `fontSize` at all, and the body would shrink with it.
 *
 * Changes from the sample, and why:
 * - **Rows from the words.** The sample's greedy rows become balanced rows by measured width (up to its 840 px, less where the
 *   lane is narrower). Ivory columns still travel with the red word before them (with the next one at the start of a run), so
 *   no row is ivory words alone unless the cue has no red word: then they sit side by side at 0.7 of the row. Every key word
 *   has a row of its own (the sample honoured only the first). A cue with no key word takes the largest cap from 190 down to
 *   100 px that sets it in two rows, as the sample's did. A cue taller than its lane is laid out again at smaller sizes (down
 *   to 0.42), keeping the proportions, instead of being shrunk after the fact.
 * - **Rows stack on measured ink.** Each row keeps the sample's 26 px between rows' outermost ink, with the edge, the drop and
 *   the key word's kick, from the face's measured ink, so Devanagari and accented capitals grow the block. Two stacked ivory
 *   words keep 6 px between the first one's drop and the second one's edge; taller ink lifts the first word.
 * - **Long words and other scripts.** Text is capitalised for the cue's language and composed (NFC). A word too wide shrinks to
 *   a floor (key word 150 px cap, red words 100 or 76, ivory 34); below it a Latin, Greek, Cyrillic or CJK word breaks at
 *   grapheme clusters into the fewest even parts, one row each (at most 8, and at most 24 parts a cue); a joined script never
 *   breaks, it shrinks. Right to left, rows run right to left and ivory columns hug the red word beside them on the other side.
 *   Nastaliq small words take 0.7 of the row and are never stacked: the fallback face draws them far smaller than Teko caps.
 *   Only a key word in Latin, Greek or Cyrillic (and digits) of at most 18 letters kicks letter by letter; Devanagari, Arabic,
 *   CJK and longer key words stay whole and upright (libass and the Studio place a fallback face's marks differently under
 *   shear) and keep the accordion drop, which is the signature on every key word.
 * - **Timing on painted frames.** A word paints from the first export frame up to 45 ms before it is spoken (the sample's 30 ms
 *   lead holds no frame at 24 or 25 fps), never before the previous word is spoken; a cue's first word paints from its window,
 *   so a handoff never leaves a blank frame. The kick runs from 30 ms before the word to 280 ms after it, as the sample's, and is
 *   compressed into the time the cue has; with fewer than three painted frames the word appears straight, and a key word that
 *   paints once keeps its drop as a still part of the word (`w<n>l9x`). On its first spoken frame the key word is opaque, at
 *   least 0.96 of its width, its letters at most 4 degrees off straight and 7.5% of its cap off the baseline.
 * - **Drops and edges.** The black edge is an outside stroke (the sample's centred stroke halved) and scales with the stretch, as
 *   the sample's did inside its stretched group. An ordinary word's hard drop is a shadow of the word (with the edge in drop
 *   colour, as the sample's stroked copy), so a word that paints once keeps it. The key word's drop is its own copy (a `shade`),
 *   so it can pump wider while the letters kick; a user shadow replaces every drop. The outline is locked: the black edge is
 *   what lets red, ivory and any brand colour read on footage, and the key word's letters carry it one by one.
 * - **Colours as received.** Red words take the primary, the key word the highlight, the ivory words the accent; each keeps 3:1
 *   on the black edge, else the style's own colour for that slot alone. The violet drop is an extra colour; the ivory words'
 *   plum drop stays fixed.
 */

export const RUCKUS_DEMO: DemoScript = {
  lines: [
    "they:b said:b you:m were:m DONE:h@560",
    "never:b back:b down:b",
    "prove:b them:m WRONG:h@560",
    "this:b crowd:b goes:b WILD:h@540",
    "OWN:h@520 the:m moment:b@420",
  ],
  options: { rate: 235, gap: 30, cueGap: 170, tail: 820, lead: 110 },
};

const FACE = "Teko Bold" as const;

/** Vertical stretch of every word: extremely tall caps. */
const SY = 1.12;
/** Visual cap heights, sample px: the key word (and its letters' width limit), red words around it, red words of a cue with none. */
const HERO_CAP = 300;
const HERO_MAX_W = 730;
const SUPPORT_CAP = 124;
const SOLO_CAP = 190;
/** The smallest cap a cue with no key word shrinks to while it needs more than two rows. */
const SOLO_TWO_ROWS = 100;
/** Floors before a word breaks (visual caps). */
const HERO_FLOOR = 150;
const SOLO_FLOOR = 100;
const SUPPORT_FLOOR = 76;
const MINOR_FLOOR = 34;
/** Ivory word cap relative to its row; on a row with no red word. */
const MINOR_RATIO = 0.42;
const ALONE_RATIO = 0.7;
/** Widest row, clear space between rows' ink, between stacked ivory words (sample px), space between words (of the row cap). */
const MAX_ROW = 840;
const ROW_GAP = 26;
const MINOR_GAP = 6;
const WORD_GAP = 0.17;
/** The key word's letter spacing (em). */
const HERO_SPACING = 0.03;
/** Whole-cue size ladder when a cue is taller than its lane. */
const LADDER = [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.42] as const;

/** Every word's width settle. */
const SETTLE = { from: 0.96, ms: 160 } as const;
/** How early a word may paint (ms). */
const APPEAR = 45;
/** The kick: baseline jump (of the cap), shear (the sample's 4.5 degrees inside its stretched group, as drawn), per-letter pattern. */
const KICK_Y = 0.075;
const KICK_SKEW = (Math.atan(Math.tan((4.5 * Math.PI) / 180) / SY) * 180) / Math.PI;
const PAT = [1, -0.6, 0.85, -1, 0.5, -0.8, 0.7, -0.55, 0.9, -0.65, 0.6, -0.9] as const;
/** The kick and the accordion, ms from the key word's spoken start (the sample's), and the frames they need. */
const KICK_FRAMES: Frames = [[-30, 0.6], [45, 1, "out"], [185, -0.16, "inOut"], [280, 0, "out"]];
const ACCORDION_FRAMES: Frames = [[-30, 1.02], [90, 1.1, "outExpo"], [280, 1, "inOut"]];
const KICK_END = 280;
const KICK_MIN_FRAMES = 3;
const MAX_KICK_LETTERS = 18;
/** The accordion's widest drop. */
const ACCORDION = 1.1;

const MAX_PARTS = 8;
const MAX_ITEMS = 24;

const EDGE = "#09070D";
const DROP_MINOR = "#3A1A4A";
const DROP: SceneExtraColour = { id: "drop", label: "Drop", default: "#6A2CA8" };

export const RUCKUS_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: [],
  colours: { primary: "Words", highlight: "Key word", accent: "Small words" },
  extraColours: [DROP],
  // The black edge carries every colour's contrast and the key word's letters draw it one by one; a user outline would replace it.
  locks: ["outline"],
};

const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{S}\p{M}ー]+$/u;
/** Small words drawn larger and never stacked: Nastaliq draws far smaller than Teko's caps at the same size. */
const SMALL_SCRIPT = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u;
/** Key words that kick letter by letter. */
const KICKING = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}\p{P}\p{S}\p{M}]+$/u;

type Kind = "hero" | "red" | "minor";

interface Item {
  readonly word: number;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly kind: Kind;
  /** Visual cap height and font size before the stretch, sample px. */
  readonly cap: number;
  readonly size: number;
  readonly spacing: number;
  readonly adv: number;
  /** Ink above (negative) and below the baseline before the stretch, at least the cap. */
  readonly inkTop: number;
  readonly inkBottom: number;
  /** Outside edge and hard drop offset before the stretch. */
  readonly edge: number;
  readonly dx: number;
  readonly dy: number;
}

interface Unit {
  readonly red: Item | null;
  readonly minors: Item[];
}

interface RowPlan {
  readonly units: Unit[];
  /** The row's red cap (the minors' reference). */
  readonly cap: number;
  readonly alone: boolean;
}

const drawing = (kind: Kind, cap: number) =>
  kind === "minor"
    ? { edge: Math.max(7, 0.13 * cap) / 2, dx: Math.max(3, 0.05 * cap), dy: Math.max(4, 0.07 * cap) }
    : kind === "hero"
      ? { edge: (0.085 * cap) / 2, dx: 0.04 * cap, dy: 0.06 * cap }
      : { edge: Math.max(9, 0.1 * cap) / 2, dx: Math.max(4, 0.045 * cap), dy: Math.max(6, 0.065 * cap) };

/** Visual reach above and below the baseline (sample px): ink, edge, drop, and the key word's kick both ways. */
const up = (it: Item) => (-it.inkTop + it.edge) * SY + (it.kind === "hero" ? KICK_Y * it.cap : 0);
const down = (it: Item) => (it.inkBottom + it.edge + it.dy) * SY + (it.kind === "hero" ? KICK_Y * it.cap : 0);

export const ruckusProgram = galleryScene("ruckus", 1290, (ctx) => {
  const { cue, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const c = input.colours;
  const words = cue.words;
  const rtl = ctx.rtl;

  // Colours as received, each slot on the black edge, else that slot's own default.
  const defaults = captionSceneMeta("ruckus").colours;
  const reads = (colour: string) => captionColourContrast(colour, EDGE) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const red = reads(c.primary) ? c.primary : defaults.primary;
  const key = reads(c.highlight) ? c.highlight : defaults.highlight;
  const ivory = reads(c.accent) ? c.accent : defaults.accent;
  const drop = sceneColour(input, DROP);

  // Measurements per 100 sample px.
  const memo = new Map<string, { advance: number; inkTop: number; inkBottom: number }>();
  const metric = (text: string, spacing: number) => {
    const at = `${spacing}\0${text}`;
    let hit = memo.get(at);
    if (!hit) {
      const m = input.measure(text, FACE, 100 * u, spacing);
      hit = { advance: m.advance / u, inkTop: m.inkTop / u, inkBottom: m.inkBottom / u };
      memo.set(at, hit);
    }
    return hit;
  };
  const capRatio = Math.max(0.3, -metric("H", 0).inkTop / 100);
  const sizeOf = (cap: number) => cap / (capRatio * SY);
  const texts = words.map((word) => sceneCase(input, word.text.normalize("NFC"), (text) => toCaptionUpperCase(text, cue.language)).normalize("NFC"));
  const laneW = (bounds.x2 - bounds.x1) / u;
  const laneH = (bounds.y2 - bounds.y1) / u;
  const heroes = words.flatMap((word, w) => (word.role === "hero" ? [w] : []));

  const make = (w: number, part: number, parts: number, text: string, kind: Kind, cap: number): Item => {
    const size = sizeOf(cap);
    const spacing = kind === "hero" ? HERO_SPACING : 0;
    const m = metric(text, spacing);
    return {
      word: w, part, parts, text, kind, cap, size, spacing,
      adv: (m.advance * size) / 100,
      inkTop: Math.min((m.inkTop * size) / 100, -capRatio * size),
      inkBottom: Math.max(0, (m.inkBottom * size) / 100),
      ...drawing(kind, cap),
    };
  };
  /** The widest advance a word may take at `cap`: a row (with room for the ends' edge and drop), or the key word's 730 px of letters with its accordion drop in the lane. */
  const rowMax = (cap: number) => {
    const d = drawing("red", cap);
    return Math.max(1, Math.min(MAX_ROW, laneW - 2 * (d.edge + d.dx) - 8));
  };
  const advRoom = (kind: Kind, cap: number, room: number) => {
    if (kind !== "hero") return room;
    const d = drawing("hero", cap);
    return Math.max(1, Math.min(HERO_MAX_W, (laneW - 8 - 2 * d.dx) / ACCORDION - 2 * d.edge - 2 * Math.tan((KICK_SKEW * Math.PI) / 180) * cap));
  };

  /** A word at `base` within `room`: shrunk to its floor, then broken at clusters into even parts (a joined script only shrinks). */
  const itemMemo = new Map<string, Item[]>();
  const itemsOf = (w: number, kind: Kind, base: number, floor: number, room: (cap: number) => number, partsCap: number): Item[] => {
    const at = `${w}\0${kind}\0${base}\0${floor}\0${partsCap}`;
    let hit = itemMemo.get(at);
    if (!hit) {
      hit = itemsOfUncached(w, kind, base, floor, room, partsCap);
      itemMemo.set(at, hit);
    }
    return hit;
  };
  function itemsOfUncached(w: number, kind: Kind, base: number, floor: number, room: (cap: number) => number, partsCap: number): Item[] {
    const text = texts[w]!;
    const spacing = kind === "hero" ? HERO_SPACING : 0;
    const advAt = (piece: string, cap: number) => (metric(piece, spacing).advance * sizeOf(cap)) / 100;
    const fits = (pieces: readonly string[], cap: number) => Math.max(...pieces.map((piece) => advAt(piece, cap))) <= advRoom(kind, cap, room(cap)) + 1e-6;
    const largest = (pieces: readonly string[], top: number) => {
      if (fits(pieces, top)) return top;
      let lo = 0.5;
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
    const clusters = captionTextClusters(text);
    if (shrunk >= floor || !BREAKABLE.test(text) || clusters.length < 2) return [make(w, 0, 1, text, kind, shrunk)];
    // The fewest even parts at the floor (at most `partsCap`), by the smallest advance limit that still needs that many.
    // Cluster widths summed (a token of 1080 characters must not measure every growing prefix).
    const widths = clusters.map((g) => metric(g, spacing).advance + spacing * 100);
    const count = (limit: number) => {
      let parts = 1;
      let row = 0;
      for (const w of widths) {
        if (row > 0 && row + w > limit) {
          parts++;
          row = 0;
        }
        row += w;
      }
      return parts;
    };
    const limit0 = (advRoom(kind, floor, room(floor)) / sizeOf(floor)) * 100;
    const wanted = Math.min(partsCap, count(limit0), clusters.length);
    // Even parts in one pass: cut at the cluster boundary nearest each equal share of the width.
    const total = widths.reduce((sum, w) => sum + w, 0);
    const pieces: string[] = [];
    let start = 0;
    let sum = 0;
    for (let at = 0; at < clusters.length; at++) {
      const before = sum;
      sum += widths[at]!;
      const share = (total * (pieces.length + 1)) / wanted;
      const left = clusters.length - at - 1;
      const need = wanted - pieces.length - 1;
      if (need > 0 && at >= start && (left === need || (sum >= share && (sum - share <= share - before || at === start)))) {
        pieces.push(clusters.slice(start, at + 1).join(""));
        start = at + 1;
      } else if (need > 0 && sum > share && at > start) {
        pieces.push(clusters.slice(start, at).join(""));
        start = at;
      }
    }
    pieces.push(clusters.slice(start).join(""));
    const cap = largest(pieces, Math.min(base, floor));
    return pieces.map((piece, part) => make(w, part, pieces.length, piece, kind, cap));
  }

  // ---- Rows. ----
  /** Space between words: the sample's 0.17 of the cap, never less than both edges and the drop with 4 px clear (small sizes). */
  const wordGap = (cap: number) => {
    const d = drawing("red", cap);
    return Math.max(WORD_GAP * cap, 2 * d.edge + d.dx + 4);
  };
  const unitWidth = (unit: Unit) => (unit.red ? unit.red.adv : Math.max(...unit.minors.map((it) => it.adv)));
  /** Rows of the ordinary words `ws` at red cap `cap`; `over` is set when a chunk (a red word with its ivory columns) is wider than a row. */
  const runRows = (ws: readonly number[], cap: number, floor: number, partsCap: number) => {
    const rows: RowPlan[] = [];
    let over = false;
    let units: Unit[] = [];
    const flush = () => {
      if (!units.length) return;
      const alone = units.every((unit) => !unit.red);
      let run = units;
      if (alone) {
        // No red word to tuck beside: the ivory words sit side by side, larger.
        run = units.flatMap((unit) => unit.minors.map((it) => ({ red: null, minors: [itemsOf(it.word, "minor", cap * ALONE_RATIO, Math.min(cap * ALONE_RATIO, MINOR_FLOOR), rowMax, 1)[0]!] })));
      }
      // Chunks: an ivory column travels with the red word before it, or the next one at the start of the run.
      const chunks: Unit[][] = [];
      let pending: Unit[] = [];
      for (const unit of run) {
        if (unit.red || alone) {
          chunks.push([...pending, unit]);
          pending = [];
        } else if (chunks.length) chunks.at(-1)!.push(unit);
        else pending.push(unit);
      }
      if (pending.length) chunks.push(pending);
      const gap = wordGap(cap);
      const widths = chunks.map((chunk) => chunk.reduce((sum, unit, i) => sum + unitWidth(unit) + (i ? gap : 0), 0));
      const max = rowMax(cap);
      if (widths.some((width) => width > max + 1e-6)) over = true;
      for (const row of balancedRows(widths, gap, max)) rows.push({ units: row.flatMap((at) => chunks[at]!), cap, alone });
      units = [];
    };
    for (const w of ws) {
      const minor = words[w]!.role === "minor";
      const ratio = SMALL_SCRIPT.test(texts[w]!) ? ALONE_RATIO : MINOR_RATIO;
      const own = minor
        ? itemsOf(w, "minor", cap * ratio, Math.min(cap * ratio, MINOR_FLOOR), rowMax, partsCap)
        : itemsOf(w, "red", cap, Math.min(cap, floor), rowMax, partsCap);
      if (own.length > 1) {
        flush();
        for (const it of own) rows.push({ units: [minor ? { red: null, minors: [it] } : { red: it, minors: [] }], cap, alone: minor });
        continue;
      }
      const it = own[0]!;
      const last = units.at(-1);
      if (!minor) units.push({ red: it, minors: [] });
      else if (last && !last.red && last.minors.length < 2 && !SMALL_SCRIPT.test(it.text) && !SMALL_SCRIPT.test(last.minors[0]!.text)) last.minors.push(it);
      else units.push({ red: null, minors: [it] });
    }
    flush();
    return { rows, over };
  };
  /** Ordinary words at the largest cap from `top` down to `min` whose chunks fit their rows (and, for a cue without a key word, in two rows). */
  const fitRun = (ws: readonly number[], top: number, min: number, floor: number, partsCap: number, twoRows: boolean) => {
    let cap = top;
    let result = runRows(ws, cap, floor, partsCap);
    while (cap > min + 1e-9 && (result.over || (twoRows && result.rows.length > 2))) {
      cap = Math.max(min, cap - 6 * (top / SOLO_CAP));
      result = runRows(ws, cap, floor, partsCap);
    }
    return result.rows;
  };
  const plan = (k: number, partsCap: number): RowPlan[] => {
    if (!heroes.length) return fitRun(words.map((_, w) => w), SOLO_CAP * k, SOLO_TWO_ROWS * k, SOLO_FLOOR, partsCap, true);
    const rows: RowPlan[] = [];
    let run: number[] = [];
    const support = SUPPORT_CAP * k;
    const flushRun = () => {
      if (run.length) rows.push(...fitRun(run, support, support * 0.7, SUPPORT_FLOOR, partsCap, false));
      run = [];
    };
    words.forEach((word, w) => {
      if (word.role !== "hero") {
        run.push(w);
        return;
      }
      flushRun();
      const top = HERO_CAP * k;
      for (const it of itemsOf(w, "hero", top, Math.min(top, HERO_FLOOR), () => laneW, partsCap)) rows.push({ units: [{ red: it, minors: [] }], cap: it.cap, alone: false });
    });
    flushRun();
    return rows;
  };

  // ---- Placement, sample px: x from the lane's centre, y the baseline from the block's top. ----
  interface Placed {
    readonly it: Item;
    readonly x: number;
    readonly y: number;
  }
  const place = (rows: readonly RowPlan[]) => {
    const placed: Placed[] = [];
    let y = 0;
    let previousDown = 0;
    rows.forEach((row, r) => {
      const local: { it: Item; x: number; base: number }[] = [];
      const order = rowVisualOrder(row.units.map((unit) => (unit.red ? unit.red.text : unit.minors.map((it) => it.text).join(" "))), rtl ? "rtl" : "ltr");
      const gap = wordGap(row.cap);
      const widths = order.map((at) => unitWidth(row.units[at]!));
      const total = widths.reduce((sum, w) => sum + w, 0) + gap * (order.length - 1);
      let x = -total / 2;
      order.forEach((at, k) => {
        const unit = row.units[at]!;
        const uw = widths[k]!;
        if (unit.red) local.push({ it: unit.red, x: x + uw / 2, base: 0 });
        else {
          // Hug the red word beside the column: left-aligned after it, right-aligned before it.
          const leftRed = k > 0 && row.units[order[k - 1]!]!.red !== null;
          const rightRed = k + 1 < order.length && row.units[order[k + 1]!]!.red !== null;
          const [first, second] = unit.minors;
          const align = (it: Item) => (leftRed ? x + it.adv / 2 : rightRed ? x + uw - it.adv / 2 : x + uw / 2);
          if (row.alone) local.push({ it: first!, x: align(first!), base: 0 });
          else if (!second) local.push({ it: first!, x: align(first!), base: -(row.cap - first!.cap) });
          else {
            local.push({ it: first!, x: align(first!), base: Math.min(-(row.cap - first!.cap), -(up(second) + down(first!) + MINOR_GAP)) });
            local.push({ it: second, x: align(second), base: 0 });
          }
        }
        x += uw + gap;
      });
      const rowUp = Math.max(...local.map((p) => up(p.it) - p.base));
      const rowDown = Math.max(...local.map((p) => p.base + down(p.it)));
      y += r === 0 ? rowUp : previousDown + ROW_GAP + rowUp;
      for (const p of local) placed.push({ it: p.it, x: p.x, y: y + p.base });
      previousDown = rowDown;
    });
    return { placed, height: y + previousDown };
  };

  // The largest ladder step whose block fits the lane, with at most 24 parts.
  let layout = place([]);
  for (const k of LADDER) {
    let partsCap = MAX_PARTS;
    let rows = plan(k, partsCap);
    while (partsCap > 1 && rows.reduce((sum, row) => sum + row.units.reduce((n, unit) => n + (unit.red ? 1 : 0) + unit.minors.length, 0), 0) > MAX_ITEMS) rows = plan(k, --partsCap);
    layout = place(rows);
    if (layout.height <= laneH - 8) break;
  }
  // Centred on the anchor line, kept inside the lane with its drops (the shared fit sees the words' boxes, not their shadows).
  const ox = space.x(540);
  const oy = Math.max(bounds.y1 + 4 * u, Math.min(bounds.y2 - (4 + layout.height) * u, space.y(1290) - (layout.height / 2) * u));

  // Letter-by-letter kicks within the layer budget (the worst look adds a shade per letter): the last key words give up first.
  const kicks = new Map<Item, string[]>();
  for (const { it } of layout.placed) {
    if (it.kind !== "hero" || !KICKING.test(it.text)) continue;
    const clusters = captionTextClusters(it.text);
    if (clusters.length <= MAX_KICK_LETTERS) kicks.set(it, clusters);
  }
  const layers = () => layout.placed.reduce((sum, { it }) => sum + (it.kind === "hero" ? 2 * (kicks.get(it)?.length ?? 1) + 1 : 2), 0);
  const kickOrder = [...kicks.keys()].reverse();
  while (layers() > 150 && kickOrder.length) kicks.delete(kickOrder.shift()!);

  // ---- Timing. ----
  /** When a word appears (`t0`): from the first export frame up to 45 ms before it is spoken, never before the previous word is spoken; a cue's first word paints from its window. */
  const entranceOf = (w: number) => {
    const word = words[w]!;
    const onset = exportFrameAtOrAfter(word.startMs, fps);
    const t0 = exportFrameTimes(Math.max(ctx.window.from, word.startMs - APPEAR, w > 0 ? words[w - 1]!.startMs : -Infinity), onset, fps)[0] ?? onset;
    const from = w === 0 ? Math.min(ctx.window.from, t0) : t0;
    return { from, t0, oneFrame: paintedFrameCount(from, to, fps) < 2 };
  };

  const pieces: Piece[] = [];
  const letterCount = new Map<number, number>();
  for (const { it, x, y } of layout.placed) {
    const word = words[it.word]!;
    const { from, t0, oneFrame } = entranceOf(it.word);
    const X = ox + x * u;
    const B = oy + y * u;
    const size = it.size * u;
    const wordId = `${ctx.id}:w${it.word}`;
    const id = it.parts > 1 ? `${wordId}l${it.part}` : wordId;
    const settle: Frames = oneFrame ? [[from, 1]] : [[from, SETTLE.from], [t0, SETTLE.from], [t0 + SETTLE.ms, 1, "outExpo"]];
    const settleAt = (t: number) => kf(t, settle);
    const base = { kind: "text" as const, fromMs: from, toMs: to, face: FACE, sizePx: size, letterSpacingEm: it.spacing, anchor: "baseline-center" as const, language: cue.language };
    const edge = { widthPx: it.edge * u, colour: EDGE };

    if (it.kind !== "hero") {
      const minor = it.kind === "minor";
      pieces.push({
        ...base, id, z: 6, text: it.text, fill: minor ? ivory : red, stroke: edge,
        shadows: [{ dx: it.dx * u, dy: it.dy * u, blur: 0, colour: minor ? DROP_MINOR : drop, alpha: 1 }],
        track: { x: [[from, X]], y: [[from, B]], sx: settle, sy: [[from, SY]] },
      } satisfies TextPiece);
      continue;
    }

    // The key word: the kick and the accordion, compressed into the cue, on at least three painted frames.
    const start = word.startMs;
    const k = Math.min(1, Math.max(0, to - start) / KICK_END);
    const end = start + KICK_END * k;
    const moving = !oneFrame && k > 0 && paintedFrameCount(from, Math.min(to, end), fps) >= KICK_MIN_FRAMES;
    const timed = (frames: Frames): Frames => frames.map(([t, value, ease]) => (ease ? [start + (t > 0 ? t * k : t), value, ease] : [start + (t > 0 ? t * k : t), value]));
    const kick = moving ? timed(KICK_FRAMES) : ([[from, 0]] as Frames);
    const mapped = (frames: Frames, fn: (value: number) => number): Frames => frames.map(([t, value, ease]) => (ease ? [t, fn(value), ease] : [t, fn(value)]));
    const letters = kicks.get(it);
    if (letters) {
      // Letters from kerned prefix advances; each turns about its own middle at half the cap and follows the word's width settle.
      const capPx = capRatio * it.size;
      let n = letterCount.get(it.word) ?? 0;
      let prefix = "";
      letters.forEach((letter, i) => {
        const left = prefix ? (metric(prefix, HERO_SPACING).advance * it.size) / 100 + HERO_SPACING * it.size : 0;
        prefix += letter;
        const w = (metric(letter, 0).advance * it.size) / 100;
        const offset = (-it.adv / 2 + left + w / 2) * u;
        const jump = -KICK_Y * it.cap * PAT[i % PAT.length]! * u;
        const sign = i % 2 ? -1 : 1;
        const restY = B - (capPx / 2) * SY * u;
        pieces.push({
          ...base, id: `${wordId}l${n++}`, z: 6, text: letter, letterSpacingEm: 0, fill: key, stroke: edge, origin: { dx: 0, dy: (-capPx / 2) * u },
          track: {
            x: mapped(settle, (s) => X + offset * s),
            y: mapped(kick, (e) => restY + jump * e),
            sx: settle,
            sy: [[from, SY]],
            skx: mapped(kick, (e) => sign * KICK_SKEW * e),
          },
        } satisfies TextPiece);
      });
      letterCount.set(it.word, n);
    } else {
      pieces.push({ ...base, id, z: 6, text: it.text, fill: key, stroke: edge, track: { x: [[from, X]], y: [[from, B]], sx: settle, sy: [[from, SY]] } } satisfies TextPiece);
    }
    // Its violet drop pumps 10% wider about its own middle and back, inside the word's width settle.
    const accordion = moving ? timed(ACCORDION_FRAMES) : ([[from, 1]] as Frames);
    const dropSx = moving
      ? sampleFrames((t) => settleAt(t) * Math.min(ACCORDION, Math.max(1, kf(t, accordion))), [from, t0, t0 + SETTLE.ms, ...accordion.map(([t]) => t)], 0.002, { range: [from, Math.max(end, t0 + SETTLE.ms)], simplify: true })
      : settle;
    pieces.push({
      ...base, id: oneFrame ? `${wordId}l${90 + it.part}` : `${id}drop`, z: 4, shade: true, text: it.text, fill: drop, stroke: { widthPx: it.edge * u, colour: drop },
      track: { x: mapped(settle, (s) => X + it.dx * u * s), y: [[from, B + it.dy * SY * u]], sx: dropSx, sy: [[from, SY]] },
    } satisfies TextPiece);
  }
  return pieces;
});
