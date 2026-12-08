import { describe, expect, test } from "bun:test";
import {
  type CompositionSeam,
  evaluatePictureEffect,
  type PictureEffectLayers,
  planPictureEffectLayers,
} from "@narriflow/composition-plan";
import type { AnimationType, StudioAnimations, TransitionType } from "@narriflow/validators";
import {
  type CompiledPictureEffects,
  compilePictureEffects,
  pictureAtRest,
  pictureEffectFrameAt,
  pictureEffectsStateAt,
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

const TRANSITIONS_WAVE1: TransitionType[] = [
  "flash-black",
  "flash-white",
  "slide-left",
  "slide-right",
  "slide-up",
  "slide-down",
  "push-in",
  "stretch",
  "wink",
];
const ANIMATIONS_WAVE1: AnimationType[] = ["zoom-in", "zoom-out", "punch-in", "slow-push", "cross-fade", "fade-in", "fade-out"];

describe("no effects", () => {
  test("a plan without windows has nothing to paint", () => {
    expect(compilePictureEffects(layers({}), FPS, 30)).toBeNull();
    expect(pictureEffectsStateAt(null, 5)).toEqual({ transitionPose: null, animationPose: null, footageCovers: [], topCovers: [] });
  });

  test("outside every window the state is at rest", () => {
    const compiled = TRANSITION_AT("slide-left");
    expect(pictureAtRest(pictureEffectsStateAt(compiled, 5))).toBe(true);
    expect(pictureAtRest(pictureEffectsStateAt(compiled, 20))).toBe(true);
  });
});

describe("wave-1 effects match the shared evaluator at p = 0, 0.25, 0.5 and 1", () => {
  // Frame k is on screen at k / 8; the window is frames 80..87, so p = (t - 10) on those frames. p = 1 is the last
  // frame of a window that runs to the clip end (D13), tested with a clip that ends at 11 s.
  const probes: [number, number, number][] = [
    [0, 10, 30],
    [0.25, 10.25, 30],
    [0.5, 10.5, 30],
    [1, 10.875, 11],
  ];

  for (const type of TRANSITIONS_WAVE1) {
    test(`transition ${type}`, () => {
      for (const [p, t, clipEnd] of probes) {
        const state = pictureEffectsStateAt(TRANSITION_AT(type, clipEnd), t);
        const expected = evaluatePictureEffect(type, p === 1 ? 1 : p, 1);
        const pose = state.transitionPose;
        expect(pose?.sx ?? 1).toBeCloseTo(expected.scaleX, 9);
        expect(pose?.sy ?? 1).toBeCloseTo(expected.scaleY, 9);
        expect(pose?.tx ?? 0).toBeCloseTo(expected.translateX, 9);
        expect(pose?.ty ?? 0).toBeCloseTo(expected.translateY, 9);
        expect(state.footageCovers).toHaveLength(expected.covers.length);
        expected.covers.forEach((cover, index) => {
          const got = state.footageCovers[index]!;
          expect(got.kind).toBe(cover.kind);
          if (cover.kind === "color" && got.kind === "color") expect(got.alpha).toBeCloseTo(cover.alpha, 9);
          if (cover.kind === "bars" && got.kind === "bars") expect(got.closeFraction).toBeCloseTo(cover.closeFraction, 9);
        });
        expect(state.animationPose).toBeNull();
        expect(state.topCovers).toEqual([]);
      }
    });
  }

  for (const type of ANIMATIONS_WAVE1) {
    test(`animation ${type}`, () => {
      for (const [p, t, clipEnd] of probes) {
        const state = pictureEffectsStateAt(ANIMATION_AT(type, clipEnd), t);
        const expected = evaluatePictureEffect(type, p === 1 ? 1 : p, 1);
        const pose = state.animationPose;
        expect(pose?.sx ?? 1).toBeCloseTo(expected.scaleX, 9);
        expect(pose?.sy ?? 1).toBeCloseTo(expected.scaleY, 9);
        const covers = [...state.footageCovers, ...state.topCovers];
        expect(covers).toHaveLength(expected.covers.length);
        expected.covers.forEach((cover, index) => {
          const got = covers[index]!;
          if (cover.kind === "color" && got.kind === "color") expect(got.alpha).toBeCloseTo(cover.alpha, 9);
        });
        expect(state.transitionPose).toBeNull();
      }
    });
  }

  test("literal values: Flash peaks at the cut, Zoom in reaches its scale, Wink closes the bars", () => {
    const flash = pictureEffectsStateAt(TRANSITION_AT("flash-white"), 10.5);
    expect(flash.footageCovers).toEqual([{ kind: "color", color: "#FFFFFF", alpha: 1 }]);
    expect(pictureEffectsStateAt(TRANSITION_AT("flash-white"), 10).footageCovers).toEqual([{ kind: "color", color: "#FFFFFF", alpha: 0 }]);
    const zoom = pictureEffectsStateAt(ANIMATION_AT("zoom-in", 11), 10.875).animationPose!;
    expect(zoom.sx).toBeGreaterThan(1.45);
    expect(zoom.sx).toBeLessThanOrEqual(1.5);
    const wink = pictureEffectsStateAt(TRANSITION_AT("wink"), 10.5);
    expect(wink.footageCovers).toEqual([{ kind: "bars", color: "#000000", closeFraction: 1 }]);
  });
});

describe("the mirror side follows the sign of the translate", () => {
  const sideAt = (type: TransitionType, t: number) => pictureEffectsStateAt(TRANSITION_AT(type), t).transitionPose?.mirror;

  test("a slide that moves the picture left reflects on the right, and the reverse", () => {
    // Before the cut the outgoing picture leaves toward `sign`; after it the incoming one enters from the opposite side.
    expect(sideAt("slide-left", 10.25)).toEqual({ axis: "x", side: "right" });
    expect(sideAt("slide-left", 10.75)).toEqual({ axis: "x", side: "left" });
    expect(sideAt("slide-right", 10.25)).toEqual({ axis: "x", side: "left" });
    expect(sideAt("slide-up", 10.25)).toEqual({ axis: "y", side: "below" });
    expect(sideAt("slide-up", 10.75)).toEqual({ axis: "y", side: "above" });
    expect(sideAt("slide-down", 10.25)).toEqual({ axis: "y", side: "above" });
  });

  test("a pose at rest (the window's first frame) has no mirror", () => {
    expect(pictureEffectsStateAt(TRANSITION_AT("slide-left"), 10).transitionPose).toBeNull();
  });

  test("effects without an edge fill never mirror", () => {
    expect(pictureEffectsStateAt(TRANSITION_AT("push-in"), 10.5).transitionPose?.mirror).toBeUndefined();
  });
});

describe("a transition and an animation together", () => {
  const both = compile(layers({ seams: [seamAt(10.5, "slide-left")], blocks: [block("zoom-in", 10, 12)] }));

  test("each takes its own pose, so the outer and inner boxes move independently", () => {
    const state = pictureEffectsStateAt(both, 10.25);
    expect(state.transitionPose?.tx).toBeLessThan(0);
    expect(state.transitionPose?.sx).toBe(1);
    expect(state.animationPose?.sx).toBeGreaterThan(1);
    expect(state.animationPose?.tx).toBe(0);
  });

  test("after the transition ends only the animation is left", () => {
    const state = pictureEffectsStateAt(both, 11.5);
    expect(state.transitionPose).toBeNull();
    expect(state.animationPose?.sx).toBeGreaterThan(1);
  });

  test("a footage transition cover and a top cover animation are kept on their own layers", () => {
    const mixed = compile(layers({ seams: [seamAt(10.5, "flash-black")], blocks: [block("cross-fade", 10, 11)] }));
    const state = pictureEffectsStateAt(mixed, 10.5);
    expect(state.footageCovers).toHaveLength(1);
    expect(state.topCovers).toHaveLength(1);
    expect(state.topCovers[0]).toMatchObject({ kind: "color", color: "#000000" });
  });

  test("the first window of a role wins if the plan ever overlaps two (soft assertion)", () => {
    const overlapping = compile(layers({ blocks: [block("zoom-in", 10, 12), block("zoom-out", 10, 12)] }));
    const state = pictureEffectsStateAt(overlapping, 10.5);
    const solo = pictureEffectsStateAt(compile(layers({ blocks: [block("zoom-in", 10, 12)] })), 10.5);
    expect(state.animationPose).toEqual(solo.animationPose);
  });
});

describe("reduced motion", () => {
  test("keeps the picture still but still paints covers", () => {
    const compiled = compile(layers({ seams: [seamAt(10.5, "flash-black")], blocks: [block("zoom-in", 10, 12)] }));
    const state = pictureEffectsStateAt(compiled, 10.5, { reducedMotion: true });
    expect(state.animationPose).toBeNull();
    expect(state.footageCovers).toHaveLength(1);
    expect(compiled.hasPose).toBe(true);
    expect(compile(layers({ seams: [seamAt(10.5, "flash-black")] })).hasPose).toBe(false);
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
    expect(pictureEffectsStateAt(compiled, 10.0).animationPose).toBeNull();
    expect(pictureEffectsStateAt(compiled, 10.125).animationPose).not.toBeNull();
    expect(pictureEffectsStateAt(compiled, 10.875).animationPose).not.toBeNull();
    expect(pictureEffectsStateAt(compiled, 11).animationPose).toBeNull();
  });
});

describe("playing evaluates progress at the display clock's time", () => {
  test("a time between frames reads intermediate progress, not the frame on screen", () => {
    const compiled = ANIMATION_AT("zoom-in");
    const atFrame = pictureEffectsStateAt(compiled, 10.125, { playing: true }).animationPose;
    const between = pictureEffectsStateAt(compiled, 10.2, { playing: true }).animationPose;
    const nextFrame = pictureEffectsStateAt(compiled, 10.25, { playing: true }).animationPose;
    if (!atFrame || !between || !nextFrame) throw new Error("expected a zoom pose");
    expect(between.sx).not.toBe(atFrame.sx);
    expect(Math.min(atFrame.sx, nextFrame.sx)).toBeLessThan(between.sx);
    expect(between.sx).toBeLessThan(Math.max(atFrame.sx, nextFrame.sx));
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
    expect(pictureEffectsStateAt(compiled, 30, { playing: true }).topCovers).toEqual([{ kind: "color", color: "#000000", alpha: 1 }]);
  });
});

describe("D13: the last frame of the clip", () => {
  test("Fade out reaches full black on the last frame, and holds there at t = duration", () => {
    const compiled = compile(layers({ blocks: [block("fade-out", 29, 30)] }), 30);
    expect(compiled.lastFrame).toBe(239);
    const last = pictureEffectsStateAt(compiled, 239 / 8);
    expect(last.topCovers).toEqual([{ kind: "color", color: "#000000", alpha: 1 }]);
    // The playhead rests at the clip end, where no frame sits: it shows the last frame, not a clear picture.
    expect(pictureEffectsStateAt(compiled, 30).topCovers).toEqual([{ kind: "color", color: "#000000", alpha: 1 }]);
    expect(pictureEffectsStateAt(compiled, 29 + 1 / 8).topCovers[0]).toMatchObject({ alpha: expect.closeTo(0.125 / 0.875, 6) });
  });

  test("a window that stops before the clip end keeps its own end", () => {
    const compiled = compile(layers({ blocks: [block("fade-out", 28, 29)] }), 30);
    expect(pictureEffectsStateAt(compiled, 28 + 7 / 8).topCovers[0]).toMatchObject({ alpha: expect.closeTo(0.875, 6) });
    expect(pictureEffectsStateAt(compiled, 29).topCovers).toEqual([]);
  });
});

describe("sliced animation windows", () => {
  // A 2 s Slow push from 10 s to 12 s with a 1 s Scene Block inserted at 11 s: two windows, p continuous over the block.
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
    expect(pictureEffectsStateAt(compiled, 10.5).animationPose?.sx).toBeCloseTo(expectedAt(0.25), 9);
    // The inserted scene's time has no animation window.
    expect(pictureEffectsStateAt(compiled, 11.5).animationPose).toBeNull();
    expect(pictureEffectsStateAt(compiled, 12.5).animationPose?.sx).toBeCloseTo(expectedAt(0.75), 9);
  });
});

describe("window caches", () => {
  test("compiling builds each window's trees once", () => {
    const compiled = compile(layers({ blocks: [block("punch-in", 10, 11), block("punch-in", 14, 16)] }));
    const states = [10.25, 10.5, 14.5, 15].map((t) => pictureEffectsStateAt(compiled, t).animationPose?.sx);
    expect(states.every((sx) => (sx ?? 1) >= 1)).toBe(true);
    // Punch in's ramps depend on the block length: the 2 s block holds longer at full scale than the 1 s one.
    expect(compiled.footage).toHaveLength(2);
    expect(compiled.footage[0]!.trees).not.toBe(compiled.footage[1]!.trees);
  });
});
