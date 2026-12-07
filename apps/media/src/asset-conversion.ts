import { AnimatedImageError, openAnimatedImage } from "@narriflow/composition-plan/animated-image";
import type sharpModule from "sharp";
import { checkSvgPolicy } from "./svg-policy";

type Sharp = typeof sharpModule;

/** Plan D3: the PNG an SVG or a still GIF is stored as. `maxPngBytes` is `ASSET_LIBRARY_CONVERTED_MAX_BYTES`. */
export const CONVERSION_LIMITS = {
  svgLongSidePx: 4096,
  /** The largest area an SVG may declare (sharp reads it from the metadata, at 72 dpi). The render is resized to `svgLongSidePx`, so this admits a size, not a raster. */
  svgMaxDeclaredPixels: 16_384 * 16_384,
  maxPngBytes: 32 * 1024 ** 2,
  maxPixels: 40_000_000,
} as const;
/** The largest side the evidence schema accepts. */
const MAX_SIDE_PX = 16_384;

export interface ConversionOptions {
  /** Tests inject smaller caps. */
  limits?: Partial<Pick<typeof CONVERSION_LIMITS, "maxPngBytes" | "maxPixels">>;
  /** Tests inject a spy to prove sharp is never reached. */
  sharp?: Sharp;
}

/** The stored PNG and the RGBA pixels it encodes (the library tile is drawn from the same pixels). */
export interface ConvertedImage { png: Buffer; rgba: Buffer; width: number; height: number }

async function loadSharp(options: ConversionOptions) { return options.sharp ?? (await import("sharp")).default; }

async function encodePng(sharp: Sharp, rgba: Buffer, width: number, height: number, options: ConversionOptions, failure: string): Promise<ConvertedImage> {
  const limits = { ...CONVERSION_LIMITS, ...options.limits };
  if (width * height > limits.maxPixels || width > MAX_SIDE_PX || height > MAX_SIDE_PX) throw new Error(failure);
  let png: Buffer;
  // Same pixels and settings give the same bytes: publication dedupes converted files by the PNG's hash.
  try { png = await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer(); }
  catch { throw new Error(failure); }
  if (png.length > limits.maxPngBytes) throw new Error(failure);
  return { png, rgba, width, height };
}

/**
 * Checks the subset first (`checkSvgPolicy`), then renders the in-memory bytes (no path, so no base URL) at 4096 px on
 * the long side. sharp's resize renders the vector at the target scale in one step, so absolute units (mm, in) scale once
 * and the render costs the output's pixels. `limitInputPixels` bounds the SVG's declared size at 72 dpi.
 */
export async function convertSvgToPng(bytes: Uint8Array, options: ConversionOptions = {}): Promise<ConvertedImage> {
  const policy = checkSvgPolicy(bytes);
  if (!policy.ok) throw new Error(policy.code);
  const sharp = await loadSharp(options);
  const side = CONVERSION_LIMITS.svgLongSidePx;
  let rendered: { data: Buffer; info: { width: number; height: number; channels: number } };
  try {
    rendered = await sharp(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { limitInputPixels: CONVERSION_LIMITS.svgMaxDeclaredPixels, unlimited: false })
      .resize(side, side, { fit: "inside" }).ensureAlpha().raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true });
  } catch { throw new Error("visual_asset_svg_unsupported"); }
  const { width, height, channels } = rendered.info;
  if (channels !== 4 || width < 2 || height < 2) throw new Error("visual_asset_svg_unsupported");
  return encodePng(sharp, rendered.data, width, height, options, "visual_asset_svg_unsupported");
}

/** A one-frame GIF's frame 0, composited by the shared decoder, as PNG. Animated GIFs are ticket 27's. */
export async function convertStillGif(bytes: Uint8Array, options: ConversionOptions = {}): Promise<ConvertedImage> {
  let image: ReturnType<typeof openAnimatedImage>;
  try { image = openAnimatedImage(bytes); }
  catch (error) { if (error instanceof AnimatedImageError) throw new Error("visual_asset_probe_failed"); throw error; }
  const { width, height, frameCount } = image.info;
  if (frameCount > 1) throw new Error("visual_asset_gif_unsupported");
  const limits = { ...CONVERSION_LIMITS, ...options.limits };
  // Refused before decoding, so an oversized frame never allocates its pixels.
  if (width * height > limits.maxPixels || width > MAX_SIDE_PX || height > MAX_SIDE_PX) throw new Error("visual_asset_gif_unsupported");
  if (width < 2 || height < 2) throw new Error("visual_asset_probe_failed");
  let frame: Uint8ClampedArray;
  try { frame = image.frame(0); }
  catch { throw new Error("visual_asset_probe_failed"); }
  return encodePng(await loadSharp(options), Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength), width, height, options, "visual_asset_gif_unsupported");
}
