import { sourceFrameGridFilter, type GridFrameRate } from "../source-frame-grid";

/** Every frame's score is about 75 bytes: the worker's 64 MiB cap holds hours of 60 fps footage. */
export const SCENE_SCORE_MAX_STDOUT_BYTES = 64 * 1024 * 1024;

/**
 * The filter that prints every frame's scene score to stdout, on the source's
 * own pictures. Boundary times are seconds from the window start, on the
 * source's true frame clock: FFmpeg shifts every frame by exactly the seek, so
 * the window start plus a time is source time whatever the first decoded
 * frame's own timestamp is. Each boundary is the midpoint between the last
 * frame of the old shot and the first frame of the new one (`setpts` sees the
 * previous frame as `PREV_INPTS`), the tolerant point for any later seek.
 * A variable-rate source (`gridRate`) is first put on the one frame grid the
 * renderer and the preview use (`sourceFrameGridFilter`), so "adjacent frames"
 * are adjacent grid slots and a boundary splits every consumer's frames alike.
 * Its input starts at a keyframe, so `trim` ends the window.
 */
export function sceneScoreFilter(window: { startSec: number; durationSec: number; gridRate?: GridFrameRate | null }): string {
  const grid = window.gridRate ? `${sourceFrameGridFilter(window.gridRate, window.startSec)},trim=end=${window.durationSec},` : "";
  return `${grid}settb=AVTB,setpts='if(isnan(PREV_INPTS),PTS,(PTS+PREV_INPTS)/2)',scale=320:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-`;
}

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
