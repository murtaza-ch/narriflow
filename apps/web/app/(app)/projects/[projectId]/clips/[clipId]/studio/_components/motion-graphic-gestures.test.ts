import { describe, expect, test } from "bun:test";
import type { Measure } from "@narriflow/caption-scene";
import * as programs from "@narriflow/motion-graphics";
import { studioMotionGraphicSchema } from "@narriflow/validators";
import { cornerScaleMotionGraphic, dragMotionGraphic, interactiveMotionGraphics } from "./motion-graphic-gestures";
import { composeMotionGraphicScene, motionGraphicSceneKey, motionGraphicSceneWindows } from "./motion-graphic-scene";

const fakeMeasure: Measure = (text, _face, sizePx, letterSpacingEm) => ({
  advance: [...text].length * (0.55 + letterSpacingEm) * sizePx - letterSpacingEm * sizePx,
  inkTop: -0.72 * sizePx,
  inkBottom: 0.2 * sizePx,
  ascent: 1.1 * sizePx,
  descent: 0.3 * sizePx,
});

const graphic = (id: string, overrides: Record<string, unknown> = {}) =>
  studioMotionGraphicSchema.parse({ id, templateId: "big-number-classic", startSec: 0, endSec: 4, centerX: 50, centerY: 40, ...overrides });
const entry = (id: string, fromMs: number, toMs: number, overrides: Record<string, unknown> = {}) => ({ key: `layer-${id}`, graphic: graphic(id, overrides), window: { fromMs, toMs } });
const CANVAS = { width: 1080, height: 1920 };

describe("dragging a graphic", () => {
  test("moves its centre by the pointer's travel, in percent of the canvas", () => {
    expect(dragMotionGraphic({ centerX: 20, centerY: 20 }, 10, 5)).toEqual({ centerX: 30, centerY: 25, guides: [] });
  });

  test("snaps the centre to the canvas guides and shows them", () => {
    const next = dragMotionGraphic({ centerX: 40, centerY: 60 }, 9, -8.5);
    expect(next).toEqual({ centerX: 50, centerY: 50, guides: [{ axis: "x", position: 50 }, { axis: "y", position: 50 }] });
  });

  test("keeps the centre on the canvas", () => {
    expect(dragMotionGraphic({ centerX: 90, centerY: 10 }, 40, -40)).toMatchObject({ centerX: 100, centerY: 0 });
  });
});

describe("scaling from a corner", () => {
  test("follows the pointer's distance from the centre, rounded to hundredths", () => {
    expect(cornerScaleMotionGraphic(1, 1.5)).toBe(1.5);
    expect(cornerScaleMotionGraphic(0.8, 1.333)).toBe(1.07);
  });

  test("is held in the schema's 0.3–2.5 range", () => {
    expect(cornerScaleMotionGraphic(1, 10)).toBe(2.5);
    expect(cornerScaleMotionGraphic(1, 0.01)).toBe(0.3);
  });

  test("an impossible factor (the press on the centre) keeps the scale", () => {
    expect(cornerScaleMotionGraphic(1.2, Number.NaN)).toBe(1.2);
    expect(cornerScaleMotionGraphic(1.2, 0)).toBe(1.2);
    expect(cornerScaleMotionGraphic(1.2, Number.POSITIVE_INFINITY)).toBe(1.2);
  });
});

describe("which graphics take the pointer", () => {
  const box = (x1: number) => ({ x1, y1: 0, x2: x1 + 100, y2: 100 });
  const entries = [entry("a", 0, 4000), entry("b", 2000, 6000), entry("gone", 0, 6000)];
  const boxes = new Map([["a", box(0)], ["b", box(50)]]);

  test("only those whose window holds the playhead, in paint order", () => {
    expect(interactiveMotionGraphics(entries, boxes, 1000, []).map((hit) => hit.entry.graphic.id)).toEqual(["a"]);
    expect(interactiveMotionGraphics(entries, boxes, 3000, []).map((hit) => hit.entry.graphic.id)).toEqual(["a", "b"]);
    // The window's end is exclusive.
    expect(interactiveMotionGraphics(entries, boxes, 4000, []).map((hit) => hit.entry.graphic.id)).toEqual(["b"]);
    expect(interactiveMotionGraphics(entries, boxes, 6000, [])).toEqual([]);
  });

  test("the hit area is the build's box; a graphic that did not build has none", () => {
    expect(interactiveMotionGraphics(entries, boxes, 3000, []).map((hit) => hit.box)).toEqual([box(0), box(50)]);
  });

  test("nothing inside an inserted scene", () => {
    const scene = [{ fromMs: 2500, toMs: 3500 }];
    expect(interactiveMotionGraphics(entries, boxes, 3000, scene)).toEqual([]);
    expect(interactiveMotionGraphics(entries, boxes, 3500, scene)).toHaveLength(2);
  });
});

describe("the target's scene", () => {
  test("builds every graphic with its box, each in its own z band, ids prefixed by graphic", () => {
    const { scene, boxes } = composeMotionGraphicScene(programs, [entry("a", 0, 4000), entry("b", 1000, 5000, { templateId: "reply-to-comment-classic", centerY: 70 })], CANVAS, [], fakeMeasure);
    expect([...boxes.keys()]).toEqual(["a", "b"]);
    const a = scene.pieces.filter((piece) => piece.id.startsWith("mg:a:"));
    const b = scene.pieces.filter((piece) => piece.id.startsWith("mg:b:"));
    expect(a.length + b.length).toBe(scene.pieces.length);
    expect(Math.max(...a.map((piece) => piece.z))).toBeLessThan(programs.MOTION_GRAPHIC_Z_BAND);
    expect(Math.min(...b.map((piece) => piece.z))).toBeGreaterThanOrEqual(programs.MOTION_GRAPHIC_Z_BAND);
    for (const piece of b) {
      expect(piece.fromMs).toBeGreaterThanOrEqual(1000);
      expect(piece.toMs).toBeLessThanOrEqual(5000);
    }
    // The box is the graphic's rest frame around its centre.
    const boxA = boxes.get("a")!;
    expect(boxA.x1).toBeLessThan(540);
    expect(boxA.x2).toBeGreaterThan(540);
    expect(boxA.y1).toBeLessThan(0.4 * 1920);
    expect(boxA.y2).toBeGreaterThan(0.4 * 1920);
    expect(scene.insertedScenes).toBeUndefined();
  });

  test("a larger scale grows the box about the graphic's centre", () => {
    const at = (scale: number) => composeMotionGraphicScene(programs, [entry("a", 0, 4000, { scale })], CANVAS, [], fakeMeasure).boxes.get("a")!;
    const small = at(1);
    const large = at(2);
    const centre = { x: 540, y: 0.4 * 1920 };
    for (const [edge, axis] of [["x1", "x"], ["x2", "x"], ["y1", "y"], ["y2", "y"]] as const) {
      expect(large[edge] - centre[axis]).toBeCloseTo(2 * (small[edge] - centre[axis]), 0);
    }
  });

  test("an unknown template draws nothing and takes no pointer", () => {
    const { scene, boxes } = composeMotionGraphicScene(programs, [entry("a", 0, 4000, { templateId: "removed-template" })], CANVAS, [], fakeMeasure);
    expect(scene.pieces).toEqual([]);
    expect(boxes.size).toBe(0);
  });

  test("pieces are cut at the inserted scenes: nothing paints inside one", () => {
    const windows = motionGraphicSceneWindows([{ startSec: 1, endSec: 2.5 }]);
    expect(windows).toEqual([{ fromMs: 1000, toMs: 2500 }]);
    const { scene } = composeMotionGraphicScene(programs, [entry("a", 0, 4000)], CANVAS, windows, fakeMeasure);
    expect(scene.insertedScenes).toEqual(windows);
    expect(scene.pieces.length).toBeGreaterThan(0);
    for (const piece of scene.pieces) expect(piece.toMs <= 1000 || piece.fromMs >= 2500).toBe(true);
    expect(scene.pieces.some((piece) => piece.fromMs >= 2500)).toBe(true);
  });

  test("the build key changes with what the build reads", () => {
    const base = motionGraphicSceneKey([entry("a", 0, 4000)], CANVAS, []);
    expect(motionGraphicSceneKey([entry("a", 0, 4000)], CANVAS, [])).toBe(base);
    expect(motionGraphicSceneKey([entry("a", 0, 4000, { centerX: 51 })], CANVAS, [])).not.toBe(base);
    expect(motionGraphicSceneKey([entry("a", 0, 4000, { fields: { value: "9" } })], CANVAS, [])).not.toBe(base);
    expect(motionGraphicSceneKey([entry("a", 0, 3000)], CANVAS, [])).not.toBe(base);
    expect(motionGraphicSceneKey([entry("a", 0, 4000)], { width: 1080, height: 1080 }, [])).not.toBe(base);
    expect(motionGraphicSceneKey([entry("a", 0, 4000)], CANVAS, [{ fromMs: 1000, toMs: 2000 }])).not.toBe(base);
  });
});
