import { describe, expect, test } from "bun:test";
import { barOffsets, blurSigmaPx, poseStyle } from "./picture-effect-painter";

const SIZE = { width: 400, height: 711 };
const pose = (over: Partial<Parameters<typeof poseStyle>[0] & object> = {}) => ({ sx: 1, sy: 1, tx: 0, ty: 0, blurFraction: 0, ...over });

describe("poseStyle", () => {
  test("rest writes no transform, filter or reflection", () => {
    expect(poseStyle(null, SIZE, true)).toEqual({ transform: "none", reflect: "none", willChange: "auto" });
  });

  test("scale is about the box's origin; translate comes first so it moves the scaled picture", () => {
    expect(poseStyle(pose({ sx: 1.5, sy: 1.5 }), SIZE, true).transform).toBe("scale(1.5, 1.5)");
    expect(poseStyle(pose({ sx: 2.1 }), SIZE, true).transform).toBe("scale(2.1, 1)");
    expect(poseStyle(pose({ tx: -0.25, sx: 1.2, sy: 1.2 }), SIZE, true).transform).toBe("translate(-100px, 0px) scale(1.2, 1.2)");
  });

  test("translate is a canvas fraction in sub-pixel CSS px, never rounded", () => {
    const transform = poseStyle(pose({ tx: 0.1234 }), SIZE, true).transform;
    const x = Number(/translate\(([-\d.e]+)px/.exec(transform)?.[1]);
    expect(x).toBeCloseTo(49.36, 9);
    expect(poseStyle(pose({ ty: -0.5 }), SIZE, true).transform).toBe("translate(0px, -355.5px)");
  });

  test("the mirror reflects on the translated box where the browser can, else the edge stays black", () => {
    const slide = pose({ tx: -0.5, mirror: { axis: "x" as const, side: "right" as const } });
    expect(poseStyle(slide, SIZE, true).reflect).toBe("right");
    expect(poseStyle(slide, SIZE, false).reflect).toBe("none");
    expect(poseStyle(pose({ ty: 0.5, mirror: { axis: "y" as const, side: "above" as const } }), SIZE, true).reflect).toBe("above");
  });
});

describe("blurSigmaPx", () => {
  test("is a fraction of the canvas width, with no division by the scale: the overlay blurs what is already painted", () => {
    expect(blurSigmaPx(pose({ blurFraction: 0.031 }), null, 400)).toBeCloseTo(0.031 * 400, 9);
    expect(blurSigmaPx(null, pose({ sx: 1.43, sy: 1.43, blurFraction: 0.008 }), 400)).toBeCloseTo(0.008 * 400, 9);
  });

  test("no blur writes nothing", () => {
    expect(blurSigmaPx(null, null, 400)).toBe(0);
    expect(blurSigmaPx(pose({ blurFraction: 0 }), pose({ sx: 1.2, sy: 1.2 }), 400)).toBe(0);
    expect(blurSigmaPx(pose({ blurFraction: 0.1 }), null, 0)).toBe(0);
  });

  test("an animation's blur is carried through the transition's scale, and the two add in quadrature", () => {
    const transition = pose({ sx: 2, sy: 2, blurFraction: 0.03 });
    const animation = pose({ blurFraction: 0.01 });
    expect(blurSigmaPx(transition, animation, 400)).toBeCloseTo(Math.hypot(0.03 * 400, 0.01 * 400 * 2), 9);
  });
});

describe("bar geometry matches the export", () => {
  test("two fixed ceil(H / 2) bars slide from off screen until they meet", () => {
    expect(barOffsets(0, 1920)).toEqual({ barHeight: 960, top: -960, bottom: 1920 });
    expect(barOffsets(0.5, 1920)).toEqual({ barHeight: 960, top: -480, bottom: 1440 });
    expect(barOffsets(1, 1920)).toEqual({ barHeight: 960, top: 0, bottom: 960 });
  });

  test("an odd height overlaps by a row, and close is clamped", () => {
    expect(barOffsets(1, 101)).toEqual({ barHeight: 51, top: 0, bottom: 50 });
    expect(barOffsets(2, 101)).toEqual(barOffsets(1, 101));
    expect(barOffsets(-1, 101)).toEqual(barOffsets(0, 101));
  });

  test("halves round away from zero, as FFmpeg's round()", () => {
    expect(barOffsets(0.5, 101).top).toBe(-26);
  });
});
