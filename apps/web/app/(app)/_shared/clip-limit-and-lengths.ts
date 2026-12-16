import {
  type ClipLengthRange,
  clipLengthsExceedSource,
  type ContentPack,
  EXPLICIT_CLIP_LENGTH_RANGES,
  type ExplicitClipLengthRange,
} from "@narriflow/validators";

/** The clip limit and the clip lengths in words, and the rules their controls follow. */

export const CLIP_LENGTH_LABELS: Record<ClipLengthRange, string> = {
  auto: "Auto",
  under_30s: "<30s",
  "30_to_59s": "30–59s",
  "60_to_89s": "60–89s",
  "90s_to_3m": "90s–3m",
  "3_to_5m": "3–5m",
  "5_to_10m": "5–10m",
  "10_to_15m": "10–15m",
};

/** "up to 10 clips" inside a sentence; Auto has no number, so it reads "all good clips". */
export function clipLimitPhrase(maxClips: ContentPack["maxClips"]): string {
  return maxClips === null ? "all good clips" : `up to ${maxClips} clip${maxClips === 1 ? "" : "s"}`;
}

/** The same on its own, as a label: "Up to 10 clips". */
export function clipLimitLabel(maxClips: ContentPack["maxClips"]): string {
  const phrase = clipLimitPhrase(maxClips);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** "30–59s, 60–89s", or null for Auto, which has no length to name. */
export function clipLengthsLabel(ranges: readonly ClipLengthRange[]): string | null {
  return ranges.includes("auto") ? null : ranges.map((range) => CLIP_LENGTH_LABELS[range]).join(", ");
}

/** What a generation makes, in a line: "Up to 10 clips · 30–59s", or "Captions only". */
export function generationLabel(pack: Pick<ContentPack, "mode" | "maxClips" | "clipLengthRanges">): string {
  if (pack.mode === "caption_only") return "Captions only";
  return [clipLimitLabel(pack.maxClips), clipLengthsLabel(pack.clipLengthRanges)].filter(Boolean).join(" · ");
}

/** The chosen lengths after one chip is pressed: a length turns Auto off, and clearing the last one on show turns it back on. */
export function toggleClipLength(ranges: readonly ClipLengthRange[], pressed: ClipLengthRange, videoSec: number | null = null): ClipLengthRange[] {
  if (pressed === "auto") return ["auto"];
  const next = EXPLICIT_CLIP_LENGTH_RANGES.filter((range) => (range === pressed ? !ranges.includes(range) : ranges.includes(range)));
  return next.some((range) => !clipLengthsTooLong([range], videoSec)) ? next : ["auto"];
}

/** Seconds of the source an import processes, or null while its length isn't known. A source that reports 0 has not been measured. */
export function processedSeconds(
  sourceDurationSec: number | null,
  range: { processingStartSec: number | null; processingEndSec: number | null },
): number | null {
  if (!sourceDurationSec && range.processingEndSec === null) return null;
  const end = Math.min(range.processingEndSec ?? Number.POSITIVE_INFINITY, sourceDurationSec || Number.POSITIVE_INFINITY);
  return end - (range.processingStartSec ?? 0);
}

/** Present when the settings form's clip lengths don't fit the chosen part of the video. */
export const CLIP_LENGTHS_TOO_LONG_FIELD = "clipLengthsTooLong";

/** Whether a video of this length is too short for every one of these clip lengths. Auto always fits, and so does a video of unknown length. */
export function clipLengthsTooLong(ranges: readonly ClipLengthRange[], videoSec: number | null): boolean {
  return (
    videoSec !== null &&
    clipLengthsExceedSource(
      { clipLengthRanges: ranges, processingStartSec: null, processingEndSec: null },
      { durationSec: videoSec, probeDurationSec: null },
    )
  );
}

/** The lengths a video has room for. A chosen one it has no room for is left out, as the run leaves it out; it stays in the
 * settings, so a longer part of the video brings it back. */
export function offeredClipLengths(videoSec: number | null): ExplicitClipLengthRange[] {
  return EXPLICIT_CLIP_LENGTH_RANGES.filter((range) => !clipLengthsTooLong([range], videoSec));
}

/** The chosen lengths a run on this video can deliver. When none fits nothing is left out: the warning names the choice. */
export function clipLengthsThatFit(ranges: readonly ClipLengthRange[], videoSec: number | null): readonly ClipLengthRange[] {
  const fitting = ranges.filter((range) => !clipLengthsTooLong([range], videoSec));
  return fitting.length > 0 ? fitting : ranges;
}
