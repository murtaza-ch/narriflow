import { describe, expect, test } from "bun:test";
import { evaluatePiece, type Measure, type Piece } from "@narriflow/caption-scene";
import { type GraphicTemplateSpec, motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { decorativePhases } from "../kit/hold-motion";
import { DOODLE_CHALK_DESIGNS } from "./doodle-chalk";

const measure: Measure = (text, _face, sizePx) => ({ advance: text.length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const TEMPLATES = motionGraphicTemplates.filter((template) => template.family === "doodle-chalk");
const INK = "#123456";
const ACCENT = "#ABCDEF";

const build = (template: GraphicTemplateSpec, toMs: number) =>
  buildMotionGraphic(
    { id: "g", templateId: template.id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: {}, images: {}, fonts: {}, colours: { ink: INK, accent: ACCENT } },
    { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs, zBase: 0 },
  )!.pieces;

const keyTimes = (piece: Piece) => Object.values(piece.track).flatMap((frames) => (frames ?? []).map((frame) => frame[0]));
const colourOf = (piece: Piece) => (piece.kind === "shape" ? piece.fill?.colour : undefined);
/** When a piece has fully arrived: its first instant, or the end of its pop. */
const arrived = (piece: Piece, introEnd: number) => Math.max(piece.fromMs, ...keyTimes(piece).filter((t) => t < introEnd - 1e-6));

describe("doodle-chalk", () => {
  test("twenty text-free marks; only the twinkling, bobbing and rocking decorations declare hold motion", () => {
    expect(TEMPLATES).toHaveLength(25);
    expect(TEMPLATES.filter((template) => template.holdMotion === "decorative").map((template) => template.id)).toEqual([
      "doodle-chalk-sparkle-trio",
      "doodle-chalk-cloud",
      "doodle-chalk-halo",
      "doodle-chalk-heart-trio",
      "doodle-chalk-flower",
      "doodle-chalk-dizzy",
      "doodle-chalk-zzz",
      "doodle-chalk-music-notes",
      "doodle-chalk-flame",
    ]);
  });

  test.each(TEMPLATES.map((template) => [template.id, template] as const))("%s: at most 24 chunks per stroke and 48 drawn chunks in all", (_id, template) => {
    const pieces = build(template, 4000);
    const strokes = new Map<string, number>();
    for (const piece of pieces) {
      const stroke = piece.id.match(/^mg:g:(s\d+m\d+)c\d+$/)?.[1];
      if (stroke) strokes.set(stroke, (strokes.get(stroke) ?? 0) + 1);
    }
    expect(Math.max(0, ...strokes.values())).toBeLessThanOrEqual(24);
    expect([...strokes.values()].reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(48);
    expect(pieces.length).toBeLessThanOrEqual(64);
  });

  test.each(TEMPLATES.map((template) => [template.id, template] as const))("%s: every stroke has arrived and settled by the intro's end, and stays until the outro (1 s and 4 s)", (_id, template) => {
    for (const toMs of [1000, 4000]) {
      const ph = decorativePhases(0, toMs);
      const pieces = build(template, toMs);
      for (const piece of pieces) {
        expect(arrived(piece, ph.introEnd)).toBeLessThanOrEqual(ph.introEnd + 1e-6);
        expect(piece.toMs).toBeGreaterThanOrEqual(ph.outroStart - 1e-6);
        // Undeclared marks key nothing inside the hold.
        if (template.holdMotion !== "decorative") expect(keyTimes(piece).filter((t) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6)).toEqual([]);
      }
      // Both colours drawn, and the tiny accent finishes arriving last.
      expect(new Set(pieces.map(colourOf))).toEqual(new Set([INK, ACCENT]));
      const last = Math.max(...pieces.map((piece) => arrived(piece, ph.introEnd)));
      expect(pieces.filter((piece) => arrived(piece, ph.introEnd) === last).every((piece) => colourOf(piece) === ACCENT)).toBe(true);
    }
  });

  test("the sparkle trio twinkles all five accents within 0.92..1; the cloud bobs every piece", () => {
    const ph = decorativePhases(0, 4000);
    const sparkle = build(TEMPLATES.find((template) => template.id === "doodle-chalk-sparkle-trio")!, 4000);
    const scales = (piece: Piece) => Array.from({ length: 160 }, (_, k) => evaluatePiece(piece, ph.introEnd + k * 20).sx);
    const twinkling = sparkle.filter((piece) => scales(piece).some((sx) => sx < 0.999));
    expect(twinkling).toHaveLength(5);
    for (const piece of twinkling) for (const sx of scales(piece)) expect(sx >= 0.92 - 1e-9 && sx <= 1 + 1e-9).toBe(true);
    const cloud = build(TEMPLATES.find((template) => template.id === "doodle-chalk-cloud")!, 4000);
    expect(cloud.every((piece) => evaluatePiece(piece, ph.introEnd + 400).y !== evaluatePiece(piece, ph.introEnd).y)).toBe(true);
    expect(cloud.length).toBeLessThanOrEqual(12);
  });

  test("floating hearts twinkle the three hearts and the small fill as one; dizzy twinkles its three stars; the halo bobs", () => {
    const ph = decorativePhases(0, 4000);
    const scales = (piece: Piece) => Array.from({ length: 160 }, (_, k) => evaluatePiece(piece, ph.introEnd + k * 20).sx);
    const twinkling = (id: string) => build(TEMPLATES.find((template) => template.id === id)!, 4000).filter((piece) => scales(piece).some((sx) => sx < 0.999));
    const hearts = twinkling("doodle-chalk-heart-trio");
    expect(hearts.map(colourOf)).toEqual([INK, INK, INK, ACCENT]);
    // The small heart's fill scales about its outline's centre, in step with it.
    const [small, , , fill] = hearts;
    for (const t of [ph.introEnd, ph.introEnd + 700, ph.introEnd + 1500]) {
      const [a, b] = [evaluatePiece(small!, t), evaluatePiece(fill!, t)];
      expect([b.x, b.y, b.sx]).toEqual([a.x, a.y, a.sx]);
    }
    const stars = twinkling("doodle-chalk-dizzy");
    expect(stars.map(colourOf)).toEqual([ACCENT, ACCENT, ACCENT]);
    const halo = build(TEMPLATES.find((template) => template.id === "doodle-chalk-halo")!, 4000);
    expect(halo.every((piece) => evaluatePiece(piece, ph.introEnd + 400).y !== evaluatePiece(piece, ph.introEnd).y)).toBe(true);
  });

  test.each(["doodle-chalk-flower", "doodle-chalk-flame"])("%s rocks every piece about one pivot at its base, at most 1.5°", (id) => {
    const ph = decorativePhases(0, 4000);
    const template = TEMPLATES.find((candidate) => candidate.id === id)!;
    const pieces = build(template, 4000);
    expect(pieces.length).toBeLessThanOrEqual(12);
    const pivots = new Set(pieces.map((piece) => `${evaluatePiece(piece, ph.introEnd).x},${evaluatePiece(piece, ph.introEnd).y}`));
    expect(pivots.size).toBe(1);
    const turns = pieces.map((piece) => Math.max(...Array.from({ length: 160 }, (_, k) => Math.abs(evaluatePiece(piece, ph.introEnd + k * 20).rz))));
    for (const turn of turns) expect(turn > 1 && turn <= 1.5 + 1e-9).toBe(true);
    // The pivot is the drawing's foot: below the rest of it.
    const [pivotY] = [...pivots].map((key) => Number(key.split(",")[1]));
    const box = buildMotionGraphic(
      { id: "g", templateId: template.id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: {}, images: {}, fonts: {}, colours: { ink: INK, accent: ACCENT } },
      { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs: 4000, zBase: 0 },
    )!.box;
    expect(pivotY!).toBeGreaterThan(box.y2 - 20);
  });

  test("sleepy Zzz bobs every piece; chalk notes twinkle exactly their three accent heads", () => {
    const ph = decorativePhases(0, 4000);
    const zzz = build(TEMPLATES.find((template) => template.id === "doodle-chalk-zzz")!, 4000);
    expect(zzz.every((piece) => evaluatePiece(piece, ph.introEnd + 400).y !== evaluatePiece(piece, ph.introEnd).y)).toBe(true);
    const scales = (piece: Piece) => Array.from({ length: 160 }, (_, k) => evaluatePiece(piece, ph.introEnd + k * 20).sx);
    const notes = build(TEMPLATES.find((template) => template.id === "doodle-chalk-music-notes")!, 4000);
    const twinkling = notes.filter((piece) => scales(piece).some((sx) => sx < 0.999));
    expect(twinkling.map(colourOf)).toEqual([ACCENT, ACCENT, ACCENT]);
    for (const piece of twinkling) for (const sx of scales(piece)) expect(sx >= 0.85 - 1e-9 && sx <= 1.05 + 1e-9).toBe(true);
  });

  test.each([
    ["doodle-chalk-zzz", 200, 200],
    ["doodle-chalk-music-notes", 220, 200],
    ["doodle-chalk-flame", 150, 230],
    ["doodle-chalk-bullseye", 220, 220],
    ["doodle-chalk-speech-dots", 240, 180],
  ] as const)("%s holds inside its catalogue size, %i × %iu", (id, width, height) => {
    const template = TEMPLATES.find((row) => row.id === id)!;
    const { box } = buildMotionGraphic(
      { id: "g", templateId: template.id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: {}, images: {}, fonts: {}, colours: { ink: INK, accent: ACCENT } },
      { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs: 4000, zBase: 0 },
    )!;
    expect(box.x2 - box.x1).toBeLessThanOrEqual(width + 2);
    expect(box.y2 - box.y1).toBeLessThanOrEqual(height + 2);
    expect(box.x2 - box.x1).toBeGreaterThanOrEqual(width * 0.8);
  });

  test("dizzy swirl holds at its authored size, about 240 × 140u", () => {
    const template = TEMPLATES.find((row) => row.id === "doodle-chalk-dizzy")!;
    const { box } = buildMotionGraphic(
      { id: "g", templateId: template.id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: 1, fields: {}, images: {}, fonts: {}, colours: { ink: INK, accent: ACCENT } },
      { canvas: { width: 1080, height: 1920 }, measure, fromMs: 0, toMs: 4000, zBase: 0 },
    )!;
    expect(box.x2 - box.x1).toBeLessThanOrEqual(260);
    expect(box.y2 - box.y1).toBeLessThanOrEqual(155);
    expect(box.x2 - box.x1).toBeGreaterThanOrEqual(200);
  });

  test("every design names a catalogue row", () => {
    expect(Object.keys(DOODLE_CHALK_DESIGNS).sort()).toEqual(TEMPLATES.map((template) => template.id).sort());
  });
});
