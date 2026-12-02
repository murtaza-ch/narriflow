import { describe, expect, test } from "bun:test";
import { CAPTION_FALLBACK_FONTS, captionFallbackFontPath, captionFontFilePath, shapeCaptionRun } from "@narriflow/caption-fonts";
import { type Box, type Measure, type Piece, pieceBounds, pieceBoundsSampler } from "@narriflow/caption-scene";
import { captionFontFace, cutGraphemes, motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { DRAWN_PATH_MAX_CHUNKS, phases } from "../kit";
import { CAUSE_CHAIN_TIMING } from "./cause-chain";
import { FUNNEL_STAGES_TIMING } from "./funnel-stages";
import { MATCH_SCORE_TIMING } from "./match-score";
import { QUADRANT_MATRIX_TIMING } from "./quadrant-matrix";

/**
 * quadrant-matrix, cause-chain, funnel-stages and match-score rules the conformance suite cannot state
 * (families-2.md §62–64, §69): every track, clip and window holds still from the intro's end to the
 * outro for sparse and long fields at one second and the default duration; the rest box stays within
 * the family budget on every aspect (diagrams 860u × 760u, match-score 860u × 260u); every drawn
 * connector is cut into at most 24 chunks; optional slots appear only when filled; the marker clamps
 * to its plot and its label stays inside it; the leading score alone wears the accent.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const ASPECTS = [
  { width: 1080, height: 1920 },
  { width: 1080, height: 1080 },
  { width: 1920, height: 1080 },
] as const;
const LONG = "Extraordinary editing tips for every creator who posts daily";

const FAMILIES = {
  "quadrant-matrix": { timing: QUADRANT_MATRIX_TIMING, keys: ["title", "xAxis", "yAxis", "marker", "quadrant"], max: { title: 40, marker: 24 }, budget: { width: 860, height: 760 }, duration: 6000, centerY: 45 },
  "cause-chain": { timing: CAUSE_CHAIN_TIMING, keys: ["title", "cause", "mechanism", "outcome"], max: { title: 40 }, budget: { width: 860, height: 760 }, duration: 6000, centerY: 45 },
  "funnel-stages": { timing: FUNNEL_STAGES_TIMING, keys: ["title", "stage1", "value1", "stage2", "value2", "stage3", "value3"], max: { title: 40, value1: 12, value2: 12, value3: 12 }, budget: { width: 860, height: 760 }, duration: 6000, centerY: 45 },
  "match-score": { timing: MATCH_SCORE_TIMING, keys: ["sideA", "scoreA", "sideB", "scoreB", "period", "status"], max: { scoreA: 4, scoreB: 4, status: 12 }, budget: { width: 860, height: 260 }, duration: 5000, centerY: 12 },
} as const;

type Family = keyof typeof FAMILIES;

function build(templateId: string, fields: Record<string, string> = {}, toMs = 6000, canvas: { width: number; height: number } = ASPECTS[0], centerY = 45) {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result;
}

const local = (piece: Piece) => piece.id.slice("mg:g:".length);

/** Sparse and long field sets: all blank, each single field, gaps, every field at its maximum, and RTL. */
function fieldSets(keys: readonly string[], max: Readonly<Record<string, number>>): Record<string, string>[] {
  const blank = Object.fromEntries(keys.map((key) => [key, ""]));
  return [
    {},
    blank,
    ...keys.map((key) => ({ ...blank, [key]: "Changed" })),
    { ...blank, [keys[1]!]: "First", [keys[3]!]: "Third" },
    Object.fromEntries(keys.map((key) => [key, LONG.slice(0, max[key] ?? 24)])),
    Object.fromEntries(keys.map((key) => [key, "مرحبا بكم".slice(0, max[key] ?? 24)])),
  ];
}

for (const [family, spec] of Object.entries(FAMILIES) as [Family, (typeof FAMILIES)[Family]][]) {
  const templates = motionGraphicTemplates.filter((template) => template.family === family);

  describe(`${family} programs`, () => {
    test("has its three templates", () => {
      expect(templates.length).toBe(3);
    });

    test("every track, clip and window holds still from the intro's end to the outro, sparse and long, at one second and the default", () => {
      for (const toMs of [1000, spec.duration]) {
        const ph = phases(0, toMs, spec.timing);
        const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
        for (const template of templates) {
          for (const fields of fieldSets(spec.keys, spec.max)) {
            for (const piece of build(template.id, fields, toMs).pieces) {
              const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
              for (const [channel, frames] of channels) {
                expect((frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
              }
              expect([template.id, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, piece.id, false]);
            }
          }
        }
      }
    });

    test(`the rest box stays within ${spec.budget.width}u × ${spec.budget.height}u on every aspect, long fields included`, () => {
      for (const template of templates) {
        for (const canvas of ASPECTS) {
          const u = Math.min(canvas.width, canvas.height) / 1080;
          for (const fields of fieldSets(spec.keys, spec.max)) {
            const { box } = build(template.id, fields, spec.duration, canvas, spec.centerY);
            const size = [Math.round((box.x2 - box.x1) / u), Math.round((box.y2 - box.y1) / u)];
            expect([template.id, canvas.width, size[0]! <= spec.budget.width, size[1]! <= spec.budget.height]).toEqual([template.id, canvas.width, true, true]);
          }
        }
      }
    });

    test("every drawn connector has at most 24 chunks", () => {
      for (const template of templates) {
        const counts = new Map<string, number>();
        for (const piece of build(template.id).pieces) {
          const match = /^(.+):\d+$/u.exec(local(piece));
          if (match && piece.kind === "shape" && piece.stroke && !piece.fill) counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
        }
        for (const [path, count] of counts) expect([template.id, path, count <= DRAWN_PATH_MAX_CHUNKS]).toEqual([template.id, path, true]);
      }
    });

    if (family !== "match-score") {
      test("the optional title appears only when filled", () => {
        for (const template of templates) {
          expect([template.id, build(template.id).pieces.some((piece) => local(piece) === "title")]).toEqual([template.id, false]);
          expect([template.id, build(template.id, { title: "How it fits" }).pieces.some((piece) => local(piece).startsWith("title:text"))]).toEqual([template.id, true]);
        }
      });
    }
  });
}

const ids = (templateId: string, fields: Record<string, string>) => build(templateId, fields).pieces.map(local);
const familyTemplates = (family: string) => motionGraphicTemplates.filter((template) => template.family === family);

describe("quadrant-matrix marker", () => {
  test("the marker clamps to the plot: past 100 builds as 100, below 0 as 0", () => {
    for (const template of familyTemplates("quadrant-matrix")) {
      const pieces = (fields: Record<string, string>) => build(template.id, fields).pieces;
      expect([template.id, Bun.deepEquals(pieces({ markerX: "250", markerY: "-40" }), pieces({ markerX: "100", markerY: "0" }))]).toEqual([template.id, true]);
    }
  });

  test("the marker's label stays inside the plot at every corner and edge", () => {
    const positions = [
      ["0", "0"],
      ["0", "100"],
      ["100", "0"],
      ["100", "100"],
      ["50", "100"],
      ["100", "50"],
      ["50", "50"],
    ] as const;
    for (const template of familyTemplates("quadrant-matrix")) {
      for (const [x, y] of positions) {
        const { pieces } = build(template.id, { markerX: x, markerY: y, marker: LONG.slice(0, 24) });
        const at = (key: string) => pieceBounds(pieces.find((piece) => local(piece) === key)!, 3000, measure)!;
        const pill = at("marker:pill");
        const card = at("card");
        // Inside the card that holds the plot.
        expect([template.id, x, y, pill.x1 >= card.x1 && pill.x2 <= card.x2 && pill.y1 >= card.y1 && pill.y2 <= card.y2]).toEqual([template.id, x, y, true]);
      }
    }
  });

  // HarfBuzz as the worker measures: Arabic, Han and emoji runs in their fallback faces, everything else in the requested face.
  const fallbackFace = (file: string) => captionFallbackFontPath(CAPTION_FALLBACK_FONTS.find((font) => font.file === file)!);
  const runFaces = [
    { script: /\p{Script=Arabic}/u, path: fallbackFace("NotoSansArabic-Regular.ttf") },
    { script: /\p{Script=Han}/u, path: fallbackFace("NotoSansSC-Regular.otf") },
    { script: /\p{Extended_Pictographic}/u, path: fallbackFace("NotoEmoji-Regular.ttf") },
  ];
  const shapedCache = new Map<string, ReturnType<Measure>>();
  const shaped: Measure = (text, face, sizePx, letterSpacingEm) => {
    const key = `${face}|${sizePx}|${letterSpacingEm}|${text}`;
    const hit = shapedCache.get(key);
    if (hit) return hit;
    const font = captionFontFace(face);
    const faceOf = (char: string) => runFaces.find((run) => run.script.test(char))?.path ?? captionFontFilePath(font.file);
    const parts: { path: string; text: string }[] = [];
    for (const char of text) {
      const path = faceOf(char);
      if (parts.at(-1)?.path === path) parts.at(-1)!.text += char;
      else parts.push({ path, text: char });
    }
    const runs = parts.map((part) => shapeCaptionRun(part.path, part.text));
    const clusters = runs.reduce((sum, run) => sum + run.clusters.length, 0);
    const metrics = {
      advance: runs.reduce((sum, run) => sum + run.advanceEm, 0) * sizePx + letterSpacingEm * sizePx * Math.max(0, clusters - 1),
      inkTop: -Math.max(0, ...runs.map((run) => run.inkTopEm)) * sizePx,
      inkBottom: Math.max(0, ...runs.map((run) => run.inkBottomEm)) * sizePx,
      ascent: font.ascent * sizePx,
      descent: font.descent * sizePx,
    };
    shapedCache.set(key, metrics);
    return metrics;
  };
  const GRID = ["0", "1", "15", "49", "50", "51", "84", "85", "99", "100"];
  // Every text field at its maximum length, Latin, Arabic and CJK with emoji (the Arabic set is the
  // re-check's R3 input; at markerY 51 the CJK set's dot once covered the stepped-aside horizontal label).
  const ARABIC_MAX = { title: "مرحبا بكم جميعا في هذه القناة الرائعة مر", xAxis: "مرحبا بكم جميعا في ه", yAxis: "مرحبا بكم جميعا في ه", marker: "مرحبا بكم جميعا في هذه ا", quadrant: "مرحبا بكم جميعا في ه" };
  const cjkCut = (graphemes: number) => cutGraphemes("快速制作短视频的秘诀🎬".repeat(4), graphemes);
  const CJK_MAX = { title: cjkCut(40), xAxis: cjkCut(20), yAxis: cjkCut(20), marker: cjkCut(24), quadrant: cjkCut(20) };
  const COPY = {
    default: {},
    long: { title: LONG.slice(0, 40), xAxis: LONG.slice(0, 20), yAxis: LONG.slice(0, 20), marker: LONG.slice(0, 24), quadrant: LONG.slice(0, 20) },
    rtl: { xAxis: "الجهد المبذول للفريق", yAxis: "التأثير على المشاهدين", marker: "خطافات أفضل للمقاطع", quadrant: "مكاسب سريعة جدا" },
    arabicMax: ARABIC_MAX,
    cjkMax: CJK_MAX,
  } as const;
  const hits = (a: Box, b: Box) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
  /**
   * The painted clearance, px on the 1080 square, an axis label keeps from each mark: from the dot and
   * the pin it steps aside from, a real gap (an edge placement could otherwise round onto them); from
   * everything else, no overlap.
   */
  const clearance = (mover: string) => (/^(marker:dot|pin)$/u.test(mover) ? 4 : 0);
  const grown = (box: Box, by: number): Box => ({ x1: box.x1 - by, y1: box.y1 - by, x2: box.x2 + by, y2: box.y2 + by });

  test("no axis label (or Tile grid axis arrow) is painted over by the pin, marker dot, marker pill, leader or quadrant label, and each keeps a gap from the dot and pin, through the entrance and the hold, across the grid", () => {
    // The layout is in design units, so one square aspect covers the others.
    const canvas = { width: 1080, height: 1080 };
    for (const template of familyTemplates("quadrant-matrix")) {
      const failures: string[] = [];
      for (const [name, copy] of Object.entries(COPY)) {
        for (const x of GRID) {
          for (const y of GRID) {
            const built = buildMotionGraphic({ id: "g", templateId: template.id, centerX: 50, centerY: 45, scale: 1, fields: { ...copy, markerX: x, markerY: y }, images: {}, fonts: {}, colours: {} }, { canvas, measure: shaped, fromMs: 0, toMs: 6000, zBase: 0 })!;
            const ph = phases(0, 6000, QUADRANT_MATRIX_TIMING);
            const axis = built.pieces
              .filter((piece) => /^(xAxis|yAxis):text/u.test(local(piece)) || (template.id === "quadrant-matrix-tile-grid" && local(piece).startsWith("axis:")))
              .map((piece) => [local(piece), pieceBounds(piece, ph.introEnd + 1, shaped)!] as const);
            const movers = built.pieces.filter((piece) => /^(pin|marker|quadrant:text|leader)/u.test(local(piece)));
            // The entrance frame by frame, then the hold.
            for (const t of [...Array.from({ length: Math.ceil((ph.introEnd + 1) / (1000 / 60)) + 1 }, (_, i) => (i * 1000) / 60), 3000]) {
              for (const mover of movers) {
                const box = pieceBounds(mover, t, shaped);
                if (!box || box.x2 - box.x1 < 0.5 || box.y2 - box.y1 < 0.5) continue;
                for (const [id, rest] of axis) if (hits(box, grown(rest, clearance(local(mover))))) failures.push(`${name} ${x},${y} ${local(mover)} × ${id} @${Math.round(t)}`);
              }
            }
          }
        }
      }
      expect([template.id, [...new Set(failures.map((failure) => failure.replace(/ @\d+$/u, "")))]]).toEqual([template.id, []]);
    }
  });

  test("no text block's glyphs meet any animated piece's painted bounds, or another block's, at any 60 fps entrance frame or in the hold, across the grid (R4)", () => {
    const canvas = { width: 1080, height: 1080 };
    const ph = phases(0, 6000, QUADRANT_MATRIX_TIMING);
    const times = [...Array.from({ length: Math.ceil((ph.introEnd + 1) / (1000 / 60)) + 1 }, (_, i) => (i * 1000) / 60), 3000];
    const blockOf = (id: string) => /^(.+):text:\d+$/u.exec(id)?.[1] ?? null;
    const inside = (inner: Box, outer: Box) => inner.x1 >= outer.x1 && inner.y1 >= outer.y1 && inner.x2 <= outer.x2 && inner.y2 <= outer.y2;
    const copies = { default: COPY.default, long: COPY.long, arabicMax: COPY.arabicMax, cjkMax: COPY.cjkMax };
    const failures = new Set<string>();
    for (const template of familyTemplates("quadrant-matrix")) {
      const seen = new Set<string>();
      for (const [name, copy] of Object.entries(copies)) {
        for (const x of GRID) {
          for (const y of GRID) {
            const built = buildMotionGraphic({ id: "g", templateId: template.id, centerX: 50, centerY: 45, scale: 1, fields: { ...copy, markerX: x, markerY: y }, images: {}, fonts: {}, colours: {} }, { canvas, measure: shaped, fromMs: 0, toMs: 6000, zBase: 0 })!;
            const sampled = (piece: Piece) => ({ id: local(piece), block: blockOf(local(piece)), z: piece.z, at: pieceBoundsSampler(piece, shaped), rest: pieceBounds(piece, 3000, shaped) });
            const texts = built.pieces.filter((piece) => blockOf(local(piece))).map(sampled);
            // Every other piece moves at some point of the entrance: card, tiles, tint, title plate, axes, grid, dot, pin, pill, leader.
            const movers = built.pieces.filter((piece) => !blockOf(local(piece))).map(sampled);
            for (const mover of movers) seen.add(mover.id.replace(/:\d+$/u, ""));
            // A text's backdrops: the pieces beneath it that hold it in the hold (card, tile, tint, its pill
            // or title plate). They, and whatever they cover beneath the text, are no collision.
            const backdrops = new Map(texts.map((text) => [text.id, movers.filter((mover) => mover.z < text.z && text.rest && mover.rest && inside(text.rest, mover.rest))]));
            for (const t of times) {
              const shown = texts.flatMap((text) => {
                const box = text.at.at(t);
                return box ? [{ ...text, box }] : [];
              });
              const boxes = new Map(movers.map((mover) => [mover, mover.at.at(t)]));
              for (const text of shown) {
                const under = backdrops.get(text.id)!;
                for (const mover of movers) {
                  const box = boxes.get(mover);
                  if (!box || box.x2 - box.x1 < 0.5 || box.y2 - box.y1 < 0.5 || under.includes(mover)) continue;
                  if (under.some((plate) => plate.z > mover.z && inside(text.box, boxes.get(plate) ?? text.box) && boxes.get(plate))) continue;
                  if (hits(box, text.box)) failures.add(`${template.id} ${name} ${x},${y} ${mover.id} × ${text.id}`);
                }
                for (const other of shown) if (other.block !== text.block && other.id < text.id && hits(other.box, text.box)) failures.add(`${template.id} ${name} ${x},${y} ${other.id} × ${text.id}`);
              }
            }
          }
        }
      }
      // The animated pieces are all looked at (a renamed piece would silently drop out).
      const expected = { "quadrant-matrix-cross-axes": ["card", "axis:right:head", "axis:up:head", "marker:dot", "marker:pill", "title"], "quadrant-matrix-tile-grid": ["card", "tile1", "tint", "axis:up:head", "pin", "pin:dot", "marker:pill", "title"], "quadrant-matrix-corner-axes": ["card", "grid:v", "axis:right:head", "marker:dot", "leader", "marker:pill", "title"] }[template.id]!;
      expect([template.id, expected.filter((id) => !seen.has(id))]).toEqual([template.id, []]);
    }
    expect([...failures]).toEqual([]);
  });

  test("a quadrant label crowded out at full size fits the room left, its text whole, clear of the axis copy (R3: maximum Arabic at 84/84 and 85/84)", () => {
    const canvas = { width: 1080, height: 1080 };
    for (const markerX of ["84", "85"]) {
      const built = buildMotionGraphic({ id: "g", templateId: "quadrant-matrix-cross-axes", centerX: 50, centerY: 45, scale: 1, fields: { ...ARABIC_MAX, markerX, markerY: "84" }, images: {}, fonts: {}, colours: {} }, { canvas, measure: shaped, fromMs: 0, toMs: 6000, zBase: 0 })!;
      const quadrant = built.pieces.filter((piece) => local(piece).startsWith("quadrant:text"));
      const xAxis = pieceBounds(built.pieces.find((piece) => local(piece) === "xAxis:text:0")!, 3000, shaped)!;
      expect([markerX, quadrant.map((piece) => (piece.kind === "text" ? piece.text : "")).join(" ")]).toEqual([markerX, ARABIC_MAX.quadrant]);
      // Painted glyphs, in the hold: the label sits wholly above the horizontal-axis label.
      const lowest = Math.max(...quadrant.map((piece) => pieceBounds(piece, 3000, shaped)!.y2));
      expect([markerX, lowest < xAxis.y1]).toEqual([markerX, true]);
    }
  });

  test("Cross axes: a horizontal-axis label the dot would cover steps clear of it, the dot on its typed coordinate (maximum CJK at markerY 51)", () => {
    const canvas = { width: 1080, height: 1080 };
    const rest = (piece: Piece, axis: "x" | "y") => piece.track[axis]!.at(-1)![1] as number;
    for (const markerX of ["84", "85", "99", "100"]) {
      const { pieces } = buildMotionGraphic({ id: "g", templateId: "quadrant-matrix-cross-axes", centerX: 50, centerY: 45, scale: 1, fields: { ...CJK_MAX, markerX, markerY: "51" }, images: {}, fonts: {}, colours: {} }, { canvas, measure: shaped, fromMs: 0, toMs: 6000, zBase: 0 })!;
      const find = (key: string) => pieces.find((piece) => local(piece) === key)!;
      const dot = find("marker:dot");
      // The plot is 520 u about the card's centre (u = 1 on the 1080 square).
      expect(rest(dot, "x") - rest(find("card"), "x")).toBeCloseTo(-260 + Number(markerX) * 5.2, 6);
      expect(rest(dot, "y") - rest(find("card"), "y")).toBeCloseTo(260 - 51 * 5.2, 6);
      // Painted: the label's glyphs end above the dot at the peak of its pop, with room to spare.
      const label = pieceBounds(find("xAxis:text:0"), 3000, shaped)!;
      const peak = Math.min(...Array.from({ length: 60 }, (_, i) => pieceBounds(dot, (i * 1000) / 60, shaped)?.y1 ?? Number.POSITIVE_INFINITY));
      expect([markerX, peak - label.y2 >= 4]).toEqual([markerX, true]);
    }
  });

  test("Tile grid's pin keeps its tip on the coordinate, hanging from it near the top edge", () => {
    const rest = (piece: Piece, axis: "x" | "y") => piece.track[axis]!.at(-1)![1] as number;
    const pin = (y: string) => {
      const pieces = build("quadrant-matrix-tile-grid", { markerX: "40", markerY: y }).pieces;
      const piece = pieces.find((candidate) => local(candidate) === "pin")!;
      const card = pieces.find((candidate) => local(candidate) === "card")!;
      const ys = piece.kind === "shape" ? piece.path.flatMap((command) => (command[0] === "Z" ? [] : [command[2]])) : [];
      return { x: rest(piece, "x") - rest(card, "x"), y: rest(piece, "y") - rest(card, "y"), headAbove: Math.min(...ys) < -1 };
    };
    // The tip moves exactly with the coordinate whichever way the pin points.
    expect(pin("100").x).toBeCloseTo(pin("80").x, 6);
    expect(pin("80").y - pin("100").y).toBeCloseTo(pin("60").y - pin("80").y, 6);
    expect([pin("80").headAbove, pin("100").headAbove]).toEqual([true, false]);
  });

  test("a blank marker label or quadrant label draws none", () => {
    for (const template of familyTemplates("quadrant-matrix")) {
      expect([template.id, ids(template.id, { marker: "" }).includes("marker:pill"), ids(template.id, { quadrant: "" }).some((id) => id.startsWith("quadrant:text"))]).toEqual([template.id, false, false]);
      expect([template.id, ids(template.id, {}).includes("marker:pill"), ids(template.id, {}).some((id) => id.startsWith("quadrant:text"))]).toEqual([template.id, true, true]);
    }
  });
});

describe("funnel-stages values", () => {
  test("a blank value draws nothing for it; a value without its stage gets a neutral caption", () => {
    for (const template of familyTemplates("funnel-stages")) {
      const texts = (fields: Record<string, string>) => build(template.id, fields).pieces.flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
      expect([template.id, texts({ value2: "" }).includes("800"), texts({}).includes("800")]).toEqual([template.id, false, true]);
      expect([template.id, texts({ stage2: "" }).includes("#2"), texts({ stage2: "", value2: "" }).includes("#2")]).toEqual([template.id, true, false]);
    }
  });

  test("bands and bars keep their fixed widths whatever the values", () => {
    for (const template of familyTemplates("funnel-stages")) {
      const shapes = (fields: Record<string, string>) => build(template.id, fields).pieces.filter((piece) => /^(band|bar)\d$/u.test(local(piece))).map((piece) => (piece.kind === "shape" ? piece.path : null));
      expect([template.id, Bun.deepEquals(shapes({ value1: "1", value2: "999,999", value3: "5" }), shapes({}))]).toEqual([template.id, true]);
    }
  });
});

describe("match-score leader", () => {
  const scoreFill = (templateId: string, fields: Record<string, string>, key: string) => build(templateId, fields, 5000, ASPECTS[0], 12).pieces.find((piece) => local(piece) === key && piece.kind === "text");

  test("the result card colours only the leading score with the accent, and neither on a tie or a non-number", () => {
    const id = "match-score-result-card";
    const fill = (fields: Record<string, string>, key: string) => (scoreFill(id, { ...fields }, key) as { fill: string } | undefined)?.fill;
    const leads = fill({ scoreA: "3", scoreB: "1" }, "score1:text:0");
    const trails = fill({ scoreA: "3", scoreB: "1" }, "score2:text:0");
    expect(leads).not.toBe(trails);
    expect(fill({ scoreA: "1", scoreB: "3" }, "score2:text:0")).toBe(leads);
    expect(fill({ scoreA: "2", scoreB: "2" }, "score1:text:0")).toBe(trails);
    expect(fill({ scoreA: "W", scoreB: "L" }, "score1:text:0")).toBe(trails);
  });

  test("the status appears only when filled", () => {
    for (const template of familyTemplates("match-score")) {
      expect([template.id, ids(template.id, {}).some((id) => id.startsWith("status"))]).toEqual([template.id, false]);
      expect([template.id, ids(template.id, { status: "Final" }).some((id) => id.startsWith("status:text"))]).toEqual([template.id, true]);
    }
  });
});
