import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { type Box, type Piece, type ShapePiece, type TextMeasure, pieceBounds, rectPath } from "@narriflow/caption-scene";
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

/** The reported box holds the ink and is no more than `slack` px wider on any side. */
function expectHolds(piece: Piece, slack = 1.5): void {
  const box = pieceBounds(piece, 500, noMeasure)!;
  const ink = burned(piece);
  const under = Math.max(box.x1 - ink.x1, box.y1 - ink.y1, ink.x2 - box.x2, ink.y2 - box.y2);
  const over = Math.max(ink.x1 - box.x1, ink.y1 - box.y1, box.x2 - ink.x2, box.y2 - ink.y2);
  expect(under, `ink ${JSON.stringify(ink)} past the reported ${JSON.stringify(box)}`).toBeLessThanOrEqual(1);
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
