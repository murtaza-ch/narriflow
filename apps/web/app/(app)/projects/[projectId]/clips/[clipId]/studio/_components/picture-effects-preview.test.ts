import { describe, expect, test } from "bun:test";
import {
  type CompositionSeam,
  evaluatePictureEffect,
  type PictureEffectLayers,
  type PictureEffectSample,
  planPictureEffectLayers,
} from "@narriflow/composition-plan";
import { ANIMATION_TYPES, type AnimationType, type StudioAnimations, TRANSITION_TYPES, type TransitionType } from "@narriflow/validators";
import { effectPassSteps } from "./footage-effect-pass";
import { footageEffectsOf } from "./picture-effect-painter";
import {
  type CompiledPictureEffects,
  compilePictureEffects,
  pictureAtRest,
  pictureEffectFrameAt,
  pictureEffectsStateAt,
  sampleAtRest,
} from "./picture-effects-preview";

/** 8 fps puts 0.25 s, 0.5 s and 0.75 s of a 1 s window exactly on frames. */
const FPS = { numerator: 8, denominator: 1 };
const CANVAS = { width: 1080, height: 1920 };

const seamAt = (compositionSec: number, type: TransitionType, durationSec = 1): CompositionSeam =>
  ({ compositionSec, transition: { type, durationSec, source: "manual" } }) as unknown as CompositionSeam;

const block = (type: AnimationType, startSec: number, endSec: number): StudioAnimations["blocks"][number] =>
  ({ id: `${type}-${startSec}`, type, startSec, endSec, auto: false }) as StudioAnimations["blocks"][number];

function layers(input: {
  seams?: CompositionSeam[];
  blocks?: StudioAnimations["blocks"];
  editedDurationSec?: number;
  slice?: (range: { startSec: number; endSec: number }) => { startSec: number; endSec: number; outputRange: { startSec: number; endSec: number } }[];
}): PictureEffectLayers {
  return planPictureEffectLayers({
    targetId: "vertical",
    canvas: CANVAS,
    seams: input.seams ?? [],
    animations: { blocks: input.blocks ?? [] } as StudioAnimations,
    editedDurationSec: input.editedDurationSec ?? 30,
    sliceForInsertions: input.slice ?? ((range) => [{ ...range, outputRange: range }]),
  });
}

function compile(planned: PictureEffectLayers, clipEndSec = 30): CompiledPictureEffects {
  const compiled = compilePictureEffects(planned, FPS, clipEndSec);
  if (!compiled) throw new Error("no windows");
  return compiled;
}

/** A transition window is 10 s to 11 s, centred on a seam at 10.5 s. */
const TRANSITION_AT = (type: TransitionType, clipEndSec = 30) => compile(layers({ seams: [seamAt(10.5, type)] }), clipEndSec);
/** An animation block is 10 s to 11 s. */
const ANIMATION_AT = (type: AnimationType, clipEndSec = 30) => compile(layers({ blocks: [block(type, 10, 11)] }), clipEndSec);

const COVER_ANIMATIONS: AnimationType[] = ["cross-fade", "fade-in", "fade-out"];
const NUMERIC = ["preBlurX", "scaleX", "scaleY", "offsetX", "offsetY", "radial", "blur", "blurX", "blurY", "reveal"] as const;

/** A sample the preview returned matches the shared evaluator; null stands for a sample at rest. */
function expectSample(got: PictureEffectSample | null, expected: PictureEffectSample) {
  if (!got) {
    expect(sampleAtRest(expected)).toBe(true);
    return;
  }
  for (const name of NUMERIC) expect(got[name]).toBeCloseTo(expected[name], 9);
  expect(got.outside).toBe(expected.outside);
  expect(got.light?.intensity ?? 0).toBeCloseTo(expected.light?.intensity ?? 0, 9);
  expect(got.covers).toHaveLength(expected.covers.length);
  got.covers.forEach((cover, index) => {
    expect(cover.color).toBe(expected.covers[index]!.color);
    expect(cover.alpha).toBeCloseTo(expected.covers[index]!.alpha, 9);
  });
}

describe("no effects", () => {
  test("a plan without windows has nothing to paint", () => {
    expect(compilePictureEffects(layers({}), FPS, 30)).toBeNull();
    expect(pictureEffectsStateAt(null, 5)).toEqual({ animationSample: null, transitionSample: null, topCovers: [] });
  });

  test("outside every window the state is at rest", () => {
    const compiled = TRANSITION_AT("slide-left");
    expect(pictureEffectsStateAt(compiled, 5)).toEqual({ animationSample: null, transitionSample: null, topCovers: [] });
    expect(pictureAtRest(pictureEffectsStateAt(compiled, 20))).toBe(true);
  });
});

describe("every effect matches the shared evaluator at p = 0, 0.25, 0.5, 0.75 and 1", () => {
  // Frame k is on screen at k / 8; the window is frames 80..87, so p = (t - 10) on those frames. p = 1 is the last
  // frame of a window that runs to the clip end (D13), tested with a clip that ends at 11 s.
  const probes: [number, number, number][] = [
    [0, 10, 30],
    [0.25, 10.25, 30],
    [0.5, 10.5, 30],
    [0.75, 10.75, 30],
    [1, 10.875, 11],
  ];

  for (const type of TRANSITION_TYPES) {
    test(`transition ${type}`, () => {
      for (const [p, t, clipEnd] of probes) {
        const state = pictureEffectsStateAt(TRANSITION_AT(type, clipEnd), t);
        expectSample(state.transitionSample, evaluatePictureEffect(type, p, 1));
        expect(state.animationSample).toBeNull();
        expect(state.topCovers).toEqual([]);
      }
    });
  }

  for (const type of ANIMATION_TYPES) {
    test(`animation ${type}`, () => {
      for (const [p, t, clipEnd] of probes) {
        const state = pictureEffectsStateAt(ANIMATION_AT(type, clipEnd), t);
        const expected = evaluatePictureEffect(type, p, 1);
        if (COVER_ANIMATIONS.includes(type)) {
          // Cover Animations dim the whole frame (z 60); nothing is drawn on the footage.
          expect(state.animationSample).toBeNull();
          expect(state.topCovers).toHaveLength(1);
          expect(state.topCovers[0]!.alpha).toBeCloseTo(expected.covers[0]!.alpha, 9);
          expect(state.topCovers[0]!.layer).toBe("frame-top");
        } else {
          expectSample(state.animationSample, expected);
          expect(state.topCovers).toEqual([]);
        }
        expect(state.transitionSample).toBeNull();
      }
    });
  }

  test("literal values: Flash peaks at the cut, Zoom in reaches its scale, Wink closes to its slit", () => {
    const flash = pictureEffectsStateAt(TRANSITION_AT("flash-white"), 10.5).transitionSample!;
    expect(flash.covers).toEqual([{ color: "#FFFFFF", alpha: 1, layer: "above-footage" }]);
    // The window's first frame is the picture untouched: no sample.
    expect(pictureEffectsStateAt(TRANSITION_AT("flash-white"), 10).transitionSample).toBeNull();
    const zoom = pictureEffectsStateAt(ANIMATION_AT("zoom-in", 11), 10.875).animationSample!;
    // The last frame of a window that ends the clip is p = 1 (D13).
    expect(zoom.scaleX).toBeCloseTo(1.5, 9);
    const wink = pictureEffectsStateAt(TRANSITION_AT("wink"), 10.5).transitionSample!;
    expect(wink.reveal).toBeCloseTo(0.535, 9);
    expect(wink.blur).toBeCloseTo(45 / 1440, 9);
    const push = pictureEffectsStateAt(TRANSITION_AT("push-in"), 10.75).transitionSample!;
    // p = 0.75 is the incoming side's q = 0.5.
    expect(push.scaleX).toBeCloseTo(0.9, 9);
    expect(push.radial).toBeCloseTo(0.02, 9);
    expect(push.outside).toBe("mirror");
    const stretch = pictureEffectsStateAt(TRANSITION_AT("stretch"), 10.5).transitionSample!;
    expect([stretch.scaleX, stretch.scaleY, stretch.preBlurX]).toEqual([3.8, 0.86, 0.075]);
    expect(stretch.outside).toBe("black");
  });
});

describe("slides move the picture the way OpusClip moves it", () => {
  const offsetAt = (type: TransitionType, t: number) => {
    const sample = pictureEffectsStateAt(TRANSITION_AT(type), t).transitionSample!;
    return [sample.offsetX, sample.offsetY] as const;
  };

  test("the outgoing picture leaves toward the name, the incoming one arrives from the other side", () => {
    expect(offsetAt("slide-left", 10.25)[0]).toBeLessThan(0);
    expect(offsetAt("slide-left", 10.75)[0]).toBeGreaterThan(0);
    expect(offsetAt("slide-right", 10.25)[0]).toBeGreaterThan(0);
    // Offsets are y down. OpusClip's Slide up leaves downward and Slide down upward.
    expect(offsetAt("slide-up", 10.25)[1]).toBeGreaterThan(0);
    expect(offsetAt("slide-up", 10.75)[1]).toBeLessThan(0);
    expect(offsetAt("slide-down", 10.25)[1]).toBeLessThan(0);
    expect(offsetAt("slide-left", 10.25)[1]).toBe(0);
    expect(pictureEffectsStateAt(TRANSITION_AT("slide-left"), 10.25).transitionSample!.outside).toBe("mirror");
  });

  test("the first frame of the window is at rest", () => {
    expect(pictureEffectsStateAt(TRANSITION_AT("slide-left"), 10).transitionSample).toBeNull();
  });
});

describe("a transition and an animation together", () => {
  const both = compile(layers({ seams: [seamAt(10.5, "slide-left")], blocks: [block("zoom-in", 10, 12)] }));

  test("each keeps its own sample, so the canvas scales first and slides after", () => {
    const state = pictureEffectsStateAt(both, 10.25);
    expect(state.transitionSample?.offsetX).toBeLessThan(0);
    expect(state.transitionSample?.scaleX).toBe(1);
    expect(state.animationSample?.scaleX).toBeGreaterThan(1);
    expect(state.animationSample?.offsetX).toBe(0);
    const steps = effectPassSteps(footageEffectsOf(state), CANVAS)!;
    expect(steps.map((step) => step.kind)).toEqual(["geometry", "geometry", "blur", "finish"]);
    expect(steps[0]).toMatchObject({ outside: "clip", offset: [0, 0] });
    expect(steps[1]).toMatchObject({ outside: "mirror", scale: [1, 1] });
  });

  test("after the transition ends only the animation is left", () => {
    const state = pictureEffectsStateAt(both, 11.5);
    expect(state.transitionSample).toBeNull();
    expect(state.animationSample?.scaleX).toBeGreaterThan(1);
  });

  test("a footage transition cover and a top cover animation are kept on their own layers", () => {
    const mixed = compile(layers({ seams: [seamAt(10.5, "flash-black")], blocks: [block("cross-fade", 10, 11)] }));
    const state = pictureEffectsStateAt(mixed, 10.5);
    expect(state.transitionSample?.covers).toEqual([{ color: "#000000", alpha: 1, layer: "above-footage" }]);
    expect(state.topCovers).toEqual([{ color: "#000000", alpha: 1, layer: "frame-top" }]);
  });

  test("the first window of a role wins if the plan ever overlaps two (soft assertion)", () => {
    const overlapping = compile(layers({ blocks: [block("zoom-in", 10, 12), block("zoom-out", 10, 12)] }));
    const state = pictureEffectsStateAt(overlapping, 10.5);
    const solo = pictureEffectsStateAt(compile(layers({ blocks: [block("zoom-in", 10, 12)] })), 10.5);
    expect(state.animationSample).toEqual(solo.animationSample);
  });
});

describe("pictureAtRest gates tile selection on motion only", () => {
  test("geometry and blur are motion; covers, Light and an open picture are not", () => {
    expect(pictureAtRest(pictureEffectsStateAt(TRANSITION_AT("slide-left"), 10.25))).toBe(false);
    expect(pictureAtRest(pictureEffectsStateAt(TRANSITION_AT("blur"), 10.5))).toBe(false);
    expect(pictureAtRest(pictureEffectsStateAt(TRANSITION_AT("wink"), 10.5))).toBe(false);
    expect(pictureAtRest(pictureEffectsStateAt(ANIMATION_AT("zoom-in"), 10.5))).toBe(false);
    expect(pictureAtRest(pictureEffectsStateAt(TRANSITION_AT("flash-black"), 10.5))).toBe(true);
    expect(pictureAtRest(pictureEffectsStateAt(TRANSITION_AT("light"), 10.5))).toBe(true);
    expect(pictureAtRest(pictureEffectsStateAt(ANIMATION_AT("fade-in"), 10.5))).toBe(true);
  });
});

describe("reduced motion", () => {
  test("holds geometry, blur and radial at rest, and still shows covers, Wink's reveal and Light", () => {
    const compiled = compile(layers({ seams: [seamAt(10.5, "flash-black")], blocks: [block("zoom-in", 10, 12)] }));
    const state = pictureEffectsStateAt(compiled, 10.5, { reducedMotion: true });
    expect(state.animationSample).toBeNull();
    expect(state.transitionSample?.covers[0]?.alpha).toBe(1);
    expect(compiled.hasPose).toBe(true);
    expect(compile(layers({ seams: [seamAt(10.5, "flash-black")] })).hasPose).toBe(false);
    expect(compile(layers({ seams: [seamAt(10.5, "light")] })).hasPose).toBe(false);

    expect(pictureEffectsStateAt(TRANSITION_AT("slide-left"), 10.25, { reducedMotion: true }).transitionSample).toBeNull();
    expect(pictureEffectsStateAt(TRANSITION_AT("push-in"), 10.25, { reducedMotion: true }).transitionSample).toBeNull();
    const wink = pictureEffectsStateAt(TRANSITION_AT("wink"), 10.5, { reducedMotion: true }).transitionSample!;
    expect(wink.reveal).toBeCloseTo(0.535, 9);
    expect(wink.blur).toBe(0);
    const light = pictureEffectsStateAt(TRANSITION_AT("light"), 10.5, { reducedMotion: true }).transitionSample!;
    expect(light.light?.intensity).toBeCloseTo(0.75, 9);
    const stretch = pictureEffectsStateAt(TRANSITION_AT("stretch"), 10.5, { reducedMotion: true });
    expect(stretch.transitionSample).toBeNull();
    // Everything at rest for the canvas: one blit.
    expect(effectPassSteps(footageEffectsOf(stretch), CANVAS)).toBeNull();
    expect(pictureAtRest(pictureEffectsStateAt(TRANSITION_AT("wink"), 10.5, { reducedMotion: true }))).toBe(true);
  });
});

describe("the playhead snaps to the output frame grid", () => {
  test("a time between frames reads the frame on screen", () => {
    const compiled = ANIMATION_AT("zoom-in");
    expect(pictureEffectFrameAt(compiled, 10.2)).toBe(81);
    expect(pictureEffectsStateAt(compiled, 10.2)).toEqual(pictureEffectsStateAt(compiled, 10.125));
  });

  test("the window starts on the frame whose centre it contains and ends before the one past it", () => {
    // 10.05 s: frame 80 (centre 80.5 / 8 = 10.0625) is the first inside.
    const compiled = compile(layers({ blocks: [block("zoom-in", 10.05, 11)] }));
    expect(pictureEffectsStateAt(compiled, 10.0).animationSample).toBeNull();
    expect(pictureEffectsStateAt(compiled, 10.125).animationSample).not.toBeNull();
    expect(pictureEffectsStateAt(compiled, 10.875).animationSample).not.toBeNull();
    expect(pictureEffectsStateAt(compiled, 11).animationSample).toBeNull();
  });
});

describe("playing evaluates progress at the display clock's time", () => {
  test("a time between frames reads intermediate progress, not the frame on screen", () => {
    const compiled = ANIMATION_AT("zoom-in");
    const atFrame = pictureEffectsStateAt(compiled, 10.125, { playing: true }).animationSample;
    const between = pictureEffectsStateAt(compiled, 10.2, { playing: true }).animationSample;
    const nextFrame = pictureEffectsStateAt(compiled, 10.25, { playing: true }).animationSample;
    if (!atFrame || !between || !nextFrame) throw new Error("expected a zoom sample");
    expect(between.scaleX).not.toBe(atFrame.scaleX);
    expect(Math.min(atFrame.scaleX, nextFrame.scaleX)).toBeLessThan(between.scaleX);
    expect(between.scaleX).toBeLessThan(Math.max(atFrame.scaleX, nextFrame.scaleX));
    // On a frame's own time the playing and paused states agree.
    expect(pictureEffectsStateAt(compiled, 10.125, { playing: true })).toEqual(pictureEffectsStateAt(compiled, 10.125));
  });

  test("window membership stays on the frame grid", () => {
    // A fade cover is laid down for every frame its window holds, whatever its alpha: it shows membership directly.
    // 10.05 s: frame 80 (centre 10.0625) is the first inside, so 10.01 s (frame 80) is inside while playing too.
    const compiled = compile(layers({ blocks: [block("fade-out", 10.05, 11)] }));
    for (const t of [9.99, 10.0, 10.01, 10.06, 10.1, 10.95, 10.999, 11, 11.06]) {
      const playing = pictureEffectsStateAt(compiled, t, { playing: true });
      const paused = pictureEffectsStateAt(compiled, t);
      expect(playing.topCovers.length).toBe(paused.topCovers.length);
    }
    expect(pictureEffectsStateAt(compiled, 10.01, { playing: true }).topCovers).toHaveLength(1);
    expect(pictureEffectsStateAt(compiled, 9.99, { playing: true }).topCovers).toHaveLength(0);
    expect(pictureEffectsStateAt(compiled, 11.06, { playing: true }).topCovers).toHaveLength(0);
  });

  test("the last frame still holds the clip end while playing (D13)", () => {
    const compiled = compile(layers({ blocks: [block("fade-out", 29, 30)] }), 30);
    expect(pictureEffectsStateAt(compiled, 30, { playing: true }).topCovers).toEqual([{ color: "#000000", alpha: 1, layer: "frame-top" }]);
  });
});

describe("D13: the last frame of the clip", () => {
  test("Fade out reaches full black on the last frame, and holds there at t = duration", () => {
    const compiled = compile(layers({ blocks: [block("fade-out", 29, 30)] }), 30);
    expect(compiled.lastFrame).toBe(239);
    const last = pictureEffectsStateAt(compiled, 239 / 8);
    expect(last.topCovers).toEqual([{ color: "#000000", alpha: 1, layer: "frame-top" }]);
    // The playhead rests at the clip end, where no frame sits: it shows the last frame, not a clear picture.
    expect(pictureEffectsStateAt(compiled, 30).topCovers).toEqual([{ color: "#000000", alpha: 1, layer: "frame-top" }]);
    expect(pictureEffectsStateAt(compiled, 29 + 1 / 8).topCovers[0]!.alpha).toBeCloseTo(evaluatePictureEffect("fade-out", 1 / 7).covers[0]!.alpha, 6);
  });

  test("a window that stops before the clip end keeps its own end", () => {
    const compiled = compile(layers({ blocks: [block("fade-out", 28, 29)] }), 30);
    expect(pictureEffectsStateAt(compiled, 28 + 7 / 8).topCovers[0]!.alpha).toBeCloseTo(evaluatePictureEffect("fade-out", 0.875).covers[0]!.alpha, 6);
    expect(pictureEffectsStateAt(compiled, 29).topCovers).toEqual([]);
  });
});

describe("sliced animation windows", () => {
  // A 2 s Zoom in from 10 s to 12 s with a 1 s Scene Block inserted at 11 s: two windows, p continuous over the block.
  const sliced = layers({
    blocks: [block("zoom-in", 10, 12)],
    slice: () => [
      { startSec: 10, endSec: 11, outputRange: { startSec: 10, endSec: 11 } },
      { startSec: 11, endSec: 12, outputRange: { startSec: 12, endSec: 13 } },
    ],
  });

  test("the second slice starts where the first stopped, over the block's own time", () => {
    const compiled = compile(sliced);
    const expectedAt = (p: number) => evaluatePictureEffect("zoom-in", p, 2).scaleX;
    expect(pictureEffectsStateAt(compiled, 10.5).animationSample?.scaleX).toBeCloseTo(expectedAt(0.25), 9);
    // The inserted scene's time has no animation window.
    expect(pictureEffectsStateAt(compiled, 11.5).animationSample).toBeNull();
    expect(pictureEffectsStateAt(compiled, 12.5).animationSample?.scaleX).toBeCloseTo(expectedAt(0.75), 9);
  });
});

describe("window caches", () => {
  test("compiling builds each window's tracks once, for its own length", () => {
    const compiled = compile(layers({ blocks: [block("punch-in", 10, 11), block("punch-in", 14, 16)] }));
    const states = [10.25, 10.5, 14.5, 15].map((t) => pictureEffectsStateAt(compiled, t).animationSample?.scaleX);
    expect(states.every((sx) => (sx ?? 1) >= 1)).toBe(true);
    // Punch in's keys depend on the block length: the 2 s block holds longer at full scale than the 1 s one.
    expect(compiled.footage).toHaveLength(2);
    expect(compiled.footage[0]!.tracks).not.toBe(compiled.footage[1]!.tracks);
    expect(compiled.footage[0]!.tracks.scaleX).not.toEqual(compiled.footage[1]!.tracks.scaleX);
  });
});
