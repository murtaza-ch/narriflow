/** Reads FFmpeg's `-progress pipe:1` stream (`key=value` lines) while it
 *  runs, and reports the encoded share of `durationSec` (0 to 1) at each
 *  `out_time_us`. A line split across chunks is joined before it is read. */
export function ffmpegProgressReader(durationSec: number, report: (share: number) => void): (chunk: Buffer) => void {
  let pending = "";
  return (chunk) => {
    const lines = (pending + chunk.toString("latin1")).split("\n");
    // The last piece has no newline yet. A runaway line is never one we read.
    pending = (lines.pop() ?? "").slice(-256);
    if (!(Number.isFinite(durationSec) && durationSec > 0)) return;
    for (const line of lines) {
      const match = /^out_time_us=(\d+)\r?$/.exec(line);
      if (match) report(Math.min(1, Number(match[1]) / 1_000_000 / durationSec));
    }
  };
}

/** An output's percent once it is encoded, and once it is checked; saving it is the rest.
 *  Measured on an 85 s 4K export: 229 s, 50 s and 23 s. */
const ENCODED = 80;
const CHECKED = 95;

/** An output's place among the attempt's assigned outputs. */
export interface OutputPlace { index: number; count: number }

const attemptPercent = ({ index, count }: OutputPlace, percent: number) => (100 * index + percent) / count;

/** What an encode adds to report its percent: FFmpeg's `-progress pipe:1`
 *  stream, which only writes key=value lines to a stdout no encode here uses,
 *  and its reader. */
export function ffmpegEncodeProgress(progress: OutputPlace & { durationSec: number }, report: (percent: number) => void) {
  return {
    args: (args: readonly string[]) => ["-progress", "pipe:1", ...args],
    onStdout: ffmpegProgressReader(progress.durationSec, share => report(attemptPercent(progress, ENCODED * share))),
  };
}

/** Continues the percent through the output's check, from the share of it decoded so far. */
export function outputCheckProgress(place: OutputPlace, report: (percent: number) => void): (share: number) => void {
  return share => report(attemptPercent(place, ENCODED + (CHECKED - ENCODED) * share));
}

/** Counts the decoded video frames in a `framecrc` stream (one `0, ...` line
 *  each) while it is written, and reports their share of `frames` (0 to 1). */
export function decodedFrameReader(frames: number, report: (share: number) => void): (chunk: Buffer) => void {
  let pending = "", seen = 0;
  return (chunk) => {
    const lines = (pending + chunk.toString("latin1")).split("\n");
    pending = lines.pop() ?? "";
    seen += lines.filter(line => line.startsWith("0,")).length;
    if (frames > 0) report(Math.min(1, seen / frames));
  };
}
