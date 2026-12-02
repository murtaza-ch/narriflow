import { describe, expect, test } from "bun:test";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, SCENE_EDGE_DEMOS, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { applySceneLook } from "./look";
import { realFixtureCues } from "./readability-support";
import { type Box, type Measure, type Piece, type ShapePiece, type TextPiece, evaluatePiece, pieceBounds, SCENE_PIECE_BUDGET } from "./scene";
import { buildCaptionScene } from "./registry";
import { BITMAP_CAPABILITIES, BITMAP_DEMO, bitmapProgram, resolvePlan } from "./templates/bitmap";
import { JERSEY15_PIXELS } from "./templates/bitmap-glyphs";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("bitmap", bitmapProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#FFFFFF", highlight: "#E2A0B6", accent: "#B8647F", shadow: "#000000" };
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: bitmapProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^bitmap:(\d+):w(\d+)(?:l(\d+))?$/;
const faces = (pieces: readonly Piece[], cue: number) => pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && cueOf(piece) === cue);
const face = (pieces: readonly Piece[], id: string) => pieces.find((piece): piece is TextPiece => piece.id === id && piece.kind === "text")!;
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
/** The word a piece belongs to (`<cue>:<word>`): faces, rims, depth, icons and drawings alike. */
const wordKey = (piece: Piece) => {
  const m = /^bitmap:(\d+):w(\d+)/.exec(piece.id);
  return m ? `${m[1]}:${m[2]}` : null;
};
const stagesOf = (pieces: readonly Piece[], id: string) => pieces.filter((piece): piece is ShapePiece => new RegExp(`^${id}b\\d$`).test(piece.id));

/** No two words' pieces meet, and nothing leaves the safe area, at a settled time. */
function checkCue(pieces: readonly Piece[], cue: SceneCue, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, measure: Measure = scriptMeasure) {
  const t = settled(cue);
  const own = pieces.filter((piece) => cueOf(piece) === cue.index);
  const live = own.flatMap((piece) => {
    const b = box(piece, t, measure);
    return b ? [{ piece, b }] : [];
  });
  for (const [i, a] of live.entries()) {
    for (const other of live.slice(i + 1)) {
      if (wordKey(a.piece) === wordKey(other.piece)) continue;
      expect(meets(a.b, other.b), `${a.piece.id} meets ${other.piece.id} at ${t}`).toBe(false);
    }
  }
  for (const { piece, b } of live) expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area: ${JSON.stringify(b)}`).toBe(true);
}

describe("bitmap layout", () => {
  test("rows zigzag: flush left, flush right, left again; one row is centred", () => {
    const { cues, pieces } = build(["so:m the:m real:b reason:b most:b people:b never:b get:b there:m", "this:b works"]);
    const t = settled(cues[0]!);
    const rows = new Map<number, Box>();
    for (const piece of faces(pieces, 0)) {
      const b = box(piece, t)!;
      const key = Math.round(b.y2);
      const row = rows.get(key);
      rows.set(key, row ? { x1: Math.min(row.x1, b.x1), x2: Math.max(row.x2, b.x2), y1: b.y1, y2: b.y2 } : b);
    }
    const sorted = [...rows.values()].sort((a, b) => a.y1 - b.y1);
    expect(sorted.length).toBeGreaterThanOrEqual(3);
    for (const [r, row] of sorted.entries()) {
      if (r % 2 === 0) expect(row.x1).toBeCloseTo(104 - 0.018 * 104, 0);
      else expect(row.x2).toBeCloseTo(972 + 0.018 * 104, 0);
    }
    const one = centre(box(faces(pieces, 1)[0]!, settled(cues[1]!))!);
    const two = centre(box(faces(pieces, 1)[1]!, settled(cues[1]!))!);
    expect(one.y).toBeCloseTo(two.y, 3);
    expect((box(faces(pieces, 1)[0]!, settled(cues[1]!))!.x1 + box(faces(pieces, 1)[1]!, settled(cues[1]!))!.x2) / 2).toBeCloseTo(540, -1);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("the key word is larger, alone on its row in reading order, with its rim, depth and icon at its reading end", () => {
    const { cues, pieces } = build(["stop:b waiting:b for:m permission:h@560", "start:h@500 now:b"]);
    const t = settled(cues[0]!);
    const hero = face(pieces, "bitmap:0:w3");
    expect(hero.sizePx).toBeGreaterThan(face(pieces, "bitmap:0:w0").sizePx);
    expect(centre(box(hero, t)!).y).toBeGreaterThan(centre(box(face(pieces, "bitmap:0:w2"), t)!).y);
    for (const suffix of ["rim", "dA", "dB", "icon"]) expect(pieces.some((piece) => piece.id === `bitmap:0:w3${suffix}`), suffix).toBe(true);
    const icon = box(pieces.find((piece) => piece.id === "bitmap:0:w3icon")!, t)!;
    expect(icon.x1).toBeGreaterThan(box(hero, t)!.x2);
    // A key word that opens the cue is its top row.
    expect(centre(box(face(pieces, "bitmap:1:w0"), settled(cues[1]!))!).y).toBeLessThan(centre(box(face(pieces, "bitmap:1:w1"), settled(cues[1]!))!).y);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a word too wide for the column breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "it's:m CONTEMPORANEOUSNESS:h@600"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    const widths = parts.map((piece) => piece.text.length);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    const hero = faces(pieces, 1).filter((piece) => /^bitmap:1:w1/.test(piece.id));
    for (const part of hero) expect(part.sizePx).toBeGreaterThanOrEqual(112 - 0.01);
    // Only the last part of a broken key word carries the icon.
    expect(pieces.filter((piece) => /^bitmap:1:w1(l\d+)?icon$/.test(piece.id)).map((piece) => piece.id)).toEqual([`bitmap:1:w1l${hero.length - 1}icon`]);
    for (const cue of cues) checkCue(pieces, cue);
    const hindi = build(["अंतर्राष्ट्रीयकरणवादियोंकेलिएविशेषरूपसेतैयार:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    checkCue(pieces, cues[0]!);
  });

  test("Devanagari: rows grow to the measured ink, no per-letter drawing, the cue stays in the band", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
    const t = settled(cues[1]!);
    const rows = faces(pieces, 1).map((piece) => box(piece, t)!).sort((a, b) => a.y1 - b.y1);
    for (let i = 1; i < rows.length; i++) if (rows[i]!.y1 > rows[i - 1]!.y1 + 1) expect(rows[i]!.y1).toBeGreaterThan(rows[i - 1]!.y2);
  });

  test("Urdu runs right to left: the first word is rightmost, the top row flush right, the icon left of its word and the arrow mirrored", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b ہے:m اور:m میں:b نے:m آج:b سیکھا:h@600"], "ur");
    checkCue(pieces, cues[0]!);
    const t = settled(cues[0]!);
    const at = (word: number) => box(face(pieces, `bitmap:0:w${word}`), t)!;
    expect(centre(at(0)).x).toBeGreaterThan(centre(at(1)).x);
    expect(at(0).x2).toBeCloseTo(972 + 0.018 * 104, 0);
    const icon = pieces.find((piece): piece is ShapePiece => piece.id === "bitmap:0:w8icon")!;
    expect(box(icon, t)!.x2).toBeLessThan(at(8).x1);
    // A second key-word cue's icon is the arrow: its head (row 2's lone cell) points to the reading end.
    const headX = (pieces: readonly Piece[]) => {
      const icon = pieces.find((piece): piece is ShapePiece => piece.id === "bitmap:1:w1icon")!;
      const second = icon.path[5]!;
      return second[0] === "M" ? second[1] : Number.NaN;
    };
    expect(headX(build(["one:b", "یہ:m اچھا:h@600"], "ur").pieces)).toBeLessThan(0);
    expect(headX(build(["one:b", "so:m good:h@600"]).pieces)).toBeGreaterThan(0);
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay inside the band without touching", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkCue(pieces, cue);
    // NFD spellings are longer, so the demo times them differently: compare the layout, not the times.
    const nfd = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b".normalize("NFD")]).pieces;
    const layout = (list: readonly Piece[]) => list.filter((piece) => cueOf(piece) === 1).map((piece) => [piece.id, piece.kind === "text" ? piece.text : piece.kind === "shape" ? piece.path.length : 0, piece.track.x?.[0]?.[1], piece.track.y?.[0]?.[1]]);
    expect(layout(nfd)).toEqual(layout(pieces));
    expect(face(pieces, "bitmap:1:w2").text).toBe("BRÛLÉE");
    for (const edge of SCENE_EDGE_DEMOS) {
      const demo = sceneEdgeDemo(edge);
      const built = bitmapProgram.build(input(demo.cues)).pieces;
      for (const cue of demo.cues) checkCue(built, cue);
    }
  });

  test("16:9 at twice the size, and a half-size canvas, keep the same layout inside the safe area", () => {
    const { cues } = demoCues(BITMAP_DEMO);
    const wide = bitmapProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const full = bitmapProgram.build(input(cues)).pieces;
    const half = bitmapProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    expect(half.map((piece) => piece.id)).toEqual(full.map((piece) => piece.id));
    for (const [i, piece] of half.entries()) {
      const other = full[i]!;
      if (piece.kind === "text" && other.kind === "text") expect(piece.sizePx * 2).toBeCloseTo(other.sizePx, 6);
      expect((piece.track.x?.[0]?.[1] ?? 0) * 2).toBeCloseTo(other.track.x?.[0]?.[1] ?? 0, 4);
    }
    for (const cue of cues) checkCue(half, cue, { x1: 27, y1: 48, x2: 513, y2: 912 });
  });
});

describe("bitmap motion", () => {
  const { cues } = demoCues(BITMAP_DEMO);

  test("a resolve holds every drawing two painted frames: three drawings at 60 fps, two at 30, one at 24; the type takes over on the spoken frame", () => {
    expect(resolvePlan(6, false, 3).map((s) => [s.grid, s.from, s.to])).toEqual([[8, 0, 2], [4, 2, 4], [2, 4, 6]]);
    expect(resolvePlan(3, false, 3).map((s) => [s.grid, s.from, s.to])).toEqual([[4, 0, 2], [2, 1, 3]]);
    expect(resolvePlan(2, false, 3).map((s) => s.grid)).toEqual([2]);
    expect(resolvePlan(1, false, 3)).toEqual([]);
    expect(resolvePlan(3, true, 3).map((s) => s.grid)).toEqual([1]);
    for (const [fps, count] of [[60, 3], [30, 2], [24, 1]] as const) {
      const pieces = bitmapProgram.build(input(cues, { fps })).pieces;
      const word = cues[0]!.words[1]!;
      const stages = stagesOf(pieces, "bitmap:0:w1");
      expect(stages.length, `${fps} fps`).toBe(count);
      for (const stage of stages) {
        expect(paintedFrameCount(stage.fromMs, stage.toMs, fps)).toBeGreaterThanOrEqual(2);
        expect(stage.toMs).toBeLessThanOrEqual(word.startMs);
        expect(stage.fromMs).toBeGreaterThanOrEqual(word.startMs - 100);
        expect(stage.fromMs).toBeGreaterThanOrEqual(cues[0]!.words[0]!.startMs);
      }
      const text = face(pieces, "bitmap:0:w1");
      expect(text.fromMs).toBe(word.startMs);
      expect(evaluatePiece(text, exportFrameAtOrAfter(word.startMs, fps)).visible).toBe(true);
    }
  });

  test("drawings converge on the letters: the finest is the font's own pixels, coarser ones cover them with bigger blocks", () => {
    const { pieces } = bitmapProgram.build(input(demoCues({ lines: ["one:b", "stop:b"], options: { lead: 400, gap: 30, cueGap: 300, tail: 500 } }).cues));
    // Cue 1 opens right after cue 0: its first word opens on the letters' own pixels.
    const [fine] = stagesOf(pieces, "bitmap:1:w0");
    expect(fine).toBeDefined();
    const stop = face(pieces, "bitmap:1:w0");
    const p = stop.sizePx / 27;
    const lit = [..."STOP"].reduce((sum, ch) => sum + JERSEY15_PIXELS[ch]!.split(",")[2]!.split(".").reduce((n, row) => n + [...Number.parseInt(row, 36).toString(2)].filter((b) => b === "1").length, 0), 0);
    const area = (path: ShapePiece["path"]) => {
      let sum = 0;
      for (let i = 0; i + 4 < path.length; i += 5) {
        const [m, , l2] = [path[i]!, path[i + 1]!, path[i + 2]!];
        if (m[0] === "M" && l2[0] === "L") sum += (l2[1] - m[1]) * (l2[2] - m[2]);
      }
      return sum;
    };
    expect(area(fine!.path) / (p * p)).toBeCloseTo(lit, 0);
    // Coarse drawings of an ordinary word: bigger blocks, inside the word's box.
    const wide = bitmapProgram.build(input(cues, { fps: 60 })).pieces;
    const stages = stagesOf(wide, "bitmap:0:w1");
    const words = face(wide, "bitmap:0:w1");
    const ink = box(words, settled(cues[0]!))!;
    for (const stage of stages) {
      const b = box(stage, stage.fromMs)!;
      expect(b.x1).toBeGreaterThanOrEqual(ink.x1 - 1);
      expect(b.x2).toBeLessThanOrEqual(ink.x2 + 0.6 * 31);
    }
    expect(area(stages[0]!.path)).not.toBe(area(stages[2]!.path));
  });

  test("the key word's depth steps in after the onset, near then far, and the icon pops 0.55, 1.3, 1 in steps of two frames or more", () => {
    for (const fps of [24, 25, 30, 60]) {
      const pieces = bitmapProgram.build(input(cues, { fps })).pieces;
      const word = cues[0]!.words[3]!;
      const onset = word.startMs;
      const near = pieces.find((piece) => piece.id === "bitmap:0:w3dA")!;
      const far = pieces.find((piece) => piece.id === "bitmap:0:w3dB")!;
      expect(near.fromMs).toBe(exportFrameAtOrAfter(onset + 50, fps));
      expect(far.fromMs).toBe(exportFrameAtOrAfter(onset + 90, fps));
      expect(far.fromMs).toBeGreaterThan(near.fromMs);
      const icon = pieces.find((piece) => piece.id === "bitmap:0:w3icon")!;
      expect(icon.fromMs).toBe(exportFrameAtOrAfter(onset + 140, fps));
      const scales = exportFrameTimes(icon.fromMs, icon.toMs, fps).map((t) => evaluatePiece(icon, t).sx);
      const steps: [number, number][] = [];
      for (const s of scales) {
        if (steps.at(-1)?.[0] === s) steps.at(-1)![1]++;
        else steps.push([s, 1]);
      }
      expect(steps.map(([s]) => s)).toEqual([0.55, 1.3, 1]);
      for (const [, count] of steps.slice(0, 2)) expect(count, `${fps} fps`).toBeGreaterThanOrEqual(2);
    }
  });

  test("words are opaque and settled from their first frame; a cue hard-cuts on the frame the next one paints", () => {
    const pieces = bitmapProgram.build(input(cues)).pieces;
    for (const cue of cues) for (const text of faces(pieces, cue.index)) expect(evaluatePiece(text, text.fromMs).o).toBe(1);
    for (const cue of cues.slice(0, -1)) {
      const own = pieces.filter((piece) => cueOf(piece) === cue.index);
      const next = pieces.filter((piece) => cueOf(piece) === cue.index + 1);
      const end = Math.max(...own.map((piece) => piece.toMs));
      const firstNext = Math.min(...next.map((piece) => piece.fromMs));
      // The cut and the next cue's first paint fall between the same two frames: no blank frame, no overlap.
      expect(end).toBeLessThanOrEqual(firstNext);
      expect(exportFrameTimes(end, firstNext, 30)).toEqual([]);
      // Every face of the cue lives to the cut, unfaded.
      for (const text of faces(pieces, cue.index)) {
        expect(text.toMs).toBe(end);
        expect(text.track.o).toBeUndefined();
      }
    }
  });

  test("a key word that paints on one frame carries the hard shadow itself (no bare white type)", () => {
    const lines = ["go@70", "we@70 stop:h@40", "on@70"];
    for (const fps of [24, 25, 30]) {
      const run = demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 0 } }).cues;
      const built = bitmapProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
      for (const text of built.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id))) {
        const rim = built.find((piece) => piece.id === `${text.id}rim`);
        const rimFrames = rim ? paintedFrameCount(rim.fromMs, rim.toMs, fps) : 0;
        expect(Boolean(text.shadows?.length) || rimFrames >= 2, `${fps} fps: ${text.id} has an edge`).toBe(true);
      }
    }
  });
});

describe("bitmap colours", () => {
  test("ink that cannot read on the shadow falls back to the style's own colours; a depth pink too close to the face is replaced", () => {
    const { pieces } = build(["it:m starts:b now:h@400"], undefined, { colours: { primary: "#202020", highlight: "#FFFFFF", accent: "#B8647F", shadow: "#000000" } });
    expect(faces(pieces, 0)[0]!.fill).toBe("#FFFFFF");
    const near = pieces.find((piece): piece is TextPiece => piece.id === "bitmap:0:w2dA")!;
    expect(near.fill).toBe("#E2A0B6");
    const dark = build(["it:m starts:b now:h@400"], undefined, { colours: { ...COLOURS, extra: { ink: "#9A9A9A" } } }).pieces;
    expect(faces(dark, 0)[0]!.fill).toBe("#FFFFFF");
    expect(faces(dark, 0)[0]!.shadows?.[0]?.colour).toBe("#0B0910");
  });

  test("brand colours that read are used as they are", () => {
    const { pieces } = build(["it:m starts:b now:h@400"], undefined, { colours: { primary: "#FFE45C", highlight: "#2EC4B6", accent: "#FF5A8A", shadow: "#000000", extra: { icon: "#9BE15D" } } });
    expect(faces(pieces, 0)[0]!.fill).toBe("#FFE45C");
    expect((pieces.find((piece) => piece.id === "bitmap:0:w2dA") as TextPiece).fill).toBe("#2EC4B6");
    expect((pieces.find((piece) => piece.id === "bitmap:0:w2dB") as TextPiece).fill).toBe("#FF5A8A");
    expect((pieces.find((piece) => piece.id === "bitmap:0:w2icon") as ShapePiece).fill?.colour).toBe("#9BE15D");
    expect((stagesOf(pieces, "bitmap:0:w1")[0]!).fill?.colour).toBe("#FFE45C");
  });
});

describe("bitmap review checks", () => {
  test("no two words' pieces touch on any frame: resolve, depth, icon steps and handoffs (>1000 pairs)", () => {
    const fixtures = [
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "stop:b waiting:b for:m permission:h@560", "consistency:h@500 beats:b talent:b"]),
      build(["inch:b matte:h@400 display:b glare:b", "display:b glare:b बहुत:h@420"], "hi"),
      { cues: demoCues(BITMAP_DEMO).cues, pieces: bitmapProgram.build(input(demoCues(BITMAP_DEMO).cues, { fps: 60 })).pieces },
    ];
    let checked = 0;
    for (const { cues, pieces } of fixtures) {
      const end = Math.max(...pieces.map((piece) => piece.toMs));
      for (const t of exportFrameTimes(0, end, 60)) {
        const live = pieces.flatMap((piece) => {
          const b = box(piece, t);
          return b ? [{ key: wordKey(piece)!, b, id: piece.id }] : [];
        });
        for (const [i, a] of live.entries()) {
          for (const other of live.slice(i + 1)) {
            if (a.key === other.key) continue;
            checked++;
            expect(meets(a.b, other.b), `${a.id} touches ${other.id} at ${t}`).toBe(false);
          }
        }
      }
      expect(cues.length).toBeGreaterThan(0);
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("one-frame words at 24/25/30 fps keep a dark edge and drop no decoration to a single frame", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on@70", "we@100 stop:h@120", "one@70 more@70 step@80", "yes:h@100", "right@90 now:h@100"];
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = bitmapProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const piece of built) {
          const frames = paintedFrameCount(piece.fromMs, piece.toMs, fps);
          if (faceRe.test(piece.id)) {
            const text = piece as TextPiece;
            const rim = built.find((other) => other.id === `${piece.id}rim`);
            expect(Boolean(text.shadows?.length) || Boolean(rim), `${fps} fps: ${piece.id} without an edge`).toBe(true);
          } else expect(frames, `${fps} fps: ${piece.id}`).toBeGreaterThanOrEqual(2);
        }
      }
    }
  });

  test("a long clip at 60 fps and pathological tokens stay within the piece budget with every look layer on", () => {
    const look = { outline: { widthPx: 6, colour: "#112233" }, shadow: { kind: "soft" as const, colour: "#000000" } };
    const count = (pieces: readonly Piece[]) => {
      const per = new Map<number, number>();
      for (const piece of applySceneLook({ pieces }, look).pieces) per.set(cueOf(piece), (per.get(cueOf(piece)) ?? 0) + 1 + ("shadows" in piece && piece.shadows ? piece.shadows.length : 0));
      return Math.max(...per.values());
    };
    expect(count(bitmapProgram.build(input(fastRun(60), { fps: 60, measure: fakeMeasure })).pieces)).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
    const han = "我们今天要讨论的是一个非常重要的问题".repeat(5);
    const cjk = build([`${han}:h@1400`], "zh");
    expect(faces(cjk.pieces, 0).map((piece) => piece.text).join("")).toBe(han);
    for (const length of [360, 1080]) {
      for (const token of ["问".repeat(length), "a".repeat(length)]) {
        const huge = build([`${token}:b@2000`, "next:b"], "zh");
        expect(count(huge.pieces)).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
        expect(faces(huge.pieces, 0).length).toBeLessThanOrEqual(8);
        expect(faces(huge.pieces, 0).map((piece) => piece.text).join("")).toBe(token.toUpperCase());
        checkCue(huge.pieces, huge.cues[0]!);
      }
    }
    const nine = build(["so:m the:m real:b reason:b most:b people:h@520 never:b get:b there:m"], undefined, { fps: 60 });
    expect(count(nine.pieces)).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
  });

  test("real speech: every key-word cue gets its depth, and words resolve wherever their lead has two frames", () => {
    for (const language of ["en", "hi"] as const) {
      const cues = realFixtureCues(language);
      const keyCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero"));
      for (const fps of [24, 25, 30, 60]) {
        const pieces = bitmapProgram.build(input(cues, { fps })).pieces;
        const deep = keyCues.filter((cue) => pieces.some((piece) => cueOf(piece) === cue.index && /dB$/.test(piece.id)));
        // Only words drawn from Jersey 15's own pixels resolve (Latin here); Devanagari appears settled.
        const latin = cues.filter((cue) => cue.words.some((word) => /^[\p{Script=Latin}\p{N}\p{P}]+$/u.test(word.text)));
        const resolved = latin.filter((cue) => pieces.some((piece) => cueOf(piece) === cue.index && /b\d$/.test(piece.id)));
        console.log(`bitmap real ${language} ${fps} fps: depth on ${deep.length}/${keyCues.length} key-word cues, resolve on ${resolved.length}/${latin.length} cues with Latin words`);
        expect(deep.length).toBe(keyCues.length);
        expect(resolved.length).toBeGreaterThan(latin.length * 0.8);
        for (const piece of pieces.filter((piece) => /b\d$/.test(piece.id))) {
          const word = cues[cueOf(piece)]!.words[Number(/:w(\d+)/.exec(piece.id)![1])]!;
          expect(word.text, piece.id).not.toMatch(/\p{Script=Devanagari}/u);
        }
      }
    }
  });
});

describe("bitmap review fixes (round 1)", () => {
  test("the face is locked: a swapped or uploaded face never reaches the program, so the resolve stays Jersey 15's own pixels", () => {
    expect(BITMAP_CAPABILITIES.locks).toContain("faces");
    const { cues } = demoCues(BITMAP_DEMO);
    const own = buildCaptionScene("bitmap", input(cues)).pieces;
    for (const faces of [{ text: { face: "Anton" as const } }, { text: { upload: { id: "brand", fingerprint: "f1", family: "Brand" } } }]) {
      const swapped = buildCaptionScene("bitmap", input(cues, { faces } as Partial<SceneInput>)).pieces;
      expect(swapped.map((piece) => piece.id)).toEqual(own.map((piece) => piece.id));
      for (const piece of swapped) if (piece.kind === "text") {
        expect(piece.face).toBe("Jersey 15");
        expect(piece.upload).toBeUndefined();
      }
    }
  });

  test("every drawn pair of the final palette reads, fallbacks included, on a light custom edge too", () => {
    const contrast = (a: string, b: string) => {
      const lum = (hex: string) => {
        const [r, g, b2] = [1, 3, 5].map((i) => {
          const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
          return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b2!;
      };
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    const palettes = [
      { primary: "#000000", highlight: "#FFFFFF", accent: "#FFFFFF", shadow: "#000000", extra: { ink: "#FFFFFF", icon: "#FFFFFF" } },
      { primary: "#101010", highlight: "#2E7D32", accent: "#1565C0", shadow: "#000000", extra: { ink: "#F4F4F4", icon: "#B00020" } },
      { primary: "#000000", highlight: "#E2A0B6", accent: "#B8647F", shadow: "#000000", extra: { ink: "#FFFFFF", icon: "#FFF1D2" } },
      { primary: "#FFFFFF", highlight: "#FFFFFF", accent: "#0B0910", shadow: "#000000", extra: { ink: "#0B0910", icon: "#0B0910" } },
    ];
    for (const colours of palettes) {
      const { pieces } = build(["it:m starts:b now:h@400"], undefined, { colours });
      const faceInk = faces(pieces, 0)[0]!;
      const dark = faceInk.shadows![0]!.colour;
      const rim = pieces.find((piece): piece is TextPiece => piece.id === "bitmap:0:w2rim")!;
      const near = pieces.find((piece): piece is TextPiece => piece.id === "bitmap:0:w2dA")!;
      const far = pieces.find((piece): piece is TextPiece => piece.id === "bitmap:0:w2dB")!;
      const icon = pieces.find((piece): piece is ShapePiece => piece.id === "bitmap:0:w2icon")!;
      const tag = JSON.stringify(colours);
      expect(rim.fill, tag).toBe(dark);
      expect(contrast(faceInk.fill, dark), tag).toBeGreaterThanOrEqual(3);
      for (const depth of [near, far]) {
        expect(contrast(depth.fill, dark), `${tag} ${depth.id}`).toBeGreaterThanOrEqual(3);
        expect(contrast(depth.fill, faceInk.fill), `${tag} ${depth.id}`).toBeGreaterThanOrEqual(1.5);
      }
      expect(far.shadows![0]!.colour).toBe(dark);
      expect(contrast(icon.fill!.colour, icon.shadows![0]!.colour), tag).toBeGreaterThanOrEqual(3);
    }
    // A blue edge the far pink cannot read on keeps the edge and draws a one-tone depth in the near pink.
    const blue = build(["it:m starts:b now:h@400"], undefined, { colours: { ...COLOURS, extra: { ink: "#13579B" } } }).pieces;
    expect(faces(blue, 0)[0]!.shadows![0]!.colour).toBe("#13579B");
    expect((blue.find((piece) => piece.id === "bitmap:0:w2dB") as TextPiece).fill).toBe("#E2A0B6");
    // A light edge the face reads on keeps the user's face and edge when the whole palette can read on it.
    const light = build(["it:m starts:b now:h@400"], undefined, { colours: palettes[1]! }).pieces;
    expect(faces(light, 0)[0]!.fill).toBe("#101010");
    expect(faces(light, 0)[0]!.shadows![0]!.colour).toBe("#F4F4F4");
  });

  test("under all four looks (default, outline only, shadow only, both) every cue stays within 150 layers and keeps all its text", () => {
    const looks = [undefined, { outline: { widthPx: 6, colour: "#112233" } }, { shadow: { kind: "soft" as const, colour: "#000000" } }, { outline: { widthPx: 6, colour: "#112233" }, shadow: { kind: "hard" as const, colour: "#000000" } }];
    const a90 = "a".repeat(90);
    const fixtures = [
      demoCues({ lines: [`${a90}:h@400 ${a90}:h@400 go:h@400 go:h@400 go:h@400 go:h@400 go:h@400 go:h@400 go:h@400`], options: { lead: 400, tail: 500 } }).cues,
      demoCues({ lines: ["so:m the:m real:b reason:b most:b people:h@520 never:b get:b there:m"], options: { lead: 400, tail: 500 } }).cues,
      demoCues({ lines: [`${"问".repeat(360)}:h@2000 next:h`], language: "zh", options: { lead: 400, tail: 500 } }).cues,
      fastRun(60),
    ];
    for (const cues of fixtures) {
      for (const fps of [30, 60]) {
        const pieces = bitmapProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        for (const look of looks) {
          const layers = new Map<number, number>();
          for (const piece of applySceneLook({ pieces }, look).pieces) layers.set(cueOf(piece), (layers.get(cueOf(piece)) ?? 0) + 1 + (piece.kind !== "image" && piece.shadows ? piece.shadows.length : 0));
          expect(Math.max(...layers.values()), `${JSON.stringify(look)} at ${fps} fps`).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
        }
        for (const cue of cues) {
          const text = faces(pieces, cue.index).sort((x, y) => x.id.localeCompare(y.id, undefined, { numeric: true })).map((piece) => piece.text).join("");
          expect(text).toBe(cue.words.map((word) => word.text.toUpperCase()).join(""));
        }
      }
    }
  });
});
