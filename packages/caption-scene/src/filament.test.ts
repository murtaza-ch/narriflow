import { describe, expect, test } from "bun:test";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { applySceneLook } from "./look";
import { buildCaptionScene } from "./registry";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { FILAMENT_DEMO, filamentProgram } from "./templates/filament";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("filament", filamentProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#F4F1E8", highlight: "#68F4EC", accent: "#8272FA", shadow: "#000000" };
const INK = "#10121B";
const SQ = Math.SQRT1_2;
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: filamentProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^filament:(\d+):w(\d+)(?:l(\d+))?$/;
/** Word faces (not the still depth parts of a one-frame word, numbered from 100). */
const faces = (pieces: readonly Piece[], cue?: number) =>
  pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 100 && (cue === undefined || cueOf(piece) === cue));
const byId = (pieces: readonly Piece[], id: string) => {
  const found = pieces.find((piece) => piece.id === id);
  if (!found) throw new Error(`no piece ${id}`);
  return found;
};
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
/** What a piece belongs to: `<cue>:<word>:<part>` for a word's own pieces (face, rim, contours, gaps). */
const keyOf = (piece: Piece) => {
  const m = /^filament:(\d+):w(\d+)(?:l(\d+))?/.exec(piece.id);
  if (!m) return null;
  const part = m[3] === undefined ? 0 : Number(m[3]) % 10;
  return `${m[1]}:${m[2]}:${part}`;
};
/** How far a depth piece sits at `t` from its face at rest, along the diagonal (positive: down and to the left). */
const offset = (pieces: readonly Piece[], face: string, suffix: string, t: number) => {
  const facePiece = byId(pieces, face);
  const f = evaluatePiece(facePiece, facePiece.toMs - 1);
  const p = evaluatePiece(byId(pieces, `${face}${suffix}`), t);
  return { along: ((f.x - p.x) + (p.y - f.y)) * SQ, across: (p.x - f.x) + (p.y - f.y) };
};

/** No two words' pieces meet at `t`; everything is in the safe area. */
function checkAt(pieces: readonly Piece[], cue: number, t: number, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, measure: Measure = scriptMeasure) {
  const live = pieces.filter((piece) => cueOf(piece) === cue).flatMap((piece) => {
    const b = box(piece, t, measure);
    return b ? [{ piece, b, key: keyOf(piece)! }] : [];
  });
  let pairs = 0;
  for (const [i, a] of live.entries()) {
    for (const other of live.slice(i + 1)) {
      if (a.key === other.key) continue;
      pairs++;
      expect(meets(a.b, other.b), `${a.piece.id} meets ${other.piece.id} at ${t}`).toBe(false);
    }
  }
  for (const { piece, b } of live) {
    expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area at ${t}`).toBe(true);
  }
  return pairs;
}
const checkCue = (pieces: readonly Piece[], cue: SceneCue, safe?: Box, measure?: Measure) => checkAt(pieces, cue.index, settled(cue), safe, measure);
/** Every frame of a cue. */
const checkFrames = (pieces: readonly Piece[], cue: SceneCue, fps = 30, safe?: Box) => {
  const own = pieces.filter((piece) => cueOf(piece) === cue.index);
  if (!own.length) return 0;
  let pairs = 0;
  for (const t of exportFrameTimes(Math.min(...own.map((p) => p.fromMs)), Math.max(...own.map((p) => p.toMs)), fps)) pairs += checkAt(pieces, cue.index, t, safe);
  return pairs;
};

describe("filament layout", () => {
  test("a key word that fits beside its words shares their row: 184 px, its row-mates at 0.62 of it, one baseline", () => {
    const { cues, pieces } = build(["lock:h@520 in:b"]);
    const lock = byId(pieces, "filament:0:w0") as TextPiece;
    const inWord = byId(pieces, "filament:0:w1") as TextPiece;
    expect(lock.text).toBe("lock");
    expect(lock.sizePx).toBe(184);
    expect(inWord.sizePx).toBe(114);
    const t = settled(cues[0]!);
    expect(evaluatePiece(lock, t).y).toBeCloseTo(evaluatePiece(inWord, t).y, 5);
    expect(centre(box(lock, t)!).x).toBeLessThan(centre(box(inWord, t)!).x);
    checkCue(pieces, cues[0]!);
  });

  test("words that do not fit beside the key word stack above (and below) it at 92 px", () => {
    const { cues, pieces } = build(["every:b run:b gets:m cleaner:h@560", "the:m grind:b is:m the:m game:h@560 for:m everyone:b here:b"]);
    const t0 = settled(cues[0]!);
    expect((byId(pieces, "filament:0:w3") as TextPiece).sizePx).toBe(184);
    for (const w of [0, 1, 2]) {
      expect((byId(pieces, `filament:0:w${w}`) as TextPiece).sizePx).toBe(92);
      expect(box(byId(pieces, `filament:0:w${w}`), t0)!.y2).toBeLessThan(box(byId(pieces, "filament:0:w3"), t0)!.y1);
    }
    const t1 = settled(cues[1]!);
    const game = box(byId(pieces, "filament:1:w4"), t1)!;
    expect(box(byId(pieces, "filament:1:w0"), t1)!.y2).toBeLessThan(game.y1);
    expect(box(byId(pieces, "filament:1:w7"), t1)!.y1).toBeGreaterThan(game.y2);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue without a key word sets its words at 118 px in centred rows, ivory over an ink edge", () => {
    const { cues, pieces } = build(["stop:b playing:b it:m safe:b", "one:b more:b round:b"]);
    expect(faces(pieces, 0).map((piece) => piece.sizePx)).toEqual([118, 118, 118, 118]);
    const face = byId(pieces, "filament:1:w0") as TextPiece;
    expect(face.text).toBe("one");
    expect(face.fill).toBe("#F4F1E8");
    expect(face.stroke).toEqual({ widthPx: 0.0375 * 118, colour: INK });
    const rows = faces(pieces, 0).map((piece) => box(piece, settled(cues[0]!))!);
    const span = { x1: Math.min(...rows.map((b) => b.x1)), x2: Math.max(...rows.map((b) => b.x2)) };
    expect(Math.abs((span.x1 + span.x2) / 2 - 540)).toBeLessThan(40);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("at rest an ordinary word's two contours sit one and two steps deep and the rim under the end contour; the key word's four sit on layers 1-4", () => {
    const { cues, pieces } = build(["one:b more:b", "lock:h@600"]);
    const t = settled(cues[0]!);
    const step = 0.068 * 118;
    const c1 = byId(pieces, "filament:0:w0c1") as TextPiece;
    const c2 = byId(pieces, "filament:0:w0c2") as TextPiece;
    expect(offset(pieces, "filament:0:w0", "c1", t).along).toBeCloseTo(step - 3.2 / 2, 3);
    expect(offset(pieces, "filament:0:w0", "g1", t).along).toBeCloseTo(step - 3.2 / 2, 3);
    expect(offset(pieces, "filament:0:w0", "c2", t).along).toBeCloseTo(2 * step - 4 / 2, 3);
    expect(offset(pieces, "filament:0:w0", "r", t).along).toBeCloseTo(2 * step, 3);
    expect(offset(pieces, "filament:0:w0", "c1", t).across).toBeCloseTo(0, 5);
    expect([c1.fill, c1.stroke!.colour, c1.stroke!.widthPx]).toEqual(["#68F4EC", "#68F4EC", 3.2]);
    expect([c2.fill, c2.stroke!.colour, c2.stroke!.widthPx]).toEqual(["#8272FA", "#8272FA", 4]);
    expect((byId(pieces, "filament:0:w0g1") as TextPiece).fill).toBe(INK);
    const rim = byId(pieces, "filament:0:w0r") as TextPiece;
    expect(rim.stroke).toEqual({ widthPx: 0.06 * 118, colour: INK });
    expect(rim.shadows).toEqual([{ dx: 0, dy: 0.03 * 118, blur: 0.06 * 118, colour: "#04050A", alpha: 0.55 }]);
    // Paint order: rim, deepest contour line then its gap, ..., the face on top.
    const own = pieces.filter((piece) => piece.id.startsWith("filament:0:w0"));
    const z = (suffix: string) => own.find((piece) => piece.id === `filament:0:w0${suffix}`)!.z;
    expect(z("r") < z("c2") && z("c2") < z("g2") && z("g2") < z("c1") && z("c1") < z("g1") && z("g1") < z("")).toBe(true);
    const lock = settled(cues[1]!);
    for (const k of [1, 2, 3, 4]) expect(offset(pieces, "filament:1:w0", `c${k}`, lock).along).toBeCloseTo(k * 0.05 * 184 - (k === 4 ? 4.4 : 3.6) / 2, 3);
    expect(offset(pieces, "filament:1:w0", "r", lock).along).toBeCloseTo(4 * 0.05 * 184, 3);
  });

  test("a word too wide breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "contemporaneousness:h@1200"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("pneumonoultramicroscopicsilicovolcanoconiosis");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    for (const part of faces(pieces, 1)) expect(part.sizePx).toBeGreaterThanOrEqual(96 - 0.01);
    for (const cue of cues) checkFrames(pieces, cue);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400", "这是:b 重点:h@500"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    for (const cue of cues) checkFrames(pieces, cue);
  });

  test("Devanagari: rows take the measured ink, at rest and at the fan's peak", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkFrames(pieces, cue);
  });

  test("Urdu runs right to left: the first word is rightmost and a Latin run keeps its order", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b", "یہ:m Studio:b 18:b بہت:h@600"], "ur");
    for (const cue of cues) checkFrames(pieces, cue);
    const at = (cue: number, word: number) => centre(box(byId(pieces, `filament:${cue}:w${word}`), settled(cues[cue]!))!);
    for (const [a, b] of [[0, 1], [1, 2]] as const) {
      if (Math.abs(at(0, a).y - at(0, b).y) < 2) expect(at(0, a).x).toBeGreaterThan(at(0, b).x);
      else expect(at(0, b).y).toBeGreaterThan(at(0, a).y);
    }
    expect(at(1, 1).x).toBeLessThan(at(1, 2).x);
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay apart inside the band", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkFrames(pieces, cue);
    const nfd = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b".normalize("NFD")]);
    for (const face of faces(pieces, 1)) {
      const other = byId(nfd.pieces, face.id);
      expect(other.text).toBe(face.text);
      expect(box(other, other.toMs - 1)).toEqual(box(face, face.toMs - 1));
    }
    for (const edge of ["long-word", "nine-words", "urdu", "one-word", "no-hero", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = filamentProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkFrames(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => faceRe.test(piece.id) && piece.id.startsWith(`filament:${cue.index}:w${w}`))).toBe(true);
    }
  });

  test("16:9 at twice the size and a half-size canvas keep everything in the safe area", () => {
    const { cues } = demoCues(FILAMENT_DEMO);
    const wide = filamentProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkFrames(wide, cue, 30, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const full = filamentProgram.build(input(cues)).pieces;
    const half = filamentProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const piece of full) {
      const h = byId(half, piece.id) as TextPiece;
      if (piece.kind !== "text") continue;
      expect(h.sizePx).toBeCloseTo(piece.sizePx / 2, 5);
      for (const t of [piece.fromMs + 70, piece.toMs - 1]) {
        if (t >= piece.toMs) continue;
        expect(box(h, t)!.x1).toBeCloseTo(box(piece, t)!.x1 / 2, 3);
        expect(box(h, t)!.y2).toBeCloseTo(box(piece, t)!.y2 / 2, 3);
      }
    }
  });
});

describe("filament motion", () => {
  const { cues } = demoCues(FILAMENT_DEMO);
  const { pieces } = filamentProgram.build(input(cues));
  const rest = (piece: Piece) => evaluatePiece(piece, piece.toMs - 1);

  test("on its first spoken frame every word is opaque, unscaled and within 0.035 em of rest (the key word's lift) (24/25/30/60 fps, sub-frame onsets)", () => {
    const runs = [cues, fastRun(0), staccatoRun(60), realFixtureCues("en").slice(0, 20)];
    let checked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const offsetMs of [0, 7.3, 16.9, 29.4]) {
        for (const run of runs) {
          const shifted = run.map((cue) => ({ ...cue, startMs: cue.startMs + offsetMs, endMs: cue.endMs + offsetMs, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + offsetMs, endMs: word.endMs + offsetMs })) }));
          const built = filamentProgram.build(input(shifted, { fps, measure: fakeMeasure })).pieces;
          for (const face of faces(built)) {
            const m = faceRe.exec(face.id)!;
            const word = shifted[Number(m[1])]!.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= face.toMs) continue;
            const pose = evaluatePiece(face, onset);
            const still = rest(face);
            expect(pose.o, `${face.id} at ${onset}`).toBe(1);
            expect(pose.blur).toBe(0);
            expect([pose.sx, pose.sy, pose.rx, pose.rz]).toEqual([1, 1, 0, 0]);
            expect(Math.hypot(pose.x - still.x, pose.y - still.y), `${face.id} near rest at ${onset} (${fps} fps, +${offsetMs})`).toBeLessThanOrEqual(0.035 * face.sizePx + 0.01);
            expect(face.fromMs).toBeGreaterThanOrEqual(word.startMs - 50 - 0.01);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  test("an ordinary word's contours start 1.8 times deeper and close in over 200 ms", () => {
    const run = byId(pieces, "filament:1:w1");
    const t0 = exportFrameAtOrAfter(run.fromMs, 30);
    const step = 0.068 * 92;
    expect(offset(pieces, "filament:1:w1", "r", t0).along).toBeCloseTo(2 * step * 1.8, 3);
    expect(offset(pieces, "filament:1:w1", "c1", t0).along).toBeCloseTo(step * 1.8 - 1.6, 3);
    const mid = offset(pieces, "filament:1:w1", "r", t0 + 67).along;
    expect(mid).toBeLessThan(2 * step * 1.15);
    expect(mid).toBeGreaterThan(2 * step);
    expect(offset(pieces, "filament:1:w1", "r", t0 + 200).along).toBeCloseTo(2 * step, 5);
    // The face never moves.
    expect(evaluatePiece(run, t0)).toEqual(evaluatePiece(run, t0 + 200));
  });

  test("the key word fans its four contours out to an even 0.29 em extrusion and compresses back to four layers; the face lifts meanwhile", () => {
    const cleaner = byId(pieces, "filament:1:w3") as TextPiece;
    expect(cleaner.sizePx).toBe(184);
    const t0 = exportFrameAtOrAfter(cleaner.fromMs, 30);
    const at = (k: number, t: number) => offset(pieces, "filament:1:w3", `c${k}`, t).along + (k === 4 ? 4.4 : 3.6) / 2;
    for (const k of [1, 2, 3, 4]) {
      expect(at(k, t0)).toBeCloseTo(k * 0.05 * 184, 3);
      expect(at(k, t0 + 120)).toBeCloseTo((k / 4) * 0.29 * 184, 3);
      expect(at(k, t0 + 383)).toBeCloseTo(k * 0.05 * 184, 3);
    }
    // Evenly spaced while opening.
    const spacing = [1, 2, 3].map((k) => at(k + 1, t0 + 60) - at(k, t0 + 60));
    expect(Math.max(...spacing) - Math.min(...spacing)).toBeLessThan(0.5);
    expect(offset(pieces, "filament:1:w3", "r", t0 + 120).along).toBeCloseTo(0.29 * 184, 3);
    const lift = evaluatePiece(cleaner, t0 + 125);
    expect(lift.x - rest(cleaner).x).toBeCloseTo(0.035 * 184 * SQ, 3);
    expect(rest(cleaner).y - lift.y).toBeCloseTo(0.035 * 184 * SQ, 3);
    expect(evaluatePiece(cleaner, t0 + 383)).toEqual(rest(cleaner));
  });

  test("cues hand over with no blank frame and no overlap at 24/25/30/60 fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const run of [cues, fastRun(0), fastRun(60), realFixtureCues("en")]) {
        const built = filamentProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        const painted = (cue: number) => {
          const frames = new Set<number>();
          for (const piece of built.filter((p) => cueOf(p) === cue)) for (const t of exportFrameTimes(piece.fromMs, piece.toMs, fps)) if (box(piece, t, fakeMeasure)) frames.add(t);
          return [...frames].sort((a, b) => a - b);
        };
        for (const cue of run.slice(0, -1)) {
          const a = painted(cue.index);
          const b = painted(cue.index + 1);
          if (!a.length || !b.length) continue;
          const gap = exportFrameTimes(a.at(-1)! + 1, b[0]!, fps);
          if (run[cue.index + 1]!.words[0]!.startMs - Math.max(...cue.words.map((w) => w.endMs)) <= 250) expect(gap, `blank frames between cue ${cue.index} and ${cue.index + 1} at ${fps} fps`).toEqual([]);
          expect(b[0]!).toBeGreaterThan(a.at(-1)!);
        }
      }
    }
  });

  test("a cue holds whole until the next cue paints, then cuts (no exit)", () => {
    for (const cue of cues.slice(0, -1)) {
      const own = pieces.filter((piece) => cueOf(piece) === cue.index);
      const next = pieces.filter((piece) => cueOf(piece) === cue.index + 1);
      const end = Math.max(...own.map((piece) => piece.toMs));
      expect(Math.min(...next.map((piece) => piece.fromMs))).toBeGreaterThanOrEqual(end - 0.01);
      for (const face of faces(pieces, cue.index)) {
        expect(face.toMs).toBe(end);
        expect(evaluatePiece(face, end - 1).o).toBe(1);
      }
    }
  });
});

describe("filament colours and look", () => {
  test("colours that cannot read on the ink fall back to the style's own", () => {
    const { pieces } = build(["one:b game:h@500"], undefined, { colours: { primary: "#1A1A2A", highlight: "#101010", accent: "#202030", shadow: "#000000" } });
    expect((byId(pieces, "filament:0:w0") as TextPiece).fill).toBe("#F4F1E8");
    expect((byId(pieces, "filament:0:w0c1") as TextPiece).fill).toBe("#68F4EC");
    expect((byId(pieces, "filament:0:w1c4") as TextPiece).fill).toBe("#8272FA");
    // The complete palette as drawn, fallbacks included, reads on the fixed ink: middle greys, near-ink tones and accepted ones.
    for (const grey of ["#555566", "#3A3A48", "#777788", "#10121B", "#9A9AA8", "#FFFFFF"]) {
      const drawn = build(["one:b game:h@500"], undefined, { colours: { primary: grey, highlight: grey, accent: grey, shadow: "#000000" } }).pieces;
      for (const piece of drawn) {
        if (piece.kind !== "text" || piece.fill === INK) continue;
        expect(captionColourContrast(piece.fill, INK), `${piece.id} with ${grey}`).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
        if (piece.stroke && piece.stroke.colour !== INK) expect(piece.stroke.colour).toBe(piece.fill);
      }
    }
  });

  test("brand colours that read on the ink are used as they are", () => {
    const { pieces } = build(["one:b game:h@500"], undefined, { colours: { primary: "#FFE066", highlight: "#7CFFB2", accent: "#FF83BF", shadow: "#000000" } });
    expect((byId(pieces, "filament:0:w0") as TextPiece).fill).toBe("#FFE066");
    expect((byId(pieces, "filament:0:w0c1") as TextPiece).fill).toBe("#7CFFB2");
    expect((byId(pieces, "filament:0:w0c2") as TextPiece).fill).toBe("#FF83BF");
    expect((byId(pieces, "filament:0:w1c3") as TextPiece).fill).toBe("#7CFFB2");
    expect((byId(pieces, "filament:0:w1c4") as TextPiece).fill).toBe("#FF83BF");
  });

  test("hiding the depth keeps every face with its ink edge", () => {
    const flat = build(["one:b game:h@500"], undefined, { hidden: ["depth"] });
    expect(flat.pieces.every((piece) => faceRe.test(piece.id))).toBe(true);
    for (const face of faces(flat.pieces)) expect(face.stroke!.colour).toBe(INK);
  });

  test("hiding the depth lays the words out as plain faces: the sample's pitch and gaps, no room kept for contours, no lift", () => {
    const lines = ["stop:b playing:b it:m safe:b", "every:b run:b gets:m cleaner:h@560", "lock:h@520 in:b"];
    const shown = build(lines);
    const flat = build(lines, undefined, { hidden: ["depth"] });
    const rest = (pieces: readonly Piece[], id: string) => {
      const piece = byId(pieces, id);
      return evaluatePiece(piece, piece.toMs - 1);
    };
    const pitch = (pieces: readonly Piece[], a: string, b: string) => rest(pieces, b).y - rest(pieces, a).y;
    // "stop playing" over "it safe" at 118 px: line height 1 plus 0.2 em between rows.
    expect(pitch(flat.pieces, "filament:0:w0", "filament:0:w2")).toBeCloseTo(1.2 * 118, 3);
    expect(pitch(shown.pieces, "filament:0:w0", "filament:0:w2")).toBeGreaterThan(1.2 * 118 + 1);
    // Word gaps are the sample's 0.3 em (0.45 em of the row-mates' size on a key word row).
    const gap = (pieces: readonly Piece[], a: string, b: string) => {
      const pa = byId(pieces, a) as TextPiece;
      const pb = byId(pieces, b) as TextPiece;
      const wa = scriptMeasure(pa.text, pa.face, pa.sizePx, 0).advance;
      const wb = scriptMeasure(pb.text, pb.face, pb.sizePx, 0).advance;
      return rest(pieces, b).x - wb / 2 - (rest(pieces, a).x + wa / 2);
    };
    expect(gap(flat.pieces, "filament:0:w0", "filament:0:w1")).toBeCloseTo(0.3 * 118, 3);
    expect(gap(flat.pieces, "filament:2:w0", "filament:2:w1")).toBeCloseTo(0.45 * 114, 3);
    // The key words never lift: one still pose from their first frame.
    for (const id of ["filament:1:w3", "filament:2:w0"]) {
      const face = byId(flat.pieces, id);
      expect(face.track.x!.length).toBe(1);
      expect(face.track.y!.length).toBe(1);
    }
    for (const cue of flat.cues) checkFrames(flat.pieces, cue);
  });

  test("the outline is locked: a user outline adds nothing and keeps every face's ink edge and every contour line", () => {
    const { cues } = demoCues(FILAMENT_DEMO);
    const plain = buildCaptionScene("filament", input(cues)).pieces;
    for (const widthPx of [6, 16]) {
      const scene = buildCaptionScene("filament", { ...input(cues), look: { outline: { widthPx, colour: "#000000" } } });
      expect(scene.pieces.some((piece) => piece.id.endsWith(":look-outline"))).toBe(false);
      expect(scene.pieces).toEqual(plain);
    }
    for (const face of faces(plain)) expect(face.stroke?.colour).toBe(INK);
    expect((byId(plain, "filament:1:w3c1") as TextPiece).stroke).toEqual({ widthPx: 3.6, colour: "#68F4EC" });
  });
});

describe("filament frame by frame", () => {
  test("no two words touch on any frame: entrance, closing contours, the fan, hold", () => {
    const fixtures = [
      demoCues(FILAMENT_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      build(["یہ:m Studio:b 18:b بہت:h@600"], "ur").cues,
      fastRun(60),
      staccatoRun(0),
    ];
    let checked = 0;
    for (const cues of fixtures) {
      for (const fps of [24, 30, 60]) {
        const pieces = filamentProgram.build(input(cues, { fps })).pieces;
        for (const cue of cues) checked += checkFrames(pieces, cue, fps);
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("a word that paints on one frame keeps its rim and contours still, as parts of the word (24, 25, 30 fps)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on:m@70", "we@100 stop:h@120", "one@70 more:m@70 step@80", "yes:h@100", "right@90 now:h@100"];
    let oneFrame = 0;
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = filamentProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of faces(built)) {
          if (exportFrameTimes(face.fromMs, face.toMs, fps).length >= 2) continue;
          oneFrame++;
          const m = faceRe.exec(face.id)!;
          const parts = built.filter((piece) => new RegExp(`^filament:${m[1]}:w${m[2]}l1\\d\\d$`).test(piece.id));
          expect(parts.length, `${face.id} keeps its depth`).toBeGreaterThanOrEqual(5);
          for (const part of parts) for (const track of Object.values(part.track)) expect(track!.length).toBe(1);
        }
      }
    }
    expect(oneFrame).toBeGreaterThan(0);
  });

  test("long clips, pathological tokens and every look stay within the piece budget and keep all their text", () => {
    const looks = [undefined, { outline: { widthPx: 6, colour: "#000000" } }, { shadow: { kind: "hard" as const, colour: "#000000" } }, { outline: { widthPx: 6, colour: "#000000" }, shadow: { kind: "soft" as const, colour: "#000000" } }];
    const within = (pieces: readonly Piece[], cues: readonly SceneCue[]) => {
      for (const look of looks) {
        const dressed = applySceneLook({ pieces } as never, look as never).pieces;
        for (const cue of cues) {
          const own = dressed.filter((piece) => cueOf(piece) === cue.index);
          const layers = own.reduce((sum, piece) => sum + 1 + ((piece as TextPiece).shadows?.length ?? 0), 0);
          expect(layers).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
        }
      }
    };
    const run = fastRun(60);
    within(filamentProgram.build(input(run, { measure: fakeMeasure })).pieces, run);
    for (const length of [360, 1080]) {
      const token = "问".repeat(length);
      const huge = build([`${token}:b@2000`, `${token}:h@2000`, "next:b"], "zh");
      within(huge.pieces, huge.cues);
      for (const cue of [0, 1]) {
        expect(faces(huge.pieces, cue).length).toBeLessThanOrEqual(8);
        expect(faces(huge.pieces, cue).map((piece) => piece.text).join("")).toBe(token);
      }
    }
    const nine = build(["one:h two:h three:h four:h five:h six:h seven:h eight:h nine:h@400"]);
    within(nine.pieces, nine.cues);
    checkCue(nine.pieces, nine.cues[0]!);
    const many = build(["contemporaneousness:h@900 incomprehensibilities:h@900 counterrevolutionaries:h@900"]);
    within(many.pieces, many.cues);
  });
});

describe("filament real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key word fans its contours out and back`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("filament", cues, { fps })).toEqual([]);
        const built = filamentProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero"));
        const fanned = heroCues.filter((cue) => {
          const w = cue.words.findIndex((word) => word.role === "hero");
          const end = built.find((piece) => new RegExp(`^filament:${cue.index}:w${w}(l0)?c4$`).test(piece.id));
          if (!end) return false;
          const frames = exportFrameTimes(end.fromMs, end.toMs, fps);
          const depth = frames.map((t) => evaluatePiece(end, t).y);
          // The end contour goes deeper than its rest on at least two painted frames.
          const restY = end.track.y!.at(-1)![1];
          return depth.filter((v) => v > restY + 0.04 * (end as TextPiece).sizePx * SQ).length >= 2;
        });
        console.log(`filament ${language} ${fps} fps: fan ${fanned.length}/${heroCues.length}`);
        expect(fanned.length).toBe(heroCues.length);
      }
    });
  }
});
