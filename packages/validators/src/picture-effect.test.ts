import { describe, expect, test } from "bun:test";
import {
  ANIMATION_TYPES,
  PICTURE_EFFECT_LIMITS,
  TRANSITION_TYPES,
  animationBlockSchema,
  defaultStudioAnimations,
  defaultStudioTransitions,
  seamTransitionSchema,
  studioAnimationsSchema,
  studioTransitionsSchema,
} from "./picture-effect";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const block = (n: number, startSec: number, endSec: number) => ({
  id: id(n),
  type: "zoom-in" as const,
  startSec,
  endSec,
});

describe("catalog", () => {
  test("wave 1 and 2 effects", () => {
    expect(TRANSITION_TYPES).toHaveLength(11);
    expect(ANIMATION_TYPES).toHaveLength(8);
  });
});

describe("seamTransitionSchema", () => {
  test("fills the default duration", () => {
    expect(seamTransitionSchema.parse({ sourceMs: 1200, type: "wink" }).durationSec).toBe(0.5);
  });

  test("accepts none to opt a seam out", () => {
    expect(seamTransitionSchema.safeParse({ sourceMs: 0, type: "none" }).success).toBe(true);
  });

  test("sourceMs is a bounded integer", () => {
    expect(seamTransitionSchema.safeParse({ sourceMs: 1.5, type: "wink" }).success).toBe(false);
    expect(seamTransitionSchema.safeParse({ sourceMs: -1, type: "wink" }).success).toBe(false);
    expect(seamTransitionSchema.safeParse({ sourceMs: 86_400_001, type: "wink" }).success).toBe(false);
    expect(seamTransitionSchema.safeParse({ sourceMs: 86_400_000, type: "wink" }).success).toBe(true);
  });

  test("duration is 0.2 to 5 s", () => {
    for (const durationSec of [0.19, 5.01, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(seamTransitionSchema.safeParse({ sourceMs: 0, type: "blur", durationSec }).success).toBe(false);
    }
    for (const durationSec of [0.2, 5]) {
      expect(seamTransitionSchema.safeParse({ sourceMs: 0, type: "blur", durationSec }).success).toBe(true);
    }
  });

  test("rejects unknown types and extra keys", () => {
    expect(seamTransitionSchema.safeParse({ sourceMs: 0, type: "glitch" }).success).toBe(false);
    expect(seamTransitionSchema.safeParse({ sourceMs: 0, type: "wink", sourceSec: 1 }).success).toBe(false);
  });
});

describe("studioTransitionsSchema", () => {
  const auto = { enabled: true, type: "flash-white" as const };

  test("default value parses", () => {
    expect(studioTransitionsSchema.parse(defaultStudioTransitions())).toEqual({
      auto: { enabled: false, type: "flash-black" },
      seams: [],
    });
  });

  test("auto cannot be none", () => {
    expect(studioTransitionsSchema.safeParse({ auto: { enabled: true, type: "none" }, seams: [] }).success).toBe(false);
  });

  test("seams must be strictly increasing", () => {
    const seam = (sourceMs: number) => ({ sourceMs, type: "push-in" as const });
    expect(studioTransitionsSchema.safeParse({ auto, seams: [seam(1000), seam(2000)] }).success).toBe(true);
    expect(studioTransitionsSchema.safeParse({ auto, seams: [seam(2000), seam(1000)] }).success).toBe(false);
    expect(studioTransitionsSchema.safeParse({ auto, seams: [seam(1000), seam(1000)] }).success).toBe(false);
  });

  test("caps at 128 seams", () => {
    const seams = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ sourceMs: index * 1000, type: "blur" as const }));
    expect(studioTransitionsSchema.safeParse({ auto, seams: seams(PICTURE_EFFECT_LIMITS.seamTransitions) }).success).toBe(true);
    expect(studioTransitionsSchema.safeParse({ auto, seams: seams(PICTURE_EFFECT_LIMITS.seamTransitions + 1) }).success).toBe(false);
  });
});

describe("animationBlockSchema", () => {
  test("auto defaults to false", () => {
    expect(animationBlockSchema.parse(block(1, 0, 1)).auto).toBe(false);
  });

  test("lasts at least 0.2 s, tolerating float error", () => {
    expect(animationBlockSchema.safeParse(block(1, 1, 1.19)).success).toBe(false);
    expect(animationBlockSchema.safeParse(block(1, 1, 1)).success).toBe(false);
    expect(animationBlockSchema.safeParse(block(1, 1, 1.2)).success).toBe(true);
  });

  test("rejects a bad id, negative start and an unknown type", () => {
    expect(animationBlockSchema.safeParse({ ...block(1, 0, 1), id: "nope" }).success).toBe(false);
    expect(animationBlockSchema.safeParse(block(1, -1, 1)).success).toBe(false);
    expect(animationBlockSchema.safeParse({ ...block(1, 0, 1), type: "spin" }).success).toBe(false);
  });
});

describe("studioAnimationsSchema", () => {
  const autoZoom = { enabled: false, style: "punch-in" as const };

  test("default value parses", () => {
    expect(studioAnimationsSchema.parse(defaultStudioAnimations())).toEqual({
      autoZoom: { enabled: false, style: "slow-push" },
      blocks: [],
    });
  });

  test("auto zoom style is punch-in or slow-push only", () => {
    expect(studioAnimationsSchema.safeParse({ autoZoom: { enabled: true, style: "zoom-in" }, blocks: [] }).success).toBe(false);
  });

  test("blocks are sorted and may touch but not overlap", () => {
    const parse = (blocks: ReturnType<typeof block>[]) => studioAnimationsSchema.safeParse({ autoZoom, blocks }).success;
    expect(parse([block(1, 0, 1), block(2, 1, 2)])).toBe(true);
    expect(parse([block(1, 0, 1.5), block(2, 1, 2)])).toBe(false);
    expect(parse([block(1, 2, 3), block(2, 0, 1)])).toBe(false);
  });

  test("ids are unique", () => {
    expect(studioAnimationsSchema.safeParse({ autoZoom, blocks: [block(1, 0, 1), block(1, 2, 3)] }).success).toBe(false);
  });

  test("caps at 40 blocks", () => {
    const blocks = (count: number) => Array.from({ length: count }, (_, index) => block(index + 1, index * 2, index * 2 + 1));
    expect(studioAnimationsSchema.safeParse({ autoZoom, blocks: blocks(PICTURE_EFFECT_LIMITS.animationBlocks) }).success).toBe(true);
    expect(studioAnimationsSchema.safeParse({ autoZoom, blocks: blocks(PICTURE_EFFECT_LIMITS.animationBlocks + 1) }).success).toBe(false);
  });
});
