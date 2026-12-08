import { describe, expect, test } from "bun:test";
import {
  pictureEffectCutFrame,
  pictureEffectFrameSeconds,
  pictureEffectProgressAt,
  pictureEffectProgressIsStep,
  pictureEffectWindowTiming,
} from "./picture-effect-timing";

const FPS30 = { numerator: 30, denominator: 1 };
const NTSC = { numerator: 30000, denominator: 1001 };
const window = (startSec: number, endSec: number, pStart = 0, pEnd = 1) => ({ startSec, endSec, pStart, pEnd });

describe("window timing", () => {
  test("snaps to the frames whose centres are inside [start, end)", () => {
    const timing = pictureEffectWindowTiming(window(1, 1.6), FPS30, 3)!;
    expect([timing.firstFrame, timing.endFrame]).toEqual([30, 48]);
    expect(timing.enableStartSec).toBeCloseTo(29.5 / 30, 9);
    expect(timing.enableEndSec).toBeCloseTo(47.5 / 30, 9);
    expect(timing.progressEndSec).toBe(1.6);
  });

  test("a centre exactly on the start is inside, one exactly on the end is outside", () => {
    // 1.05 s = frame centre 31.5 / 30 - 0.5 frame... frame 31 has its centre at 31.5 / 30 = 1.05 s.
    const timing = pictureEffectWindowTiming(window(1.05, 1.55), FPS30, 3)!;
    expect(timing.firstFrame).toBe(31);
    expect(timing.endFrame).toBe(46);
  });

  test("a window shorter than a frame has no timing", () => {
    expect(pictureEffectWindowTiming(window(1, 1.01), FPS30, 3)).toBeNull();
  });

  test("a window at the clip start starts on frame 0, with an enable bound before it", () => {
    const timing = pictureEffectWindowTiming(window(0, 0.5), FPS30, 3)!;
    expect(timing.firstFrame).toBe(0);
    expect(timing.enableStartSec).toBeCloseTo(-0.5 / 30, 9);
  });

  test("rational rates snap on the exact rational", () => {
    const timing = pictureEffectWindowTiming(window(1.001, 1.601), NTSC, 3)!;
    expect(timing.firstFrame).toBe(30);
    expect(timing.endFrame).toBe(48);
  });

  test("D13: a window that runs to the clip end reaches pEnd on the last frame", () => {
    const timing = pictureEffectWindowTiming(window(2, 3), FPS30, 3)!;
    expect(timing.progressEndSec).toBeCloseTo(89 / 30, 9);
    expect(pictureEffectProgressAt(window(2, 3), timing, 89 / 30)).toBe(1);
    // A window that stops before the end keeps its own end.
    expect(pictureEffectWindowTiming(window(2, 2.9), FPS30, 3)!.progressEndSec).toBe(2.9);
  });
});

describe("D13 for a one-frame terminal slice", () => {
  // A Fade out at 2.8-3 s split by a 1 s Scene Block at 2.97 s leaves 3.97-4 s with p 0.85 to 1.
  const w = window(3.97, 4, 0.85, 1);

  test("the only frame is before startSec, yet it is the window's last frame and reaches pEnd", () => {
    const timing = pictureEffectWindowTiming(w, FPS30, 4)!;
    expect([timing.firstFrame, timing.endFrame]).toEqual([119, 120]);
    expect(timing.progressEndSec).toBeCloseTo(119 / 30, 9);
    expect(119 / 30).toBeLessThan(w.startSec);
    expect(pictureEffectProgressIsStep(w, timing)).toBe(true);
    expect(pictureEffectProgressAt(w, timing, 119 / 30)).toBe(1);
  });

  test("the same on the NTSC grid", () => {
    const timing = pictureEffectWindowTiming(window(3.97, 4, 0.85, 1), NTSC, 4)!;
    const last = ((timing.endFrame - 1) * 1001) / 30000;
    expect(pictureEffectProgressAt(window(3.97, 4, 0.85, 1), timing, last)).toBe(1);
  });

  test("a window that does not run to the clip end keeps its slice start for a frame before startSec", () => {
    const early = window(3.97, 4, 0.85, 1);
    const timing = pictureEffectWindowTiming(early, FPS30, 6)!;
    expect(timing.progressEndSec).toBe(4);
    expect(pictureEffectProgressIsStep(early, timing)).toBe(false);
    expect(pictureEffectProgressAt(early, timing, 119 / 30)).toBe(0.85);
  });

  test("a multi-frame terminal window is not a step", () => {
    const timing = pictureEffectWindowTiming(window(3.5, 4), FPS30, 4)!;
    expect(pictureEffectProgressIsStep(window(3.5, 4), timing)).toBe(false);
  });
});

describe("progress", () => {
  test("is linear in t and clamped to the window's range", () => {
    const w = window(1, 2);
    const timing = pictureEffectWindowTiming(w, FPS30, 5)!;
    expect(pictureEffectProgressAt(w, timing, 0.5)).toBe(0);
    expect(pictureEffectProgressAt(w, timing, 1.25)).toBeCloseTo(0.25, 9);
    expect(pictureEffectProgressAt(w, timing, 9)).toBe(1);
  });

  test("a sliced Animation keeps its own p range", () => {
    const w = window(1, 2, 0.5, 1);
    const timing = pictureEffectWindowTiming(w, FPS30, 5)!;
    expect(pictureEffectProgressAt(w, timing, 1)).toBe(0.5);
    expect(pictureEffectProgressAt(w, timing, 1.5)).toBeCloseTo(0.75, 9);
    expect(pictureEffectProgressAt(w, timing, 0)).toBe(0.5);
  });

  test("a descending p range clamps between its ends", () => {
    const w = window(1, 2, 1, 0);
    const timing = pictureEffectWindowTiming(w, FPS30, 5)!;
    expect(pictureEffectProgressAt(w, timing, 1.25)).toBeCloseTo(0.75, 9);
    expect(pictureEffectProgressAt(w, timing, 3)).toBe(0);
  });
});

describe("the cut frame", () => {
  test("is the first frame whose progress reaches 0.5: a seam on a frame is that frame", () => {
    // 1.0-1.6 s at 30 fps: frames 30..47, the seam at 1.3 s is frame 39 (p = 0.5 exactly).
    const w = window(1, 1.6);
    const timing = pictureEffectWindowTiming(w, FPS30, 3)!;
    expect(pictureEffectCutFrame(w, timing, FPS30)).toBe(39);
    expect(pictureEffectProgressAt(w, timing, 38 / 30)).toBeLessThan(0.5);
    expect(pictureEffectProgressAt(w, timing, 39 / 30)).toBeGreaterThanOrEqual(0.5);
  });

  test("a seam between two frames cuts on the frame after it", () => {
    // 1.0-1.5 s: the seam at 1.25 s lies between frames 37 (1.2333 s) and 38 (1.2667 s).
    const w = window(1, 1.5);
    const timing = pictureEffectWindowTiming(w, FPS30, 3)!;
    expect(pictureEffectCutFrame(w, timing, FPS30)).toBe(38);
  });

  test("agrees with the frame-by-frame progress on the NTSC grid, for many window placements", () => {
    for (let i = 0; i < 200; i++) {
      const startSec = 0.5 + i * 0.0137;
      const w = window(startSec, startSec + 0.2 + (i % 7) * 0.11);
      const timing = pictureEffectWindowTiming(w, NTSC, 30)!;
      const cut = pictureEffectCutFrame(w, timing, NTSC);
      const progressOf = (frame: number) => pictureEffectProgressAt(w, timing, pictureEffectFrameSeconds(frame, NTSC));
      expect(cut).not.toBeNull();
      expect(progressOf(cut!)).toBeGreaterThanOrEqual(0.5);
      if (cut! > timing.firstFrame) expect(progressOf(cut! - 1)).toBeLessThan(0.5);
    }
  });

  test("is null when no frame of the window reaches the cut, and the first frame when every frame is past it", () => {
    // A sliced window whose progress stays below 0.5, and one that starts past it.
    const early = window(1, 1.5, 0, 0.4);
    expect(pictureEffectCutFrame(early, pictureEffectWindowTiming(early, FPS30, 3)!, FPS30)).toBeNull();
    const late = window(1, 1.5, 0.6, 1);
    const timing = pictureEffectWindowTiming(late, FPS30, 3)!;
    expect(pictureEffectCutFrame(late, timing, FPS30)).toBe(timing.firstFrame);
  });
});
