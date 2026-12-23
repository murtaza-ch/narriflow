import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CLIP_PREPARATION_POLICY } from "@narriflow/services/clip-preparation-policy";
import { parseSceneScores, type SceneScore, sceneCutTimes, sceneScoreFilter } from "./scene-cuts";

const policy = CLIP_PREPARATION_POLICY.observations.sceneCuts;
const FPS = 30;
/** Frames at 30 fps with a flat score, then the given scores at given frames. */
function frames(count: number, base: number, spikes: Record<number, number> = {}): SceneScore[] {
  return Array.from({ length: count }, (_, index) => ({ timeSec: index / FPS, score: spikes[index] ?? base }));
}
const cutFrames = (scores: SceneScore[]) => sceneCutTimes(scores, policy).map((time) => Math.round(time * FPS));

test("the policy is a peak of at least 0.05, three times its neighbours, within half a second", () => {
  expect(policy).toEqual({ minScore: 0.05, peakRatio: 3, windowSec: 0.5 });
});

test("Keke's TED cuts score 0.09-0.17 over 0.005-0.02 noise and match OpusClip's within one frame", () => {
  const seekSec = 135.7, frame = 1000 / 29943;
  const scores = readFileSync(new URL("../__fixtures__/scene-scores-keke-ted.txt", import.meta.url), "utf8").split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => { const [us, score] = line.split(" ").map(Number); return { timeSec: us! / 1_000_000 + seekSec, score: score! }; });
  const cuts = sceneCutTimes(scores, policy);
  // OpusClip's TransNetV2 cuts in the ranges it analysed (135.7-138.18 and
  // 196.446-197.4 are outside them); the old fixed 0.3 found none of these.
  const opusClip = [144.541, 153.959, 160.939, 168.219, 176.936, 187.355, 191.931];
  const analysed = cuts.filter((time) => time > 139.82 && time < 196.446);
  expect(analysed).toHaveLength(opusClip.length);
  for (const [index, time] of analysed.entries()) expect(Math.abs(time - opusClip[index]!)).toBeLessThanOrEqual(frame);
  // The two outside OpusClip's ranges are hard cuts too (checked by eye).
  const expected = [138.5462, 144.5576, 153.9755, 160.9554, 168.2359, 176.9525, 187.3723, 191.9476, 197.2577];
  expect(cuts).toHaveLength(expected.length);
  for (const [index, time] of cuts.entries()) expect(time).toBeCloseTo(expected[index]!, 3);
  expect(scores.filter((frameScore) => frameScore.score > 0.3)).toEqual([]);
});

describe("peaks, not a fixed bar", () => {
  test("clustered motion at 0.04-0.12 is no cut", () => {
    const motion = Array.from({ length: 120 }, (_, index) => ({ timeSec: index / FPS, score: 0.04 + 0.08 * ((index * 7) % 11) / 10 }));
    expect(sceneCutTimes(motion, policy)).toEqual([]);
  });

  test("two spikes 0.3 s apart keep the larger, whichever comes first", () => {
    expect(cutFrames(frames(90, 0.01, { 40: 0.2, 49: 0.4 }))).toEqual([49]);
    expect(cutFrames(frames(90, 0.01, { 40: 0.4, 49: 0.2 }))).toEqual([40]);
    // A tie goes to the earlier frame.
    expect(cutFrames(frames(90, 0.01, { 40: 0.3, 49: 0.3 }))).toEqual([40]);
    // Further apart than the window, both are cuts.
    expect(cutFrames(frames(90, 0.01, { 20: 0.2, 40: 0.4 }))).toEqual([20, 40]);
  });

  test("an isolated 0.04 is nothing; 0.5 over a 0.01 baseline still cuts", () => {
    expect(cutFrames(frames(90, 0.001, { 45: 0.04 }))).toEqual([]);
    expect(cutFrames(frames(90, 0.01, { 45: 0.5 }))).toEqual([45]);
    expect(cutFrames(frames(90, 0.01, { 45: 0.05 }))).toEqual([45]);
  });

  test("a peak under three times its neighbours' mean is busy footage, not a cut", () => {
    expect(cutFrames(frames(90, 0.05, { 45: 0.14 }))).toEqual([]);
    expect(cutFrames(frames(90, 0.05, { 45: 0.16 }))).toEqual([45]);
  });

  test("a single-frame flash is a cut, and so is its end once past the window", () => {
    expect(cutFrames(frames(90, 0.005, { 30: 0.6, 31: 0.55 }))).toEqual([30]);
    expect(cutFrames(frames(90, 0.005, { 30: 0.6, 46: 0.55 }))).toEqual([30, 46]);
  });
});

describe("range edges", () => {
  test("the first and the last frame can be cuts, against the neighbours they have", () => {
    expect(cutFrames(frames(30, 0.01, { 0: 0.2 }))).toEqual([0]);
    expect(cutFrames(frames(30, 0.01, { 29: 0.2 }))).toEqual([29]);
  });

  test("a window cut short at an edge averages only the frames inside the range", () => {
    // 15 neighbours at 0.04 put the bar at 0.12; counting the missing half of
    // the window as zeros would halve it and pass 0.1.
    expect(cutFrames(frames(30, 0.04, { 29: 0.1 }))).toEqual([]);
    expect(cutFrames(frames(30, 0.04, { 0: 0.1 }))).toEqual([]);
    expect(cutFrames(frames(30, 0.04, { 29: 0.13 }))).toEqual([29]);
  });

  test("one frame, no frames", () => {
    expect(sceneCutTimes([{ timeSec: 2, score: 0.2 }], policy)).toEqual([2]);
    expect(sceneCutTimes([], policy)).toEqual([]);
  });
});

describe("ffmpeg's per-frame print", () => {
  test("reads the integer microsecond pts with each frame's score", () => {
    const out = [
      "frame:0    pts:0       pts_time:0",
      "lavfi.scene_score=0.000000",
      "frame:1    pts:5166541 pts_time:5.16654",
      "lavfi.scene_score=0.250000",
      "frame:12345 pts:-41708 pts_time:-0.041708",
      "lavfi.scene_score=1e-06",
      "",
    ].join("\n");
    expect(parseSceneScores(out)).toEqual([{ timeSec: 0, score: 0 }, { timeSec: 5.166541, score: 0.25 }, { timeSec: -0.041708, score: 0.000001 }]);
  });

  test("CRLF, stray lines, a frame with no score and a score with no frame are skipped", () => {
    const out = "noise\r\nlavfi.scene_score=0.9\r\nframe:0 pts:100 pts_time:0.0001\r\nframe:1 pts:200 pts_time:0.0002\r\nlavfi.other=1\r\nlavfi.scene_score=0.3\r\nframe:2 pts:300 pts_time:0.0003\r\nlavfi.scene_score=nan\r\n";
    expect(parseSceneScores(out)).toEqual([{ timeSec: 0.0002, score: 0.3 }]);
    expect(parseSceneScores("")).toEqual([]);
  });
});

describe("sceneScoreFilter", () => {
  const scores = "settb=AVTB,setpts='if(isnan(PREV_INPTS),PTS,(PTS+PREV_INPTS)/2)',scale=320:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-";

  test("a constant-rate source keeps the seek's clock: a frame's time is never rebased to the first frame", () => {
    expect(sceneScoreFilter({ startSec: 4.02, durationSec: 3 })).toBe(scores);
  });

  test("a variable-rate source is read on the frame grid the render and the preview use, up to the window's end", () => {
    expect(sceneScoreFilter({ startSec: 4.02, durationSec: 3, gridRate: { numerator: 24000, denominator: 1001 } }))
      .toBe(`settb=1001/24000,fps=24000/1001:start_time=4.045708:eof_action=pass,settb=AVTB,setpts=PTS-4020000,trim=end=3,${scores}`);
  });
});
