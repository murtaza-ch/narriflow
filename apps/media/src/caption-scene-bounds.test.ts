import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { type Box, type Piece, SCENE_PERSPECTIVE_PX, type ShapePiece, type TextMeasure, pieceBounds, rectPath } from "@narriflow/caption-scene";
import { DEFAULT_CAPTION_PRESET } from "@narriflow/validators";
import { inkBounds, renderAssRaw } from "../scripts/caption-scene-probe";
import { assScript } from "./caption-ass";
import { SceneMeasurer, sceneEvents } from "./caption-scene-ass";

/**
 * The shared bounds (`pieceBounds`: safe-area shifts, fits, no-touch and occlusion checks) against real libass: each piece is
 * written by the real ASS writer and burned, and its ink box must be the reported box (antialiasing reaches under a pixel).
 */

const hasLibass = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }).stdout?.includes(" ass ") ?? false;
const CANVAS = { width: 1080, height: 1920 };
/** Shapes are measured from their paths: the measure is never asked. */
const noMeasure = (): TextMeasure => {
  throw new Error("a shape is not measured");
};

const shape = (track: Record<string, number>, extra: Partial<ShapePiece> = {}): ShapePiece => ({
  id: "probe",
  kind: "shape",
  z: 1,
  fromMs: 0,
  toMs: 2000,
  path: rectPath(-200, -50, 400, 100),
  fill: { colour: "#FFFFFF" },
  track: Object.fromEntries(Object.entries(track).map(([key, value]) => [key, [[0, value]]])),
  ...extra,
});

function burned(piece: Piece): Box {
  const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null);
  const ass = assScript(sceneEvents({ pieces: [piece] }, measurer, { canvas: CANVAS }), CANVAS, DEFAULT_CAPTION_PRESET);
  const ink = inkBounds(renderAssRaw({ ass, ...CANVAS, tMs: 500, background: "black" }), 40);
  if (!ink) throw new Error("nothing drawn");
  return ink;
}

/**
 * libass's camera for `\frx` and `\fry`: 20000 of its 1/64 px units, whatever the canvas (measured below). The model's
 * `SCENE_PERSPECTIVE_PX`, which the Studio draws with and the bounds use, is 326: until the two agree, a turned piece's near side
 * reaches a little further in the export than the bounds say.
 */
const LIBASS_CAMERA_PX = 312.5;

/** How much further a point `arm` px from the pivot on screen, `depth` px toward the camera, reaches under libass's camera than the model's. */
const cameraGap = (arm: number, depth: number) => {
  const reach = (camera: number) => (arm * camera) / (camera - depth);
  return Math.max(0, reach(LIBASS_CAMERA_PX) - reach(SCENE_PERSPECTIVE_PX));
};
const sin = (degrees: number) => Math.sin((degrees * Math.PI) / 180);
const cos = (degrees: number) => Math.cos((degrees * Math.PI) / 180);

/** The reported box holds the ink (but for `gap` px of camera difference) and is no more than `slack` px wider on any side. */
function expectHolds(piece: Piece, slack = 1.5, gap = 0): void {
  const box = pieceBounds(piece, 500, noMeasure)!;
  const ink = burned(piece);
  const under = Math.max(box.x1 - ink.x1, box.y1 - ink.y1, ink.x2 - box.x2, ink.y2 - box.y2);
  const over = Math.max(ink.x1 - box.x1, ink.y1 - box.y1, box.x2 - ink.x2, box.y2 - ink.y2);
  expect(under, `ink ${JSON.stringify(ink)} past the reported ${JSON.stringify(box)}`).toBeLessThanOrEqual(1 + gap);
  expect(over, `reported ${JSON.stringify(box)} looser than the ink ${JSON.stringify(ink)}`).toBeLessThanOrEqual(slack);
}

describe.skipIf(!hasLibass)("a stroked shape's bounds against libass", () => {
  test("half the stroke reaches past the path", () => {
    expectHolds(shape({ x: 540, y: 960 }, { path: rectPath(0, 0, 100, 100), fill: undefined, stroke: { widthPx: 20, colour: "#FFFFFF" } }), 0.5);
    expectHolds(shape({ x: 540, y: 960 }, { path: rectPath(0, 0, 100, 100), stroke: { widthPx: 20, colour: "#FFFFFF" } }), 0.5);
  });

  test("scaled and turned, the stroke scaling with the piece", () => {
    // Round joins round the turned corners off: the corners' box is a little wider than the ink.
    expectHolds(shape({ x: 540, y: 960, sx: 1.5, sy: 0.7, rz: 20 }, { path: rectPath(-50, -50, 100, 100), fill: undefined, stroke: { widthPx: 20, colour: "#FFFFFF" } }), 3.5);
  });
});

describe.skipIf(!hasLibass)("a sheared or turned piece's bounds against libass", () => {
  test("shear X, either way, alone and with scale and a Z turn", () => {
    expectHolds(shape({ x: 540, y: 960, skx: 30 }));
    expectHolds(shape({ x: 540, y: 960, skx: -30 }));
    expectHolds(shape({ x: 254, y: 1290, skx: 30 }));
    expectHolds(shape({ x: 540, y: 960, skx: 30, sx: 0.6, sy: 1.4, rz: -20 }));
  });

  test("Y and X turns, either way, and a turn with scale and a Z turn", () => {
    // A Y turn's near end: the 200 px arm foreshortened, brought 200 sin a toward the camera.
    expectHolds(shape({ x: 540, y: 960, ry: 35 }), 1.5, cameraGap(200 * cos(35), 200 * sin(35)));
    expectHolds(shape({ x: 540, y: 960, ry: -35 }), 1.5, cameraGap(200 * cos(35), 200 * sin(35)));
    // An X turn's near edge: the whole 200 px arm, brought 50 sin a toward the camera.
    expectHolds(shape({ x: 540, y: 960, rx: 35 }), 1.5, cameraGap(200, 50 * sin(35)));
    expectHolds(shape({ x: 540, y: 960, rx: -60 }), 1.5, cameraGap(200, 50 * sin(60)));
    // Scaled and Z-turned first: no corner is further than 1.3 * 206 px from the pivot.
    expectHolds(shape({ x: 540, y: 960, ry: 35, sx: 1.3, sy: 0.8, rz: 15 }), 2.5, cameraGap(1.3 * 206, 1.3 * 206 * sin(35)));
  });

  test("libass's camera is 312.5 px away, whatever the canvas size", () => {
    for (const canvas of [{ width: 2400, height: 1350 }, { width: 3000, height: 3000 }]) {
      const piece = shape({ x: canvas.width / 2, y: canvas.height / 2, ry: 30 }, { path: rectPath(-400, -30, 800, 60) });
      const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null);
      const ass = assScript(sceneEvents({ pieces: [piece] }, measurer, { canvas }), canvas, DEFAULT_CAPTION_PRESET);
      const ink = inkBounds(renderAssRaw({ ass, ...canvas, tMs: 500, background: "black" }), 128)!;
      // The near end of an 800 px plank turned 30 degrees: 400 cos 30 * c / (c - 400 sin 30), 962.3 px at 312.5 (896.3 at 326).
      const near = canvas.width / 2 - ink.x1;
      const camera = (near * 200) / (near - 400 * Math.cos(Math.PI / 6));
      expect(Math.abs(camera - LIBASS_CAMERA_PX)).toBeLessThan(1);
    }
  });
});
