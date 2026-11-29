import { open } from "node:fs/promises";
import { evaluatePiece, type ImagePiece, imagePieceProblem, imageSourceKey } from "@narriflow/caption-scene";
import type { FrameRate } from "@narriflow/validators";
import { escapeFilterOptionValue } from "./ffmpeg-text";

/**
 * Motion Graphic images in the export (motion-graphics spec 2.6). An image piece is not ASS: FFmpeg
 * composites it over the graphic's `ass=` run with `overlay`. Every frame of the render's exact frame
 * grid inside the piece's window shows the pose `evaluatePiece` gives at that frame's presentation
 * time (k × den / num s), the instant the Studio paints for it, as the ASS writer does for vector pieces
 * (`exactFrameGrid`).
 *
 * The chain, per image piece:
 * 1. Pre-mask, once: the upload is decoded (first frame only), turned upright by its EXIF orientation
 *    (as browsers draw it), scaled to cover the largest size the
 *    piece is drawn at and cropped to it, centred (CSS `object-fit: cover`), and its alpha multiplied by
 *    the anti-aliased mask (an ellipse inscribed in the window, or a rounded rectangle). `loop` then
 *    repeats that one frame for each frame the piece is on screen, timed on the render's grid.
 * 2. Per frame, from the same keyframes: `scale` (eval=frame) to that frame's drawn size, then `pad`
 *    (centred) into a fixed canvas, because `overlay` keeps the size it was configured with, then a
 *    `crop` whose 0–1 px offset carries the parity of the position, since `overlay` snaps positions to
 *    the 4:2:0 chroma grid (even px): the image lands on the exact pixel either way.
 * 3. Opacity: one `colorchannelmixer` per run of equal partial opacity (in 1/255 steps, the alpha's own
 *    precision), enabled on those frames only.
 * 4. `overlay` at that frame's position, enabled on the piece's frames.
 * Values are piecewise constant over frames, written as balanced `if(lt(t,…))` trees keyed on time with
 * a half-frame margin: the image stream's frames sit half a frame early (so `overlay` never waits on a
 * frame its main frame's rounded timestamp has not reached), the main stream's frames on the grid.
 */

/** One frame of an image piece as composited: size, top-left and opacity, output px. */
export interface ImageOverlayFrame {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly alpha: number;
}

export interface MotionGraphicImageOverlay {
  readonly pieceId: string;
  /** `imageSourceKey` of the upload it draws. */
  readonly sourceKey: string;
  readonly rate: FrameRate;
  /** The first frame (index on the render's grid) it is drawn on; `frames[i]` is frame `firstFrame + i`. */
  readonly firstFrame: number;
  readonly frames: readonly ImageOverlayFrame[];
  /** The pre-masked picture: the largest drawn size, px. */
  readonly masked: { readonly width: number; readonly height: number };
  /** The mask at the pre-masked size: an inscribed ellipse, or a rounded rectangle of this corner radius, px. */
  readonly mask: "circle" | { readonly radius: number };
}

/** The overlay of one image piece on frames of exactly `rate`, or null when no frame draws it. */
export function imageOverlayOf(piece: ImagePiece, rate: FrameRate): MotionGraphicImageOverlay | null {
  const problem = imagePieceProblem(piece);
  if (problem) throw new Error(`motion_graphic_image_invalid: ${problem}`);
  const { numerator: n, denominator: d } = rate;
  const msAt = (frame: number) => (frame * d * 1000) / n;
  let first = Math.max(0, Math.floor((piece.fromMs * n) / (d * 1000)) - 1);
  while (msAt(first) < piece.fromMs) first++;
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const samples: { frame: number; drawn: boolean; scale: number; cx: number; cy: number; alpha: number }[] = [];
  for (let frame = first; msAt(frame) < piece.toMs; frame++) {
    const pose = evaluatePiece(piece, msAt(frame));
    const scale = Math.abs(pose.sx);
    const drawn = pose.visible && pose.o > 0.002 && scale >= 1e-4;
    // The window is centred on the anchor point, which sits `origin` (scaled) before the pivot.
    samples.push({ frame, drawn, scale, cx: pose.x - origin.dx * pose.sx, cy: pose.y - origin.dy * pose.sx, alpha: pose.o });
  }
  const from = samples.findIndex((sample) => sample.drawn);
  if (from === -1) return null;
  let to = samples.length - 1;
  while (!samples[to]!.drawn) to--;
  const shown = samples.slice(from, to + 1);
  const largest = Math.max(...shown.filter((sample) => sample.drawn).map((sample) => sample.scale));
  const masked = { width: Math.max(1, Math.ceil(piece.width * largest - 1e-6)), height: Math.max(1, Math.ceil(piece.height * largest - 1e-6)) };
  const frames = shown.map((sample): ImageOverlayFrame => {
    const exactWidth = piece.width * sample.scale;
    const exactHeight = piece.height * sample.scale;
    const width = Math.min(masked.width, Math.max(1, Math.round(exactWidth)));
    const height = Math.min(masked.height, Math.max(1, Math.round(exactHeight)));
    return {
      width,
      height,
      left: Math.round(sample.cx - width / 2),
      top: Math.round(sample.cy - height / 2),
      alpha: sample.drawn ? Math.min(1, sample.alpha) : 0,
    };
  });
  const maskScale = masked.width / piece.width;
  return {
    pieceId: piece.id,
    sourceKey: imageSourceKey(piece.source),
    rate,
    firstFrame: shown[0]!.frame,
    frames,
    masked,
    mask: piece.mask === "circle" ? "circle" : { radius: Math.min(piece.mask.radius * maskScale, masked.width / 2, masked.height / 2) },
  };
}

// ─── Orientation ─────────────────────────────────────────────────────────────

/**
 * The EXIF orientation (1–8) of a JPEG, WebP or PNG upload; 1 when it has none. Browsers draw an image
 * upright by this tag (CSS `image-orientation: from-image`, the default) and FFmpeg's image decoders
 * ignore it, so the export turns the picture the same way before masking it.
 */
export function exifOrientation(bytes: Uint8Array): number {
  const tiff = exifTiff(bytes);
  if (!tiff || tiff.length < 8) return 1;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!little && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return 1;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const ifd = view.getUint32(4, little);
  if (ifd + 2 > tiff.length) return 1;
  const count = view.getUint16(ifd, little);
  for (let at = 0; at < count; at++) {
    const entry = ifd + 2 + at * 12;
    if (entry + 12 > tiff.length) return 1;
    if (view.getUint16(entry, little) === 0x0112) {
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** The EXIF orientation of the image file at `path`, read from its first 256 KiB (where the tag lives); 1 when unreadable. */
export async function readExifOrientation(path: string): Promise<number> {
  try {
    const file = await open(path, "r");
    try {
      const buffer = new Uint8Array(256 * 1024);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return exifOrientation(buffer.subarray(0, bytesRead));
    } finally {
      await file.close();
    }
  } catch {
    return 1;
  }
}

/** The TIFF block of the image's EXIF data: a JPEG's APP1 "Exif", a WebP's EXIF chunk or a PNG's eXIf chunk. */
function exifTiff(bytes: Uint8Array): Uint8Array | null {
  const ascii = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let at = 2; at + 4 <= bytes.length; ) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1]!;
      if (marker === 0xda || marker === 0xd9) return null;
      const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
      if (marker === 0xe1 && ascii(at + 4, 6) === "Exif\0\0") return bytes.subarray(at + 10, at + 2 + length);
      at += 2 + length;
    }
    return null;
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    for (let at = 12; at + 8 <= bytes.length; ) {
      const size = bytes[at + 4]! | (bytes[at + 5]! << 8) | (bytes[at + 6]! << 16) | (bytes[at + 7]! << 24);
      if (ascii(at, 4) === "EXIF") {
        const data = bytes.subarray(at + 8, at + 8 + size);
        return ascii(at + 8, 6) === "Exif\0\0" ? data.subarray(6) : data;
      }
      at += 8 + size + (size % 2);
    }
    return null;
  }
  if (bytes[0] === 0x89 && ascii(1, 3) === "PNG") {
    for (let at = 8; at + 8 <= bytes.length; ) {
      const size = ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
      const type = ascii(at + 4, 4);
      if (type === "eXIf") return bytes.subarray(at + 8, at + 8 + size);
      if (type === "IDAT" || type === "IEND") return null;
      at += 12 + size;
    }
  }
  return null;
}

/** FFmpeg filters that turn a picture upright for an EXIF orientation. */
export function orientationFilters(orientation: number): string[] {
  switch (orientation) {
    case 2: return ["hflip"];
    case 3: return ["hflip", "vflip"];
    case 4: return ["vflip"];
    case 5: return ["transpose=cclock_flip"];
    case 6: return ["transpose=clock"];
    case 7: return ["transpose=clock_flip"];
    case 8: return ["transpose=cclock"];
    default: return [];
  }
}

// ─── Filters ─────────────────────────────────────────────────────────────────

const seconds = (value: number) => Number(value.toFixed(6)).toString();

/**
 * `values[i]` holds from `thresholds[i]` (inclusive; `thresholds[0]` unused) until the next threshold,
 * keyed on `t`: a balanced tree of `if(lt(t,…))`, so the nesting depth stays logarithmic.
 */
function stepExpression(thresholds: readonly number[], values: readonly number[]): string {
  const runs: { from: number; value: number }[] = [];
  values.forEach((value, at) => {
    if (runs.length === 0 || runs[runs.length - 1]!.value !== value) runs.push({ from: thresholds[at]!, value });
  });
  const tree = (low: number, high: number): string => {
    if (low === high) return String(runs[low]!.value);
    const mid = (low + high + 1) >> 1;
    return `if(lt(t,${seconds(runs[mid]!.from)}),${tree(low, mid - 1)},${tree(mid, high)})`;
  };
  return tree(0, runs.length - 1);
}

const odd = (value: number) => ((value % 2) + 2) % 2 === 1;

/**
 * Each frame's overlay position (even) and crop offset (0 or 1). The picture is centred in a pad 4 px larger
 * than the largest size (left edge `floor((W + 4 - width) / 2)`), and a crop 2 px larger than the largest
 * size is taken at the offset, so the picture lands exactly on `left`/`top` however `overlay` snaps.
 */
function placement(frames: readonly ImageOverlayFrame[], masked: { width: number; height: number }) {
  return frames.map((frame) => {
    const along = (start: number, size: number, largest: number) => {
      const padded = Math.floor((largest + 4 - size) / 2);
      const at = start - padded;
      return odd(at) ? { overlay: at + 1, crop: 1 } : { overlay: at, crop: 0 };
    };
    const x = along(frame.left, frame.width, masked.width);
    const y = along(frame.top, frame.height, masked.height);
    return { x: x.overlay, y: y.overlay, cropX: x.crop, cropY: y.crop };
  });
}

/** The pre-mask's alpha expression for `geq` (X, Y pixel indices; W, H the frame size). */
function maskAlpha(mask: MotionGraphicImageOverlay["mask"]): string {
  if (mask === "circle") {
    // Signed distance to the inscribed ellipse, approximated in units of its shorter radius (exact for a circle).
    return "alpha(X,Y)*clip((1-hypot((X+0.5-W/2)/(W/2),(Y+0.5-H/2)/(H/2)))*min(W,H)/2+0.5,0,1)";
  }
  const r = Number(mask.radius.toFixed(4));
  // Signed distance to a rounded rectangle of corner radius r.
  const qx = `(abs(X+0.5-W/2)-(W/2-${r}))`;
  const qy = `(abs(Y+0.5-H/2)-(H/2-${r}))`;
  return `alpha(X,Y)*clip(0.5-(hypot(max(${qx},0),max(${qy},0))+min(max(${qx},${qy}),0)-${r}),0,1)`;
}

/**
 * The filter graph parts compositing `overlay` (whose upload is the file `imagePath`, with its EXIF
 * `orientation`) over `source` into `output`. `label` names the image branch (unique in the graph).
 */
export function imageOverlayFilters(overlay: MotionGraphicImageOverlay, imagePath: string, source: string, output: string, label: string, orientation = 1): string[] {
  const { numerator: n, denominator: d } = overlay.rate;
  const frameSec = d / n;
  const count = overlay.frames.length;
  const k0 = overlay.firstFrame;
  const placed = placement(overlay.frames, overlay.masked);
  // The image stream's frame i is presented at (k0 + i - 0.5) frames: thresholds at whole frames between them.
  const imageThresholds = overlay.frames.map((_, at) => (k0 + at - 1) * frameSec);
  // The main stream's frame k at k frames: thresholds half a frame before each.
  const mainThresholds = overlay.frames.map((_, at) => (k0 + at - 0.5) * frameSec);
  const { width: mw, height: mh } = overlay.masked;
  const steps: string[] = [
    `movie=filename=${escapeFilterOptionValue(imagePath)}`,
    "trim=end_frame=1",
    ...orientationFilters(orientation),
    `scale=w=${mw}:h=${mh}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=w=${mw}:h=${mh}`,
    "format=rgba",
    `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='${maskAlpha(overlay.mask)}'`,
    `loop=loop=${count - 1}:size=1`,
    `settb=expr=${d}/${2 * n}`,
    `setpts=2*N+${2 * k0 - 1}`,
  ];
  if (overlay.frames.some((frame) => frame.width !== mw || frame.height !== mh)) {
    steps.push(`scale=w='${stepExpression(imageThresholds, overlay.frames.map((frame) => frame.width))}':h='${stepExpression(imageThresholds, overlay.frames.map((frame) => frame.height))}':eval=frame:flags=bicubic`);
  }
  // `pad` keeps `overlay`'s input one size whatever `scale` gave; `crop` (whose offsets may follow time) shifts the parity.
  steps.push(`pad=w=${mw + 4}:h=${mh + 4}:x=(ow-iw)/2:y=(oh-ih)/2:color=black@0:eval=frame`);
  steps.push(`crop=w=${mw + 2}:h=${mh + 2}:x='${stepExpression(imageThresholds, placed.map((at) => at.cropX))}':y='${stepExpression(imageThresholds, placed.map((at) => at.cropY))}':exact=1`);
  // One opacity filter per run of frames with the same partial opacity, enabled only on them. Opacity is
  // quantised to the 8-bit alpha it ends up as, so a near-opaque frame costs no filter.
  const quantised = overlay.frames.map((frame) => Math.round(frame.alpha * 255) / 255);
  for (let at = 0; at < count; ) {
    let end = at;
    while (end + 1 < count && quantised[end + 1] === quantised[at]) end++;
    const alpha = quantised[at]!;
    if (alpha < 1) steps.push(`colorchannelmixer=aa=${Number(alpha.toFixed(6))}:enable='between(t,${seconds((k0 + at - 1) * frameSec)},${seconds((k0 + end) * frameSec)})'`);
    at = end + 1;
  }
  const x = stepExpression(mainThresholds, placed.map((at) => at.x));
  const y = stepExpression(mainThresholds, placed.map((at) => at.y));
  const enable = `between(t,${seconds((k0 - 0.5) * frameSec)},${seconds((k0 + count - 0.5) * frameSec)})`;
  return [
    `${steps.join(",")}${label}`,
    `${source}${label}overlay=x='${x}':y='${y}':eval=frame:eof_action=pass:enable='${enable}'${output}`,
  ];
}
