import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { ANIMATION_TYPES, TRANSITION_TYPES } from "@narriflow/validators";
import {
  LIGHT_FIELD_CONSTANTS,
  PICTURE_EFFECT_ANCHOR,
  PICTURE_EFFECT_CONSTANTS,
  evaluateCubicBezier,
  evaluatePictureEffect,
  evaluateTrack,
  ffmpegNumber,
  isFrameCoverEffect,
  lightFieldAt,
  pictureEffectDefinition,
  pictureEffectRevealAlpha,
  printLightField,
  printTrack,
  punchInTrack,
  slowPushTrack,
  type PictureEffectSample,
  type PictureEffectTrack,
  type PictureEffectTracks,
  type PictureEffectType,
} from "./picture-effects";

const ALL_TYPES: readonly PictureEffectType[] = [...TRANSITION_TYPES, ...ANIMATION_TYPES];
const hasFfmpeg = spawnSync("ffmpeg", ["-hide_banner", "-version"], { encoding: "utf8" }).status === 0;
/** Just before the cut: the outgoing side's left-hand limit. */
const BEFORE_CUT = 0.5 - 1e-9;
const SLOW_PUSH_DURATIONS = [0.1, 0.3, 1, 2, 3.1, 3.5, 5, 10];

const sample = (effect: PictureEffectType, p: number, durationSec = 0.5) => evaluatePictureEffect(effect, p, durationSec);

type Expected = Partial<Omit<PictureEffectSample, "light" | "covers">> & {
  alpha?: number;
  intensity?: number;
  tint?: readonly [number, number, number];
};

/** Checks the named fields of the sample at `p` to `digits` decimals. */
function expectSample(effect: PictureEffectType, p: number, expected: Expected, durationSec = 0.5, digits = 9): void {
  const got = sample(effect, p, durationSec);
  const { alpha, intensity, tint, outside, ...numbers } = expected;
  for (const [name, value] of Object.entries(numbers)) {
    expect([effect, p, name, got[name as keyof typeof numbers] as number]).toEqual([effect, p, name, expect.closeTo(value as number, digits)]);
  }
  if (outside) expect(got.outside).toBe(outside);
  if (alpha !== undefined) expect(got.covers[0]!.alpha).toBeCloseTo(alpha, digits);
  if (intensity !== undefined) expect(got.light!.intensity).toBeCloseTo(intensity, digits);
  if (tint) for (const [index, channel] of tint.entries()) expect(got.light!.tint[index]).toBeCloseTo(channel, digits);
}

const ease = (curve: readonly [number, number, number, number], u: number) => evaluateCubicBezier(curve, u);
const { eases } = PICTURE_EFFECT_CONSTANTS;

describe("cubic Bezier eases", () => {
  const u = Array.from({ length: 101 }, (_, index) => index / 100);

  test("agree with the three closed forms OpusClip's curves approximate (within 2e-4)", () => {
    for (const x of u) {
      expect(ease([0.333, 0, 0.667, 0], x)).toBeCloseTo(x ** 3, 3);
      expect(Math.abs(ease([0.333, 0, 0.667, 0], x) - x ** 3)).toBeLessThan(2e-4);
      expect(Math.abs(ease([0.333, 1, 0.667, 1], x) - (1 - (1 - x) ** 3))).toBeLessThan(2e-4);
      expect(Math.abs(ease([0.333, 0, 0.667, 1], x) - (3 * x ** 2 - 2 * x ** 3))).toBeLessThan(2e-4);
    }
  });

  test("are exact where the closed form is exact (control points at thirds)", () => {
    for (const x of u) {
      expect(ease([1 / 3, 0, 2 / 3, 0], x)).toBeCloseTo(x ** 3, 12);
      expect(ease([1 / 3, 1, 2 / 3, 1], x)).toBeCloseTo(1 - (1 - x) ** 3, 12);
      expect(ease([1 / 3, 0, 2 / 3, 1], x)).toBeCloseTo(3 * x ** 2 - 2 * x ** 3, 12);
      expect(ease([1 / 3, 1 / 3, 2 / 3, 2 / 3], x)).toBeCloseTo(x, 12);
    }
  });

  test("solve x(t) = u to full precision on every curve the catalog uses, flat ends included", () => {
    for (const curve of Object.values(eases)) {
      for (let i = 0; i <= 1000; i++) {
        const target = i / 1000;
        // Bisection on x(t), independent of the solver.
        const x = (t: number) => 3 * (1 - t) ** 2 * t * curve[0] + 3 * (1 - t) * t ** 2 * curve[2] + t ** 3;
        let low = 0;
        let high = 1;
        for (let step = 0; step < 80; step++) {
          const middle = (low + high) / 2;
          if (x(middle) < target) low = middle;
          else high = middle;
        }
        const t = (low + high) / 2;
        const y = 3 * (1 - t) ** 2 * t * curve[1] + 3 * (1 - t) * t ** 2 * curve[3] + t ** 3;
        expect(Math.abs(ease(curve, target) - y)).toBeLessThan(1e-9);
      }
    }
  });

  test("clamp outside 0..1", () => {
    expect(ease(eases.flashIn, -1)).toBe(0);
    expect(ease(eases.flashIn, 2)).toBe(1);
  });
});

describe("tracks", () => {
  const jump: PictureEffectTrack = [
    { at: 0, value: 0 },
    { at: 0.5, value: -1 },
    { at: 0.5, value: 1 },
    { at: 1, value: 0 },
  ];

  test("a jump reads the left-hand key before it and the right-hand key from it", () => {
    expect(evaluateTrack(jump, 0.25)).toBeCloseTo(-0.5, 12);
    expect(evaluateTrack(jump, BEFORE_CUT)).toBeCloseTo(-1, 6);
    expect(evaluateTrack(jump, 0.5)).toBe(1);
    expect(evaluateTrack(jump, 0.75)).toBeCloseTo(0.5, 12);
  });

  test("holds its first value before the first key and its last after the last", () => {
    const track: PictureEffectTrack = [
      { at: 0.2, value: 3 },
      { at: 0.6, value: 5 },
    ];
    expect(evaluateTrack(track, 0)).toBe(3);
    expect(evaluateTrack(track, 0.4)).toBeCloseTo(4, 12);
    expect(evaluateTrack(track, 1)).toBe(5);
  });

  test("hold keeps a value to the next key, a Bezier runs from this key to the next", () => {
    const track: PictureEffectTrack = [
      { at: 0, value: 2, ease: "hold" },
      { at: 0.5, value: 4, ease: [1 / 3, 0, 2 / 3, 0] },
      { at: 1, value: 6 },
    ];
    expect(evaluateTrack(track, 0.49)).toBe(2);
    expect(evaluateTrack(track, 0.5)).toBe(4);
    expect(evaluateTrack(track, 0.75)).toBeCloseTo(4 + 2 * 0.125, 12);
  });

  test("an empty track is a programming error", () => {
    expect(() => evaluateTrack([], 0.5)).toThrow();
    expect(() => printTrack([], "p")).toThrow();
  });

  test("printed numbers never use exponent notation and parenthesise negatives", () => {
    expect(ffmpegNumber(1e-7)).toBe("0.0000001");
    expect(ffmpegNumber(-0.25)).toBe("(-0.25)");
    expect(ffmpegNumber(-0)).toBe("0");
    expect(ffmpegNumber(0.1 + 0.2)).toBe("0.3");
    expect(() => ffmpegNumber(Number.NaN)).toThrow();
  });

  test("printing binds progress once, uses root() for a Bezier and no `;`, so sendcmd can carry it", () => {
    const printed = printTrack(pictureEffectDefinition("flash-black").tracks(0.5).covers[0]!.alpha, "(t-1)/0.5");
    expect(printed.startsWith("(0*st(1,(t-1)/0.5)+")).toBe(true);
    expect(printed.split("(t-1)/0.5")).toHaveLength(2);
    expect(printed).toContain("root(ld(0)*");
    expect(printed).toContain("st(2,root(");
    expect(printed).not.toContain(";");
    // A continuous linear track is a ramp sum; a constant track is a number.
    const ramp = printTrack(pictureEffectDefinition("cross-zoom").tracks(1).scaleX!, "P");
    expect(ramp).toBe("(0*st(1,P)+1+1*ld(1)+(-2)*max(0,ld(1)-0.5))");
    expect(printTrack([{ at: 0, value: 1 }, { at: 1, value: 1 }], "P")).toBe("1");
  });
});

describe("the catalog", () => {
  test("has the 11 Transitions and 8 Animations, centred, cutting at 0.5", () => {
    expect(TRANSITION_TYPES).toHaveLength(11);
    expect(ANIMATION_TYPES).toHaveLength(8);
    expect(PICTURE_EFFECT_ANCHOR).toEqual({ x: 0.5, y: 0.5 });
    expect(PICTURE_EFFECT_CONSTANTS.cutAt).toBe(0.5);
    expect(PICTURE_EFFECT_CONSTANTS.pushInRadialTaps).toBe(11);
    for (const type of TRANSITION_TYPES) expect(pictureEffectDefinition(type)).toMatchObject({ kind: "transition", cutAt: 0.5 });
    for (const type of ANIMATION_TYPES) {
      expect(pictureEffectDefinition(type).kind).toBe("animation");
      expect(pictureEffectDefinition(type).cutAt).toBeUndefined();
    }
    expect(() => pictureEffectDefinition("spin" as PictureEffectType)).toThrow("Unknown picture effect: spin");
  });

  test("only Cross fade, Fade in and Fade out are frame covers", () => {
    expect(ALL_TYPES.filter(isFrameCoverEffect).sort()).toEqual(["cross-fade", "fade-in", "fade-out"]);
  });

  test("every track is sorted by `at` within 0..1", () => {
    for (const type of ALL_TYPES) {
      for (const durationSec of [0.1, 0.5, 1, 5, 10]) {
        for (const track of tracksOf(pictureEffectDefinition(type).tracks(durationSec))) {
          track.forEach((key, index) => {
            expect(key.at).toBeGreaterThanOrEqual(index === 0 ? 0 : track[index - 1]!.at);
            expect(key.at).toBeLessThanOrEqual(1);
          });
        }
      }
    }
  });

  test("LIGHT_FIELD_CONSTANTS are OpusClip's Lighting shader values (P0)", () => {
    expect(LIGHT_FIELD_CONSTANTS).toEqual({
      areaSize: 1,
      softness: 0.05,
      // biome-ignore lint/suspicious/noApproximativeNumericConstant: the shader's literal (P0 §5), not sqrt(2).
      radii: [1.414, 1.1312, 0.8484],
      centers: [
        [0.9, 0.9],
        [0.75, 0.75],
        [0.6, 0.6],
      ],
      weights: [1.0, 0.7, 0.5],
      blendStrength: 0.7,
      addLightStrength: 0.52,
      warmOffset: [0.1, 0.05, 0],
      noiseRange: [0.3, 1.0],
    });
  });
});

describe("samples at every template key", () => {
  test("Flash black and Flash white: an above-footage cover, 0 -> 1 into the cut, 1 -> 0 after it", () => {
    for (const [effect, color] of [
      ["flash-black", "#000000"],
      ["flash-white", "#FFFFFF"],
    ] as const) {
      expect(sample(effect, 0.3).covers).toEqual([{ color, alpha: expect.any(Number), layer: "above-footage" }]);
      expectSample(effect, 0, { alpha: 0 });
      expectSample(effect, 0.25, { alpha: ease(eases.flashOut, 0.5) });
      expectSample(effect, BEFORE_CUT, { alpha: 1 }, 0.5, 6);
      expectSample(effect, 0.5, { alpha: 1 });
      expectSample(effect, 0.75, { alpha: 1 - ease(eases.flashIn, 0.5) });
      expectSample(effect, 1, { alpha: 0 });
    }
  });

  test.each([
    ["slide-left", "offsetX", -1, "blurX"],
    ["slide-right", "offsetX", 1, "blurX"],
    // OpusClip's Slide up leaves downward and Slide down upward (positive offset is down).
    ["slide-up", "offsetY", 1, "blurY"],
    ["slide-down", "offsetY", -1, "blurY"],
  ] as const)("%s: one full canvas of travel on %s, cutting on the mirrored tile", (effect, axis, toward, blur) => {
    const other = axis === "offsetX" ? "offsetY" : "offsetX";
    // Sigma / width, fitted to OpusClip's rendered Slide previews; the peaks keep the template's 110 : 190 ratio.
    const blurValues = blur === "blurX" ? [0, 0.01833, 0.072, 0.072, 0.01833, 0] : [0, 0.03143, 0.1244, 0.1244, 0.03143, 0];
    expect(0.1244 / 0.072).toBeCloseTo(190 / 110, 2);
    expect(sample(effect, 0.3).outside).toBe("mirror");
    // Outgoing: B(.333,0,.667,0) to a quarter at p = .25, then linear to a full canvas at the cut.
    expectSample(effect, 0, { [axis]: 0, [other]: 0, [blur]: 0 });
    expectSample(effect, 0.125, { [axis]: toward * 0.25 * ease(eases.slideOut, 0.5), [blur]: blurValues[1]! });
    expectSample(effect, 0.25, { [axis]: toward * 0.25, [blur]: blurValues[2]! });
    expectSample(effect, 0.375, { [axis]: toward * 0.625 });
    expectSample(effect, BEFORE_CUT, { [axis]: toward }, 0.5, 6);
    // Incoming: from the other side, linear to a quarter at p = .75, then B(.333,1,.667,1) home.
    expectSample(effect, 0.5, { [axis]: -toward, [blur]: blurValues[2]! });
    expectSample(effect, 0.625, { [axis]: -toward * 0.625 });
    expectSample(effect, 0.75, { [axis]: -toward * 0.25, [blur]: blurValues[3]! });
    expectSample(effect, 0.875, { [axis]: -toward * 0.25 * (1 - ease(eases.slideIn, 0.5)), [blur]: blurValues[4]! });
    expectSample(effect, 1, { [axis]: 0, [blur]: 0 });
    // Never the other axis's blur.
    expect(sample(effect, 0.5)[blur === "blurX" ? "blurY" : "blurX"]).toBe(0);
  });

  test("Blur: isotropic, 0 -> 40/1440 of the width at the cut -> 0, linear", () => {
    expectSample("blur", 0, { blur: 0 });
    expectSample("blur", 0.25, { blur: 20 / 1440 });
    expectSample("blur", 0.5, { blur: 40 / 1440 });
    expectSample("blur", 0.75, { blur: 20 / 1440 });
    expectSample("blur", 1, { blur: 0, blurX: 0, blurY: 0 });
    expect(40 / 1440).toBeCloseTo(0.027777777, 8);
  });

  test("Push in: 1 -> 2.0 into the cut, 0.5 -> 1 after it with a mirrored outside, radial blur peaking at 0.10", () => {
    expect(sample("push-in", 0.3).outside).toBe("mirror");
    const outgoing = [
      [0, 1, 0],
      [0.25, 1.1, 0.02],
      [0.375, 1.3, 0.04],
      [0.437, 1.6, 0.06],
    ] as const;
    for (const [p, scale, radial] of outgoing) expectSample("push-in", p, { scaleX: scale, scaleY: scale, radial });
    expectSample("push-in", BEFORE_CUT, { scaleX: 2, scaleY: 2, radial: 0.1 }, 0.5, 6);
    const incoming = [
      [0.5, 0.5, 0.1],
      [0.563, 0.7, 0.06],
      [0.625, 0.8, 0.04],
      [0.75, 0.9, 0.02],
      [1, 1, 0],
    ] as const;
    for (const [p, scale, radial] of incoming) expectSample("push-in", p, { scaleX: scale, scaleY: scale, radial });
    // Between keys it is linear: incoming q = .375 is halfway from 0.8 to 0.9.
    expectSample("push-in", 0.6875, { scaleX: 0.85, radial: 0.03 });
  });

  test("Stretch: blur before a 3.8 x 0.86 scale with a black outside, easing in and out of the cut", () => {
    expect(sample("stretch", 0.3).outside).toBe("black");
    expectSample("stretch", 0, { scaleX: 1, scaleY: 1, preBlurX: 0 });
    const e = ease(eases.stretchOut, 0.5);
    expectSample("stretch", 0.25, { scaleX: 1 + 2.8 * e, scaleY: 1 - 0.14 * e, preBlurX: 0.075 * e });
    expectSample("stretch", BEFORE_CUT, { scaleX: 3.8, scaleY: 0.86, preBlurX: 0.075 }, 0.5, 6);
    expectSample("stretch", 0.5, { scaleX: 3.8, scaleY: 0.86, preBlurX: 0.075 });
    const f = 1 - ease(eases.stretchIn, 0.5);
    expectSample("stretch", 0.75, { scaleX: 1 + 2.8 * f, scaleY: 1 - 0.14 * f, preBlurX: 0.075 * f });
    expectSample("stretch", 1, { scaleX: 1, scaleY: 1, preBlurX: 0 });
  });

  test("Wink: Gaussian control 1 -> 45 -> 1 and reveal 1 -> 0.535 -> 1 on B(.42,0,1,1) / B(0,0,.58,1)", () => {
    expectSample("wink", 0, { blur: 1 / 1440, reveal: 1 });
    expectSample("wink", 0.25, { blur: (1 + 44 * ease(eases.winkOut, 0.5)) / 1440, reveal: 1 - 0.465 * ease(eases.winkOut, 0.5) });
    expectSample("wink", 0.5, { blur: 45 / 1440, reveal: 0.535 });
    expectSample("wink", 0.75, { blur: (45 - 44 * ease(eases.winkIn, 0.5)) / 1440, reveal: 0.535 + 0.465 * ease(eases.winkIn, 0.5) });
    expectSample("wink", 1, { blur: 1 / 1440, reveal: 1 });
  });

  test("Wink's masks: fully open at reveal 1, a 13.4% slit (1.4% fully visible) at the cut", () => {
    for (let v = 0; v <= 1; v += 0.01) expect(pictureEffectRevealAlpha(1, v)).toBe(1);
    const rows = 100_000;
    let visible = 0;
    let full = 0;
    for (let row = 0; row < rows; row++) {
      const alpha = pictureEffectRevealAlpha(0.535, (row + 0.5) / rows);
      if (alpha > 0) visible++;
      if (alpha >= 1) full++;
    }
    expect(visible / rows).toBeCloseTo(0.1342, 3);
    expect(full / rows).toBeCloseTo(0.0142, 3);
    // Symmetric about the middle.
    expect(pictureEffectRevealAlpha(0.6, 0.47)).toBeCloseTo(pictureEffectRevealAlpha(0.6, 0.53), 12);
  });

  test("Light: OpusClip's intensity keys and a warm-to-pale tint around the cut", () => {
    const warm = [1, 0.6, 0.12] as const;
    const pale = [1, 0.9, 0.8] as const;
    const between = (share: number) => warm.map((channel, index) => channel + (pale[index]! - channel) * share) as unknown as [number, number, number];
    const outgoing = [0, 0.0375, 0.09, 0.225, 0.4875];
    for (const [index, intensity] of outgoing.entries()) expectSample("light", index * 0.1, { intensity });
    expectSample("light", BEFORE_CUT, { intensity: 0.75 }, 0.5, 6);
    expectSample("light", 0.5, { intensity: 0.75, tint: pale });
    expectSample("light", 0.59, { intensity: 0.435 });
    expectSample("light", 0.85, { intensity: 0.345 });
    expectSample("light", 1, { intensity: 0, tint: warm });
    expectSample("light", 0, { tint: warm });
    expectSample("light", 0.3, { tint: warm });
    expectSample("light", 0.4, { tint: between(0.5) });
    expectSample("light", 0.575, { tint: between(0.5) });
    expectSample("light", 0.65, { tint: warm });
    expect(sample("light", 0.5).covers).toEqual([]);
  });

  test("Cross fade: a black frame-top cover, B(.333,0,.667,1) down to full black at the middle and back", () => {
    expect(sample("cross-fade", 0.3, 1).covers[0]).toMatchObject({ color: "#000000", layer: "frame-top" });
    expectSample("cross-fade", 0, { alpha: 0 }, 1);
    expectSample("cross-fade", 0.25, { alpha: ease(eases.standard, 0.5) }, 1);
    expectSample("cross-fade", 0.5, { alpha: 1 }, 1);
    expectSample("cross-fade", 0.75, { alpha: 1 - ease(eases.standard, 0.5) }, 1);
    expectSample("cross-fade", 1, { alpha: 0 }, 1);
  });

  test("Fade in and Fade out: a black frame-top cover on B(.333,0,.667,1)", () => {
    for (const p of [0, 0.2, 0.5, 0.8, 1]) {
      expectSample("fade-in", p, { alpha: 1 - ease(eases.standard, p) }, 1);
      expectSample("fade-out", p, { alpha: ease(eases.standard, p) }, 1);
    }
  });

  test("Zoom in, Zoom out and Cross zoom: linear 1 -> 1.5, 1.5 -> 1, 1 -> 1.5 -> 1, no blur", () => {
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      expectSample("zoom-in", p, { scaleX: 1 + 0.5 * p, scaleY: 1 + 0.5 * p, blur: 0 }, 1);
      expectSample("zoom-out", p, { scaleX: 1.5 - 0.5 * p, scaleY: 1.5 - 0.5 * p }, 1);
      expectSample("cross-zoom", p, { scaleX: 1 + 0.5 * (1 - Math.abs(2 * p - 1)), blur: 0, blurX: 0, blurY: 0 }, 1);
    }
  });
});

describe("Punch in and Slow push key generators", () => {
  /** Keys as (ms, scale). */
  const msKeys = (track: PictureEffectTrack, durationSec: number) =>
    track.map((key) => [Math.round(key.at * durationSec * 1000 * 1e6) / 1e6, key.value]);

  test.each([
    [0.1, [[0, 1], [100, 1.13]]],
    [0.3, [[0, 1], [200, 1.13], [300, 1.13]]],
    [1, [[0, 1], [200, 1.13], [600, 1.13], [1000, 1]]],
    [2, [[0, 1], [200, 1.13], [1600, 1.13], [2000, 1]]],
    [3.1, [[0, 1], [200, 1.13], [2700, 1.13], [3100, 1]]],
    [3.5, [[0, 1], [200, 1.13], [3100, 1.13], [3500, 1]]],
    [5, [[0, 1], [200, 1.13], [4600, 1.13], [5000, 1]]],
    [10, [[0, 1], [200, 1.13], [9600, 1.13], [10000, 1]]],
  ])("Punch in at %s s: a 200 ms rise to 1.13, a hold, and a tail of up to 400 ms when at least 150 ms fit", (durationSec, keys) => {
    expect(msKeys(punchInTrack(durationSec), durationSec)).toEqual(keys);
  });

  test("Punch in's tail: 150 ms fits, 149 ms does not", () => {
    expect(msKeys(punchInTrack(0.35), 0.35)).toEqual([[0, 1], [200, 1.13], [350, 1]]);
    expect(msKeys(punchInTrack(0.349), 0.349)).toEqual([[0, 1], [200, 1.13], [349, 1.13]]);
  });

  // P0 executed OpusClip's shipped generator for 1, 2, 3.1, 3.5, 5 and 10 s (`p0-spike-report.md` §5).
  test.each([
    [0.1, [[0, 1], [100, 1.006]]],
    [0.3, [[0, 1], [300, 1.018]]],
    [1, [[0, 1], [1000, 1.06]]],
    [2, [[0, 1], [2000, 1.12]]],
    [3.1, [[0, 1], [3000, 1.18], [3100, 1.1807]]],
    [3.5, [[0, 1], [3000, 1.18], [3150, 1.054], [3500, 1]]],
    [3.77, [[0, 1], [3000, 1.18], [3020, 1.1802], [3245, 1.054], [3770, 1]]],
    [5, [[0, 1], [3000, 1.18], [4250, 1.1894], [4475, 1.0568], [5000, 1]]],
    [10, [[0, 1], [3000, 1.18], [9250, 1.22], [9475, 1.066], [10000, 1]]],
  ])("Slow push at %s s matches OpusClip's keys", (durationSec, keys) => {
    expect(msKeys(slowPushTrack(durationSec), durationSec)).toEqual(keys);
  });

  test("both interpolate linearly and are what the catalog uses", () => {
    expectSample("slow-push", 0.5, { scaleX: 1.09 }, 3);
    expectSample("punch-in", 0.05, { scaleX: 1.065 }, 2);
    for (const durationSec of SLOW_PUSH_DURATIONS) {
      expect(pictureEffectDefinition("slow-push").tracks(durationSec).scaleX).toEqual(slowPushTrack(durationSec));
      expect(pictureEffectDefinition("punch-in").tracks(durationSec).scaleY).toEqual(punchInTrack(durationSec));
    }
  });
});

describe("invariants", () => {
  const atRest = (s: PictureEffectSample, blurAllowance = 0) =>
    s.scaleX === 1 &&
    s.scaleY === 1 &&
    s.offsetX === 0 &&
    s.offsetY === 0 &&
    s.preBlurX === 0 &&
    s.radial === 0 &&
    s.blur <= blurAllowance &&
    s.blurX === 0 &&
    s.blurY === 0 &&
    s.reveal === 1 &&
    (s.light === null || s.light.intensity === 0) &&
    s.covers.every((cover) => cover.alpha === 0);
  const ENDS_AWAY_FROM_REST: Record<string, readonly number[]> = {
    "zoom-in": [1],
    "zoom-out": [0],
    "fade-in": [0],
    "fade-out": [1],
  };

  test("every effect is at rest at p = 0 and p = 1, except Zoom in/out, the fades and an untailed Punch in or Slow push", () => {
    for (const type of ALL_TYPES) {
      for (const p of [0, 1]) {
        // Wink's Gaussian control rests at 1, not 0: 1/1440 of the width (0.75 px at 1080).
        const rest = atRest(sample(type, p, 5), type === "wink" ? 1 / 1440 : 0);
        expect([type, p, rest]).toEqual([type, p, !(ENDS_AWAY_FROM_REST[type] ?? []).includes(p)]);
      }
    }
    expect(atRest(sample("punch-in", 1, 0.3))).toBe(false);
    expect(atRest(sample("slow-push", 1, 2))).toBe(false);
    expect(atRest(sample("slow-push", 1, 3.5))).toBe(true);
  });

  test("a Transition changes side exactly at cutAt: Slide's offset flips sign at full travel, Push in goes 2.0 -> 0.5", () => {
    for (const type of ["slide-left", "slide-right", "slide-up", "slide-down"] as const) {
      const before = sample(type, BEFORE_CUT);
      const after = sample(type, 0.5);
      const axis = type.endsWith("left") || type.endsWith("right") ? "offsetX" : "offsetY";
      expect(Math.abs(before[axis])).toBeCloseTo(1, 6);
      expect(after[axis]).toBe(-Math.sign(before[axis]));
    }
    expect(sample("push-in", BEFORE_CUT).scaleX).toBeCloseTo(2, 6);
    expect(sample("push-in", 0.5).scaleX).toBe(0.5);
  });

  test("an Animation's scale never drops below 1; only Push in's incoming side and Stretch's height do among Transitions", () => {
    for (const type of ALL_TYPES) {
      for (let i = 0; i <= 200; i++) {
        const s = sample(type, i / 200, 2);
        if (type !== "push-in") expect(s.scaleX).toBeGreaterThanOrEqual(1);
        if (type !== "push-in" && type !== "stretch") expect(s.scaleY).toBeGreaterThanOrEqual(1);
        if (s.scaleX < 1 || s.scaleY < 1) expect(type === "push-in" ? s.outside : "black").toBe(type === "push-in" ? "mirror" : s.outside);
      }
    }
  });

  test("progress is clamped to 0..1", () => {
    expect(sample("zoom-in", -1, 1)).toEqual(sample("zoom-in", 0, 1));
    expect(sample("zoom-in", 2, 1)).toEqual(sample("zoom-in", 1, 1));
  });
});

describe("Light's spatial field", () => {
  test("is brightest toward the top-right (GL UV, y up) and falls off toward the bottom-left", () => {
    expect(lightFieldAt(0.9, 0.9)).toBe(1);
    expect(lightFieldAt(0.5, 0.5)).toBe(1);
    expect(lightFieldAt(0.02, 0.02)).toBeLessThan(0.4);
    let low = 0;
    let lowCorner = 0;
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 40; j++) {
        const value = lightFieldAt((i + 0.5) / 40, (j + 0.5) / 40);
        if (value < 0.99) {
          low++;
          if (i + j < 40) lowCorner++;
        }
      }
    }
    // Only the bottom-left half (below the anti-diagonal) falls short of full strength.
    expect(low).toBeGreaterThan(0);
    expect(lowCorner).toBe(low);
  });

  test("is deterministic in 0..1", () => {
    for (let i = 0; i < 500; i++) {
      const u = (i * 0.618) % 1;
      const v = (i * 0.414) % 1;
      const value = lightFieldAt(u, v);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
      expect(lightFieldAt(u, v)).toBe(value);
    }
  });

  test("prints without `;`", () => {
    expect(printLightField("U", "V")).not.toContain(";");
  });
});

/** Every track of an effect's definition. */
function tracksOf(tracks: PictureEffectTracks): PictureEffectTrack[] {
  const result: PictureEffectTrack[] = [];
  for (const name of ["preBlurX", "scaleX", "scaleY", "offsetX", "offsetY", "radial", "blur", "blurX", "blurY", "reveal"] as const) {
    const track = tracks[name];
    if (track) result.push(track);
  }
  if (tracks.light) result.push(tracks.light.intensity, ...tracks.light.tint);
  for (const cover of tracks.covers) result.push(cover.alpha);
  return result;
}

/** FFmpeg's value of `expression` at n = 0..count-1 (aevalsrc computes in doubles). */
function ffmpegValues(expressions: readonly string[], count: number): number[][] {
  const run = spawnSync(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", `aevalsrc=exprs='${expressions.join("|")}':s=8000:n=${count}`,
      "-frames:a", "1", "-c:a", "pcm_f64le", "-f", "f64le", "-",
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.status !== 0) throw new Error(`ffmpeg failed: ${String(run.stderr)}`);
  const buffer = run.stdout as Buffer;
  const values = new Float64Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 8);
  return expressions.map((_, channel) => Array.from({ length: count }, (__, index) => values[index * expressions.length + channel]!));
}

describe.skipIf(!hasFfmpeg)("real FFmpeg: printTrack agrees with evaluateTrack", () => {
  const POINTS = 41;
  const progressAt = (index: number) => index / (POINTS - 1);

  test.each(ALL_TYPES.map((type) => [type] as const))("%s: every track at 41 points, to 1e-9", (type) => {
    const durations = type === "punch-in" || type === "slow-push" ? SLOW_PUSH_DURATIONS : [0.5];
    for (const durationSec of durations) {
      const tracks = tracksOf(pictureEffectDefinition(type).tracks(durationSec));
      expect(tracks.length).toBeGreaterThan(0);
      const printed = tracks.map((track) => printTrack(track, `n/${POINTS - 1}`));
      for (const expression of printed) expect(expression).not.toContain(";");
      const values = ffmpegValues(printed, POINTS);
      tracks.forEach((track, channel) => {
        for (let index = 0; index < POINTS; index++) {
          const want = evaluateTrack(track, progressAt(index));
          expect([type, durationSec, channel, index, Math.abs(values[channel]![index]! - want) < 1e-9]).toEqual([type, durationSec, channel, index, true]);
        }
      });
    }
  });

  test("a track a hair either side of a jump reads the same side in FFmpeg", () => {
    const track = pictureEffectDefinition("slide-left").tracks(0.5).offsetX!;
    const [values] = ffmpegValues([printTrack(track, "0.5-0.000001+n*0.000001")], 3);
    expect(values![0]).toBeCloseTo(evaluateTrack(track, 0.499999), 9);
    expect(values![1]).toBe(1);
    expect(values![2]).toBeCloseTo(evaluateTrack(track, 0.500001), 9);
  });

  test("printLightField agrees with lightFieldAt, noise included, to 1e-9", () => {
    const COUNT = 400;
    const u = (index: number) => ((index * 37) % 400) / 400 + 0.0011;
    const v = (index: number) => ((index * 91) % 400) / 400 + 0.0007;
    const [values] = ffmpegValues([printLightField("mod(n*37,400)/400+0.0011", "mod(n*91,400)/400+0.0007")], COUNT);
    for (let index = 0; index < COUNT; index++) {
      expect(Math.abs(values![index]! - lightFieldAt(u(index), v(index)))).toBeLessThan(1e-9);
    }
  });
});
