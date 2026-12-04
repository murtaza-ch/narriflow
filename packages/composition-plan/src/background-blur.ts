/** A blurred, cover-fit copy of the scene's own source video, drawn as the
 * background behind the scene's layers. Studio preview (CSS `blur()`) and the
 * FFmpeg export (`gblur`) both read this one number, in output pixels. */
export interface CompositionBackgroundBlur {
  /** Gaussian standard deviation in output-canvas pixels. 0 = no blur. */
  readonly sigmaPx: number;
}

/** Amount 100 blurs with a sigma of this share of the canvas's short side.
 * The default amount 30 then gives ≈49 px on a 1080-wide canvas, which keeps
 * only broad colour areas of the footage, as OpusClip's Fit backdrop does. */
export const BACKGROUND_BLUR_MAX_SIGMA_RATIO = 0.15;

/** Turns the user's blur amount (0–100) into the plan's sigma for one canvas,
 * so the blur looks the same at every output size. */
export function compositionBackgroundBlurSigmaPx(
  amount: number,
  canvas: { readonly width: number; readonly height: number },
): number {
  if (
    !Number.isFinite(amount) ||
    amount < 0 ||
    amount > 100 ||
    !Number.isFinite(canvas.width) ||
    !Number.isFinite(canvas.height) ||
    canvas.width <= 0 ||
    canvas.height <= 0
  ) {
    throw new Error("invalid_composition_background_blur");
  }
  return Math.round(
    (amount / 100) *
      BACKGROUND_BLUR_MAX_SIGMA_RATIO *
      Math.min(canvas.width, canvas.height),
  );
}
