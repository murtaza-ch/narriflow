import { describe, expect, test } from "bun:test";
import { evaluatePictureEffect } from "@narriflow/composition-plan";
import { animationBoxTransform, footageEffectsOf } from "./picture-effect-painter";

describe("animationBoxTransform", () => {
  test("rest and a missing sample write no transform", () => {
    expect(animationBoxTransform(null)).toBe("none");
    expect(animationBoxTransform(evaluatePictureEffect("zoom-in", 0))).toBe("none");
  });

  test("an Animation scales the DOM overlay footage about the box centre, unrounded", () => {
    expect(animationBoxTransform(evaluatePictureEffect("zoom-in", 1))).toBe("scale(1.5, 1.5)");
    expect(animationBoxTransform(evaluatePictureEffect("zoom-in", 0.3))).toBe(`scale(${1 + 0.5 * 0.3}, ${1 + 0.5 * 0.3})`);
  });
});

describe("footageEffectsOf", () => {
  test("hands the canvas both samples, or null when neither is active", () => {
    const transition = evaluatePictureEffect("slide-left", 0.25);
    const animation = evaluatePictureEffect("zoom-in", 0.5);
    expect(footageEffectsOf({ animationSample: null, transitionSample: null, topCovers: [] })).toBeNull();
    expect(footageEffectsOf({ animationSample: animation, transitionSample: transition, topCovers: [] })).toEqual({ animation, transition });
    // Frame-top covers stay DOM (z 60): the canvas never draws them.
    const cover = { color: "#000000", alpha: 0.5, layer: "frame-top" as const };
    expect(footageEffectsOf({ animationSample: null, transitionSample: transition, topCovers: [cover] })).toEqual({ animation: null, transition });
  });
});
