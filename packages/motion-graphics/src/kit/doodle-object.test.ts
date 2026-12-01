import { describe, expect, test } from "bun:test";
import { kf, type ShapePiece } from "@narriflow/caption-scene";
import { timePart } from "./doodle-object";
import { decorativePhases } from "./hold-motion";

const ph = decorativePhases(0, 4000);
const base: ShapePiece = {
  kind: "shape",
  id: "p",
  z: 0,
  fromMs: 16,
  toMs: 3960,
  path: [["M", 40, 0], ["L", 60, 0], ["L", 60, 20], ["Z"]],
  track: { x: [[16, 500]], y: [[16, 300]], sx: [[16, 0.65], [240, 1.06, "out"], [400, 1, "inOut"], [3750, 1], [3965, 0.7, "in"]], sy: [[16, 0.65], [240, 1.06, "out"], [400, 1, "inOut"], [3750, 1], [3965, 0.7, "in"]] },
};

describe("doodle object part timing", () => {
  test("a part snaps on and off inside the intro", () => {
    const blink = timePart(base, { appear: 0.5, until: 0.8 }, ph, 1);
    expect([blink.fromMs, blink.toMs]).toEqual([200, 320]);
    expect(blink.track).toBe(base.track);
    expect(() => timePart(base, { appear: 0.8, until: 0.5 }, ph, 1)).toThrow();
  });

  test("a settling part lands on the shared pivot before the intro ends", () => {
    const settled = timePart(base, { appear: 0.4, settle: [10, -12] }, ph, 2);
    expect(kf(160, settled.track.x!)).toBe(520);
    expect(kf(160, settled.track.y!)).toBe(276);
    const lastKey = Math.max(...settled.track.x!.map((frame) => frame[0]));
    expect(lastKey).toBeLessThanOrEqual(ph.introEnd);
    expect([kf(ph.introEnd, settled.track.x!), kf(ph.introEnd, settled.track.y!)]).toEqual([500, 300]);
  });

  test("a popping part grows about its own centre, stays where the object draws it, and shrinks with it", () => {
    const popped = timePart(base, { appear: 0.5, pop: [50, 10] }, ph, 1);
    expect(kf(popped.fromMs, popped.track.sx!)).toBe(0);
    expect([kf(ph.introEnd, popped.track.x!), kf(ph.introEnd, popped.track.y!)]).toEqual([550, 310]);
    expect(kf(ph.introEnd, popped.track.sx!)).toBe(1);
    // At the outro's end the object is at 0.7 about its pivot: the centre moved in with it.
    expect(kf(3965, popped.track.x!)).toBeCloseTo(500 + 50 * 0.7, 6);
    expect(kf(3965, popped.track.sx!)).toBeCloseTo(0.7, 6);
    expect(popped.path[0]).toEqual(["M", -10, -10]);
  });
});
