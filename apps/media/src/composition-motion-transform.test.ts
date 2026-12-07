import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { COMPOSITION_MOTION_VERSION, type CompositionMotionPlan, type CompositionMotionState } from "@narriflow/composition-plan";
import { compositionMotionFilters } from "./composition-ffmpeg-adapter";

/**
 * A Scene Block's scale motion (`scale-in`, `pan-*`) is `scale eval=frame` followed by a crop. `crop` and `pad`
 * read `iw`/`ih` once, when the graph is configured, so the old `crop x='(iw-W)/2'` centred on the first frame's
 * size and the picture drifted off centre for the rest of the animation (T8 probe trap; measured here against
 * a reference that scales and centres each frame directly: about 39 grey levels of mean error from the second
 * frame on, against 0.5 now).
 */

const W = 270;
const H = 480;
const hasFfmpeg = spawnSync("ffmpeg", ["-hide_banner", "-version"], { encoding: "utf8" }).status === 0;
const canvas = { x: 0, y: 0, width: W, height: H };
const state = (scale: number, translateX = 0): CompositionMotionState => ({
  opacity: 1,
  transform: { translateX, translateY: 0, scale },
  crop: canvas,
  clip: canvas,
});
const motion = (from: CompositionMotionState, to: CompositionMotionState): CompositionMotionPlan => ({
  version: COMPOSITION_MOTION_VERSION,
  activeRange: { startSec: 0, endSec: 3 },
  restingState: state(1),
  entrance: { range: { startSec: 0, endSec: 1 }, from, to },
  exit: null,
});
const filters = (plan: CompositionMotionPlan) =>
  compositionMotionFilters({ motion: plan, width: W, height: H, backgroundColor: "#000000" }).slice(1);

describe("a scaled Scene Block motion", () => {
  test("never reads the input size in crop or pad, which are fixed when the graph is configured", () => {
    for (const [from, to] of [[0.88, 1], [1.08, 1], [1, 0.88], [1, 1.5]] as const) {
      const chain = filters(motion(state(from), state(to)));
      const crop = /crop=[^,]*/.exec(chain)![0];
      expect(crop).not.toMatch(/\b(iw|ih|ow|oh)\b/);
      expect(chain).not.toContain("(ow-iw)");
      // A shrinking scale pads first so a canvas-sized window can always be cropped from the scaled picture.
      expect(chain.includes("pad=")).toBe(Math.min(from, to) < 1);
    }
  });

  test.skipIf(!hasFfmpeg).each([
    ["scale-in 0.88 -> 1", 0.88, 1],
    ["pan 1.08 -> 1", 1.08, 1],
    ["grow 1 -> 1.5", 1, 1.5],
    ["zoom out 1.5 -> 1", 1.5, 1],
  ] as const)("%s: every frame is the picture scaled and centred on the canvas", (_name, from, to) => {
    const source = `testsrc2=s=${W}x${H}:r=30:d=2,format=yuv420p`;
    const raw = (vf: string, extra: string[] = []) =>
      spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", source, "-vf", vf, ...extra, "-pix_fmt", "yuv420p", "-f", "rawvideo", "-"], {
        maxBuffer: 128 * 1024 * 1024,
      }).stdout as Buffer;
    const frameBytes = (W * H * 3) / 2;
    const got = raw(filters(motion(state(from), state(to))), ["-frames:v", "30"]);
    expect(got.length).toBe(30 * frameBytes);
    for (const k of [10, 20]) {
      const scale = from + (to - from) * (k / 30);
      const width = Math.round((W * scale) / 2) * 2;
      const height = Math.round((H * scale) / 2) * 2;
      const reference = raw(
        scale >= 1
          ? `select='eq(n,${k})',scale=${width}:${height}:flags=bilinear,crop=${W}:${H}:${(width - W) / 2}:${(height - H) / 2}`
          : `select='eq(n,${k})',scale=${width}:${height}:flags=bilinear,pad=${W}:${H}:${(W - width) / 2}:${(H - height) / 2}`,
        ["-frames:v", "1"],
      );
      let error = 0;
      for (let at = 0; at < W * H; at++) error += Math.abs(got[k * frameBytes + at]! - reference[at]!);
      expect(error / (W * H)).toBeLessThan(6);
    }
  });
});
