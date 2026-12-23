import { z } from "zod";

/** A frame rate as the exact fraction editors count with: 30000/1001 is
 * 29.97 fps, never 29.97. */
export const frameRateSchema = z.strictObject({
  numerator: z.number().int().positive(),
  denominator: z.number().int().positive(),
});
export type FrameRate = z.infer<typeof frameRateSchema>;

/** A timecode label as ffprobe reports an embedded start timecode: a `;`
 * before the frames marks drop-frame. */
export const SOURCE_TIMECODE_PATTERN = /^\d{2}:\d{2}:\d{2}[:;]\d{2,3}$/;

/** Complete header facts from the worker's sole ffprobe parser. Null means the
 * container/codec did not report the fact. Sample evidence is bounded and is
 * deliberately not persisted as proof of a full decode. */
const nullableNumber = z.number().finite().nullable();
const nullableInteger = z.number().int().safe().nullable();
const nullableText = z.string().max(256).nullable();
const streamFacts = {
  index: z.number().int().nonnegative(),
  codec: nullableText,
  profile: nullableText,
  timeBase: frameRateSchema.nullable(),
  startPts: nullableInteger,
  startTimeSec: nullableNumber,
  durationTs: nullableInteger,
  durationSec: z.number().nonnegative().nullable(),
  endTimeSec: nullableNumber,
  frameCount: z.number().int().nonnegative().safe().nullable(),
  bitRate: z.number().nonnegative().nullable(),
};

export const mediaFactsSchema = z.strictObject({
  format: z.strictObject({
    name: nullableText,
    startTimeSec: nullableNumber,
    durationSec: z.number().nonnegative().nullable(),
    sizeBytes: z.number().int().nonnegative().safe().nullable(),
    bitRate: z.number().nonnegative().nullable(),
  }),
  attachedPictureCount: z.number().int().nonnegative(),
  videos: z.array(z.strictObject({
    ...streamFacts,
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
    codedWidth: z.number().int().positive().nullable(),
    codedHeight: z.number().int().positive().nullable(),
    displayWidth: z.number().positive().nullable(),
    displayHeight: z.number().positive().nullable(),
    sampleAspectRatio: frameRateSchema.nullable(),
    displayMatrix: z.array(z.number().int().min(-2147483648).max(2147483647)).length(9).nullable(),
    // Matches ffprobe/libavutil: counterclockwise degrees. A reflection's
    // orientation must be read from the full matrix, not from this angle alone.
    rotationDeg: nullableNumber,
    reflected: z.boolean().nullable(),
    avgFrameRate: frameRateSchema.nullable(),
    rFrameRate: frameRateSchema.nullable(),
    pixelFormat: nullableText,
    colorRange: nullableText,
    colorSpace: nullableText,
    colorTransfer: nullableText,
    colorPrimaries: nullableText,
    chromaLocation: nullableText,
    fieldOrder: nullableText,
    masteringDisplay: z.strictObject({
      redX: nullableNumber, redY: nullableNumber,
      greenX: nullableNumber, greenY: nullableNumber,
      blueX: nullableNumber, blueY: nullableNumber,
      whitePointX: nullableNumber, whitePointY: nullableNumber,
      minLuminance: nullableNumber, maxLuminance: nullableNumber,
    }).nullable(),
    contentLight: z.strictObject({ maxContent: nullableNumber, maxAverage: nullableNumber }).nullable(),
    dolbyVision: z.strictObject({
      profile: nullableInteger, level: nullableInteger,
      rpuPresent: z.boolean(), enhancementLayerPresent: z.boolean(), baseLayerPresent: z.boolean(),
      baseLayerSignalCompatibilityId: nullableInteger,
    }).nullable(),
  })),
  audios: z.array(z.strictObject({
    ...streamFacts,
    sampleRate: z.number().int().positive().nullable(),
    channels: z.number().int().positive().nullable(),
    channelLayout: nullableText,
    sampleFormat: nullableText,
    initialPadding: z.number().int().nonnegative().nullable(),
    trailingPadding: z.number().int().nonnegative().nullable(),
  })),
});
export type MediaFacts = z.infer<typeof mediaFactsSchema>;

/** What a Project's source file is, measured once at ingest: the facts a
 * timeline for an editor must repeat exactly. `video` is null for audio-only
 * sources, and `startTimecode` is null when the file carries none (it then
 * starts at 00:00:00:00). */
export const sourceProbeSchema = z.strictObject({
  durationSec: z.number().positive(),
  // Timeline-only callers can supply the minimal probe. Cache reuse requires
  // these complete facts; absence is never evidence of an identity transform.
  facts: mediaFactsSchema.optional(),
  video: z.strictObject({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    frameRate: frameRateSchema,
    startTimecode: z.string().regex(SOURCE_TIMECODE_PATTERN).nullable(),
  }).nullable(),
  audio: z.strictObject({
    sampleRate: z.number().int().positive(),
    channels: z.number().int().positive(),
  }).nullable(),
});
export type SourceProbe = z.infer<typeof sourceProbeSchema>;

/** The rates timelines are cut at: the film, PAL, NTSC, and high-frame-rate
 * standards editors share. */
const STANDARD_FRAME_RATES: readonly FrameRate[] = [
  { numerator: 24000, denominator: 1001 },
  { numerator: 24, denominator: 1 },
  { numerator: 25, denominator: 1 },
  { numerator: 30000, denominator: 1001 },
  { numerator: 30, denominator: 1 },
  { numerator: 48000, denominator: 1001 },
  { numerator: 48, denominator: 1 },
  { numerator: 50, denominator: 1 },
  { numerator: 60000, denominator: 1001 },
  { numerator: 60, denominator: 1 },
];

// 23.976 and 24 differ by 0.1%; a measured rate within a fifth of that is the
// standard one, however it was rounded (23.98, 29.97003, 30000/1001).
const STANDARD_RATE_TOLERANCE = 0.0002;

/** The standard fraction a measured rate was meant to be, or null when it
 * matches none (variable-rate video, odd rates like 12.5 or 90000). */
export function standardFrameRate(fps: number): FrameRate | null {
  if (!Number.isFinite(fps) || fps <= 0) return null;
  const nearest = STANDARD_FRAME_RATES.reduce((best, rate) =>
    Math.abs(rate.numerator / rate.denominator - fps) < Math.abs(best.numerator / best.denominator - fps) ? rate : best);
  return Math.abs(nearest.numerator / nearest.denominator - fps) / fps <= STANDARD_RATE_TOLERANCE ? nearest : null;
}

/** Under half a frame of drift over the longest Editor Package. */
const TIMELINE_RATE_TOLERANCE = 0.00002;

/**
 * A rate as an editor timeline (FCP7 XML) names it: whole frames per second, or that over 1.001. Null for a rate it
 * cannot name, such as 12.5: its layers would drift from the sound.
 */
export function timelineFrameRate(rate: FrameRate): { timebase: number; ntsc: boolean } | null {
  const fps = rate.numerator / rate.denominator;
  const timebase = Math.max(1, Math.round(fps));
  const near = (named: number) => Math.abs(fps / named - 1) <= TIMELINE_RATE_TOLERANCE;
  if (near(timebase)) return { timebase, ntsc: false };
  return near((timebase * 1000) / 1001) ? { timebase, ntsc: true } : null;
}

/** Base and average rates this far apart (relative) put a video clock in question. */
export const VIDEO_CLOCK_DISAGREEMENT_RATIO = 0.01;
/** No constant-rate source reports a base rate above this; ffprobe guesses
 *  90000/1 or 1000/1 for variable-rate files. */
export const MAX_PLAUSIBLE_BASE_FPS = 240;
/** The rates a variable source may be normalized to, ascending. */
const NORMALIZED_RATES: readonly FrameRate[] = [
  { numerator: 15, denominator: 1 },
  { numerator: 24000, denominator: 1001 },
  { numerator: 24, denominator: 1 },
  { numerator: 25, denominator: 1 },
  { numerator: 30000, denominator: 1001 },
  { numerator: 30, denominator: 1 },
  { numerator: 50, denominator: 1 },
  { numerator: 60000, denominator: 1001 },
  { numerator: 60, denominator: 1 },
];
const NOT_BELOW_TOLERANCE = 0.01;
const FALLBACK_RENDER_RATE: FrameRate = { numerator: 30, denominator: 1 };

/** The constant rate for a variable source: its measured average snapped to
 *  the smallest standard rate that is not below it (within 1%), so no motion
 *  is dropped and platforms see a rate they expect. An average that already is
 *  a standard rate is kept exactly. Above 60 is 60/1, below 15 is 15/1, and an
 *  unknown average is 30/1. */
export function chooseConstantFrameRate(average: FrameRate | null): FrameRate {
  if (!average) return FALLBACK_RENDER_RATE;
  const fps = average.numerator / average.denominator;
  if (!(fps > 0)) return FALLBACK_RENDER_RATE;
  const rateOf = (rate: FrameRate) => rate.numerator / rate.denominator;
  const exact = NORMALIZED_RATES.find((rate) => Math.abs(rateOf(rate) - fps) / fps <= STANDARD_RATE_TOLERANCE);
  if (exact) return exact;
  return NORMALIZED_RATES.find((rate) => rateOf(rate) * (1 + NOT_BELOW_TOLERANCE) >= fps) ?? NORMALIZED_RATES[NORMALIZED_RATES.length - 1]!;
}

/**
 * The rate a render of this source is delivered at, read from its stored probe, so the Studio plans
 * Scene Styles on the export's frame grid. It is the worker's `renderOutputFrameRate` without the
 * packet read: the base rate, or `chooseConstantFrameRate(average)` for an impossible base rate.
 * Where the two header rates disagree and the base rate is plausible, the worker reads packet
 * timestamps, which are not stored, and normalizes a stream they show to be variable; for that
 * stream alone this is its base rate while the export uses the normalized one. 30/1 without video.
 */
export function renderFrameRate(probe: SourceProbe | null): FrameRate {
  const video = probe?.facts?.videos[0];
  if (!video) return probe?.video?.frameRate ?? FALLBACK_RENDER_RATE;
  const base = video.rFrameRate;
  if (!base) return FALLBACK_RENDER_RATE;
  const fps = base.numerator / base.denominator;
  const average = video.avgFrameRate;
  const agree = average !== null && Math.abs(average.numerator / average.denominator - fps) <= fps * VIDEO_CLOCK_DISAGREEMENT_RATIO;
  return agree || fps <= MAX_PLAUSIBLE_BASE_FPS ? base : chooseConstantFrameRate(average);
}
