import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import {
  CAPTION_BLOCK,
  CAPTION_CUE_TILTS_DEG,
  CAPTION_DECORATION,
  CAPTION_DYNAMIC_STYLES,
  CAPTION_SHAPES,
  CAPTION_FIT_WIDTH_FRACTION,
  CAPTION_MOTIONS,
  type CaptionAnimation,
  type CaptionBlock,
  type CaptionDynamicStyle,
  type CaptionPresetInput,
  type CaptionWordRole,
  captionBlockRows,
  captionEntranceMs,
  captionPresetSchema,
  fnv1a32,
} from "@narriflow/validators";
import {
  type CaptionBlockLayoutInput,
  captionBlockCurve,
  captionClusterPositions,
  captionTextClusters,
  captionTextIsAllCaps,
  captionUnturnedTravel,
  layoutCaptionBlock,
  type MeasuredWord,
  type PlacedCluster,
  type PlacedWord,
} from "./caption-block";

const CANVAS = { width: 1080, height: 1920 };
const HEADLINE = CAPTION_DYNAMIC_STYLES.headline;
const S = 80;

/** Fake measurement: 0.5 em per letter, cap ink 0.7 em, descenders 0.2 em; clusters 0.5 em each, read only on curved rows. */
function measure(text: string): MeasuredWord {
  return {
    advanceEm: 0.5 * Array.from(text).length,
    inkTopEm: 0.7,
    inkBottomEm: /[gjpqy]/.test(text) ? 0.2 : 0,
    clusters: captionTextClusters(text).map((_, index) => ({ startEm: 0.5 * index, advanceEm: 0.5 })),
  };
}

interface Case {
  readonly texts: readonly string[];
  readonly roles: readonly CaptionWordRole[];
  readonly heroSpan?: readonly [number, number] | null;
  readonly seed?: number;
  readonly style?: CaptionDynamicStyle;
  readonly preset?: CaptionPresetInput;
  readonly anchor?: { xPct: number; yPct: number };
  readonly direction?: "ltr" | "rtl";
  readonly spaceBefore?: readonly (boolean | undefined)[];
  readonly canvas?: { width: number; height: number };
  readonly startSec?: readonly number[];
  readonly cueEndSec?: number;
  readonly language?: string;
}

function layout(input: Case) {
  const style = input.style ?? HEADLINE;
  const heroStart = input.roles.indexOf("hero");
  const heroSpan = input.heroSpan !== undefined
    ? input.heroSpan
    : heroStart < 0 ? null : [heroStart, input.roles.lastIndexOf("hero")] as const;
  const block: CaptionBlock = {
    style: "headline",
    roles: input.roles,
    texts: input.texts,
    keys: input.texts.map(() => null),
    rows: captionBlockRows(input.roles, heroSpan, style),
    seed: input.seed ?? 0,
  };
  const preset = captionPresetSchema.parse({
    dynamic: "headline", fontName: "Inter SemiBold", fontSize: S, textTransform: "none", outlineWidth: 0, animation: "slide",
    ...input.preset,
  });
  const layoutInput: CaptionBlockLayoutInput = {
    block,
    preset,
    style,
    words: input.texts.map((_, index) => {
      const spaceBefore = input.spaceBefore?.[index];
      const startSec = input.startSec?.[index];
      return { ...(spaceBefore === undefined ? {} : { spaceBefore }), ...(startSec === undefined ? {} : { startSec }) };
    }),
    measured: input.texts.map(measure),
    canvas: input.canvas ?? CANVAS,
    anchor: input.anchor ?? { xPct: 50, yPct: 50 },
    direction: input.direction ?? "ltr",
    ...(input.cueEndSec === undefined ? {} : { cueEndSec: input.cueEndSec }),
    ...(input.language === undefined ? {} : { language: input.language }),
  };
  return { ...layoutCaptionBlock(layoutInput), block, measured: layoutInput.measured };
}

const advance = (word: PlacedWord, measured: MeasuredWord) => measured.advanceEm * word.px;
const inkTop = (word: PlacedWord, measured: MeasuredWord) => word.baselineY - measured.inkTopEm * word.px;
const inkBottom = (word: PlacedWord, measured: MeasuredWord) => word.baselineY + measured.inkBottomEm * word.px;

/** Rest ink box of the placed words (advance boxes horizontally, ink vertically). */
function inkBox(result: ReturnType<typeof layout>) {
  return {
    left: Math.min(...result.words.map((word) => word.baselineX)),
    right: Math.max(...result.words.map((word, index) => word.baselineX + advance(word, result.measured[index]!))),
    top: Math.min(...result.words.map((word, index) => inkTop(word, result.measured[index]!))),
    bottom: Math.max(...result.words.map((word, index) => inkBottom(word, result.measured[index]!))),
  };
}

const styleWith = (changes: Partial<CaptionDynamicStyle>): CaptionDynamicStyle => ({ ...HEADLINE, ...changes });
const smallMinor = styleWith({ roles: { ...HEADLINE.roles, minor: { ...HEADLINE.roles.minor, sizeEm: 0.75 } } });

describe("rule 1, sizes", () => {
  test("roles size as multiples of S; minor words take their own size", () => {
    const result = layout({ texts: ["the", "big", "deal"], roles: ["minor", "body", "body"], style: styleWith({ ...smallMinor, layout: "row", roles: { ...smallMinor.roles } }), heroSpan: [1, 1] });
    // No hero role here, so non-minor words take noHeroSizeEm.
    expect(result.words.map((word) => word.px)).toEqual([0.75 * S, HEADLINE.noHeroSizeEm * S, HEADLINE.noHeroSizeEm * S]);
  });

  test("with a hero, body and minor words keep their role sizes", () => {
    const result = layout({ texts: ["the", "BEST", "part"], roles: ["minor", "hero", "body"], style: smallMinor });
    expect(result.words[0]!.px).toBe(0.75 * S);
    expect(result.words[2]!.px).toBe(S);
  });

  test("Headline draws minor words at body size", () => {
    const result = layout({ texts: ["with", "Accurate", "captions"], roles: ["minor", "hero", "body"] });
    expect(result.words[0]!.px).toBe(result.words[2]!.px);
  });
});

describe("rule 2, gaps", () => {
  test("adjacent words are wordGapEm times the larger size apart", () => {
    // No hero: minor words at 0.75 S, the others at noHeroSizeEm, so each gap follows the larger word.
    const result = layout({ texts: ["the", "big", "deal"], roles: ["minor", "body", "body"], style: smallMinor });
    const [first, second, third] = result.words;
    expect(first!.px).toBeLessThan(second!.px);
    expect(second!.baselineX - (first!.baselineX + advance(first!, result.measured[0]!))).toBeCloseTo(CAPTION_BLOCK.wordGapEm * second!.px, 9);
    expect(third!.baselineX - (second!.baselineX + advance(second!, result.measured[1]!))).toBeCloseTo(CAPTION_BLOCK.wordGapEm * third!.px, 9);
  });

  test("a word with spaceBefore false joins the previous word", () => {
    const result = layout({ texts: ["今日", "は", "晴れ"], roles: ["body", "body", "body"], spaceBefore: [undefined, false, false] });
    const [first, second] = result.words;
    expect(second!.baselineX).toBeCloseTo(first!.baselineX + advance(first!, result.measured[0]!), 9);
  });

  test("tile styles add their padding to the gap", () => {
    const tiled = styleWith({ layout: "row", tile: { fill: { hero: "accent", body: "#16161A", minor: "#F4B6D2" }, tiltsDeg: [0], radiusEm: 0.05, padXEm: 0.12, padYEm: 0.08, gapEm: 0.08, shadowEm: 3 / 84 } });
    const result = layout({ texts: ["keep", "it"], roles: ["body", "minor"], style: tiled, heroSpan: null });
    const [first, second] = result.words;
    const px = HEADLINE.noHeroSizeEm * S;
    // The tile gap replaces the word gap, and each tile's padding is added on its side.
    expect(second!.baselineX - (first!.baselineX + advance(first!, result.measured[0]!)))
      .toBeCloseTo(0.08 * px + 0.12 * px + 0.12 * S, 9);
  });

  test("tiles keep their gap between words joined without a space", () => {
    const tiled = styleWith({ layout: "row", tile: { fill: { hero: "accent", body: "#16161A", minor: "#F4B6D2" }, tiltsDeg: [0], radiusEm: 0.05, padXEm: 0.12, padYEm: 0.08, gapEm: 0.08, shadowEm: 0 } });
    const result = layout({ texts: ["今日", "は"], roles: ["body", "body"], style: tiled, heroSpan: null, spaceBefore: [undefined, false] });
    const [first, second] = result.words;
    const px = HEADLINE.noHeroSizeEm * S;
    expect(second!.baselineX - (first!.baselineX + advance(first!, result.measured[0]!))).toBeCloseTo((0.08 + 0.24) * px, 9);
  });
});

describe("rule 3, hero fill", () => {
  test("the hero row fills the style's share of the frame width", () => {
    const result = layout({ texts: ["with", "Accurate", "captions"], roles: ["minor", "hero", "body"] });
    const hero = result.words[1]!;
    expect(advance(hero, result.measured[1]!)).toBeCloseTo(0.8 * CANVAS.width, 9);
    expect(result.scale).toBe(1);
  });

  test("a 2-word hero fills with its gap and the stroke at both ends", () => {
    const result = layout({ texts: ["got", "1", "million", "views"], roles: ["body", "hero", "hero", "body"], preset: { outlineWidth: 4 } });
    const [, one, million] = result.words;
    const stroke = (4 / S) * one!.px;
    const width = million!.baselineX + advance(million!, result.measured[2]!) - one!.baselineX + 2 * stroke;
    expect(width).toBeCloseTo(0.8 * CANVAS.width, 9);
    expect(million!.baselineX - (one!.baselineX + advance(one!, result.measured[1]!))).toBeCloseTo(CAPTION_BLOCK.wordGapEm * one!.px, 9);
  });

  test("the hero size is clamped to [minEm, maxEm] × S, then multiplied by emphasisScale", () => {
    const short = layout({ texts: ["so", "Ok", "then"], roles: ["minor", "hero", "minor"] });
    expect(short.words[1]!.px).toBe(3.4 * S);
    const scaled = layout({ texts: ["so", "Ok", "then"], roles: ["minor", "hero", "minor"], preset: { emphasisScale: 0.8 } });
    expect(scaled.words[1]!.px).toBeCloseTo(3.4 * S * 0.8, 9);
    const long = layout({ texts: ["it", "abcdefghijklmnop"], roles: ["minor", "hero"] });
    // 8 em at the 2.2 S floor is wider than the fit width, so the fit scale applies on top.
    expect(long.words[1]!.px).toBeCloseTo(2.2 * S * long.scale, 9);
    expect(long.scale).toBeCloseTo((CAPTION_FIT_WIDTH_FRACTION * CANVAS.width) / (8 * 2.2 * S), 9);
  });
});

describe("rule 3, all-caps heroes (ticket 06b)", () => {
  test("a hero whose every cased letter is upper caps at maxEmCaps; digits and mixed case keep maxEm", () => {
    expect(layout({ texts: ["so", "OK", "then"], roles: ["minor", "hero", "minor"] }).words[1]!.px).toBe(3 * S);
    expect(layout({ texts: ["got", "10K", "views"], roles: ["body", "hero", "body"] }).words[1]!.px).toBe(3 * S);
    expect(layout({ texts: ["so", "50", "then"], roles: ["minor", "hero", "minor"] }).words[1]!.px).toBe(3.4 * S);
    expect(layout({ texts: ["so", "OK", "then"], roles: ["minor", "hero", "minor"], preset: { emphasisScale: 1.2 } }).words[1]!.px).toBeCloseTo(3 * S * 1.2, 9);
    // A 2-word hero counts its words together.
    expect(layout({ texts: ["the", "BIG", "Deal"], roles: ["minor", "hero", "hero"] }).words[1]!.px).toBeLessThanOrEqual(3.4 * S);
  });

  test("captionTextIsAllCaps needs a cased letter and no lower-case one", () => {
    expect(["OK", "NASA's", "10K", "É", "AI!"].map(captionTextIsAllCaps)).toEqual([true, false, true, true, true]);
    expect(["Ok", "50", "قیمت", "今日", ""].map(captionTextIsAllCaps)).toEqual([false, false, false, false, false]);
  });
});

describe("rule 4, row pitch from measured ink", () => {
  test("ink-to-ink gaps between rows equal rowGapEm × S, whatever the sizes", () => {
    const result = layout({ texts: ["you", "will", "never", "guess"], roles: ["minor", "minor", "hero", "body"] });
    const rowGap = HEADLINE.rowGapEm * S;
    const rows = result.block.rows;
    for (let k = 1; k < rows.length; k++) {
      const upper = Math.max(...rows[k - 1]!.map((index) => inkBottom(result.words[index]!, result.measured[index]!)));
      const lower = Math.min(...rows[k]!.map((index) => inkTop(result.words[index]!, result.measured[index]!)));
      expect(lower - upper).toBeCloseTo(rowGap, 9);
    }
  });

  test("a negative rowGapEm overlaps rows by that much ink, and stroke counts as ink", () => {
    const style = styleWith({ rowGapEm: -0.1 });
    const result = layout({ texts: ["the", "BEST"], roles: ["minor", "hero"], style, preset: { outlineWidth: 5 } });
    const [lead, hero] = result.words;
    const strokeLead = (5 / S) * lead!.px;
    const strokeHero = (5 / S) * hero!.px;
    const gap = (inkTop(hero!, result.measured[1]!) - strokeHero) - (inkBottom(lead!, result.measured[0]!) + strokeLead);
    expect(gap).toBeCloseTo(-0.1 * S, 9);
  });
});

describe("rules 5 and 6, row x and stagger", () => {
  const staggered = styleWith({ staggerEm: 0.25 });
  const rowCentre = (result: ReturnType<typeof layout>, row: readonly number[]) => {
    const left = Math.min(...row.map((index) => result.words[index]!.baselineX));
    const right = Math.max(...row.map((index) => result.words[index]!.baselineX + advance(result.words[index]!, result.measured[index]!)));
    return (left + right) / 2;
  };

  test("lead and tail rows shift in opposite directions from the seed; the hero row stays centred", () => {
    for (const [seed, sign] of [[2, 1], [3, -1]] as const) {
      const result = layout({ texts: ["the", "BEST", "part"], roles: ["minor", "hero", "body"], style: staggered, seed });
      const [lead, hero, tail] = result.block.rows.map((row) => rowCentre(result, row));
      const shift = 0.25 * S;
      expect(lead! - hero!).toBeCloseTo(sign * shift, 9);
      expect(tail! - hero!).toBeCloseTo(-sign * shift, 9);
      expect(result.words.map((word) => word.motionSign)).toEqual([sign, sign, -sign]);
    }
  });

  test("a hero on row 0 keeps the seed's sign and the tail takes the opposite", () => {
    const result = layout({ texts: ["BEST", "part", "ever"], roles: ["hero", "body", "body"], style: staggered, seed: 4 });
    expect(result.words.map((word) => word.motionSign)).toEqual([1, -1, -1]);
  });

  test("RTL rows read in bidi visual order: the first word is rightmost", () => {
    const result = layout({ texts: ["یہ", "بہت", "اچھا"], roles: ["body", "body", "body"], direction: "rtl" });
    const xs = result.words.map((word) => word.baselineX);
    expect(xs[0]!).toBeGreaterThan(xs[1]!);
    expect(xs[1]!).toBeGreaterThan(xs[2]!);
  });
});

/** The safe area of a canvas, px. */
const safeArea = (canvas: { width: number; height: number }) => ({
  left: CAPTION_BLOCK.safeArea.left * canvas.width,
  right: CAPTION_BLOCK.safeArea.right * canvas.width,
  top: CAPTION_BLOCK.safeArea.top * canvas.height,
  bottom: CAPTION_BLOCK.safeArea.bottom * canvas.height,
});

function expectInsideSafeArea(result: ReturnType<typeof layout>, canvas = CANVAS) {
  const safe = safeArea(canvas);
  const { x, y, width, height } = result.bounds;
  expect(x).toBeGreaterThanOrEqual(safe.left - 1e-6);
  expect(x + width).toBeLessThanOrEqual(safe.right + 1e-6);
  expect(y).toBeGreaterThanOrEqual(safe.top - 1e-6);
  expect(y + height).toBeLessThanOrEqual(safe.bottom + 1e-6);
}

describe("rule 7, fit", () => {
  test("one scale for the whole block keeps the hierarchy", () => {
    const result = layout({ texts: ["abcdefghijkl", "mnopqrstuvwx", "ABCDEFGH"], roles: ["body", "body", "hero"] });
    // The lead row (12.232 em at S) enters 0.18 em from the left, so its envelope is 12.412 em wide.
    expect(result.scale).toBeCloseTo((CAPTION_FIT_WIDTH_FRACTION * CANVAS.width) / (12.412 * S), 9);
    const lead = result.block.rows[0]!;
    const width = result.words[lead[1]!]!.baselineX + advance(result.words[lead[1]!]!, result.measured[lead[1]!]!) - result.words[lead[0]!]!.baselineX;
    expect(width).toBeCloseTo(12.232 * S * result.scale, 9);
    expect(result.words[0]!.px).toBeCloseTo(S * result.scale, 9);
    // The hero filled 80% of the width before the block scaled down with everything else.
    expect(advance(result.words[2]!, result.measured[2]!)).toBeCloseTo(0.8 * CANVAS.width * result.scale, 9);
    expect(result.bounds.width).toBeCloseTo(CAPTION_FIT_WIDTH_FRACTION * CANVAS.width, 9);
    expectInsideSafeArea(result);
  });

  test("a punch hero's entrance scale counts: the filled hero shrinks until 1.45× of it fits", () => {
    const result = layout({ texts: ["with", "Accurate", "captions"], roles: ["minor", "hero", "body"], preset: { animation: "punch" } });
    // Resting, the hero fills 864 px; at its 1.45 entrance scale it would span 1252.8 px.
    expect(result.scale).toBeCloseTo((CAPTION_FIT_WIDTH_FRACTION * CANVAS.width) / (0.8 * CANVAS.width * 1.45), 9);
    expect(advance(result.words[1]!, result.measured[1]!) * 1.45).toBeCloseTo(CAPTION_FIT_WIDTH_FRACTION * CANVAS.width, 9);
    expectInsideSafeArea(result);
  });

  test("a long slide row's sideways travel stays inside the safe width", () => {
    for (const seed of [0, 1]) {
      const result = layout({ texts: ["abcdefghijkl", "mnopqrstuvwx", "OK"], roles: ["body", "body", "hero"], seed });
      expectInsideSafeArea(result);
      const safe = safeArea(CANVAS);
      const [first, second] = result.words;
      const travel = 0.18 * first!.px;
      // Sign +1 enters from the left, sign −1 from the right; either way the first frame is inside.
      expect(first!.baselineX - (first!.motionSign === 1 ? travel : 0)).toBeGreaterThanOrEqual(safe.left - 1e-6);
      expect(second!.baselineX + advance(second!, result.measured[1]!) + (second!.motionSign === -1 ? travel : 0)).toBeLessThanOrEqual(safe.right + 1e-6);
    }
  });

  test("a short frame fits the block's height into the safe area too", () => {
    for (const canvas of [{ width: 1920, height: 1080 }, { width: 1080, height: 1080 }]) {
      // A large preset size: the 3.4 S hero, punched to 1.45×, over two rows is taller than 72% of 1080.
      const tall = layout({ texts: ["so", "OK", "then"], roles: ["minor", "hero", "minor"], preset: { animation: "punch", fontSize: 200 }, canvas });
      expect(tall.scale).toBeLessThan(1);
      expect(tall.bounds.height).toBeCloseTo(0.72 * canvas.height, 6);
      expect(tall.bounds.width).toBeLessThan(CAPTION_FIT_WIDTH_FRACTION * canvas.width);
      expectInsideSafeArea(tall, canvas);
      const wide = layout({ texts: ["you", "will", "never", "guess", "this"], roles: ["minor", "minor", "hero", "body", "body"], preset: { animation: "punch", fontSize: 150 }, canvas });
      expectInsideSafeArea(wide, canvas);
    }
  });
});

describe("duration cap (spec 5.7)", () => {
  const slideHeroMs = captionEntranceMs(CAPTION_MOTIONS.slide.hero);
  const slideWordMs = captionEntranceMs(CAPTION_MOTIONS.slide.word);

  test("in a short cue the hero's entrance has finished by the tail's onset", () => {
    const result = layout({ texts: ["the", "BEST", "part"], roles: ["minor", "hero", "body"], startSec: [0, 0.08, 0.16], cueEndSec: 0.4 });
    const [lead, hero, tail] = result.words;
    expect(0.08 + (hero!.entranceTimeScale * slideHeroMs) / 1000).toBeLessThanOrEqual(0.16 + 1e-9);
    expect(hero!.entranceTimeScale).toBeCloseTo(80 / slideHeroMs, 9);
    expect(lead!.entranceTimeScale).toBeCloseTo(80 / slideWordMs, 9);
    // The last word has no next onset; 45% of its 240 ms covers the 90 ms entrance.
    expect(tail!.entranceTimeScale).toBe(1);
  });

  test("the last word uses only the cue time left, and under 100 ms left it is settled", () => {
    const result = layout({ texts: ["the", "BEST"], roles: ["minor", "hero"], startSec: [0, 0.2], cueEndSec: 0.4 });
    expect(result.words[1]!.entranceTimeScale).toBeCloseTo((0.45 * 200) / slideHeroMs, 9);
    const late = layout({ texts: ["the", "BEST"], roles: ["minor", "hero"], startSec: [0, 0.35], cueEndSec: 0.4 });
    expect(late.words[1]!.entranceTimeScale).toBe(0);
  });

  test("without word times the entrance plays in full", () => {
    const result = layout({ texts: ["the", "BEST"], roles: ["minor", "hero"] });
    expect(result.words.map((word) => word.entranceTimeScale)).toEqual([1, 1]);
  });
});

describe("rule 8, anchor", () => {
  test("centre styles put the rest ink box centre on the anchor", () => {
    const result = layout({ texts: ["the", "BEST", "part"], roles: ["minor", "hero", "body"], anchor: { xPct: 45, yPct: 45 } });
    const box = inkBox(result);
    expect((box.left + box.right) / 2).toBeCloseTo(0.45 * CANVAS.width, 9);
    expect((box.top + box.bottom) / 2).toBeCloseTo(0.45 * CANVAS.height, 9);
  });

  test("left styles put the block's left edge on the anchor and left-align rows", () => {
    const left = styleWith({ align: "left", leftGuidePct: 8 });
    const result = layout({ texts: ["the", "BEST", "part"], roles: ["minor", "hero", "body"], style: left, anchor: { xPct: 10, yPct: 50 } });
    for (const word of result.words) expect(word.baselineX).toBeCloseTo(0.1 * CANVAS.width, 9);
    const box = inkBox(result);
    expect((box.top + box.bottom) / 2).toBeCloseTo(0.5 * CANVAS.height, 9);
  });

  test("left styles mirror to the right edge for an RTL cue", () => {
    const left = styleWith({ align: "left", leftGuidePct: 8 });
    const result = layout({ texts: ["یہ", "بہت", "اچھا"], roles: ["minor", "hero", "body"], style: left, direction: "rtl", anchor: { xPct: 10, yPct: 50 } });
    for (const [index, word] of result.words.entries()) {
      expect(word.baselineX + advance(word, result.measured[index]!)).toBeCloseTo(0.9 * CANVAS.width, 9);
    }
  });
});

describe("rule 9, safe area", () => {
  test("the block shifts up so its bounds, including the hero's rising travel, end at 82%", () => {
    // The hero is the last row and has no descender, so its 0.12 em start below rest reaches lowest.
    const result = layout({ texts: ["with", "ACCURATE"], roles: ["minor", "hero"], anchor: { xPct: 50, yPct: 95 } });
    const bottom = result.bounds.y + result.bounds.height;
    expect(bottom).toBeCloseTo(0.82 * CANVAS.height, 9);
    const hero = result.words[1]!;
    expect(bottom - inkBox(result).bottom).toBeCloseTo(0.12 * hero.px, 9);
    // The shift is reported, so the Studio can store a dragged block where it is drawn.
    const unshifted = layout({ texts: ["with", "ACCURATE"], roles: ["minor", "hero"], anchor: { xPct: 50, yPct: 50 } });
    expect(result.shift.x).toBe(0);
    expect(result.shift.y).toBeCloseTo(result.bounds.y - (unshifted.bounds.y + 0.45 * CANVAS.height), 9);
    expect(result.shift.y).toBeLessThan(0);
  });

  test("reserved sideways travel keeps a left style's entering words inside 6%", () => {
    const left = styleWith({ align: "left", leftGuidePct: 8 });
    const result = layout({ texts: ["the", "BEST", "part"], roles: ["minor", "hero", "body"], style: left, seed: 0, anchor: { xPct: 6, yPct: 50 } });
    // Row 0 has sign +1, so its words enter from 0.18 em to the left of rest.
    expect(result.words[0]!.motionSign).toBe(1);
    expect(result.bounds.x).toBeCloseTo(0.06 * CANVAS.width, 9);
    expect(result.words[0]!.baselineX).toBeCloseTo(0.06 * CANVAS.width + 0.18 * S, 9);
  });

  test("a block inside the safe area is not moved", () => {
    const result = layout({ texts: ["with", "Accurate", "captions"], roles: ["minor", "hero", "body"], anchor: { xPct: 50, yPct: 50 } });
    expect(result.bounds.y).toBeGreaterThan(0.1 * CANVAS.height);
    expect(result.bounds.y + result.bounds.height).toBeLessThan(0.82 * CANVAS.height);
    const box = inkBox(result);
    expect((box.top + box.bottom) / 2).toBeCloseTo(0.5 * CANVAS.height, 9);
    expect(result.shift).toEqual({ x: 0, y: 0 });
  });
});

describe("rule 10, rotation", () => {
  const tiled = styleWith({
    layout: "row",
    tile: { fill: { hero: "accent", body: "#16161A", minor: "#F4B6D2" }, tiltsDeg: [-2, 1.5, -1, 2], radiusEm: 0.05, padXEm: 0.12, padYEm: 0.08, gapEm: 0.08, shadowEm: 3 / 84 },
  });
  const words = { texts: ["keep", "it", "short"], roles: ["body", "minor", "body"] as const, style: tiled, heroSpan: null, seed: 5 };

  test("rotation is the block tilt plus the word's tile tilt", () => {
    const result = layout({ ...words, preset: { animation: "bounce" as CaptionAnimation } });
    const blockTilt = CAPTION_CUE_TILTS_DEG[5 % 4]!;
    expect(result.words.map((word) => word.rotationDeg)).toEqual([0, 1, 2].map((index) => blockTilt + tiled.tile!.tiltsDeg[(index + 5) % 4]!));
  });

  test("the block tilt turns word centres about the block centre", () => {
    const flat = layout({ ...words, preset: { animation: "fade" as CaptionAnimation } });
    const tilted = layout({ ...words, preset: { animation: "bounce" as CaptionAnimation } });
    const theta = (CAPTION_CUE_TILTS_DEG[5 % 4]! * Math.PI) / 180;
    const cx = CANVAS.width / 2;
    const cy = CANVAS.height / 2;
    flat.words.forEach((word, index) => {
      const x = word.centerX - cx;
      const y = word.centerY - cy;
      expect(tilted.words[index]!.centerX).toBeCloseTo(cx + x * Math.cos(theta) - y * Math.sin(theta), 6);
      expect(tilted.words[index]!.centerY).toBeCloseTo(cy + x * Math.sin(theta) + y * Math.cos(theta), 6);
      expect(flat.words[index]!.rotationDeg).toBe(tiled.tile!.tiltsDeg[(index + 5) % 4]!);
    });
  });

  test("baselines are given in the word's own frame around its centre", () => {
    const result = layout({ ...words, preset: { animation: "bounce" as CaptionAnimation } });
    result.words.forEach((word, index) => {
      const measured = result.measured[index]!;
      expect(word.centerX - word.baselineX).toBeCloseTo(advance(word, measured) / 2, 9);
      expect(word.baselineY - word.centerY).toBeCloseTo(((measured.inkTopEm - measured.inkBottomEm) / 2) * word.px, 9);
    });
  });
});

describe("tiles", () => {
  const CUTOUT = CAPTION_DYNAMIC_STYLES.cutout;
  const cutout = (texts: readonly string[], roles: readonly CaptionWordRole[], preset: CaptionPresetInput = {}) =>
    layout({ texts, roles, style: CUTOUT, heroSpan: null, seed: 1, preset: { animation: "drop", fontSize: 84, ...preset } });

  test("each word's tile spans its advance plus padding and its row's ink plus padding", () => {
    // "keep" has a descender, so the whole row's tiles reach down to it.
    const result = cutout(["AND", "keep", "IT"], ["minor", "body", "minor"]);
    const px = 84;
    for (const [index, word] of result.words.entries()) {
      const measured = result.measured[index]!;
      const tile = word.tile!;
      const { padXEm, padYEm, radiusEm } = CUTOUT.tile;
      expect(tile.width).toBeCloseTo(advance(word, measured) + 2 * padXEm * px, 9);
      expect(tile.height).toBeCloseTo((0.7 + 0.2) * px + 2 * padYEm * px, 9);
      expect(tile.centerX).toBeCloseTo(word.centerX, 9);
      // Top of the tile, in the word's own frame: the row's ink top plus the padding above it.
      expect(tile.centerY - tile.height / 2).toBeCloseTo(word.baselineY - 0.7 * px - padYEm * px, 9);
      expect(tile.radius).toBeCloseTo(radiusEm * px, 9);
      expect(tile.shadowOffset).toBeCloseTo(3, 9);
    }
  });

  test("words turn by the tile tilts, offset by the seed", () => {
    const result = cutout(["AND", "I", "KEEP", "IT", "SHORT"], ["minor", "minor", "body", "minor", "body"]);
    expect(result.words.map((word) => word.rotationDeg)).toEqual([1.5, -1, 2, -2, 1.5]);
  });

  test("the reserved bounds hold every turned tile, its shadow and the drop", () => {
    const result = cutout(["AND", "I", "KEEP", "IT", "SHORT"], ["minor", "minor", "body", "minor", "body"]);
    const bounds = result.bounds;
    for (const word of result.words) {
      const tile = word.tile!;
      // Tile corners plus the shadow, turned about the word centre, as far as the drop's -4 degrees.
      for (const extra of [0, -4]) {
        const theta = ((word.rotationDeg + extra) * Math.PI) / 180;
        for (const x of [-tile.width / 2, tile.width / 2 + tile.shadowOffset]) {
          for (const y of [tile.centerY - word.centerY - tile.height / 2, tile.centerY - word.centerY + tile.height / 2 + tile.shadowOffset]) {
            const cx = word.centerX + x * Math.cos(theta) - y * Math.sin(theta);
            const cy = word.centerY + x * Math.sin(theta) + y * Math.cos(theta);
            expect(cx).toBeGreaterThanOrEqual(bounds.x - 1e-9);
            expect(cx).toBeLessThanOrEqual(bounds.x + bounds.width + 1e-9);
            expect(cy).toBeGreaterThanOrEqual(bounds.y - 0.2 * word.px - 1e-9);
            expect(cy).toBeLessThanOrEqual(bounds.y + bounds.height + 1e-9);
          }
        }
      }
    }
  });

  test("styles without tiles place none", () => {
    expect(layout({ texts: ["the", "BEST"], roles: ["minor", "hero"] }).words.every((word) => word.tile === null)).toBe(true);
  });
});

describe("scale origin", () => {
  test("is the middle of the line box when the painter reports one, else the word centre", () => {
    const plain = layout({ texts: ["the", "BEST"], roles: ["minor", "hero"] });
    for (const word of plain.words) {
      expect(word.scaleOriginX).toBe(word.centerX);
      expect(word.scaleOriginY).toBe(word.centerY);
    }
  });

  test("slam's hero growth is reserved about the scale origin", () => {
    const result = layout({ texts: ["the", "BEST", "part"], roles: ["minor", "hero", "body"], preset: { animation: "slam" } });
    const hero = result.words[1]!;
    const measured = result.measured[1]!;
    const halfW = (advance(hero, measured) / 2) * 1.25;
    expect(result.bounds.x).toBeLessThanOrEqual(hero.centerX - halfW + 1e-9);
    expect(result.bounds.x + result.bounds.width).toBeGreaterThanOrEqual(hero.centerX + halfW - 1e-9);
  });
});

describe("seeds and stability", () => {
  test("the same block lays out identically every time", () => {
    const input = { texts: ["the", "BEST", "part"], roles: ["minor", "hero", "body"] as const, style: styleWith({ staggerEm: 0.2 }), seed: fnv1a32("1250") };
    expect(layout(input).words).toEqual(layout(input).words);
  });

  test("decorations are empty in phase 1", () => {
    expect(layout({ texts: ["the", "BEST"], roles: ["minor", "hero"] }).decorations).toEqual([]);
  });
});

test("the caption-block import graph has no node: modules", async () => {
  const entry = resolve(import.meta.dir, "caption-block.ts");
  const code = `const result = await Bun.build({ entrypoints: [${JSON.stringify(entry)}], target: "browser", write: false, metafile: true });
    if (!result.success) { console.error(result.logs); process.exit(1); }
    const imports = Object.values(result.metafile.inputs).flatMap((input) => input.imports.map((entry) => entry.path));
    console.log(JSON.stringify(imports.filter((path) => path.startsWith("node:") || /^(fs|path|os|crypto|child_process)$/.test(path))));`;
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", code], {
    cwd: resolve(import.meta.dir, "../../.."), stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "" },
  });
  const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
  expect(JSON.parse(stdout)).toEqual([]);
}, 30_000);

describe("Nastaliq support words (ticket 05b)", () => {
  test("Urdu Arabic-script support words are scaled up; the hero, Latin words and other Arabic-script languages are not", () => {
    const urdu = { texts: ["یہ", "50", "فیصد", "ہے"], roles: ["minor", "hero", "hero", "minor"] as CaptionWordRole[], direction: "rtl" as const };
    const plain = layout({ ...urdu, language: "fa" });
    const scaled = layout({ ...urdu, language: "ur" });
    expect(scaled.words[0]!.px / scaled.scale).toBeCloseTo(S * CAPTION_BLOCK.nastaliqSupportScale, 9);
    expect(scaled.words[3]!.px / scaled.scale).toBeCloseTo(S * CAPTION_BLOCK.nastaliqSupportScale, 9);
    expect(plain.words[0]!.px / plain.scale).toBeCloseTo(S, 9);
    // The hero row's size comes from the hero fill alone.
    expect(scaled.words[2]!.px / scaled.scale).toBeCloseTo(plain.words[2]!.px / plain.scale, 9);
    const mixed = layout({ texts: ["the", "BEST", "part"], roles: ["minor", "hero", "body"], language: "ur" });
    expect(mixed.words[0]!.px / mixed.scale).toBeCloseTo(S, 9);
  });
});

describe("decorations (spec 5.10)", () => {
  const MARKER = CAPTION_DYNAMIC_STYLES.marker;
  const STACK = CAPTION_DYNAMIC_STYLES.stack;
  const U = CAPTION_DECORATION.underline;
  const T = CAPTION_DECORATION.stars;
  const words = { texts: ["week", "of", "content"], roles: ["body", "minor", "hero"] as CaptionWordRole[] };
  const timed = { startSec: [1, 1.3, 1.6], cueEndSec: 2.4 };

  test("the underline sits under the hero row's start, 0.12 hero-em below the baseline, 0.6 of its width", () => {
    const result = layout({ ...words, ...timed, style: MARKER, anchor: { xPct: 8, yPct: 50 } });
    const [underline] = result.decorations;
    expect(result.decorations).toHaveLength(1);
    expect(underline).toMatchObject({ kind: "underline", shape: "squiggle", color: "#FFFFFF", startSec: 1.6, keyframes: [] });
    const hero = result.words[2]!;
    const heroWidth = advance(hero, result.measured[2]!);
    expect(underline!.bounds.x).toBeCloseTo(hero.baselineX, 9);
    expect(underline!.bounds.width).toBeCloseTo(U.widthFraction * heroWidth, 9);
    expect(underline!.bounds.height).toBeCloseTo(U.heightEm * hero.px, 9);
    expect(underline!.bounds.y + underline!.bounds.height / 2).toBeCloseTo(hero.baselineY + U.offsetEm * hero.px, 9);
    expect(underline!.wipe).toMatchObject({ startMs: U.delayMs, endMs: U.delayMs + U.wipeMs, direction: "ltr" });
    // The wipe clip is the box grown by the margin on every side, so the shadow's blur survives.
    const margin = CAPTION_DECORATION.clipMarginEm * S * result.scale;
    // Whole pixels: libass reads \\clip rectangles as integers.
    const clip = underline!.wipe!.clip;
    expect(clip.x).toBe(Math.floor(underline!.bounds.x - margin));
    expect(clip.y).toBe(Math.floor(underline!.bounds.y - margin));
    expect(clip.x + clip.width).toBe(Math.ceil(underline!.bounds.x + underline!.bounds.width + margin));
    expect(clip.y + clip.height).toBe(Math.ceil(underline!.bounds.y + underline!.bounds.height + margin));
  });

  test("the underline's box is reserved in row pitch and in the bounds", () => {
    // A hero above a tail row: the tail moves down to clear the underline.
    const texts = ["the", "content", "is"];
    const roles = ["minor", "hero", "minor"] as CaptionWordRole[];
    const plain = layout({ texts, roles, ...timed, style: { ...MARKER, decorations: [] } });
    const decorated = layout({ texts, roles, ...timed, style: MARKER });
    const underline = decorated.decorations[0]!;
    const tail = decorated.words[2]!;
    const gap = inkTop(tail, decorated.measured[2]!) - (underline.bounds.y + underline.bounds.height);
    expect(gap).toBeCloseTo(MARKER.rowGapEm * S * decorated.scale, 6);
    expect(inkTop(tail, decorated.measured[2]!) - inkTop(decorated.words[1]!, decorated.measured[1]!))
      .toBeGreaterThan(inkTop(plain.words[2]!, plain.measured[2]!) - inkTop(plain.words[1]!, plain.measured[1]!));
    const bounds = decorated.bounds;
    expect(underline.bounds.y + underline.bounds.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1e-9);
  });

  test("a hero with a descender pushes the underline below its ink", () => {
    // Fake measurement: descender words hang 0.2 em, deeper than 0.12 em minus half the box.
    const result = layout({ texts: ["week", "of", "captions"], roles: ["body", "minor", "hero"], ...timed, style: MARKER });
    const underline = result.decorations[0]!;
    const hero = result.words[2]!;
    expect(underline.bounds.y).toBeCloseTo(inkBottom(hero, result.measured[2]!) + U.clearanceEm * hero.px, 6);
    expect(underline.bounds.y + underline.bounds.height / 2).toBeGreaterThan(hero.baselineY + U.offsetEm * hero.px);
  });

  test("an RTL cue's underline starts at the row's right end and wipes right to left", () => {
    const result = layout({ texts: ["صرف", "ایک", "گھنٹے"], roles: ["body", "minor", "hero"], ...timed, style: MARKER, direction: "rtl", anchor: { xPct: 8, yPct: 50 } });
    const underline = result.decorations[0]!;
    const hero = result.words[2]!;
    expect(underline.bounds.x + underline.bounds.width).toBeCloseTo(hero.baselineX + advance(hero, result.measured[2]!), 9);
    expect(underline.wipe!.direction).toBe("rtl");
  });

  test("drop rule: no decoration with less than 300 ms of cue left at the hero's onset", () => {
    const short = layout({ ...words, startSec: [1, 1.3, 1.6], cueEndSec: 1.6 + (CAPTION_DECORATION.minRemainingMs - 1) / 1000, style: MARKER });
    expect(short.decorations).toEqual([]);
    const enough = layout({ ...words, startSec: [1, 1.3, 1.6], cueEndSec: 1.6 + CAPTION_DECORATION.minRemainingMs / 1000, style: MARKER });
    expect(enough.decorations).toHaveLength(1);
    const stars = layout({ ...words, startSec: [1, 1.3, 1.6], cueEndSec: 1.85, style: STACK });
    expect(stars.decorations).toEqual([]);
    // No hero, no decoration.
    expect(layout({ texts: ["and", "then"], roles: ["minor", "minor"], ...timed, style: MARKER }).decorations).toEqual([]);
    expect(layout({ texts: ["and", "then"], roles: ["minor", "minor"], ...timed, style: STACK }).decorations).toEqual([]);
  });

  test("the underline is only drawn under an upright hero", () => {
    // A tilting motion turns the block, and a turning entrance turns the hero: no underline either way.
    expect(layout({ ...words, ...timed, style: MARKER, preset: { animation: "bounce" } }).decorations).toEqual([]);
    expect(layout({ ...words, ...timed, style: MARKER, preset: { animation: "drop" } }).decorations).toEqual([]);
    expect(layout({ ...words, ...timed, style: MARKER, preset: { animation: "rise" } }).decorations).toHaveLength(1);
  });

  test("the first star overlaps the hero's top corner, the others sit 0.12 hero-em out from the block's corners; pop 40 ms apart from 60 ms; mirror by seed", () => {
    for (const seed of [0, 1]) {
      const result = layout({ texts: ["how", "to", "captions"], roles: ["minor", "minor", "hero"], ...timed, seed, style: STACK });
      const box = inkBox(result);
      const hero = result.words[2]!;
      const heroPx = hero.px;
      const heroLeft = hero.baselineX;
      const heroRight = hero.baselineX + advance(hero, result.measured[2]!);
      expect(result.decorations.map((decoration) => decoration.kind)).toEqual(["star", "star", "star"]);
      const lead = seed % 2 === 0 ? 1 : -1;
      result.decorations.forEach((star, at) => {
        const centerX = star.bounds.x + star.bounds.width / 2;
        const centerY = star.bounds.y + star.bounds.height / 2;
        if (at === 0) {
          // "how to" is narrower than "captions": the star sits on the hero's top edge, pushed out from its side.
          expect(centerX).toBeCloseTo(lead > 0 ? heroRight + T.pushEm * heroPx : heroLeft - T.pushEm * heroPx, 6);
          expect(centerY).toBeCloseTo(inkTop(hero, result.measured[2]!), 6);
          // It overlaps the hero's corner.
          if (lead > 0) expect(star.bounds.x).toBeLessThan(heroRight);
          else expect(star.bounds.x + star.bounds.width).toBeGreaterThan(heroLeft);
        } else {
          const side = -lead;
          const vertical = at === 1 ? -1 : 1;
          expect(centerX).toBeCloseTo((side > 0 ? box.right : box.left) + side * T.pushEm * heroPx, 6);
          expect(centerY).toBeCloseTo((vertical > 0 ? box.bottom : box.top) + vertical * T.pushEm * heroPx, 6);
        }
        expect(star.bounds.height).toBeCloseTo(T.sizesEm[at]! * heroPx, 9);
        expect(star.bounds.width).toBeCloseTo(T.sizesEm[at]! * heroPx * CAPTION_SHAPES.star.aspect, 9);
        expect(star.keyframes.map((frame) => frame.at)).toEqual(T.pop.map((frame) => frame.at + T.delayMs + T.staggerMs * at));
        expect(star.color).toBe("#FFFFFF");
        expect(star.wipe).toBeNull();
        // The pop's 1.1 overshoot stays inside the reserved bounds.
        const grow = 0.05;
        expect(star.bounds.x - grow * star.bounds.width).toBeGreaterThanOrEqual(result.bounds.x - 1e-6);
        expect(star.bounds.y - grow * star.bounds.height).toBeGreaterThanOrEqual(result.bounds.y - 1e-6);
        expect(star.bounds.x + (1 + grow) * star.bounds.width).toBeLessThanOrEqual(result.bounds.x + result.bounds.width + 1e-6);
        expect(star.bounds.y + (1 + grow) * star.bounds.height).toBeLessThanOrEqual(result.bounds.y + result.bounds.height + 1e-6);
      });
      expectInsideSafeArea(result);
    }
  });

  test("the first star stays clear of a lead row wider than the hero", () => {
    for (const seed of [0, 1]) {
      const result = layout({ texts: ["how", "to", "edit", "these", "now"], roles: ["minor", "minor", "body", "minor", "hero"], ...timed, seed, style: STACK });
      const star = result.decorations[0]!.bounds;
      const leadLeft = result.words[0]!.baselineX;
      const leadRight = result.words[3]!.baselineX + advance(result.words[3]!, result.measured[3]!);
      const heroRight = result.words[4]!.baselineX + advance(result.words[4]!, result.measured[4]!);
      expect(leadRight).toBeGreaterThan(heroRight);
      if (seed % 2 === 0) expect(star.x).toBeCloseTo(leadRight, 6);
      else expect(star.x + star.width).toBeCloseTo(leadLeft, 6);
    }
  });

  test("stars follow the accent colour", () => {
    const result = layout({ texts: ["how", "to", "captions"], roles: ["minor", "minor", "hero"], ...timed, style: STACK, preset: { accentColor: "#FFD248" } });
    expect(result.decorations.every((star) => star.color === "#FFD248")).toBe(true);
  });

  test("a hidden decoration (dynamicHidden) lays the block out as a style without it", () => {
    const texts = ["the", "content", "is"];
    const roles = ["minor", "hero", "minor"] as CaptionWordRole[];
    const plain = layout({ texts, roles, ...timed, style: { ...MARKER, decorations: [] } });
    const hidden = layout({ texts, roles, ...timed, style: MARKER, preset: { dynamicHidden: ["underline"] } });
    expect(hidden.decorations).toEqual([]);
    expect(hidden.words).toEqual(plain.words);
    expect(hidden.bounds).toEqual(plain.bounds);
    const stars = { texts: ["how", "to", "captions"], roles: ["minor", "minor", "hero"] as CaptionWordRole[], ...timed, style: STACK };
    expect(layout(stars).decorations.length).toBeGreaterThan(0);
    expect(layout({ ...stars, preset: { dynamicHidden: ["stars"] } }).decorations).toEqual([]);
    // Hiding another style's element changes nothing.
    expect(layout({ ...stars, preset: { dynamicHidden: ["underline"] } })).toEqual(layout(stars));
  });

  test("decorations near the frame edge shift the block into the safe area", () => {
    const result = layout({ texts: ["how", "to", "captions"], roles: ["minor", "minor", "hero"], ...timed, style: STACK, anchor: { xPct: 50, yPct: 12 } });
    expectInsideSafeArea(result);
    const top = Math.min(...result.decorations.map((star) => star.bounds.y - 0.05 * star.bounds.height));
    expect(top).toBeGreaterThanOrEqual(CAPTION_BLOCK.safeArea.top * CANVAS.height - 1e-6);
  });
});

describe("hero gradient box (spec 5.10)", () => {
  const preset = { highlightColor: "#36B780" };

  test("Headline's gradient spans the hero words' rest ink box", () => {
    const result = layout({ texts: ["I", "made", "20", "dollars"], roles: ["minor", "body", "hero", "hero"], preset });
    const heroes = [2, 3];
    expect(result.gradient).toEqual({
      top: Math.min(...heroes.map((index) => inkTop(result.words[index]!, result.measured[index]!))),
      bottom: Math.max(...heroes.map((index) => inkBottom(result.words[index]!, result.measured[index]!))),
      topColor: "#A5EBC5",
      bottomColor: "#36B780",
    });
  });

  test("a hidden gradient (dynamicHidden) draws the hero flat and moves nothing", () => {
    const input = { texts: ["I", "made", "20", "dollars"], roles: ["minor", "body", "hero", "hero"] as CaptionWordRole[] };
    const shown = layout({ ...input, preset });
    const hidden = layout({ ...input, preset: { ...preset, dynamicHidden: ["gradient"] } });
    expect(shown.gradient).not.toBeNull();
    expect(hidden.gradient).toBeNull();
    expect(hidden.words).toEqual(shown.words);
  });

  test("no gradient without a hero, with another hero colour, or with a scaling or turning motion", () => {
    expect(layout({ texts: ["and", "then"], roles: ["minor", "minor"], preset }).gradient).toBeNull();
    expect(layout({ texts: ["the", "BEST"], roles: ["minor", "hero"], preset: { highlightColor: "#FF0000" } }).gradient).toBeNull();
    expect(layout({ texts: ["the", "BEST"], roles: ["minor", "hero"], preset: { ...preset, animation: "slam" } }).gradient).toBeNull();
    expect(layout({ texts: ["the", "BEST"], roles: ["minor", "hero"], preset: { ...preset, animation: "drop" } }).gradient).toBeNull();
    expect(layout({ texts: ["the", "BEST"], roles: ["minor", "hero"], preset }).gradient).not.toBeNull();
  });
});

describe("curved rows (spec 5.11)", () => {
  const ARC = CAPTION_DYNAMIC_STYLES.arc;
  const one = { texts: ["and", "then", "it", "was"], roles: ["minor", "minor", "minor", "minor"] as CaptionWordRole[] };
  const stacked = { texts: ["how", "to", "curve", "text"], roles: ["minor", "minor", "hero", "body"] as CaptionWordRole[], style: ARC };
  const radiansOf = (degrees: number) => (degrees * Math.PI) / 180;
  /** A cluster's baseline centre after its turn: the point that lies on the row's arc. */
  const arcPoint = (cluster: PlacedCluster, advanceEm = 0.5) => {
    const theta = radiansOf(cluster.rotationDeg);
    const x = cluster.baselineX + (advanceEm * cluster.px) / 2 - cluster.centerX;
    const y = cluster.baselineY - cluster.centerY;
    return { x: cluster.centerX + x * Math.cos(theta) - y * Math.sin(theta), y: cluster.centerY + x * Math.sin(theta) + y * Math.cos(theta) };
  };
  /** The turned ink rectangle of a cluster (the word's ink band over the cluster's advance). */
  const clusterCorners = (cluster: PlacedCluster, measured: MeasuredWord) => {
    const theta = radiansOf(cluster.rotationDeg);
    const left = cluster.baselineX;
    const right = left + 0.5 * cluster.px;
    const top = cluster.baselineY - measured.inkTopEm * cluster.px;
    const bottom = cluster.baselineY + measured.inkBottomEm * cluster.px;
    return [[left, top], [right, top], [right, bottom], [left, bottom]].map(([x, y]) => {
      const dx = x! - cluster.centerX;
      const dy = y! - cluster.centerY;
      return [cluster.centerX + dx * Math.cos(theta) - dy * Math.sin(theta), cluster.centerY + dx * Math.sin(theta) + dy * Math.cos(theta)] as const;
    });
  };

  test("captionTextClusters keeps each base code point with its following marks", () => {
    expect(captionTextClusters("cafe\u0301")).toEqual(["c", "a", "f", "e\u0301"]);
    expect(captionTextClusters("a\u0308\u0301b")).toEqual(["a\u0308\u0301", "b"]);
    // Astral code points stay whole; a leading mark is its own cluster.
    expect(captionTextClusters("😀x")).toEqual(["😀", "x"]);
    expect(captionTextClusters("\u0301a")).toEqual(["\u0301", "a"]);
    expect(captionTextClusters("")).toEqual([]);
  });

  test("captionClusterPositions ends each cluster where its shaped prefix ends, so kerning moves it", () => {
    // "AV": A alone 0.7, V alone 0.66, the kerned prefix "AV" 1.28 with 0.02 spacing after each.
    const positions = captionClusterPositions([0.72, 1.28], [0.7, 0.66], [0.02, 0.02]);
    expect(positions[0]).toEqual({ startEm: 0, advanceEm: 0.7 });
    expect(positions[1]!.startEm).toBeCloseTo(0.6, 9);
  });

  test("captionUnturnedTravel is undone by the element's turn", () => {
    const back = captionUnturnedTravel(10, -4, 23);
    const theta = radiansOf(23);
    expect(back.x * Math.cos(theta) - back.y * Math.sin(theta)).toBeCloseTo(10, 9);
    expect(back.x * Math.sin(theta) + back.y * Math.cos(theta)).toBeCloseTo(-4, 9);
    expect(captionUnturnedTravel(3, 4, 0)).toEqual({ x: 3, y: 4 });
  });

  test("straight rows place no clusters and report curve 0", () => {
    const result = layout(one);
    expect(result.curve).toBe(0);
    for (const word of result.words) expect(word.clusters).toBeNull();
  });

  test("clusters sit on a circle of radius W / θ, turned by φ = s / R, arched for a positive curve", () => {
    const curve = 0.5;
    const straight = layout(one);
    const curved = layout({ ...one, preset: { curve } });
    expect(curved.curve).toBe(curve);
    expect(curved.scale).toBe(straight.scale);
    const left = straight.words[0]!.baselineX;
    const right = straight.words[3]!.baselineX + advance(straight.words[3]!, straight.measured[3]!);
    const width = right - left;
    const theta = radiansOf(curve * 70);
    const R = width / theta;
    const centreX = (left + right) / 2;
    // The row's top point (φ = 0), from the first cluster: every other cluster is on the same circle.
    const first = curved.words[0]!.clusters![0]!;
    const middleY = arcPoint(first).y - R * (1 - Math.cos(radiansOf(first.rotationDeg)));
    const circle = { x: centreX, y: middleY + R };
    curved.words.forEach((word, index) => {
      word.clusters!.forEach((cluster, at) => {
        const point = arcPoint(cluster);
        expect(Math.hypot(point.x - circle.x, point.y - circle.y)).toBeCloseTo(R, 6);
        const s = straight.words[index]!.baselineX + (0.5 * at + 0.25) * straight.words[index]!.px - centreX;
        expect(radiansOf(cluster.rotationDeg)).toBeCloseTo(s / R, 9);
        expect(point.x).toBeCloseTo(centreX + R * Math.sin(s / R), 6);
      });
    });
    const ends = [curved.words[0]!.clusters![0]!, curved.words[3]!.clusters![2]!];
    // An arch: the ends are lower than the middle and lean outward, symmetric about the centre.
    for (const end of ends) expect(arcPoint(end).y).toBeGreaterThan(middleY + 1);
    expect(ends[0]!.rotationDeg).toBeCloseTo(-ends[1]!.rotationDeg, 6);
    expect(ends[1]!.rotationDeg).toBeGreaterThan(0);
  });

  test("one radius per cue: every row sits on the widest row's R, so a short row sweeps less and turns less", () => {
    const curve = 0.55;
    const straight = layout(stacked);
    const curved = layout({ ...stacked, preset: { curve } });
    expect(curved.scale).toBe(straight.scale);
    const rows = curved.block.rows;
    expect(rows.length).toBeGreaterThan(1);
    const span = (row: readonly number[]) => {
      const first = straight.words[row[0]!]!;
      const last = straight.words[row[row.length - 1]!]!;
      const left = first.baselineX;
      return { left, right: last.baselineX + advance(last, straight.measured[row[row.length - 1]!]!) };
    };
    const widths = rows.map((row) => span(row).right - span(row).left);
    const widest = Math.max(...widths);
    const R = widest / radiansOf(curve * 70);
    const lastTurn = rows.map((row) => curved.words[row[row.length - 1]!]!.clusters!.at(-1)!.rotationDeg);
    rows.forEach((row, k) => {
      const { left, right } = span(row);
      const centreX = (left + right) / 2;
      // The row's top point (φ = 0) from its first cluster; every cluster of the row is on the circle of radius R below it.
      const first = curved.words[row[0]!]!.clusters![0]!;
      const topY = arcPoint(first).y - R * (1 - Math.cos(radiansOf(first.rotationDeg)));
      for (const index of row) {
        for (const [at, cluster] of curved.words[index]!.clusters!.entries()) {
          const point = arcPoint(cluster);
          expect(Math.hypot(point.x - centreX, point.y - (topY + R)), `row ${k}`).toBeCloseTo(R, 6);
          const s = straight.words[index]!.baselineX + (0.5 * at + 0.25) * straight.words[index]!.px - centreX;
          expect(radiansOf(cluster.rotationDeg)).toBeCloseTo(s / R, 9);
          // Fish-eye is relative to the row's own half sweep, so a short row shrinks as much at its edge.
          const phiMax = widths[k]! / (2 * R);
          expect(cluster.px).toBeCloseTo(curved.words[index]!.px * (1 - 0.18 * curve * (radiansOf(cluster.rotationDeg) / phiMax) ** 2), 9);
        }
      }
    });
    // The widest row sweeps the full θ; a shorter row's end turns by less (W_row / 2R at its edge).
    const widestAt = widths.indexOf(widest);
    expect(Math.abs(lastTurn[widestAt]!)).toBeGreaterThan(0);
    widths.forEach((width, k) => {
      if (width < widest - 1) expect(Math.abs(lastTurn[k]!)).toBeLessThan(Math.abs(lastTurn[widestAt]!) - 0.5);
    });
    expect(widths.some((width) => width < widest - 1)).toBe(true);
  });

  test("a negative curve bows the row: the ends rise and lean inward", () => {
    const result = layout({ ...one, preset: { curve: -0.5 } });
    const first = result.words[0]!.clusters![0]!;
    const middle = result.words[1]!.clusters![3]!;
    expect(arcPoint(first).y).toBeLessThan(arcPoint(middle).y - 1);
    expect(first.rotationDeg).toBeGreaterThan(0);
  });

  test("fish-eye: clusters shrink by edgeShrink × |curve| × (φ / φmax)²", () => {
    const curve = 0.8;
    const result = layout({ ...one, preset: { curve } });
    const phiMax = radiansOf(curve * 70) / 2;
    result.words.forEach((word) => {
      for (const cluster of word.clusters!) {
        const phi = radiansOf(cluster.rotationDeg);
        expect(cluster.px).toBeCloseTo(word.px * (1 - 0.18 * curve * (phi / phiMax) ** 2), 9);
      }
    });
    const end = result.words[0]!.clusters![0]!;
    expect(end.px).toBeLessThan(result.words[0]!.px * 0.9);
    expect(end.px).toBeGreaterThan(result.words[0]!.px * (1 - 0.18 * curve) - 1e-9);
  });

  test("curved rows nest: no cluster's ink comes within rowGap of the row above's, and they stack tighter than boxes", () => {
    for (const curve of [0.55, -0.55, 1]) {
      const result = layout({ ...stacked, preset: { curve } });
      const rows = result.block.rows.map((row) => row.flatMap((index) => result.words[index]!.clusters!.map((cluster) => clusterCorners(cluster, result.measured[index]!))));
      const gap = ARC.rowGapEm * S * result.scale;
      for (let k = 1; k < rows.length; k++) {
        // Separating-axis test on every pair of turned rectangles, the upper ones grown by the gap (less 0.01 px).
        for (const upper of rows[k - 1]!) {
          for (const lower of rows[k]!) {
            const grown = upper.map(([x, y]) => [x, y + gap - 0.01] as const);
            const axes = [...[upper, lower].flatMap((poly) => [0, 1].map((i) => [poly[i + 1]![0] - poly[i]![0], poly[i + 1]![1] - poly[i]![1]] as const))];
            const separated = axes.some(([ax, ay]) => {
              const project = (poly: readonly (readonly [number, number])[]) => poly.map(([x, y]) => -ay * x + ax * y);
              const a = [...project(upper), ...project(grown)];
              const b = project(lower);
              return Math.max(...a) <= Math.min(...b) + 1e-6 || Math.max(...b) <= Math.min(...a) + 1e-6;
            });
            expect(separated, `curve ${curve}: rows ${k - 1} and ${k} touch`).toBe(true);
          }
        }
      }
    }
    const straight = layout(stacked);
    const arched = layout({ ...stacked, preset: { curve: 0.55 } });
    const step = (result: ReturnType<typeof layout>) => result.words[3]!.baselineY - result.words[0]!.baselineY;
    // Box pitch would add the lead row's whole drop; column pitch nests the hero under its high middle.
    const drop = Math.max(...arched.words[0]!.clusters!.map((cluster) => arcPoint(cluster).y)) - Math.min(...arched.words[0]!.clusters!.map((cluster) => arcPoint(cluster).y));
    expect(step(arched)).toBeLessThan(step(straight) + drop);
  });

  test("bounds and the safe area hold every turned cluster and the words' travel", () => {
    const long = { texts: ["internationally", "recognised", "photographers", "agree"], roles: ["body", "body", "body", "hero"] as CaptionWordRole[], style: ARC };
    for (const anchor of [{ xPct: 50, yPct: 50 }, { xPct: 50, yPct: 80 }, { xPct: 10, yPct: 15 }]) {
      const result = layout({ ...long, anchor, preset: { curve: 0.55 } });
      expect(result.scale).toBeLessThan(1);
      expectInsideSafeArea(result);
      const { x, y, width, height } = result.bounds;
      result.words.forEach((word, index) => {
        for (const cluster of word.clusters!) {
          for (const [cx, cy] of clusterCorners(cluster, result.measured[index]!)) {
            expect(cx).toBeGreaterThanOrEqual(x - 1e-6);
            expect(cx).toBeLessThanOrEqual(x + width + 1e-6);
            expect(cy).toBeGreaterThanOrEqual(y - 1e-6);
            expect(cy).toBeLessThanOrEqual(y + height + 1e-6);
          }
        }
      });
      // The slide's 0.18 em sideways start is reserved too.
      const first = result.words[0]!;
      expect(x).toBeLessThanOrEqual(Math.min(...first.clusters!.map((cluster) => cluster.baselineX)) - 0.18 * first.px * 0.5);
    }
  });

  test("curved words keep opacity, blur and travel only: no scale, turn, block tilt, gradient or underline", () => {
    const slam = layout({ ...one, roles: ["minor", "hero", "minor", "minor"], preset: { curve: 0.5, animation: "slam", highlightColor: "#36B780" } });
    for (const word of slam.words) {
      for (const frame of word.keyframes) expect(Object.keys(frame).some((key) => key.startsWith("scale") || key.startsWith("rotate"))).toBe(false);
      expect(word.keyframes.some((frame) => frame.opacity !== undefined)).toBe(true);
    }
    expect(slam.gradient).toBeNull();
    expect(layout({ ...one, roles: ["minor", "hero", "minor", "minor"], preset: { curve: 0.5, highlightColor: "#36B780" } }).gradient).toBeNull();
    const bounce = layout({ ...one, preset: { curve: 0.5, animation: "bounce" } });
    for (const word of bounce.words) expect(word.rotationDeg).toBe(0);
    const marker = layout({ texts: ["one", "week", "of", "content"], roles: ["body", "hero", "minor", "body"], style: CAPTION_DYNAMIC_STYLES.marker, preset: { curve: 0.5 }, startSec: [1, 1.3, 1.6, 1.8], cueEndSec: 3 });
    expect(marker.curve).toBe(0.5);
    expect(marker.decorations).toEqual([]);
    // Straight rows keep the motion's own track.
    expect(layout({ ...one, preset: { animation: "slam" } }).words[0]!.keyframes).toEqual(CAPTION_MOTIONS.slam.word);
  });

  test("text that would break apart, tile styles and over-budget cues keep straight rows", () => {
    const base = captionPresetSchema.parse({ dynamic: "arc", fontName: "DM Serif Display", fontSize: 64, curve: 0.55, outlineWidth: 0 });
    const curveOf = (texts: string[], preset = base, style: CaptionDynamicStyle = ARC, language: string | null = "en") => captionBlockCurve({ preset, style, texts, language });
    expect(curveOf(["how", "to", "curve"])).toBe(0.55);
    expect(curveOf(["Ça", "va", "très", "bien"], base, ARC, "fr")).toBe(0.55);
    expect(curveOf(["Привет", "мир"], base, ARC, "ru")).toBe(0.55);
    expect(curveOf(["یہ", "50", "فیصد"], base, ARC, "ur")).toBe(0);
    expect(curveOf(["50"], base, ARC, "ur")).toBe(0);
    expect(curveOf(["नमस्ते", "दोस्तों"], base, ARC, "hi")).toBe(0);
    expect(curveOf(["สวัสดี"], base, ARC, "th")).toBe(0);
    expect(curveOf(["今日は", "3回"], base, ARC, "ja")).toBe(0);
    expect(curveOf(["שלום", "עולם"], base, ARC, "he")).toBe(0);
    expect(curveOf(["mixed", "یہ"])).toBe(0);
    expect(curveOf(["how", "to"], { ...base, curve: 0 })).toBe(0);
    expect(curveOf(["HOW", "TO"], base, CAPTION_DYNAMIC_STYLES.cutout)).toBe(0);
    // Arc draws 3 layers per cluster (two soft shadows and the fill): 66 clusters fit in 200 events, 67 do not.
    expect(curveOf(["a".repeat(33), "b".repeat(33)])).toBe(0.55);
    expect(curveOf(["a".repeat(33), "b".repeat(34)])).toBe(0);
    // Glow adds two layers per cluster.
    expect(curveOf(["a".repeat(30), "b".repeat(10)], { ...base, glowColor: "#FF00FF" })).toBe(0.55);
    expect(curveOf(["a".repeat(30), "b".repeat(11)], { ...base, glowColor: "#FF00FF" })).toBe(0);
    // An Urdu cue under a curved preset lays out straight, cluster measurements or not.
    const urdu = layout({ texts: ["یہ", "فیصد"], roles: ["minor", "hero"], style: ARC, preset: { curve: 0.55 }, direction: "rtl", language: "ur" });
    expect(urdu.curve).toBe(0);
    for (const word of urdu.words) expect(word.clusters).toBeNull();
  });

  test("a curved cue without cluster measurements fails loudly", () => {
    const preset = captionPresetSchema.parse({ dynamic: "arc", fontName: "DM Serif Display", fontSize: 64, curve: 0.5 });
    const block: CaptionBlock = { style: "arc", roles: ["minor", "minor"], texts: ["how", "to"], keys: [null, null], rows: [[0, 1]], seed: 0 };
    expect(() => layoutCaptionBlock({
      block, preset, style: ARC, words: [{}, {}], canvas: CANVAS, anchor: { xPct: 50, yPct: 50 }, direction: "ltr",
      measured: [{ advanceEm: 1.5, inkTopEm: 0.7, inkBottomEm: 0 }, { advanceEm: 1, inkTopEm: 0.7, inkBottomEm: 0 }],
    })).toThrow(/cluster/);
  });
});
