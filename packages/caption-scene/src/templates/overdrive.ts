import { captionTextClusters } from "@narriflow/caption-fonts/caption-block";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast, captionSceneMeta, toCaptionUpperCase } from "@narriflow/validators";
import type { DemoScript } from "../demo";
import { EASES, type Frames, kf, lerp, prog } from "../ease";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount } from "../frame-grid";
import { sampleFrames } from "../frames";
import { balancedRows, cueDirection, rowVisualOrder } from "../layout";
import { type SceneCapabilities, sceneCase, sceneElements } from "../look";
import type { Piece, TextPiece, Track } from "../scene";
import { galleryScene } from "./gallery-layout";

/**
 * Overdrive (`samples/templates/m103-overdrive.js`, after Motion Array "Racing Titles"): racing-title captions in a wide,
 * forward-leaning speed italic (Fugaz One, widened 1.1 and leaned 6 degrees past its own italic). White caps with a hard black
 * edge and a small hard drop sit on a level baseline; every spoken word appears in place and settles 8 px forward. The key word
 * is the signature: it sits big on its own row, its face readable from its first frame, leans harder, and two vermilion copies
 * of the whole word streak out behind it into a short rearward smear, then retract into a hard vermilion offset under the word
 * (240 ms). Nothing else is drawn: no chevrons, checkers, panels or numbers. Cues hard-cut, as in the sample.
 *
 * Changes from the sample, and why:
 * - **Rows from the words.** A cue without a key word sets its words on one row up to 760 px (800 px for one or two words),
 *   else in balanced rows of up to 800 px by measured width, at the largest size from 124 down to 94 px that needs the fewest
 *   rows, and at 0.7 or 0.64 of 124 only past three rows (the sample split three or more words into two rows by count and
 *   shrank each row until it fit, so its rows could differ in size). Every key word gets a row of its own
 *   at up to 190 px, with room behind it for the smear and in front of it for the lean, the row centred on that whole span as the
 *   sample's was; the words before it stack above and the words after it below at 84 px (0.9 or 0.8 of it when that saves a row),
 *   in balanced rows centred under the key word as far as the lane allows. The sample smeared a second key word inside its
 *   support row, where the smear ran over the word before it; here every key word has its own row and its own smear.
 *   Rows stack at the sample's line box (baseline at 0.812 em, 0.1 em of the smaller row between line boxes), never closer
 *   than the measured ink, edge, drop and resting offset allow, so Devanagari and accented capitals grow the block.
 * - **Lean within the onset rule.** The key word's lean peaks at the sample's 16 degrees only on the painted frames before it
 *   is spoken and is back within 8 degrees of its resting lean (at most 14) on its first spoken frame; a key word with no lead
 *   frame starts at 14. The face is opaque, unblurred and at its resting scale from its first frame.
 * - **Entrances on painted frames.** A word paints from the first export frame up to 45 ms before it is spoken (the sample's
 *   33 ms one frame early; 45 ms keeps that frame at 24 and 25 fps), never before the previous word is spoken, and the 8 px
 *   settle (12 px for a key word, with its smear) starts there. A cue's first word already paints from its window (80 ms
 *   early), holding that first pose, so a handoff never leaves a blank frame. A word with no lead frame, or that paints on
 *   one frame only, appears at rest.
 * - **Smear in the cue.** The 240 ms smear (copies out to 22 and 44 px behind the word, the far one blurred and fading, both
 *   stretched 3-4% from the word's front edge) is compressed into the time the cue has, and dropped when it would paint on
 *   fewer than three frames: the key word then keeps its still hard offset. A key word that paints on one frame keeps that
 *   offset as a still part of the word (`w<n>l9x`).
 * - **Drops and edges.** The black edge is an outside stroke (the sample's 0.1 em centred stroke is 0.05 em outside); the small
 *   hard drop under ordinary words is a text shadow of the word, so a word that paints once keeps it. The key word's hard offset
 *   is its near smear copy at rest (0.055 em right and down).
 * - **Long words and other scripts.** Text is capitalised for the cue's language, composed (NFC). A word too wide shrinks to a
 *   floor (64 / 56 / 96 px); below it a Latin, Greek, Cyrillic or CJK word breaks at grapheme clusters into the fewest even
 *   parts, one row each (at most 8, and at most 24 parts a cue); a joined script never breaks, it shrinks. Right to left, rows
 *   run right to left and the motion mirrors: the settle, the drop and the smear trail to the right, except that a key word
 *   that leans (an English word or a number in an Urdu cue) trails behind its lean, to the left. Only Latin, Greek and
 *   Cyrillic words lean (always forward, as the face's italic); other scripts stay upright. libass shears glyph outlines
 *   without their shaped vertical offsets, so Nastaliq's letters and dots drift even in a single primary-font run.
 *   This is a tested script allowlist, not a general fallback-font defect; see apps/media/src/caption-scene-transforms.md.
 *   Their key word keeps the smear without the lean kick.
 * - **Colours as received.** Words take the primary, the smear the highlight, the edge and drop the accent; words and smear keep
 *   3:1 on the edge. The received edge stays whenever the picked or the style's word colour reads on it; the smear then takes
 *   the picked highlight, the style's vermilion, or the word colour, the first that reads. Only an edge no word colour reads
 *   on goes back to the style's edge.
 * - **Smear hidden.** The key word gives up the smear's room (it keeps its 12 px settle and lean), so it sizes and centres on
 *   its own span, and it takes the ordinary hard drop as its own shadow.
 */

export const OVERDRIVE_DEMO: DemoScript = {
  lines: [
    "you:b have:b to:m COMMIT:h@600",
    "no:b brakes:b no:m excuses:b",
    "just:b SEND:h@560 it:m",
    "win:b the:m next:b corner:b",
    "FASTER:h@640",
  ],
  options: { rate: 225, gap: 40, cueGap: 220, tail: 700, lead: 300 },
};

const FACE = "Fugaz One" as const;
const SPACING = -0.01;

/** Sizes, sample px: words of a cue with no key word, words around a key word, the key word (largest and floor). */
const SOLO = 124;
const SOLO_FLOOR = 64;
const SUPPORT = 84;
const SUPPORT_FLOOR = 56;
const HERO_MAX = 190;
const HERO_FLOOR = 96;
const SOLO_SCALES = [1, 0.94, 0.88, 0.82, 0.76] as const;
const SCALES = [0.7, 0.64] as const;
const SUPPORT_SCALES = [1, 0.9, 0.8] as const;
/** An ordinary row's widest layout width (the sample's 800), and where a cue of three or more words without a key word splits (760). */
const ROW_MAX = 800;
const ONE_ROW = 760;
/** The span a key word's row may take with its smear and lean room (the sample's x 96-984). */
const HERO_SPAN = 888;

/** Horizontal widening of every word, the lean past the face's own italic, the key word's peak, and its most on the first spoken frame (degrees). */
const SX = 1.1;
const LEAN = 6;
const HERO_LEAN = 16;
const ONSET_LEAN = LEAN + 8;
/** Space between words (em, between widened advances), the baseline inside the 1 em line box, the gap between line boxes (em of the smaller row). */
const WORD_GAP = 0.36;
const BASELINE = 0.812;
const ROW_GAP = 0.1;
/** Clearance kept between rows' ink at the least (em of the smaller row). */
const INK_GAP = 0.08;

/** The black edge outside the glyph, the far smear copy's edge, the ordinary drop and the key word's resting offset (em). */
const EDGE_EM = 0.05;
const FAR_EDGE_EM = 0.02;
const DROP_EM = 0.035;
const HERO_DROP_EM = 0.055;

/** Entrances: how early a word may paint, the settle (sample px, ms). */
const APPEAR = 45;
const SETTLE = { px: 8, heroPx: 12, ms: 150 } as const;
/** The smear: its length, the lean's hold and the copies' peak (ms), their reach behind the word (sample px), stretch, far copy's alpha and blur. */
const SMEAR = { ms: 240, holdMs: 70, peakMs: 60, reach0: 0.75, near: 22, far: 44, stretch: 0.03, farStretch: 0.01, farAlpha: 0.5, blur: 2.5, minFrames: 3 } as const;
/** The lean must be back this far before the first spoken frame (ms). */
const ONSET_EASE = 12;

const MAX_PARTS = 8;
const MAX_ITEMS = 24;

const ELEMENTS = sceneElements([{ id: "smear", label: "Key word smear" }]);
const { element } = ELEMENTS;

export const OVERDRIVE_CAPABILITIES: SceneCapabilities = {
  faces: [{ id: "text", label: "Font", faces: [FACE] }],
  elements: ELEMENTS.elements,
  colours: { primary: "Words", highlight: "Key word smear", accent: "Dark edge and drop" },
  // The dark edge is what separates a word from its smear (and from a smear in the word colour on a kept edge); a user outline,
  // or none, would strip it.
  locks: ["outline"],
};

const BREAKABLE = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{P}\p{S}\p{M}ー]+$/u;
const tan = (deg: number) => Math.tan((deg * Math.PI) / 180);
/** Validated shear scripts. Positioned glyphs need a whole-run affine transform, which ASS text cannot express. See apps/media/src/caption-scene-transforms.md. */
const LEANING = /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}\p{P}\p{S}\s]+$/u;
const leans = (text: string) => LEANING.test(text);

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

/** A word's layout width (its widened advance) and its rest box width (with the edge), sample px. */
const layoutW = (it: Item) => it.adv * SX;
const boxW = (it: Item) => (it.adv + 2 * EDGE_EM * it.size) * SX;
/** What the key word's smear reaches behind its rest box (settle, far copy, stretch from the front edge, blur), sample px. */
const trailOf = (it: Item) => SETTLE.heroPx + SMEAR.far + ((SMEAR.stretch + SMEAR.farStretch) * SX * it.adv) / 2 + 2 * SMEAR.blur;
/** What the lean pushes the top of a word's ink past its rest box, sample px. */
const leanOf = (it: Item, deg: number) => tan(deg) * (Math.max(-it.inkTop, 0.727 * it.size) + EDGE_EM * it.size);

export const overdriveProgram = galleryScene("overdrive", 1290, (ctx) => {
  const { cue, to, bounds } = ctx.window;
  const { space, fps, input } = ctx;
  const u = space.u;
  const c = input.colours;
  const words = cue.words;
  const rtl = cueDirection(cue) === "rtl";
  const side = rtl ? -1 : 1;

  // Colours as drawn: words and the smear at 3:1 on the edge. The received edge stays whenever some word colour reads on it; the
  // smear then falls back to the style's vermilion, else the word colour (which reads there). Otherwise the style's edge.
  const defaults = captionSceneMeta("overdrive").colours;
  const reads = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
  const first = (candidates: readonly string[], on: string) => candidates.find((colour) => reads(colour, on));
  const pick = (on: string) => {
    const word = first([c.primary, defaults.primary], on);
    return word ? { edge: on, ink: word, smear: first([c.highlight, defaults.highlight, word], on)! } : null;
  };
  const { edge, ink, smear } = pick(c.accent) ?? pick(defaults.accent)!;
  // With the smear hidden the key word keeps only its settle behind it, and takes the ordinary drop.
  const smearHidden = ELEMENTS.hidden(input, "smear");
  const trail = (it: Item) => (smearHidden ? SETTLE.heroPx : trailOf(it));
  /** The side a key word's settle and smear trail from: behind its lean when it leans (an italic leans right), else against the cue's reading. */
  const heroSide = (text: string) => (leans(text) ? 1 : side);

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
  const heroes = words.flatMap((word, w) => (word.role === "hero" ? [w] : []));

  const make = (w: number, part: number, parts: number, text: string, kind: Kind, size: number): Item => {
    const m = metric(text);
    return { word: w, part, parts, text, kind, size, adv: (m.advance * size) / 100, inkTop: (m.inkTop * size) / 100, inkBottom: (m.inkBottom * size) / 100 };
  };
  /** The width a word needs on its row at `size`: its rest box, and for a key word the smear behind it and the lean in front. */
  const footprint = (text: string, kind: Kind, size: number) => {
    const it = make(0, 0, 1, text, kind, size);
    return boxW(it) + (kind === "hero" ? trail(it) + leanOf(it, HERO_LEAN) : 0);
  };
  /** The advance (per 100 px of size) that fills `room` at `size`, from the footprint's parts that scale with the advance. */
  const advanceLimit = (kind: Kind, size: number, room: number) => {
    const hero = kind === "hero";
    const fixed = hero ? SETTLE.heroPx + (smearHidden ? 0 : SMEAR.far + 2 * SMEAR.blur) : 0;
    const perSize = 2 * EDGE_EM * SX + (hero ? tan(HERO_LEAN) * (0.727 + EDGE_EM) : 0);
    const perAdvance = SX + (hero && !smearHidden ? ((SMEAR.stretch + SMEAR.farStretch) * SX) / 2 : 0);
    return (Math.max(1, room - fixed - perSize * size) / perAdvance / size) * 100;
  };
  const chunks = (text: string, kind: Kind, size: number, room: number, cap: number): string[] => {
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
    const limit0 = advanceLimit(kind, size, room);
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
  /** A word at `base` inside `room`: shrunk to its floor, then broken at clusters (a joined script only shrinks). */
  const itemsOf = (w: number, kind: Kind, base: number, floor: number, room: number, cap: number): Item[] => {
    const text = texts[w]!;
    const fits = (pieces: readonly string[], size: number) => Math.max(...pieces.map((p) => footprint(p, kind, size))) <= room;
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
    const pieces = chunks(text, kind, floor, room, cap);
    const size = largest(pieces, Math.min(base, floor));
    return pieces.map((piece, part) => make(w, part, pieces.length, piece, kind, size));
  };

  // ---- Sizes and rows. ----
  /** An ordinary row's margin each side past its rest boxes: the lean at the top of its ink, the settle behind it. */
  const margin = (size: number) => Math.max(SETTLE.px, tan(LEAN) * 0.78 * size) + 4;
  /** The widest rest box an ordinary row may take, and its layout width (widened advances and gaps, the sample's 800 at most). */
  const rowRoom = (size: number) => Math.min(ROW_MAX + 2 * EDGE_EM * SX * size, laneWidth - 8 - 2 * margin(size));
  const rowWidth = (size: number) => rowRoom(size) - 2 * EDGE_EM * SX * size;
  const heroRoom = Math.min(HERO_SPAN, laneWidth - 8);
  const planAt = (scale: number, supportScale: number, cap: number): Item[][] => {
    const rows: Item[][] = [];
    let run: Item[] = [];
    const flush = (width: number) => {
      if (!run.length) return;
      const widths = run.map(layoutW);
      for (const row of balancedRows(widths, WORD_GAP * run[0]!.size, width)) rows.push(row.map((at) => run[at]!));
      run = [];
    };
    if (!heroes.length) {
      const size = SOLO * scale;
      const width = rowWidth(size);
      words.forEach((_, w) => {
        const own = itemsOf(w, "solo", size, Math.min(size, SOLO_FLOOR), rowRoom(size), cap);
        if (own.length > 1) {
          flush(width);
          for (const it of own) rows.push([it]);
        } else run.push(own[0]!);
      });
      // Three or more words on one row past 760 px read slower than two balanced rows.
      const total = run.reduce((sum, it) => sum + layoutW(it), 0) + WORD_GAP * size * (run.length - 1);
      flush(run.length > 2 && rows.length === 0 && total > ONE_ROW && total <= width ? total - 1 : width);
      return rows;
    }
    // The key word's size: the largest that fits every key word with its smear and lean, else the floor (then it breaks).
    let heroFs = HERO_MAX;
    while (heroFs > HERO_FLOOR && heroes.some((w) => footprint(texts[w]!, "hero", heroFs) > heroRoom)) heroFs -= 2;
    const size = SUPPORT * supportScale;
    const width = rowWidth(size);
    words.forEach((word, w) => {
      const hero = word.role === "hero";
      const own = hero ? itemsOf(w, "hero", heroFs, HERO_FLOOR, heroRoom, cap) : itemsOf(w, "support", size, Math.min(size, SUPPORT_FLOOR), rowRoom(size), cap);
      if (hero || own.length > 1) {
        flush(width);
        for (const it of own) rows.push([it]);
      } else run.push(own[0]!);
    });
    flush(width);
    return rows;
  };
  let cap = MAX_PARTS;
  const planned = (scale: number, supportScale: number) => {
    let rows = planAt(scale, supportScale, cap);
    while (cap > 1 && rows.flat().length > MAX_ITEMS) rows = planAt(scale, supportScale, --cap);
    return rows;
  };
  let rows: Item[][] = [];
  if (!heroes.length) {
    // The largest of 124 down to 94 px that sets the cue in its fewest rows (the sample shrank a row to fit); past three rows, smaller still.
    const ladder = SOLO_SCALES.map((scale) => planned(scale, 1));
    const fewest = Math.min(...ladder.map((option) => option.length));
    rows = ladder.find((option) => option.length === fewest)!;
    for (const scale of SCALES) {
      if (rows.length <= 3) break;
      rows = planned(scale, 1);
    }
  } else {
    const ladder = SUPPORT_SCALES.map((k) => planned(1, k));
    const fewest = Math.min(...ladder.map((option) => option.length));
    rows = ladder.find((option) => option.length === fewest)!;
  }
  const items = rows.flat();

  // ---- Placement, sample px: x from the lane's centre, y the baseline from the block's top. ----
  /** The ink a row's words take above and below their baseline, with the edge, the drop or resting offset. */
  const inkAbove = (row: Item[]) => Math.max(...row.map((it) => Math.max(-it.inkTop, 0.727 * it.size) + EDGE_EM * it.size));
  const inkBelow = (row: Item[]) => Math.max(...row.map((it) => Math.max(0, it.inkBottom) + (EDGE_EM + (it.kind === "hero" ? HERO_DROP_EM : DROP_EM)) * it.size));
  const rowSize = (row: Item[]) => Math.max(...row.map((it) => it.size));
  const pos = new Map<Item, { x: number; y: number }>();
  const half = laneWidth / 2 - 4;
  // Every key word row is centred on its span (trail behind, lean in front); the rows around a key word share the first one's centre.
  const heroCentre = (it: Item) => {
    const back = trail(it);
    // The smear trails from the word's own side; the lean always pushes the top of the ink to the right.
    const own = heroSide(it.text);
    const left = own > 0 ? back : 0;
    const right = (own < 0 ? back : 0) + (leans(it.text) ? leanOf(it, HERO_LEAN) : 0);
    const w = boxW(it);
    const lo = -half + left + w / 2;
    const hi = half - right - w / 2;
    const cx = (left - right) / 2;
    return lo <= hi ? Math.min(hi, Math.max(lo, cx)) : (lo + hi) / 2;
  };
  const firstHero = items.find((it) => it.kind === "hero");
  const anchorX = firstHero ? heroCentre(firstHero) : 0;
  let y = 0;
  rows.forEach((row, r) => {
    const size = rowSize(row);
    if (r === 0) y = Math.max(BASELINE * size, inkAbove(row) + (INK_GAP * size) / 2);
    else {
      const prev = rows[r - 1]!;
      const ps = rowSize(prev);
      const pitch = (1 - BASELINE) * ps + ROW_GAP * Math.min(ps, size) + BASELINE * size;
      y += Math.max(pitch, inkBelow(prev) + INK_GAP * Math.min(ps, size) + inkAbove(row));
    }
    const order = rowVisualOrder(row.map((it) => it.text), rtl ? "rtl" : "ltr");
    const gap = WORD_GAP * row[0]!.size;
    const widths = order.map((i) => layoutW(row[i]!));
    const width = widths.reduce((sum, w) => sum + w, 0) + gap * (order.length - 1);
    let cx = 0;
    if (row[0]!.kind === "hero") cx = heroCentre(row[0]!);
    else if (firstHero) {
      const m = margin(row[0]!.size) + (boxW(row[0]!) - layoutW(row[0]!)) / 2;
      cx = Math.max(-half + m + width / 2, Math.min(half - m - width / 2, anchorX));
    }
    let x = cx - width / 2;
    order.forEach((i, k) => {
      pos.set(row[i]!, { x: x + widths[k]! / 2, y });
      x += widths[k]! + gap;
    });
  });
  const last = rows.at(-1)!;
  const textH = y + Math.max((1 - BASELINE) * rowSize(last), inkBelow(last) + (INK_GAP * rowSize(last)) / 2);
  const ox = space.x(540);
  const oy = space.y(1290) - (textH / 2) * u;
  const world = (p: { x: number; y: number }): readonly [number, number] => [ox + p.x * u, oy + p.y * u];

  // ---- Timing. ----
  /**
   * When a word moves (`t0`): from the first export frame up to 45 ms before it is spoken, never before the previous word is
   * spoken, else on its first spoken frame. It paints from then, a cue's first word from its window, holding its first pose.
   */
  const entranceOf = (w: number) => {
    const word = words[w]!;
    const onset = exportFrameAtOrAfter(word.startMs, fps);
    const t0 = exportFrameTimes(Math.max(ctx.window.from, word.startMs - APPEAR, w > 0 ? words[w - 1]!.startMs : -Infinity), onset, fps)[0] ?? onset;
    const from = w === 0 ? Math.min(ctx.window.from, t0) : t0;
    return { from, t0, onset, lead: t0 < onset, oneFrame: paintedFrameCount(from, to, fps) < 2 };
  };

  const pieces: Piece[] = [];
  items.forEach((it) => {
    // Keep the validated shear allowlist: libass excludes shaped glyph y offsets from shear, even without a font change.
    const skxOf = (deg: number) => (leans(it.text) ? -deg : 0);
    const [rx, ry] = world(pos.get(it)!);
    const { from, t0, onset, lead, oneFrame } = entranceOf(it.word);
    const id = it.parts > 1 ? `${ctx.id}:w${it.word}l${it.part}` : `${ctx.id}:w${it.word}`;
    const size = it.size * u;
    const base = { kind: "text" as const, fromMs: from, toMs: to, text: it.text, face: FACE, sizePx: size, letterSpacingEm: SPACING, anchor: "baseline-center" as const, language: cue.language };
    const edgeStroke = { widthPx: EDGE_EM * size, colour: edge };

    if (it.kind !== "hero") {
      // Appears in place and settles 8 px forward; the hard drop is the word's own shadow.
      const settle = lead && !oneFrame;
      const x: Frames = settle ? [[from, rx - side * SETTLE.px * u], [t0, rx - side * SETTLE.px * u], [t0 + SETTLE.ms, rx, "outExpo"]] : [[from, rx]];
      const drop = DROP_EM * size;
      pieces.push({
        ...base, id, z: 6, fill: ink, stroke: edgeStroke, shadows: [{ dx: side * drop, dy: drop, blur: 0, colour: edge, alpha: 1 }],
        track: { x, y: [[from, ry]], sx: [[from, SX]], skx: [[from, skxOf(LEAN)]] },
      } satisfies TextPiece);
      return;
    }

    // The key word: the lean kicks forward and settles while the smear copies streak back and retract into the hard offset.
    const d = HERO_DROP_EM * it.size;
    const dur = Math.min(SMEAR.ms, to - t0);
    const smearOn = !oneFrame && paintedFrameCount(t0, t0 + dur, fps) >= SMEAR.minFrames;
    const k = dur / SMEAR.ms;
    const end = t0 + dur;
    const hold = Math.min(t0 + SMEAR.holdMs * k, onset - ONSET_EASE);
    const lean: Frames = !smearOn
      ? [[t0, LEAN]]
      : hold > t0 + 0.5
        ? [[t0, HERO_LEAN], [hold, HERO_LEAN], [end, LEAN, "outQuint"]]
        : [[t0, Math.min(HERO_LEAN, ONSET_LEAN)], [end, LEAN, "outQuint"]];
    const settle = smearOn && lead;
    const own = heroSide(it.text);
    const faceX = (t: number) => (settle ? rx - own * SETTLE.heroPx * u * (1 - EASES.outExpo(prog(t, t0, dur))) : rx);
    const reachFrames: Frames = [[t0, SMEAR.reach0], [t0 + SMEAR.peakMs * k, 1, "out"], [end, 0, "outQuint"]];
    const reach = (t: number) => (smearOn ? kf(t, reachFrames) : 0);
    const leanAt = (t: number) => kf(t, lean);
    const edges = [t0, hold, t0 + SMEAR.peakMs * k, end];
    const sample = (fn: (t: number) => number, tolerance: number) => (smearOn ? sampleFrames(fn, edges, tolerance, { range: [t0, end], simplify: true }) : ([[t0, fn(t0)]] as Frames));
    const skx = sample((t) => skxOf(leanAt(t)), 0.05);
    const drop = DROP_EM * size;
    pieces.push({
      ...base, id, z: 6, fill: ink, stroke: edgeStroke,
      ...(smearHidden ? { shadows: [{ dx: own * drop, dy: drop, blur: 0, colour: edge, alpha: 1 }] } : {}),
      track: { x: sample(faceX, 0.25), y: [[from, ry]], sx: [[from, SX]], skx },
    } satisfies TextPiece);
    if (smearHidden) return;

    /** A smear copy behind the word at `back` px at full reach, stretched by `stretch` from the word's front edge (screen px about its pivot). */
    const copyTrack = (back: number, stretch: number): Track => {
      const s = (t: number) => 1 + stretch * reach(t);
      const local = (t: number) => {
        const r = reach(t);
        const oy = d * (1 - r);
        return own * lerp(d, -back, r) + tan(skxOf(leanAt(t))) * oy + own * (it.adv / 2) * (1 - s(t)) * SX;
      };
      return {
        x: sample((t) => faceX(t) + local(t) * u, 0.25),
        y: sample((t) => ry + d * (1 - reach(t)) * u, 0.25),
        sx: sample((t) => SX * s(t), 0.002),
        skx,
      };
    };
    const nearId = oneFrame ? `${ctx.id}:w${it.word}l${90 + it.part}` : `${id}near`;
    pieces.push({
      ...base, id: nearId, z: 4, element: element("smear"), copy: true, fill: smear, stroke: { widthPx: EDGE_EM * size, colour: smear },
      track: copyTrack(SMEAR.near, SMEAR.stretch),
    } satisfies TextPiece);
    if (smearOn) {
      const p = (t: number) => prog(t, t0, dur);
      pieces.push({
        ...base, id: `${id}far`, z: 3, toMs: end, element: element("smear"), copy: true, fill: smear, stroke: { widthPx: FAR_EDGE_EM * size, colour: smear },
        track: {
          ...copyTrack(SMEAR.far, SMEAR.stretch + SMEAR.farStretch),
          o: sample((t) => SMEAR.farAlpha * (1 - EASES.in(p(t))), 0.01),
          blur: sample((t) => SMEAR.blur * reach(t) * u, 0.05),
        },
      } satisfies TextPiece);
    }
  });
  return pieces;
});
