import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { buildMotionGraphic } from "@narriflow/motion-graphics";
import { studioMotionGraphicSchema } from "@narriflow/validators";
import { motionGraphicHold, motionGraphicHoldSeek } from "./motion-graphic-hold";

/** A square that fades in over 0.5 s from `fromMs`, holds, and fades out over the last 0.5 s. */
function fading(fromMs: number, toMs: number): Piece {
  return {
    id: "mg:g:square",
    kind: "shape",
    z: 0,
    fromMs,
    toMs,
    path: [["M", 0, 0], ["L", 10, 0], ["L", 10, 10], ["Z"]],
    fill: { colour: "#FFFFFF" },
    track: { x: [[fromMs, 100]], y: [[fromMs, 100]], o: [[fromMs, 0], [fromMs + 500, 1], [toMs - 500, 1], [toMs, 0]] },
  };
}

describe("motionGraphicHold", () => {
  test("the hold runs from the settle to the outro; the poster is the tile's, 250 ms into it", () => {
    const hold = motionGraphicHold([fading(13_000, 18_000)], { startSec: 13, endSec: 18 }, [{ startSec: 13, endSec: 18 }])!;
    expect(hold.posterSec).toBeCloseTo(13.75, 1);
    expect(hold.held).toHaveLength(1);
    expect(hold.held[0]!.startSec).toBeCloseTo(13.5, 1);
    expect(hold.held[0]!.endSec).toBeCloseTo(17.5, 1);
  });

  test("a paused playhead at the block's first frame (nothing drawn yet) moves to the poster; inside the hold it stays", () => {
    const hold = motionGraphicHold([fading(13_000, 18_000)], { startSec: 13, endSec: 18 }, [{ startSec: 13, endSec: 18 }])!;
    expect(motionGraphicHoldSeek(hold, 13)).toBeCloseTo(13.75, 1);
    expect(motionGraphicHoldSeek(hold, 13.2)).toBeCloseTo(13.75, 1);
    expect(motionGraphicHoldSeek(hold, 15)).toBeNull();
    expect(motionGraphicHoldSeek(hold, 17.4)).toBeNull();
    // During the outro, and outside the block, it moves back to the poster.
    expect(motionGraphicHoldSeek(hold, 17.8)).toBeCloseTo(13.75, 1);
    expect(motionGraphicHoldSeek(hold, 20)).toBeCloseTo(13.75, 1);
  });

  test("an inserted scene cutting the hold short: the still moment before it is no hold; the graphic shows after it", () => {
    // The plan window is 13–20 s with an inserted scene at 13.6–15.6 s (the graphic is cut there): it is still for only
    // 0.1 s before the scene, less than the tile rule's 300 ms, so it settles when it comes back after the scene.
    const visible = [{ startSec: 13, endSec: 13.6 }, { startSec: 15.6, endSec: 20 }];
    const hold = motionGraphicHold([fading(13_000, 20_000)], { startSec: 13, endSec: 20 }, visible)!;
    expect(hold.posterSec).toBeCloseTo(15.85, 1);
    expect(hold.held).toEqual([{ startSec: 15.6, endSec: expect.closeTo(19.5, 1) }]);
    expect(motionGraphicHoldSeek(hold, 14.5)).toBeCloseTo(15.85, 1);
    expect(motionGraphicHoldSeek(hold, 13.55)).toBeCloseTo(15.85, 1);
    expect(motionGraphicHoldSeek(hold, 16)).toBeNull();
  });

  test("an inserted scene inside a settled hold: no hold inside the scene, held again after it", () => {
    const visible = [{ startSec: 13, endSec: 14.5 }, { startSec: 16, endSec: 20 }];
    const hold = motionGraphicHold([fading(13_000, 20_000)], { startSec: 13, endSec: 20 }, visible)!;
    expect(hold.posterSec).toBeCloseTo(13.75, 1);
    expect(hold.held).toHaveLength(2);
    expect(motionGraphicHoldSeek(hold, 14)).toBeNull();
    expect(motionGraphicHoldSeek(hold, 15)).toBeCloseTo(13.75, 1);
    expect(motionGraphicHoldSeek(hold, 17)).toBeNull();
  });

  test("an inserted scene over the whole intro: the hold starts once the graphic is still after the scene", () => {
    const visible = [{ startSec: 15, endSec: 18 }];
    const hold = motionGraphicHold([fading(13_000, 18_000)], { startSec: 13, endSec: 18 }, visible)!;
    expect(hold.held[0]!.startSec).toBeCloseTo(15, 1);
    expect(motionGraphicHoldSeek(hold, 13.2)).toBeCloseTo(15.25, 1);
  });

  test("nothing drawn: no hold", () => {
    expect(motionGraphicHold([], { startSec: 0, endSec: 4 }, [{ startSec: 0, endSec: 4 }])).toBeNull();
  });

  test("a graphic that never settles: every drawn frame counts, shown at its midpoint", () => {
    const spinning: Piece = { ...fading(0, 4000), track: { x: [[0, 0], [4000, 400]], y: [[0, 100]], o: [[0, 1]] } };
    const hold = motionGraphicHold([spinning], { startSec: 0, endSec: 4 }, [{ startSec: 0, endSec: 4 }])!;
    expect(hold.posterSec).toBeCloseTo(2, 1);
    expect(motionGraphicHoldSeek(hold, 0.5)).toBeNull();
    expect(motionGraphicHoldSeek(hold, 5)).toBeCloseTo(2, 1);
  });

  test("a real Bar chart added at 13 s draws nothing at its first frame and is still at its poster", () => {
    const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
    const graphic = studioMotionGraphicSchema.parse({ id: "g", templateId: "bar-chart-classic", startSec: 13, endSec: 18, centerX: 50, centerY: 40 });
    const built = buildMotionGraphic(graphic, { canvas: { width: 1080, height: 1920 }, measure, fromMs: 13_000, toMs: 18_000, zBase: 0, language: null })!;
    const hold = motionGraphicHold(built.pieces, { startSec: 13, endSec: 18 }, [{ startSec: 13, endSec: 18 }])!;
    expect(hold).not.toBeNull();
    const target = motionGraphicHoldSeek(hold, 13);
    expect(target).not.toBeNull();
    expect(target!).toBeGreaterThan(13);
    expect(target!).toBeLessThan(18);
    // Paused at the poster, a second selection leaves the playhead where it is.
    expect(motionGraphicHoldSeek(hold, target!)).toBeNull();
  });
});
