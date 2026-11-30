import type { CaptionScene, Piece, ShapePiece, TextPiece } from "./scene";
import { rectPath } from "./shapes";

/**
 * The paint-parity probes (motion graphics ticket 11): one still scene with one cell per way the Studio painter
 * and the worker's ASS writer could paint the same pieces differently. The Studio draws it on
 * `/prototype/caption-parity?probe=1`, `apps/media/scripts/painter-parity.ts` burns it with libass, and the two
 * frames are compared cell by cell. Every piece holds still from 0 ms.
 */

export const PAINT_PROBES_CANVAS = { width: 1080, height: 1920 } as const;

/** Each probe's cell, canvas px, and what it exercises. */
export const PAINT_PROBE_CELLS = [
  { id: "equal-z-stroke", x: 0, y: 0, note: "an opaque piece and a later equal-z piece over its stroke" },
  { id: "equal-z-shadow", x: 540, y: 0, note: "two overlapping equal-z pieces that both cast shadows" },
  { id: "shape-shadow-alpha", x: 0, y: 480, note: "a half-alpha fill casting an alpha-1 shadow" },
  { id: "scaled-track-blur", x: 540, y: 480, note: "track blur on a piece scaled 3x" },
  { id: "scaled-shadow-blur", x: 0, y: 960, note: "shadow blur on a piece scaled 2.5x" },
  { id: "anisotropic-blur", x: 540, y: 960, note: "track blur on a piece scaled 3x by 1x" },
  { id: "reversed-clip", x: 0, y: 1440, note: "a clip whose x1 > x2 (libass draws nothing)" },
  { id: "translucent-outlined-text", x: 540, y: 1440, note: "text with a 40% fill over a stroke" },
] as const;

const TO = 60_000;
const still = (value: number) => [[0, value]] as const;

function rect(id: string, x: number, y: number, w: number, h: number, extra: Partial<ShapePiece> = {}): ShapePiece {
  return { id, kind: "shape", z: 1, fromMs: 0, toMs: TO, track: { x: still(x), y: still(y) }, path: rectPath(0, 0, w, h), fill: { colour: "#FFFFFF" }, ...extra };
}

/** The probe scene. */
export function paintProbesScene(): CaptionScene {
  const cell = (id: (typeof PAINT_PROBE_CELLS)[number]["id"]) => PAINT_PROBE_CELLS.find((candidate) => candidate.id === id)!;
  const pieces: Piece[] = [];
  {
    const { x, y } = cell("equal-z-stroke");
    pieces.push(rect("stroke:square", x + 120, y + 120, 240, 240, { stroke: { widthPx: 40, colour: "#111111" } }));
    pieces.push(rect("stroke:bar", x + 110, y + 150, 30, 180, { fill: { colour: "#E53935" } }));
  }
  {
    const { x, y } = cell("equal-z-shadow");
    // B's shadow falls up and left, onto A: libass puts it under A's fill (all equal-z shadows first).
    pieces.push(rect("shadow:a", x + 90, y + 100, 220, 180, { shadows: [{ dx: 36, dy: 36, blur: 0, colour: "#111111", alpha: 1 }] }));
    pieces.push(rect("shadow:b", x + 220, y + 180, 220, 180, { fill: { colour: "#1E88E5" }, shadows: [{ dx: -48, dy: -48, blur: 0, colour: "#111111", alpha: 1 }] }));
  }
  {
    const { x, y } = cell("shape-shadow-alpha");
    pieces.push(rect("alpha:square", x + 120, y + 120, 200, 200, { fill: { colour: "#FFFFFF", alpha: 0.5 }, shadows: [{ dx: 80, dy: 0, blur: 0, colour: "#111111", alpha: 1 }] }));
  }
  {
    const { x, y } = cell("scaled-track-blur");
    pieces.push(rect("blur:track", x + 270, y + 240, 60, 60, { track: { x: still(x + 270), y: still(y + 240), sx: still(3), sy: still(3), blur: still(6) }, origin: { dx: 30, dy: 30 } }));
  }
  {
    const { x, y } = cell("scaled-shadow-blur");
    pieces.push(rect("blur:shadow", x + 250, y + 220, 80, 80, { track: { x: still(x + 250), y: still(y + 220), sx: still(2.5), sy: still(2.5) }, origin: { dx: 40, dy: 40 }, shadows: [{ dx: 0, dy: 12, blur: 8, colour: "#111111", alpha: 0.8 }] }));
  }
  {
    const { x, y } = cell("anisotropic-blur");
    pieces.push(rect("blur:wide", x + 270, y + 240, 80, 80, { track: { x: still(x + 270), y: still(y + 240), sx: still(3), sy: still(1), blur: still(6) }, origin: { dx: 40, dy: 40 } }));
  }
  {
    const { x, y } = cell("reversed-clip");
    pieces.push(rect("clip:reversed", x + 140, y + 140, 260, 200, { fill: { colour: "#43A047" }, clip: { x1: still(x + 400), y1: still(y + 140), x2: still(x + 140), y2: still(y + 340) } }));
  }
  {
    const { x, y } = cell("translucent-outlined-text");
    const text: TextPiece = {
      id: "text:outlined", kind: "text", z: 1, fromMs: 0, toMs: TO, track: { x: still(x + 270), y: still(y + 290) },
      text: "Hello", face: "Inter Tight Bold", sizePx: 150, letterSpacingEm: 0, fill: "#FFFFFF", fillAlpha: 0.4, stroke: { widthPx: 10, colour: "#E53935" }, anchor: "baseline-center",
    };
    pieces.push(text);
  }
  return { pieces };
}
