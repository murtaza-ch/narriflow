import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { TextPiece } from "@narriflow/caption-scene";
import { DEFAULT_CAPTION_PRESET } from "@narriflow/validators";
import sharp from "sharp";
import { renderAssRaw } from "../scripts/caption-scene-probe";
import { inkDifference } from "../scripts/caption-scene-triptych";
import { assScript } from "./caption-ass";
import { SceneMeasurer, sceneEvents } from "./caption-scene-ass";

const hasLibass = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }).stdout?.includes(" ass ") ?? false;
const canvas = { width: 720, height: 600 };
const cases = [
  { name: "shear0", sx: 1.1, sy: 1, rx: 0, ry: 0, rz: 0 },
  { name: "unequal", sx: 1.1, sy: 0.8, rx: 0, ry: 0, rz: 0 },
  { name: "rz", sx: 1.1, sy: 0.8, rx: 0, ry: 0, rz: 14 },
  { name: "rx", sx: 1.1, sy: 0.8, rx: 14, ry: 0, rz: 0 },
  { name: "ry", sx: 1.1, sy: 0.8, rx: 0, ry: 14, rz: 0 },
  { name: "combined", sx: 1.1, sy: 0.8, rx: 10, ry: 14, rz: 8 },
  { name: "combined", sx: 1.1, sy: 0.8, rx: 10, ry: 14, rz: 8, animated: true },
] as const;

/** Real Studio ink, not inferred tag values. See __fixtures__/scene-transforms/README.md. */
describe.skipIf(!hasLibass)("positioned Nastaliq glyphs transform as in the Studio", () => {
  const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), "ur");
  for (const pose of cases) {
    test(`${pose.name}${"animated" in pose ? " sampled" : ""}: real libass ink stays within MAE 8 of Studio ink`, async () => {
      const piece: TextPiece = {
        id: "transform-parity",
        kind: "text",
        z: 0,
        fromMs: 0,
        toMs: 1000,
        text: "اچھا",
        face: "Fugaz One",
        sizePx: 190,
        letterSpacingEm: -0.01,
        anchor: "baseline-center",
        fill: "#FFFFFF",
        track: {
          x: [[0, 360]], y: [[0, 420]], sx: [[0, pose.sx]], sy: [[0, pose.sy]],
          rx: "animated" in pose ? [[0, 0], [500, pose.rx], [1000, 0]] : [[0, pose.rx]],
          ry: "animated" in pose ? [[0, 0], [500, pose.ry], [1000, 0]] : [[0, pose.ry]],
          rz: "animated" in pose ? [[0, 0], [500, pose.rz], [1000, 0]] : [[0, pose.rz]],
        },
      };
      const ass = assScript(sceneEvents({ pieces: [piece] }, measurer, { canvas }), canvas, DEFAULT_CAPTION_PRESET);
      const exported = renderAssRaw({ ass, ...canvas, tMs: 500, background: "0x707070" });
      const studio = await sharp(join(import.meta.dir, "__fixtures__/scene-transforms", `urdu-${pose.name}.png`)).removeAlpha().raw().toBuffer();
      const difference = inkDifference(exported, { ...canvas, data: studio }, 0, canvas.height);
      expect(difference.pixels).toBeGreaterThan(9000);
      expect(difference.mae).toBeLessThan(8);
    }, 30_000);
  }
});
