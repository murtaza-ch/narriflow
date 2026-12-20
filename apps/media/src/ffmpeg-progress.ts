/** Reads FFmpeg's `-progress pipe:1` stream (`key=value` lines, as
 *  `parseProgressEndSec` in `quiet-ranges.ts` does after the fact) while it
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

/** What an encode adds to report its percent: FFmpeg's `-progress pipe:1`
 *  stream, which only writes key=value lines to a stdout no encode here uses,
 *  and its reader. `index` and `count` place this output among the attempt's
 *  assigned outputs, so the percent is `(index + encoded share) / count`. */
export function ffmpegEncodeProgress(progress: { index: number; count: number; durationSec: number }, report: (percent: number) => void) {
  return {
    args: (args: readonly string[]) => ["-progress", "pipe:1", ...args],
    onStdout: ffmpegProgressReader(progress.durationSec, share => report(100 * (progress.index + share) / progress.count)),
  };
}
