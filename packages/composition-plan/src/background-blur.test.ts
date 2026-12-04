import { describe, expect, test } from "bun:test";
import {
  BACKGROUND_BLUR_MAX_SIGMA_RATIO,
  compositionBackgroundBlurSigmaPx,
} from "./background-blur";

describe("compositionBackgroundBlurSigmaPx", () => {
  test("scales the amount by the canvas's short side", () => {
    expect(compositionBackgroundBlurSigmaPx(30, { width: 1080, height: 1920 })).toBe(49);
    expect(compositionBackgroundBlurSigmaPx(30, { width: 1920, height: 1080 })).toBe(49);
    expect(compositionBackgroundBlurSigmaPx(100, { width: 1080, height: 1080 })).toBe(
      Math.round(BACKGROUND_BLUR_MAX_SIGMA_RATIO * 1080),
    );
    expect(compositionBackgroundBlurSigmaPx(0, { width: 1080, height: 1920 })).toBe(0);
  });

  test("keeps the same look at a smaller output size", () => {
    const full = compositionBackgroundBlurSigmaPx(60, { width: 1080, height: 1920 });
    const half = compositionBackgroundBlurSigmaPx(60, { width: 540, height: 960 });
    expect(Math.abs(full / 2 - half)).toBeLessThanOrEqual(0.5);
  });

  test("rejects amounts outside 0–100 and empty canvases", () => {
    for (const amount of [-1, 101, Number.NaN]) {
      expect(() =>
        compositionBackgroundBlurSigmaPx(amount, { width: 1080, height: 1920 }),
      ).toThrow("invalid_composition_background_blur");
    }
    expect(() => compositionBackgroundBlurSigmaPx(30, { width: 0, height: 1920 })).toThrow(
      "invalid_composition_background_blur",
    );
  });
});
