import { describe, expect, test } from "bun:test";
import { type CaptionSceneName, getCaptionPresetById } from "@narriflow/validators";
import { type SceneLayerLike, sceneCuesFromLayers } from "./cues";
import { pieceCueNumber } from "./handoff";
import { cueLookOf, lookCountsBefore, looksBefore, type SceneCue } from "./input";
import { buildCaptionScene, CAPTION_SCENE_PROGRAMS, sceneBuildKey, sceneInputFromPreset } from "./registry";
import type { Piece } from "./scene";
import { fakeMeasure } from "./test-support";

/**
 * A plan cue cut into drawn pieces (a layout change or an inserted Scene Block) keeps one look: every piece carries the
 * cue's `lookIndex`, and a Scene Style picks its seeds, tilts and palettes by it, never by the piece's own number. So the
 * pieces of one sentence look alike, and a cut early in a clip leaves every later caption looking as it did.
 */

const CANVAS = { width: 1080, height: 1920 };

/** Four cues of three words, a cue every 1.2 s; with `cut`, the second is two pieces (its first two words, then its last). */
function layers(cut: boolean): SceneLayerLike[] {
  const out: SceneLayerLike[] = [];
  for (let cue = 0; cue < 4; cue++) {
    const words = [0, 1, 2].map((at) => ({ text: `w${cue}${at}`, startSec: cue * 1.2 + at * 0.35, endSec: cue * 1.2 + at * 0.35 + 0.3 }));
    const parts = cut && cue === 1 ? [words.slice(0, 2), words.slice(2)] : [words];
    for (const part of parts) {
      out.push({
        activeRange: { startSec: part[0]!.startSec, endSec: part.at(-1)!.endSec },
        cueIndex: out.length,
        lookIndex: cue,
        language: "en",
        words: part,
        scene: { roles: part.map(() => "body"), keys: part.map((word) => String(Math.round(word.startSec * 1000))), speaker: 0 },
      });
    }
  }
  return out;
}

function scene(name: CaptionSceneName, cut: boolean) {
  const input = sceneInputFromPreset(getCaptionPresetById(name)!.preset, { cues: sceneCuesFromLayers(layers(cut)), canvas: CANVAS, measure: fakeMeasure });
  return buildCaptionScene(name, input).pieces;
}

/** The pieces of the cue numbered `cue` in the scene, without that number in their ids. */
const piecesOf = (pieces: readonly Piece[], name: string, cue: number) =>
  pieces.filter((piece) => piece.id.startsWith(`${name}:${cue}:`)).map((piece) => ({ ...piece, id: piece.id.slice(`${name}:${cue}:`.length) }));

describe("the pieces of one cue share its look", () => {
  test("Barrel turns both pieces of a cut cue the same way", () => {
    const pieces = scene("barrel", true);
    const turn = (cue: number) => piecesOf(pieces, "barrel", cue).find((piece) => piece.id === "drum")!.track.rz![0]![1];
    expect(turn(1)).toBe(turn(2));
    expect(turn(1)).not.toBe(turn(0));
  });

  test("a cut early in the clip leaves a later cue's Sketch drawing as it was", () => {
    const plain = scene("sketch", false);
    const cut = scene("sketch", true);
    // The last cue is the fourth cue without the cut and the fifth with it.
    expect(piecesOf(plain, "sketch", 3).length).toBeGreaterThan(0);
    expect(piecesOf(cut, "sketch", 4)).toEqual(piecesOf(plain, "sketch", 3));
  });
});

describe("looks of a cue list", () => {
  /** One-word cues with the given look numbers; cue `i` has a key word when `heroes` includes it. */
  const cuesOf = (looks: readonly number[], heroes: readonly number[] = []): SceneCue[] =>
    sceneCuesFromLayers(
      looks.map((lookIndex, i) => ({
        activeRange: { startSec: i * 1.2, endSec: i * 1.2 + 1 },
        cueIndex: i,
        lookIndex,
        language: "en",
        words: [{ text: `word${i}`, startSec: i * 1.2, endSec: i * 1.2 + 1 }],
        scene: { roles: [heroes.includes(i) ? "hero" : "body"], keys: [String(i)], speaker: 0 },
      })),
    );

  test("the build key tells apart cues that regroup into other looks", () => {
    const preset = getCaptionPresetById("barrel")!.preset;
    const key = (looks: number[]) => sceneBuildKey("barrel", sceneInputFromPreset(preset, { cues: cuesOf(looks), canvas: CANVAS, measure: fakeMeasure }), "en");
    expect(key([0, 0, 1, 2])).not.toBe(key([0, 1, 1, 2]));
  });

  test("an index that is not a cue's throws", () => {
    const cues = cuesOf([0, 0, 1]);
    for (const index of [-1, 3]) {
      expect(() => looksBefore(cues, index)).toThrow(RangeError);
      expect(() => lookCountsBefore(cues, index)).toThrow(RangeError);
      expect(() => cueLookOf(cues, index)).toThrow(RangeError);
    }
  });

  test("the key-word and plain counts are the earlier looks counted", () => {
    const cues = cuesOf([0, 0, 1, 2, 2, 2, 3, 4], [1, 3, 6]);
    cues.forEach((_, index) => {
      const before = looksBefore(cues, index);
      const hero = before.filter((look) => look.words.some((word) => word.role === "hero")).length;
      expect(lookCountsBefore(cues, index)).toEqual({ hero, plain: before.length - hero });
    });
    expect(cues.map((_, index) => lookCountsBefore(cues, index).hero)).toEqual([0, 0, 1, 1, 1, 1, 2, 3]);
  });
});

/**
 * Every Scene Style, one property: cut a cue into pieces that share its look, and every later cue draws as it did uncut. Cut
 * into two even halves, the two pieces (the same words at the same pace, a cue's spacing apart) also draw alike. A cue at
 * `k * STEP` ms; the cut cue is two runs of the same three words, STEP apart, so the uncut cue takes two slots.
 */
const STEP = 1200;
const PHRASE = ["never", "give", "up"];

/** Where the cut cue's six words are split into pieces: even halves, a one-word piece, and three pieces. */
const CUTS: readonly { readonly name: string; readonly at: readonly number[] }[] = [
  { name: "3 + 3", at: [3] },
  { name: "1 + 5", at: [1] },
  { name: "5 + 1", at: [5] },
  { name: "2 + 2 + 2", at: [2, 4] },
];

/** The cut cue's key words: none, the middle word of each run (one in each piece of 3 + 3), or only the first run's. */
type Keyed = "none" | "each" | "first";

/** The cues of the property: `[startSlot, texts, hero word or -1]`; the second entry is the cut cue (two slots). */
function propertyLayers(cut: readonly number[] | null, keyed: Keyed): SceneLayerLike[] {
  const plan: [number, readonly string[], number][] = [
    [0, ["alpha", "beta", "gamma"], 1],
    [1, [...PHRASE, ...PHRASE], -1],
    [3, ["delta", "echo", "foxtrot"], -1],
    [4, ["golf", "hotel", "india"], 0],
    [5, ["juliet", "kilo", "lima"], -1],
    [6, ["mike", "november", "oscar"], 2],
  ];
  const keyOf = (look: number, at: number, hero: number) => (look !== 1 ? at === hero : keyed === "each" ? at % 3 === 1 : keyed === "first" && at === 1);
  const out: SceneLayerLike[] = [];
  plan.forEach(([slot, texts, hero], look) => {
    const words = texts.map((text, at) => {
      const startSec = (slot * STEP + Math.floor(at / 3) * STEP + (at % 3) * 350) / 1000;
      return { text, startSec, endSec: startSec + 0.3, role: keyOf(look, at, hero) ? ("hero" as const) : ("body" as const) };
    });
    const bounds = cut && look === 1 ? [0, ...cut, words.length] : [0, words.length];
    for (let piece = 0; piece + 1 < bounds.length; piece++) {
      const part = words.slice(bounds[piece], bounds[piece + 1]);
      out.push({
        activeRange: { startSec: part[0]!.startSec, endSec: part.at(-1)!.endSec },
        cueIndex: out.length,
        lookIndex: look,
        language: "en",
        words: part.map(({ role: _role, ...word }) => word),
        scene: { roles: part.map((word) => word.role), keys: part.map((word) => String(Math.round(word.startSec * 1000))), speaker: 0 },
      });
    }
  });
  return out;
}

function propertyScene(name: CaptionSceneName, cut: readonly number[] | null, keyed: Keyed) {
  const input = sceneInputFromPreset(getCaptionPresetById(name)!.preset, { cues: sceneCuesFromLayers(propertyLayers(cut, keyed)), canvas: CANVAS, measure: fakeMeasure });
  return buildCaptionScene(name, input).pieces;
}

/** A cue's pieces without the cue number in their ids or paint order, every time moved back by `shiftMs`. */
function cuePieces(pieces: readonly Piece[], cue: number, shiftMs = 0): unknown[] {
  // A keyframe at or before the clip's start holds a value from the start (a clip box's open edge), so it stays where it is.
  const shift = (value: unknown): unknown => {
    if (Array.isArray(value)) return typeof value[0] === "number" && value.length >= 2 && value.length <= 3 && typeof value[1] !== "object" ? [value[0] <= 0 ? value[0] : value[0] - shiftMs, ...value.slice(1).map(shift)] : value.map(shift);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, key === "fromMs" || key === "toMs" ? (inner as number) - shiftMs : shift(inner)]));
    return value;
  };
  const own = pieces.filter((piece) => pieceCueNumber(piece) === cue);
  // Paint order steps with the cue number; only the order within the cue is its look.
  const z = Math.min(...own.map((piece) => piece.z));
  return own.map((piece) => shift({ ...piece, id: piece.id.replace(/^([^:]*):\d+/, "$1"), z: piece.z - z }));
}

/** Where `a` and `b` first differ, as a path and both values; "" when they match (numbers within 0.01: a moved time keeps its floating-point noise). */
function difference(a: unknown, b: unknown, path = ""): string {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 0.01 ? "" : `${path}: ${a} != ${b}`;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = difference((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`);
      if (found) return found;
    }
    return "";
  }
  return a === b ? "" : `${path}: ${JSON.stringify(a)?.slice(0, 120)} != ${JSON.stringify(b)?.slice(0, 120)}`;
}

const SCENE_NAMES = Object.keys(CAPTION_SCENE_PROGRAMS) as CaptionSceneName[];

/**
 * Styles whose later cues may change with a cut, for a reason other than a look picked by position; `+key` only with a key word
 * in the cut cue, `@shape` only for that cut. A cut is made at a layout change or an inserted Scene Block, where a run of cues ends anyway.
 */
const LATER_EXEMPT: Readonly<Record<string, string>> = {
  lyrics: "a lyric sheet: a line shows as the next line while the one before it is sung, so the line after a cut cue shows later",
  receipt: "one strip holds a run of cues by their printed height, with a rule between cues, so the cut cue's pieces regroup the strips",
  "handheld+key": "one screen holds a run of cues by their rows, and the pieces' rows regroup the later screens",
  "slice+key": "the next cue's entrance waits out the ink of the cue before, which is the last piece, not the whole cue",
  // A last piece shorter than the cue's last run of three words (2 + 2 + 2, 5 + 1) clears its ink before the whole cue would, so
  // the next cue enters at its own lead (3550 ms) instead of waiting out the whole cue (3600 ms). A timing hand-off, not a look.
  ...Object.fromEntries(
    ["slice", "stretch"].flatMap((name) => ["2 + 2 + 2", "5 + 1"].map((shape) => [`${name}@${shape}`, "the next cue's entrance waits out the ink of the cue before, which is the last piece, not the whole cue"])),
  ),
};

/** Styles whose two pieces may differ for a reason other than their look: the clock, word times, neighbours or a run. */
const PIECES_EXEMPT: Readonly<Record<string, string>> = {
  lyrics: "a lyric sheet: the first piece shows as the next line under the cue before, the second under the first",
  receipt: "the first piece starts a strip and the second prints under it, after a rule",
  ransom: "a cut cue's rows number on across its pieces as a whole cue's would, so the second piece's row tilt, strip colour and tape go on from the first's",
  track: "each word is stamped with its clip time",
  hype: "the words rock on the clip's clock",
  googly: "the words boil in steps on the clip's clock",
  snipsnap: "the doodles bob on the clip's clock",
  horizon: "the equaliser bars pulse on the clip's clock",
  popup: "a word's tilt is seeded by its start time",
  rainbow: "the accents' turn is seeded by the key word's start time",
  slice: "the entrance waits out the ink of the cue before, which differs for the two pieces",
  broadway: "the sign's exit follows the next cue, which differs for the two pieces",
  "trail+key": "a cue that would meet the next one moves, and the next differs for the two pieces",
  "squash+key": "the key word's squash is timed against the next cue, which differs for the two pieces",
  "momentum+key": "the hand-off to the next cue follows its words, which differ for the two pieces",
  "tape+key": "label and tick alternate per key word across the clip, so the second piece's key word goes on from the first's",
  "labels+key": "the key-word tilt alternates per key word across the clip, so the second piece's goes on from the first's",
  "primer+key": "the key-word variant steps per key word across the clip, so the second piece's goes on from the first's",
  "sticky+key": "the key-word fill steps per key word across the clip, so the second piece's goes on from the first's",
  "brute+key": "the key-word colour steps per key word across the clip, so the second piece's goes on from the first's",
  "clutch+key": "the key-word tilt and mark step per key word across the clip, so the second piece's go on from the first's",
  "keycap+key": "the click mark steps per key word across the clip, so the second piece's goes on from the first's",
};

describe("a cut cue in every Scene Style", () => {
  const variants: Record<Keyed, string> = { none: "", each: " (key word in each piece)", first: " (key word in the first run only)" };
  for (const keyed of ["none", "each", "first"] as const) {
    const exempt = (list: Readonly<Record<string, string>>, name: string, shape?: string) =>
      list[name] ?? (keyed === "none" ? undefined : list[`${name}+key`]) ?? (shape ? list[`${name}@${shape}`] : undefined);
    for (const name of SCENE_NAMES) {
      for (const shape of CUTS) {
        test.skipIf(exempt(LATER_EXEMPT, name, shape.name) !== undefined)(`${name}${variants[keyed]}, cut ${shape.name}: a cut leaves every later cue as it was`, () => {
          const plain = propertyScene(name, null, keyed);
          const cut = propertyScene(name, shape.at, keyed);
          for (const later of [2, 3, 4, 5]) {
            expect(cuePieces(plain, later).length).toBeGreaterThan(0);
            expect(difference(cuePieces(cut, later + shape.at.length), cuePieces(plain, later)), `cue ${later}`).toBe("");
          }
        });
      }
      // Only the even halves carry the same words at the same pace; the key word in one run only makes them differ on purpose.
      if (keyed === "first") continue;
      test.skipIf(exempt(PIECES_EXEMPT, name) !== undefined)(`${name}${variants[keyed]}: the two pieces of the cut cue draw alike`, () => {
        const cut = propertyScene(name, [3], keyed);
        expect(cuePieces(cut, 1).length).toBeGreaterThan(0);
        expect(difference(cuePieces(cut, 2, STEP), cuePieces(cut, 1))).toBe("");
      });
    }
  }
});
