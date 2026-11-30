import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Frames, type Measure, type Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";

/**
 * action-button timing (families.md "Catalog and program rules"): every reveal and the one
 * confirmation finish inside the initial motion window (at most 800 ms), so the reading hold is still
 * and shows the completed label; the action label reads before it. The conformance suite has no
 * timing rule, because wave-1 toggles press during their hold.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const canvas = { width: 1080, height: 1920 };
const FROM = 1000;
const MOTION_MS = 800;
const ids = motionGraphicTemplates.filter((template) => template.family === "action-button").map((template) => template.id);
const LONG = { action: "Get the complete guide", destination: "narriflow.com/guides/editing/creator-checklist-2027", detail: "Free creator checklist for every editor", completed: "You are on the list" };

function build(templateId: string, durationSec: number, fields: Record<string, string> = {}): Piece[] {
  const graphic = { id: "g", templateId, centerX: 50, centerY: 68, scale: 1, fields, images: {}, fonts: {}, colours: {} };
  return buildMotionGraphic(graphic, { canvas, measure, fromMs: FROM, toMs: FROM + durationSec * 1000, zBase: 0 })!.pieces;
}

/** Every instant something changes: keyframes of every track and clip, and where pieces start and stop. */
function changes(pieces: readonly Piece[], toMs: number): number[] {
  const times = new Set<number>();
  const add = (frames: Frames | undefined) => {
    // A single frame is a constant, not a change.
    if (frames && frames.length > 1) for (const frame of frames) times.add(frame[0]);
  };
  for (const piece of pieces) {
    for (const frames of Object.values(piece.track) as (Frames | undefined)[]) add(frames);
    if (piece.clip) for (const key of ["x1", "y1", "x2", "y2"] as const) add(piece.clip[key]);
    if (piece.fromMs > FROM) times.add(piece.fromMs);
    if (piece.toMs < toMs) times.add(piece.toMs);
  }
  return [...times].sort((a, b) => a - b);
}

/** Ms (10 ms steps) in `[from, to)` where a text piece reading `text` is fully drawn. */
function readableMs(pieces: readonly Piece[], text: string, from: number, to: number): number {
  let ms = 0;
  for (let t = from; t < to; t += 10) {
    const shown = pieces.some((piece) => piece.kind === "text" && piece.text === text && t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).o > 0.99);
    if (shown) ms += 10;
  }
  return ms;
}

describe("action-button", () => {
  test.each(ids)("%s: everything settles in the first 800 ms; the hold is still", (id) => {
    for (const durationSec of [1, 4, 30]) {
      for (const fields of [{}, LONG, { destination: "", detail: "", completed: "" }]) {
        const toMs = FROM + durationSec * 1000;
        const times = changes(build(id, durationSec, fields), toMs);
        const middle = (FROM + toMs) / 2;
        const intro = Math.max(...times.filter((t) => t < middle));
        const outro = Math.min(...times.filter((t) => t >= middle));
        expect(intro - FROM).toBeLessThanOrEqual(MOTION_MS + 0.5);
        // At least 40% of the graphic is the still hold, as `phases` reserves.
        expect(outro - intro).toBeGreaterThanOrEqual(0.4 * durationSec * 1000 - 0.5);
      }
    }
  });

  test.each(ids)("%s: the action reads before the confirmation, the completed label through the hold", (id) => {
    for (const durationSec of [1, 4]) {
      const toMs = FROM + durationSec * 1000;
      const pieces = build(id, durationSec);
      const times = changes(pieces, toMs);
      const middle = (FROM + toMs) / 2;
      const intro = Math.max(...times.filter((t) => t < middle));
      const outro = Math.min(...times.filter((t) => t >= middle));
      expect(readableMs(pieces, "Get the guide", FROM, intro)).toBeGreaterThanOrEqual(durationSec === 1 ? 50 : 100);
      expect(readableMs(pieces, "You're in", intro + 1, outro)).toBeGreaterThanOrEqual(outro - intro - 20);
    }
  });
});
