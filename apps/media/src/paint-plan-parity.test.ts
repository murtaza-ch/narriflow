import { describe, expect, test } from "bun:test";
import { evaluatePiece, paintDrawn, paintLayerAlphas, paintLayerBlur, paintOrder, paintProbesScene, type Piece, rectPath, type ShapePiece, type TextPiece } from "@narriflow/caption-scene";
import { ASS_BLUR_PER_SIGMA, alphaByte } from "./ass-format";
import { SceneMeasurer, sceneEvents } from "./caption-scene-ass";

/**
 * The shared paint plan (`@narriflow/caption-scene` paint-plan.ts), which the Studio painter follows, against the
 * events the export's writer emits for the same pieces (motion graphics ticket 11): the same layers in the same
 * order (ASS layer number, then read order), the same alphas, the same blur, and nothing for a frame the plan says
 * draws nothing.
 */

const CANVAS = { width: 1080, height: 1920 };
const still = (value: number) => [[0, value]] as const;

/** Pieces beyond the probes: five-plus shadows, outlined and hollow text shadows, an outline-only shadowed shape. */
function extraPieces(): Piece[] {
  const shape = (id: string, z: number, extra: Partial<ShapePiece>): ShapePiece => ({ id, kind: "shape", z, fromMs: 0, toMs: 10_000, track: { x: still(100), y: still(100) }, path: rectPath(0, 0, 80, 80), ...extra });
  const shadow = (dy: number, alpha: number, blur = 0) => ({ dx: 0, dy, blur, colour: "#000000", alpha });
  const text = (id: string, extra: Partial<TextPiece>): TextPiece => ({
    id, kind: "text", z: 3, fromMs: 0, toMs: 10_000, track: { x: still(500), y: still(900) }, text: "Parity", face: "Inter Tight Bold", sizePx: 80, letterSpacingEm: 0, fill: "#FFFFFF", anchor: "baseline-center", ...extra,
  });
  return [
    shape("many-shadows", 2, { fill: { colour: "#FFFFFF", alpha: 0.7 }, shadows: [1, 2, 3, 4, 5, 6].map((k) => shadow(k * 4, 0.1 * k, k)) }),
    shape("outline-only", 2, { stroke: { widthPx: 6, colour: "#FF0000", alpha: 0.6 }, shadows: [shadow(8, 0.5, 3)] }),
    shape("filled-stroked", 2, { fill: { colour: "#00FF00" }, stroke: { widthPx: 4, colour: "#0000FF", alpha: 0.4 }, track: { x: still(120), y: still(110), o: still(0.8), blur: still(2), sx: still(2), sy: still(2) } }),
    text("outlined", { fillAlpha: 0.5, stroke: { widthPx: 5, colour: "#FF0000", alpha: 0.9 }, shadows: [shadow(6, 0.6, 4)] }),
    text("hollow", { fillAlpha: 0, stroke: { widthPx: 5, colour: "#FF0000" }, shadows: [shadow(6, 0.6)], track: { x: still(500), y: still(1100), o: still(0.5) } }),
    text("faded-away", { track: { x: still(500), y: still(1300), o: still(0.001) } }),
  ];
}

const tag = (text: string, name: string) => {
  const match = new RegExp(`\\\\${name}([^\\\\}]+)`).exec(text);
  return match ? match[1]! : null;
};
const alphaTag = (text: string, name: string) => {
  const value = tag(text, name);
  return value === null ? null : Number.parseInt(value.replace(/[&H]/g, ""), 16);
};

describe("paint plan vs the export's events", () => {
  const pieces = [...paintProbesScene().pieces, ...extraPieces()];
  const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null, true);
  const events = sceneEvents({ pieces }, measurer, { canvas: CANVAS, frameRate: { numerator: 30, denominator: 1 } });
  const drawn = pieces.map((_, index) => index).filter((index) => paintDrawn(evaluatePiece(pieces[index]!, 0)));
  const plan = paintOrder(pieces, drawn);

  test("the same layers in the same order, and nothing for a frame the plan does not draw", () => {
    expect(events.length).toBe(plan.length);
    plan.forEach((entry, at) => {
      expect([pieces[entry.pieceIndex]!.id, entry.layer.kind, events[at]!.layer]).toEqual([pieces[entry.pieceIndex]!.id, entry.layer.kind, pieces[entry.pieceIndex]!.z * 10 + entry.layer.sub]);
    });
    // The reversed clip and the all-but-transparent text draw nothing in either.
    expect(drawn.map((index) => pieces[index]!.id)).not.toContain("clip:reversed");
    expect(drawn.map((index) => pieces[index]!.id)).not.toContain("faded-away");
  });

  test("the same alphas: fill and outline, times the piece's opacity", () => {
    plan.forEach((entry, at) => {
      const piece = pieces[entry.pieceIndex]!;
      const o = evaluatePiece(piece, 0).o;
      const alphas = paintLayerAlphas(piece, entry.layer);
      const text = events[at]!.text;
      const where = `${piece.id} ${entry.layer.kind}`;
      if (alphas.fill !== null) expect([where, alphaTag(text, "1a")]).toEqual([where, alphaByte(alphas.fill * o)]);
      if (alphas.outline !== null) expect([where, alphaTag(text, "3a")]).toEqual([where, alphaByte(alphas.outline * o)]);
    });
  });

  test("the same blur, in screen px whatever the scale", () => {
    plan.forEach((entry, at) => {
      const piece = pieces[entry.pieceIndex]!;
      const sigma = paintLayerBlur(piece, entry.layer, evaluatePiece(piece, 0));
      const blur = tag(events[at]!.text, "blur");
      expect([piece.id, entry.layer.kind, blur === null ? 0 : Number(blur)]).toEqual([piece.id, entry.layer.kind, expect.closeTo(sigma * ASS_BLUR_PER_SIGMA, 1) as unknown as number]);
    });
  });
});
