/** One frame's ffmpeg `scene` score against the frame before it. `timeSec` is
 * the frame's boundary time (the midpoint after the previous frame). */
export interface SceneScore {
  timeSec: number;
  score: number;
}

export interface SceneCutPolicy {
  /** A cut scores at least this. */
  minScore: number;
  /** A cut scores at least this many times the mean of its neighbours. */
  peakRatio: number;
  /** Neighbours are the other frames within this many seconds; it is also the shortest shot. */
  windowSec: number;
}

/**
 * Reads ffmpeg `metadata=print:key=lavfi.scene_score` output: a
 * `frame:N pts:P pts_time:T` line, then that frame's `lavfi.scene_score=S`.
 * Times come from the integer microsecond pts (the filter runs at AVTB), not
 * the rounded pts_time. Lines it does not know and frames without a finite
 * score are skipped.
 */
export function parseSceneScores(stdout: string): SceneScore[] {
  const frames: SceneScore[] = [];
  let timeSec: number | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    const header = /^frame:\s*\d+\s+pts:\s*(-?\d+)\s/.exec(line);
    if (header) { timeSec = Number(header[1]) / 1_000_000; continue; }
    const scored = /^lavfi\.scene_score=(\S+)\s*$/.exec(line);
    if (!scored || timeSec === null) continue;
    const score = Number(scored[1]);
    if (Number.isFinite(score)) frames.push({ timeSec, score });
    timeSec = null;
  }
  return frames;
}

/**
 * Camera cuts are peaks of the scene score, not scores over a fixed bar: a hard
 * cut in soft, low-contrast footage can score 0.1 while motion in a busy shot
 * scores more. A frame is a cut when it reaches `minScore`, at least
 * `peakRatio` times the mean of the other frames within `windowSec`, and is the
 * highest score in that window (the earliest wins a tie). The window is cut
 * short at the range's edges. Returns the cut frames' times, in order.
 */
export function sceneCutTimes(frames: readonly SceneScore[], policy: SceneCutPolicy): number[] {
  const { minScore, peakRatio, windowSec } = policy;
  const prefix = [0];
  for (const frame of frames) prefix.push(prefix.at(-1)! + frame.score);
  const cuts: number[] = [];
  let lo = 0, hi = 0;
  for (const [index, frame] of frames.entries()) {
    while (frames[lo]!.timeSec < frame.timeSec - windowSec) lo++;
    while (hi + 1 < frames.length && frames[hi + 1]!.timeSec <= frame.timeSec + windowSec) hi++;
    if (frame.score < minScore) continue;
    const others = hi - lo;
    const mean = others > 0 ? (prefix[hi + 1]! - prefix[lo]! - frame.score) / others : 0;
    if (frame.score < peakRatio * mean) continue;
    let peak = true;
    for (let other = lo; other <= hi && peak; other++) {
      const score = frames[other]!.score;
      peak = other === index || score < frame.score || score === frame.score && other > index;
    }
    if (peak) cuts.push(frame.timeSec);
  }
  return cuts;
}
