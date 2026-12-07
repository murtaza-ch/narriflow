/**
 * The only GIF code in the product (plan D4, "Animated images: one decoder, one
 * timeline, one schedule"). Validation, the Studio player and the export all
 * import it, so preview and export show the same frame at every output frame.
 *
 * Runs in Bun, Node and browser workers: typed arrays only, no host APIs.
 */
import { type Frame, GifReader } from "omggif";

export const ANIMATED_IMAGE_LIMITS = {
  maxSidePx: 2048,
  minFrames: 2,
  maxFrames: 1000,
  minLoopMs: 100,
  maxLoopMs: 60_000,
  maxDecodedPixels: 64_000_000,
} as const;

export type AnimatedImageErrorCode =
  | "malformed"
  | "too_large"
  | "too_many_frames"
  | "loop_out_of_range"
  | "too_heavy";

export class AnimatedImageError extends Error {
  readonly code: AnimatedImageErrorCode;

  constructor(code: AnimatedImageErrorCode, message: string) {
    super(message);
    this.name = "AnimatedImageError";
    this.code = code;
  }
}

export interface AnimatedImageInfo {
  width: number;
  height: number;
  frameCount: number;
  /** Start of each frame within one loop. */
  startsMs: readonly number[];
  /** One loop. */
  durationMs: number;
}

export interface AnimatedImage {
  info: AnimatedImageInfo;
  /** The fully composited RGBA picture of frame `index`, width * height * 4 bytes. The buffer is the caller's to keep. */
  frame(index: number): Uint8ClampedArray;
}

export interface FrameRate {
  numerator: number;
  denominator: number;
}

/** Parses the structure without allocating the picture. Throws `malformed` only. A one-frame GIF is valid here. */
export function openAnimatedImage(bytes: Uint8Array): AnimatedImage {
  let reader: GifReader;
  try {
    reader = new GifReader(bytes);
  } catch (error) {
    throw new AnimatedImageError(
      "malformed",
      `Not a readable GIF: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const { width, height } = reader;
  const frameCount = reader.numFrames();
  if (width === 0 || height === 0 || frameCount === 0) {
    throw new AnimatedImageError("malformed", "The GIF has no picture.");
  }

  const frames: Frame[] = [];
  for (let index = 0; index < frameCount; index += 1) {
    frames.push(reader.frameInfo(index));
  }
  resetControlsOfFramesWithoutTheirOwn(bytes, frames);

  const startsMs: number[] = [];
  let durationMs = 0;
  for (const frame of frames) {
    if (frame.x + frame.width > width || frame.y + frame.height > height) {
      throw new AnimatedImageError("malformed", "A frame lies outside the GIF's picture.");
    }
    if (frame.palette_offset === null) {
      throw new AnimatedImageError("malformed", "A frame has no colour table.");
    }
    startsMs.push(durationMs);
    durationMs += (frame.delay < 2 ? 10 : frame.delay) * 10;
  }

  // Allocated on the first frame() call, so callers can reject the info (a tiny file may declare a
  // 65535 × 65535 screen) before paying for the picture.
  let canvas: Uint8ClampedArray | null = null;
  let drawn = -1;
  let beforeDrawn: Uint8ClampedArray | null = null;

  function drawNext(canvas: Uint8ClampedArray): void {
    const index = drawn + 1;
    const previous = frames[index - 1];
    if (previous?.disposal === 2) {
      for (let y = previous.y; y < previous.y + previous.height; y += 1) {
        const rowStart = (y * width + previous.x) * 4;
        canvas.fill(0, rowStart, rowStart + previous.width * 4);
      }
    } else if (previous?.disposal === 3 && beforeDrawn) {
      canvas.set(beforeDrawn);
    }
    beforeDrawn = frames[index]!.disposal === 3 ? canvas.slice() : null;
    reader.decodeAndBlitFrameRGBA(index, canvas);
    drawn = index;
  }

  return {
    info: { width, height, frameCount, startsMs, durationMs },
    frame(index) {
      if (!Number.isInteger(index) || index < 0 || index >= frameCount) {
        throw new RangeError(`Frame ${index} is not in 0..${frameCount - 1}.`);
      }
      canvas ??= new Uint8ClampedArray(width * height * 4);
      if (index < drawn) {
        canvas.fill(0);
        drawn = -1;
        beforeDrawn = null;
      }
      while (drawn < index) drawNext(canvas);
      return canvas.slice();
    },
  };
}

/**
 * A Graphic Control Extension applies to the one image after it. omggif keeps
 * the last one's delay, disposal and transparency for every later image that
 * has none, so walk the extensions before each image and reset those frames.
 * The structure has already been accepted by omggif, so the walk stays in bounds.
 */
function resetControlsOfFramesWithoutTheirOwn(bytes: Uint8Array, frames: Frame[]): void {
  const screenFlags = bytes[10]!;
  let cursor = 13 + (screenFlags & 0x80 ? 3 << ((screenFlags & 0x7) + 1) : 0);
  for (const frame of frames) {
    const descriptorStart =
      frame.data_offset - (frame.has_local_palette ? frame.palette_size! * 3 : 0) - 10;
    let hasControl = false;
    while (cursor < descriptorStart) {
      if (bytes[cursor] !== 0x21) {
        throw new AnimatedImageError("malformed", "Unexpected block before a frame.");
      }
      if (bytes[cursor + 1] === 0xf9) hasControl = true;
      cursor += 2;
      while (bytes[cursor]! !== 0) cursor += bytes[cursor]! + 1;
      cursor += 1;
    }
    if (!hasControl) {
      // decodeAndBlitFrameRGBA reads transparency from this same object.
      frame.delay = 0;
      frame.disposal = 0;
      frame.transparent_index = null;
    }
    cursor = frame.data_offset + frame.data_length;
  }
}

/** Throws the first limit the info breaks, in the order of the code list. */
export function assertAnimatedImageLimits(info: AnimatedImageInfo): void {
  const limits = ANIMATED_IMAGE_LIMITS;
  if (info.width > limits.maxSidePx || info.height > limits.maxSidePx) {
    throw new AnimatedImageError(
      "too_large",
      `The GIF is ${info.width} × ${info.height} px; the largest side allowed is ${limits.maxSidePx} px.`,
    );
  }
  if (info.frameCount > limits.maxFrames) {
    throw new AnimatedImageError(
      "too_many_frames",
      `The GIF has ${info.frameCount} frames; at most ${limits.maxFrames} are allowed.`,
    );
  }
  if (info.durationMs < limits.minLoopMs || info.durationMs > limits.maxLoopMs) {
    throw new AnimatedImageError(
      "loop_out_of_range",
      `The GIF loops every ${info.durationMs} ms; it must loop every ${limits.minLoopMs} ms to ${limits.maxLoopMs} ms.`,
    );
  }
  if (info.width * info.height * info.frameCount > limits.maxDecodedPixels) {
    throw new AnimatedImageError(
      "too_heavy",
      `The GIF decodes to more than ${limits.maxDecodedPixels} pixels.`,
    );
  }
}

/** The frame shown at `mediaUs` (integer microseconds, any sign) of an endless loop. */
export function animatedFrameIndexAt(info: AnimatedImageInfo, mediaUs: number): number {
  if (!Number.isSafeInteger(mediaUs)) {
    throw new RangeError(`Media time ${mediaUs} is not a whole number of microseconds.`);
  }
  const loopUs = info.durationMs * 1000;
  const timeUs = ((mediaUs % loopUs) + loopUs) % loopUs;
  let low = 0;
  let high = info.startsMs.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (info.startsMs[middle]! * 1000 <= timeUs) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Seconds to integer microseconds. The Studio preview's only way to turn the playhead into `compositionUs`. */
export function compositionUsFromSeconds(tSec: number): number {
  return Math.round(tSec * 1e6);
}

/**
 * The one time conversion from composition time to the GIF's media time,
 * shared by the export schedule and the Studio preview. Quantise each time,
 * then add integers: never add seconds first.
 */
export function animatedMediaUs(input: {
  sourceStartSec: number;
  activeStartSec: number;
  compositionUs: number;
}): number {
  return (
    compositionUsFromSeconds(input.sourceStartSec) +
    input.compositionUs -
    compositionUsFromSeconds(input.activeStartSec)
  );
}

/** Output frame `m`'s time at `frameRate`, `m * den / num` seconds rounded half up to whole microseconds. */
export function outputFrameTimeUs(frameRate: FrameRate, m: number): number {
  const { numerator, denominator } = frameRate;
  if (
    !Number.isSafeInteger(numerator) ||
    !Number.isSafeInteger(denominator) ||
    numerator <= 0 ||
    denominator <= 0
  ) {
    throw new RangeError(`Frame rate ${numerator}/${denominator} is not a positive ratio.`);
  }
  const doubled = 2 * m * denominator * 1_000_000;
  if (!Number.isSafeInteger(m) || m < 0 || !Number.isSafeInteger(doubled + numerator)) {
    throw new RangeError(`Output frame ${m} is out of range at ${numerator}/${denominator}.`);
  }
  return Math.floor((doubled + numerator) / (2 * numerator));
}

/** Which frame each output frame of an export shows. */
export function animatedFrameSchedule(
  info: AnimatedImageInfo,
  range: {
    activeStartSec: number;
    activeEndSec: number;
    sourceStartSec: number;
    frameRate: FrameRate;
  },
): { firstOutputFrame: number; frameIndexes: number[] } {
  const { frameRate } = range;
  const startUs = compositionUsFromSeconds(range.activeStartSec);
  const endUs = compositionUsFromSeconds(range.activeEndSec);
  // An estimate at least one frame early, then step to the first frame at or after the start.
  let m = Math.max(
    0,
    Math.floor((startUs * frameRate.numerator) / (frameRate.denominator * 1_000_000)) - 1,
  );
  while (outputFrameTimeUs(frameRate, m) < startUs) m += 1;
  const firstOutputFrame = m;
  const frameIndexes: number[] = [];
  for (let timeUs = outputFrameTimeUs(frameRate, m); timeUs < endUs; ) {
    frameIndexes.push(
      animatedFrameIndexAt(
        info,
        animatedMediaUs({
          sourceStartSec: range.sourceStartSec,
          activeStartSec: range.activeStartSec,
          compositionUs: timeUs,
        }),
      ),
    );
    m += 1;
    timeUs = outputFrameTimeUs(frameRate, m);
  }
  return { firstOutputFrame, frameIndexes };
}
