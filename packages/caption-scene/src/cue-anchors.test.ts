import { describe, expect, test } from "bun:test";
import { demoCues } from "./demo";
import type { SceneCue } from "./input";
import { buildSceneProgram, sceneBuildKey } from "./registry";
import type { Piece } from "./scene";
import { sceneInput } from "./test-support";
import { DOODLE_DEMO } from "./templates/doodle";

const { cues: demo } = demoCues(DOODLE_DEMO);
const BASE = { xPct: 50, yPct: 67.19 };
const SEAM = { xPct: 50, yPct: 50 };

/** The demo's cues, the middle ones anchored at the seam. */
function anchored(seamFrom: number, seamTo: number): SceneCue[] {
  return demo.map((cue, at) => ({ ...cue, anchor: at >= seamFrom && at < seamTo ? SEAM : BASE }));
}

/** Top of every text piece of a cue, canvas px. */
function textYs(pieces: readonly Piece[], cue: number): number[] {
  return pieces
    .filter((piece) => piece.kind === "text" && Number(piece.id.split(":")[1]) === cue)
    .map((piece) => (piece.track.y ? piece.track.y[piece.track.y.length - 1]![1] : 0));
}

describe("a cue anchored off the target's anchor", () => {
  const cues = anchored(1, 2);
  const input = sceneInput(cues, { anchor: BASE });
  const scene = buildSceneProgram("doodle", input);
  const plain = buildSceneProgram("doodle", sceneInput(demo, { anchor: BASE }));
  const atSeam = buildSceneProgram("doodle", sceneInput(demo, { anchor: SEAM }));
  const shift = ((SEAM.yPct - BASE.yPct) / 100) * 1920;

  test("every cue sits where a build at its own anchor puts it (Fill, seam, Fill)", () => {
    expect(demo.length).toBeGreaterThanOrEqual(3);
    for (const [cue, from] of [[cues[0]!.index, plain], [cues[1]!.index, atSeam], [cues[2]!.index, plain]] as const) {
      const got = textYs(scene.pieces, cue);
      expect(got.length).toBeGreaterThan(0);
      expect(got).toEqual(textYs(from.pieces, cue));
    }
    expect(textYs(scene.pieces, cues[1]!.index)[0]).toBeCloseTo(textYs(plain.pieces, cues[1]!.index)[0]! + shift, 3);
  });

  test("each cue keeps its pieces' ids, windows and order; only its place moves", () => {
    const key = (piece: Piece) => `${piece.id}|${piece.fromMs}|${piece.toMs}|${piece.z}`;
    // The seam build differs from the plain one only by the cue's own y; the ids and windows are the plain build's.
    expect(scene.pieces.map(key)).toEqual(plain.pieces.map(key));
    const ids = scene.pieces.map((piece) => piece.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("cues all at the target's anchor build exactly what they built before", () => {
    const flat = demo.map((cue) => ({ ...cue, anchor: BASE }));
    expect(JSON.stringify(buildSceneProgram("doodle", sceneInput(flat, { anchor: BASE })))).toBe(JSON.stringify(plain));
    expect(sceneBuildKey("doodle", sceneInput(flat, { anchor: BASE }), "en")).toBe(sceneBuildKey("doodle", sceneInput(demo, { anchor: BASE }), "en"));
  });

  test("the build key tells a moved cue from an unmoved one", () => {
    expect(sceneBuildKey("doodle", input, "en")).not.toBe(sceneBuildKey("doodle", sceneInput(demo, { anchor: BASE }), "en"));
  });
});
