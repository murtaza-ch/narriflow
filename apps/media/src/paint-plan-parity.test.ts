import { describe, expect, test } from "bun:test";
import {
  evaluatePiece,
  paintDrawn,
  paintLayerAlphas,
  paintLayerBlur,
  paintLayers,
  paintOrder,
  paintProbesScene,
  type Piece,
  rectPath,
  type ShapePiece,
  type TextPiece,
} from "@narriflow/caption-scene";
import type { AssEvent } from "./ass-format";
import { ASS_BLUR_PER_SIGMA, alphaByte } from "./ass-format";
import { SceneMeasurer, sceneEvents } from "./caption-scene-ass";

/**
 * The shared paint plan (`@narriflow/caption-scene` paint-plan.ts), which the Studio painter follows, against the
 * events the export's writer emits (motion graphics ticket 11).
 *
 * Every emitted event is IDENTIFIED independently of the plan: each piece is also written on its own, and an event of
 * the whole scene is the event of exactly one (piece, layer) because its full text (position, drawing, colours,
 * tags) is unique to it. The whole scene's sequence of identities must then equal the plan's order exactly (same-layer
 * events included), and each identified event must carry the plan's alphas, blur and clip. A piece the plan never
 * draws (empty or reversed clip, zero scale, faded) emits nothing. Built-in mutations prove the checks bite.
 */

const CANVAS = { width: 1080, height: 1920 };
const still = (value: number) => [[0, value]] as const;
const DURATION = 10_000;

function shape(id: string, z: number, x: number, extra: Partial<ShapePiece> = {}): ShapePiece {
  return { id, kind: "shape", z, fromMs: 0, toMs: DURATION, track: { x: still(x), y: still(140) }, path: rectPath(0, 0, 60, 60), fill: { colour: "#FFFFFF" }, ...extra };
}
const shadow = (dy: number, alpha: number, blur = 0) => ({ dx: 0, dy, blur, colour: "#000000", alpha });
const clipBox = (x1: number, y1: number, x2: number, y2: number, more: { radius?: number; inverse?: boolean } = {}) => ({ x1: still(x1), y1: still(y1), x2: still(x2), y2: still(y2), ...more });

/** Pieces beyond the probes: five-plus shadows, outlined and hollow text shadows, every kind of clip, an animated piece. */
function extraPieces(): Piece[] {
  const text = (id: string, y: number, extra: Partial<TextPiece>): TextPiece => ({
    id, kind: "text", z: 3, fromMs: 0, toMs: DURATION, track: { x: still(500), y: still(y) }, text: "Parity", face: "Inter Tight Bold", sizePx: 80, letterSpacingEm: 0, fill: "#FFFFFF", anchor: "baseline-center", ...extra,
  });
  return [
    shape("many-shadows", 2, 100, { fill: { colour: "#FFFFFF", alpha: 0.7 }, shadows: [1, 2, 3, 4, 5, 6].map((k) => shadow(k * 4, 0.1 * k, k)) }),
    shape("outline-only", 2, 200, { fill: undefined, stroke: { widthPx: 6, colour: "#FF0000", alpha: 0.6 }, shadows: [shadow(8, 0.5, 3)] }),
    shape("filled-stroked", 2, 300, { fill: { colour: "#00FF00" }, stroke: { widthPx: 4, colour: "#0000FF", alpha: 0.4 }, track: { x: still(300), y: still(140), o: still(0.8), blur: still(2), sx: still(2), sy: still(2) } }),
    shape("rect-clip", 2, 400, { clip: clipBox(400, 140, 430, 200) }),
    shape("inverse-clip", 2, 500, { clip: clipBox(510, 150, 540, 180, { inverse: true }) }),
    shape("inverse-reversed-clip", 2, 600, { clip: clipBox(640, 180, 610, 150, { inverse: true }) }),
    shape("rounded-clip", 2, 700, { clip: clipBox(-25, -25, 25, 25, { radius: 8 }), origin: { dx: 30, dy: 30 } }),
    shape("empty-clip", 2, 800, { clip: clipBox(800, 140, 800, 200) }),
    shape("zero-scale", 2, 900, { track: { x: still(900), y: still(140), sx: still(0) } }),
    // Sampled-event path: it moves and fades, so the writer cuts it into spans.
    shape("animated", 4, 100, { shadows: [shadow(6, 0.4, 2)], track: { x: [[0, 100], [600, 400, "out"]], y: still(300), o: [[0, 0.2], [400, 1]] }, toMs: 900 }),
    text("outlined", 900, { fillAlpha: 0.5, stroke: { widthPx: 5, colour: "#FF0000", alpha: 0.9 }, shadows: [shadow(6, 0.6, 4)] }),
    text("hollow", 1100, { fillAlpha: 0, stroke: { widthPx: 5, colour: "#FF0000" }, shadows: [shadow(6, 0.6)], track: { x: still(500), y: still(1100), o: still(0.5) } }),
    text("faded-away", 1300, { track: { x: still(500), y: still(1300), o: still(0.001) } }),
  ];
}

const measurer = () => new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null, true);
const write = (pieces: readonly Piece[]) => sceneEvents({ pieces }, measurer(), { canvas: CANVAS, frameRate: { numerator: 30, denominator: 1 } });

interface Identity {
  readonly piece: number;
  readonly layer: number;
  /** Which of that layer's events (spans of a moving piece), in order. */
  readonly span: number;
}

/** Each piece written on its own: its events are layer-major (layers sorted by sub-layer, then spans in time). */
function identities(pieces: readonly Piece[]): { byText: Map<string, Identity>; perPiece: Identity[][] } {
  const byText = new Map<string, Identity>();
  const perPiece = pieces.map((piece, index) => {
    const events = write([piece]);
    const layers = paintLayers(piece);
    if (events.length === 0) return [];
    const spans = events.length / layers.length;
    if (!Number.isInteger(spans)) throw new Error(`${piece.id}: ${events.length} events for ${layers.length} layers`);
    if (spans > 1 && new Set(layers.map((layer) => layer.sub)).size !== layers.length) throw new Error(`${piece.id}: a moving piece with shared sub-layers cannot be identified`);
    return events.map((event, at): Identity => {
      const identity = { piece: index, layer: Math.floor(at / spans), span: at % spans };
      if (byText.has(event.text)) throw new Error(`${piece.id}: event text is not unique, so it cannot be identified`);
      byText.set(event.text, identity);
      return identity;
    });
  });
  return { byText, perPiece };
}

const numbers = (text: string) => text.split(",").map(Number);
const tag = (text: string, name: string) => {
  const match = new RegExp(`\\\\${name}([^\\\\}]+)`).exec(text);
  return match ? match[1]! : null;
};
const alphaTag = (text: string, name: string) => {
  const value = tag(text, name);
  return value === null ? null : Number.parseInt(value.replace(/[&H]/g, ""), 16);
};

/** Every way `events` (the whole scene's) differ from the plan, as readable strings. */
function parityFailures(pieces: readonly Piece[], events: readonly AssEvent[]): string[] {
  const { byText, perPiece } = identities(pieces);
  const failures: string[] = [];
  const name = (identity: Identity) => `${pieces[identity.piece]!.id}:${paintLayers(pieces[identity.piece]!)[identity.layer]!.kind}${identity.layer}#${identity.span}`;
  const found = events.map((event) => byText.get(event.text));
  found.forEach((identity, at) => {
    if (!identity) failures.push(`event ${at} is no piece's event: ${events[at]!.text.slice(0, 80)}`);
  });

  // Order: the plan's order over every piece that draws, each layer expanded to its spans.
  const drawing = pieces.map((_, index) => index).filter((index) => perPiece[index]!.length > 0);
  const expected = paintOrder(pieces, drawing).flatMap(({ pieceIndex, layerIndex }) => perPiece[pieceIndex]!.filter((identity) => identity.layer === layerIndex));
  const actual = found.filter((identity): identity is Identity => identity !== undefined);
  if (actual.map(name).join(" ") !== expected.map(name).join(" ")) failures.push(`order:\n  expected ${expected.map(name).join(" ")}\n  actual   ${actual.map(name).join(" ")}`);

  // Pieces the plan never draws emit nothing.
  pieces.forEach((piece, index) => {
    const ever = [0, 100, 300, 600, 899].some((t) => t >= piece.fromMs && t < piece.toMs && paintDrawn(evaluatePiece(piece, t)));
    if (!ever && perPiece[index]!.length > 0) failures.push(`${piece.id} draws nothing in the plan but emits events`);
    if (ever && perPiece[index]!.length === 0) failures.push(`${piece.id} draws in the plan but emits nothing`);
  });

  events.forEach((event, at) => {
    const identity = found[at];
    if (!identity) return;
    const piece = pieces[identity.piece]!;
    const layer = paintLayers(piece)[identity.layer]!;
    const where = name(identity);
    if (event.layer !== piece.z * 10 + layer.sub) failures.push(`${where}: ASS layer ${event.layer}, plan ${piece.z * 10 + layer.sub}`);
    // Alpha and blur of the event's first frame (a still piece has one; a moving piece's span starts there).
    const startMs = identity.span === 0 ? Math.max(piece.fromMs, 0) : event.startSec * 1000;
    const pose = evaluatePiece(piece, Math.max(piece.fromMs, startMs));
    if (identity.span === 0) {
      const alphas = paintLayerAlphas(piece, layer);
      if (alphas.fill !== null && alphaTag(event.text, "1a") !== alphaByte(alphas.fill * pose.o)) failures.push(`${where}: fill alpha ${alphaTag(event.text, "1a")}, plan ${alphaByte(alphas.fill * pose.o)}`);
      if (alphas.outline !== null && alphaTag(event.text, "3a") !== alphaByte(alphas.outline * pose.o)) failures.push(`${where}: outline alpha ${alphaTag(event.text, "3a")}, plan ${alphaByte(alphas.outline * pose.o)}`);
      const blur = tag(event.text, "blur");
      const sigma = paintLayerBlur(piece, layer, pose) * ASS_BLUR_PER_SIGMA;
      if (Math.abs((blur === null ? 0 : Number(blur)) - sigma) > 0.01) failures.push(`${where}: blur ${blur}, plan ${sigma}`);
    }
    // Clip: none, a rounded vector clip, or the rectangle normalised, as the plan's pose has it.
    const clip = pose.clip;
    const rect = /\\(i?clip)\(([-\d.,]+)\)/.exec(event.text);
    const vector = /\\(i?clip)\(4,/.exec(event.text);
    if (!clip) {
      if (rect || vector) failures.push(`${where}: a clip the plan does not have`);
    } else if (clip.radius !== undefined) {
      if (!vector || vector[1] !== (clip.inverse ? "iclip" : "clip")) failures.push(`${where}: missing its rounded ${clip.inverse ? "inverse " : ""}clip`);
    } else {
      const want = [Math.min(clip.x1, clip.x2), Math.min(clip.y1, clip.y2), Math.max(clip.x1, clip.x2), Math.max(clip.y1, clip.y2)];
      if (!rect || rect[1] !== (clip.inverse ? "iclip" : "clip") || numbers(rect[2]!).some((value, k) => Math.abs(value - want[k]!) > 0.01)) failures.push(`${where}: clip ${rect?.[0] ?? "missing"}, plan ${clip.inverse ? "\\iclip" : "\\clip"}(${want.join(",")})`);
    }
  });
  return failures;
}

describe("paint plan vs the export's events, by identity", () => {
  const pieces = [...paintProbesScene().pieces, ...extraPieces()];
  const events = write(pieces);

  test("every emitted event is one (piece, layer); their order is the plan's; alphas, blur and clips agree", () => {
    expect(parityFailures(pieces, events)).toEqual([]);
    // The fixture covers what it claims: shared shadow sub-layers, a moving piece in several spans, every clip kind.
    const { perPiece } = identities(pieces);
    const id = (name: string) => pieces.findIndex((piece) => piece.id === name);
    expect(perPiece[id("animated")]!.some((identity) => identity.span > 0)).toBe(true);
    for (const name of ["empty-clip", "zero-scale", "faded-away", "clip:reversed"]) expect([name, perPiece[id(name)]!.length]).toEqual([name, 0]);
    for (const name of ["rect-clip", "inverse-clip", "inverse-reversed-clip", "rounded-clip"]) expect([name, perPiece[id(name)]!.length]).toEqual([name, 1]);
  });

  test("mutations fail: two same-layer events swapped, a clip dropped, a clip changed, an event dropped", () => {
    // Two distinct events on the same ASS layer (the opaque square's fill and the red bar's fill, both z 1 fills).
    const at = events.findIndex((event, k) => k + 1 < events.length && events[k + 1]!.layer === event.layer && event.text !== events[k + 1]!.text);
    expect(at).toBeGreaterThanOrEqual(0);
    const swapped = [...events];
    [swapped[at], swapped[at + 1]] = [swapped[at + 1]!, swapped[at]!];
    expect(parityFailures(pieces, swapped).some((failure) => failure.startsWith("order"))).toBe(true);

    const clipped = events.findIndex((event) => /\\clip\([-\d.,]+\)/.test(event.text));
    const dropClip = events.map((event, k) => (k === clipped ? { ...event, text: event.text.replace(/\\clip\([-\d.,]+\)/, "") } : event));
    expect(parityFailures(pieces, dropClip).length).toBeGreaterThan(0);
    const moveClip = events.map((event, k) => (k === clipped ? { ...event, text: event.text.replace(/\\clip\(([-\d.]+),/, (_m, x: string) => `\\clip(${Number(x) + 5},`) } : event));
    expect(parityFailures(pieces, moveClip).length).toBeGreaterThan(0);

    expect(parityFailures(pieces, events.slice(1)).length).toBeGreaterThan(0);
  });
});
