import { describe, expect, test } from "bun:test";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { applySceneLook, type SceneLookPaint } from "./look";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { OVERDRIVE_DEMO, overdriveProgram } from "./templates/overdrive";
import { buildCaptionScene } from "./registry";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("overdrive", overdriveProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#FFFFFF", highlight: "#FF442F", accent: "#090A10", shadow: "#000000" };
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: overdriveProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^overdrive:(\d+):w(\d+)(?:l(\d+))?$/;
const isFace = (piece: Piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 90;
const faces = (pieces: readonly Piece[], cue?: number) => pieces.filter((piece): piece is TextPiece => isFace(piece) && (cue === undefined || cueOf(piece) === cue));
const byId = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
/** What a piece belongs to: `<cue>:<word>` for a word's face, parts and smear copies. */
const keyOf = (piece: Piece) => {
  const m = /^overdrive:(\d+):w(\d+)/.exec(piece.id);
  return m ? `${m[1]}:${m[2]}` : null;
};
const smears = (pieces: readonly Piece[], cue: number, kind: "near" | "far") => pieces.filter((piece) => cueOf(piece) === cue && new RegExp(`:w\\d+(?:l\\d+)?${kind}$`).test(piece.id));
/** How far the lean (shear about the baseline) pushes a piece's ink past its unsheared box at `t`. */
const leanReach = (piece: TextPiece, t: number, measure: Measure) => {
  const pose = evaluatePiece(piece, t);
  const m = measure(piece.text, piece.face, piece.sizePx, piece.letterSpacingEm);
  const k = Math.abs(Math.tan((pose.skx * Math.PI) / 180));
  const stroke = piece.stroke?.widthPx ?? 0;
  return { up: k * (-m.inkTop + stroke) * pose.sy, down: k * (m.inkBottom + stroke) * pose.sy, sign: Math.sign(-pose.skx) };
};

/** No two words meet at `t` (a word's own smear copies may), and every word's ink, its lean included, is in the safe area. */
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
    // The shear moves the top of the ink forward and the bottom back.
    const lean = piece.kind === "text" ? leanReach(piece, t, measure) : { up: 0, down: 0, sign: 1 };
    const x1 = b.x1 - (lean.sign > 0 ? lean.down : lean.up);
    const x2 = b.x2 + (lean.sign > 0 ? lean.up : lean.down);
    expect(x1 >= safe.x1 - 1 && x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area at ${t} (${x1.toFixed(1)}..${x2.toFixed(1)})`).toBe(true);
  }
  return pairs;
}
const checkCue = (pieces: readonly Piece[], cue: SceneCue, safe?: Box, measure?: Measure) => checkAt(pieces, cue.index, settled(cue), safe, measure);
const shift = (run: readonly SceneCue[], by: number) =>
  run.map((cue) => ({ ...cue, startMs: cue.startMs + by, endMs: cue.endMs + by, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + by, endMs: word.endMs + by })) }));

describe("overdrive layout", () => {
  test("a key word has its own row at 190 px, the words before it above and after it below at 84 px, in reading order", () => {
    const { cues, pieces } = build(["you:b have:b to:m commit:h@600", "just:b send:h@560 it:m"]);
    const at = (cue: number, w: number) => box(byId(pieces, `overdrive:${cue}:w${w}`), settled(cues[cue]!))!;
    const hero = byId(pieces, "overdrive:0:w3") as TextPiece;
    expect(hero.text).toBe("COMMIT");
    expect(hero.sizePx).toBe(190);
    for (const w of [0, 1, 2]) {
      expect((byId(pieces, `overdrive:0:w${w}`) as TextPiece).sizePx).toBe(84);
      expect(at(0, w).y2).toBeLessThan(at(0, 3).y1);
    }
    expect(centre(at(0, 0)).x).toBeLessThan(centre(at(0, 1)).x);
    expect(centre(at(0, 1)).x).toBeLessThan(centre(at(0, 2)).x);
    expect(at(1, 0).y2).toBeLessThan(at(1, 1).y1);
    expect(at(1, 2).y1).toBeGreaterThan(at(1, 1).y2);
    // The key word's row leaves more room behind it (the smear) than in front (the lean).
    expect(centre(at(0, 3)).x).toBeGreaterThan(540);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue without a key word sets its words at up to 124 px: one row up to 760 px, else balanced centred rows, a little smaller when that saves a row", () => {
    const { cues, pieces } = build(["no:b brakes:b no:m excuses:b", "win:b the:m next:b corner:b", "go:b fast:b"]);
    for (const cue of cues) expect(new Set(faces(pieces, cue.index).map((face) => face.sizePx)).size).toBe(1);
    expect(faces(pieces, 2)[0]!.sizePx).toBe(124);
    for (const face of faces(pieces)) expect(face.sizePx).toBeGreaterThanOrEqual(0.88 * 124 - 1e-9);
    const ys = (cue: number) => [...new Set(faces(pieces, cue).map((face) => Math.round(centre(box(face, settled(cues[cue]!))!).y)))];
    expect(ys(0).length).toBe(2);
    expect(ys(2).length).toBe(1);
    const rows = faces(pieces, 0).map((piece) => box(piece, settled(cues[0]!))!);
    const span = { x1: Math.min(...rows.map((b) => b.x1)), x2: Math.max(...rows.map((b) => b.x2)) };
    expect(Math.abs((span.x1 + span.x2) / 2 - 540)).toBeLessThan(40);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a word too wide breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "contemporaneousness:h@1200", "incomprehensibilities:b and:m more:b"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    for (const part of faces(pieces, 1)) expect(part.sizePx).toBeGreaterThanOrEqual(96 - 0.01);
    expect(smears(pieces, 1, "near").length).toBe(faces(pieces, 1).length);
    for (const cue of cues) checkCue(pieces, cue);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400", "这是:b 重点:h@500"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Devanagari: rows take the measured ink and nothing meets", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400", "देखो:b तो:m इतना:b ही:m"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
    // Rows with Devanagari sit further apart than the Latin line box.
    const a = box(byId(pieces, "overdrive:1:w0"), settled(cues[1]!))!;
    const b = box(byId(pieces, "overdrive:1:w3"), settled(cues[1]!))!;
    expect(b.y1 - a.y2).toBeGreaterThan(0);
  });

  test("Urdu runs right to left: the first word is rightmost, the settle, drop and smear mirror, and only the Latin run leans", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b", "یہ:m Studio:b 18:b بہت:h@600"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const at = (cue: number, word: number) => centre(box(byId(pieces, `overdrive:${cue}:w${word}`), settled(cues[cue]!))!);
    expect(at(0, 0).x).toBeGreaterThan(at(0, 1).x);
    // The Latin run keeps its order inside the right-to-left row.
    expect(at(1, 1).x).toBeLessThan(at(1, 2).x);
    // Nastaliq stays upright; the Latin run leans forward as everywhere.
    const hero = byId(pieces, "overdrive:1:w3");
    expect(evaluatePiece(hero, settled(cues[1]!)).skx).toBe(0);
    expect(evaluatePiece(hero, hero.fromMs).skx).toBe(0);
    expect(evaluatePiece(byId(pieces, "overdrive:1:w1"), settled(cues[1]!)).skx).toBe(-6);
    const near = byId(pieces, "overdrive:1:w3near");
    const t = settled(cues[1]!);
    // The hard offset sits left and down of the word (mirrored), and the smear reaches right at its peak.
    expect(evaluatePiece(near, t).x).toBeLessThan(evaluatePiece(hero, t).x);
    const peak = near.fromMs + 60;
    expect(evaluatePiece(near, peak).x).toBeGreaterThan(evaluatePiece(hero, peak).x + 10);
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay apart inside the band", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkCue(pieces, cue);
    const nfd = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b".normalize("NFD")]);
    for (const face of faces(pieces, 1)) {
      const other = byId(nfd.pieces, face.id);
      expect(other.text).toBe(face.text);
      expect(box(other, other.toMs - 1)).toEqual(box(face, face.toMs - 1));
    }
    for (const edge of ["long-word", "nine-words", "urdu", "one-word", "no-hero", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = overdriveProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => faceRe.test(piece.id) && piece.id.startsWith(`overdrive:${cue.index}:w${w}`))).toBe(true);
    }
  });

  test("16:9 at twice the size and a half-size canvas keep everything in the safe area", () => {
    const { cues } = demoCues(OVERDRIVE_DEMO);
    const wide = overdriveProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const square = overdriveProgram.build(input(cues, { canvas: { width: 1080, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(square, cue, { x1: 54, y1: 54, x2: 1026, y2: 1026 });
    const full = overdriveProgram.build(input(cues)).pieces;
    const half = overdriveProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const face of faces(full)) {
      const h = byId(half, face.id) as TextPiece;
      expect(h.sizePx).toBeCloseTo(face.sizePx / 2, 5);
      expect(box(h, h.toMs - 1)!.x1).toBeCloseTo(box(face, face.toMs - 1)!.x1 / 2, 3);
    }
  });
});

describe("overdrive motion", () => {
  const { cues } = demoCues(OVERDRIVE_DEMO);
  const { pieces } = overdriveProgram.build(input(cues));
  const rest = (piece: Piece) => evaluatePiece(piece, piece.toMs - 1);

  test("every word is opaque, at its resting scale and within 8 degrees of its resting lean on its first spoken frame (24/25/30/60 fps, sub-frame onsets)", () => {
    const runs = [cues, fastRun(0), staccatoRun(60), realFixtureCues("en").slice(0, 20)];
    let checked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const offset of [0, 7.3, 16.9, 29.4]) {
        for (const run of runs) {
          const shifted = shift(run, offset);
          const built = overdriveProgram.build(input(shifted, { fps, measure: fakeMeasure })).pieces;
          for (const face of faces(built)) {
            const m = faceRe.exec(face.id)!;
            const word = shifted[Number(m[1])]!.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= face.toMs) continue;
            const pose = evaluatePiece(face, onset);
            const still = rest(face);
            expect(pose.o, `${face.id} at ${onset}`).toBe(1);
            expect(pose.blur).toBe(0);
            expect(pose.sx).toBeCloseTo(still.sx, 6);
            expect(pose.sy).toBe(1);
            expect(Math.abs(pose.skx - still.skx), `${face.id} leans ${pose.skx} at ${onset} (${fps} fps, +${offset})`).toBeLessThanOrEqual(8 + 1e-6);
            // In its slot: at most a few px of the settle left.
            expect(Math.abs(pose.x - still.x), `${face.id} at ${onset} is ${pose.x - still.x} px off its slot`).toBeLessThanOrEqual(5);
            expect(face.fromMs).toBeGreaterThanOrEqual(word.startMs - 100 - 0.01);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  test("an ordinary word appears 8 px back, a frame before it is spoken, and settles forward on a 6 degree lean, widened 1.1", () => {
    const have = byId(pieces, "overdrive:0:w1");
    const word = cues[0]!.words[1]!;
    const onset = exportFrameAtOrAfter(word.startMs, 30);
    expect(have.fromMs).toBeLessThan(onset);
    expect(have.fromMs).toBeGreaterThanOrEqual(word.startMs - 45);
    expect(evaluatePiece(have, have.fromMs).x - rest(have).x).toBeCloseTo(-8, 3);
    expect(evaluatePiece(have, have.fromMs + 150).x).toBeCloseTo(rest(have).x, 3);
    const pose = rest(have);
    expect(pose.skx).toBe(-6);
    expect(pose.sx).toBe(1.1);
    const face = have as TextPiece;
    expect(face.stroke).toEqual({ widthPx: 0.05 * 84, colour: "#090A10" });
    expect(face.shadows).toEqual([{ dx: 0.035 * 84, dy: 0.035 * 84, blur: 0, colour: "#090A10", alpha: 1 }]);
  });

  test("the key word leans to 16 degrees before it is spoken while two vermilion copies streak behind it, then retract into a hard offset", () => {
    const commit = byId(pieces, "overdrive:0:w3");
    const near = byId(pieces, "overdrive:0:w3near");
    const far = byId(pieces, "overdrive:0:w3far");
    const t0 = commit.fromMs;
    const word = cues[0]!.words[3]!;
    expect(t0).toBeLessThan(word.startMs);
    expect(evaluatePiece(commit, t0).skx).toBeCloseTo(-16, 3);
    expect(evaluatePiece(commit, t0 + 240).skx).toBeCloseTo(-6, 3);
    // Peak reach 60 ms in: near 22 px and far 44 px behind the face (plus its stretch from the front edge).
    const peak = t0 + 60;
    const face = evaluatePiece(commit, peak).x;
    expect(face - evaluatePiece(near, peak).x).toBeGreaterThan(22);
    expect(face - evaluatePiece(far, peak).x).toBeGreaterThan(44);
    expect(evaluatePiece(far, peak).blur).toBeGreaterThan(2);
    expect(evaluatePiece(far, peak).o).toBeGreaterThan(0.4);
    expect(far.toMs).toBeCloseTo(t0 + 240, 5);
    // At rest the near copy is the hard offset, 0.055 em right and down, sheared with the word about its baseline (as the sample's copy inside the leaning word).
    const restNear = rest(near);
    const restFace = rest(commit);
    expect(restNear.x - restFace.x).toBeCloseTo(0.055 * 190 * (1 + Math.tan((-6 * Math.PI) / 180)), 3);
    expect(restNear.y - restFace.y).toBeCloseTo(0.055 * 190, 3);
    expect(restNear.sx).toBeCloseTo(1.1, 6);
    expect((near as TextPiece).fill).toBe("#FF442F");
    expect(near.element).toBe("smear");
  });

  test("a cue that opens on its key word still smears, and starts within 8 degrees when there is no lead", () => {
    const faster = byId(pieces, "overdrive:4:w0");
    expect(smears(pieces, 4, "far").length).toBe(1);
    const onset = exportFrameAtOrAfter(cues[4]!.words[0]!.startMs, 30);
    expect(evaluatePiece(faster, onset).skx).toBeGreaterThanOrEqual(-14);
  });

  test("cues hand over with no blank frame and no overlap at 24/25/30/60 fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const run of [cues, fastRun(0), fastRun(60), realFixtureCues("en")]) {
        const built = overdriveProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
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

describe("overdrive colours", () => {
  test("ink that cannot read on the edge falls back to the style's own colours", () => {
    const { pieces } = build(["go:b send:h@500"], undefined, { colours: { primary: "#222222", highlight: "#111111", accent: "#090A10", shadow: "#000000" } });
    expect((byId(pieces, "overdrive:0:w0") as TextPiece).fill).toBe("#FFFFFF");
    expect((byId(pieces, "overdrive:0:w1near") as TextPiece).fill).toBe("#FF442F");
    // A light edge leaves nothing readable: the style's dark edge comes back.
    const light = build(["go:b send:h@500"], undefined, { colours: { primary: "#FFFFFF", highlight: "#FF442F", accent: "#F0F0F0", shadow: "#000000" } });
    expect((byId(light.pieces, "overdrive:0:w0") as TextPiece).stroke!.colour).toBe("#090A10");
    expect((byId(light.pieces, "overdrive:0:w0") as TextPiece).shadows![0]!.colour).toBe("#090A10");
  });

  test("light and middle-grey edges: the edge stays when a word colour reads on it, else it resets, and the final palette reads", () => {
    for (const accent of ["#F0F0F0", "#808080", "#B0B0B0", "#5A5A5A"]) {
      for (const primary of ["#FFFFFF", "#111111", "#8A8A8A"]) {
        const { pieces } = build(["go:b send:h@500"], undefined, { colours: { primary, highlight: "#FF442F", accent, shadow: "#000000" } });
        const go = byId(pieces, "overdrive:0:w0") as TextPiece;
        const send = byId(pieces, "overdrive:0:w1") as TextPiece;
        const near = byId(pieces, "overdrive:0:w1near") as TextPiece;
        for (const face of [go, send]) expect(captionColourContrast(face.fill, face.stroke!.colour), `${primary} on ${accent}`).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
        expect(captionColourContrast(near.fill, send.stroke!.colour), `smear on ${accent}`).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
        expect(go.shadows![0]!.colour).toBe(go.stroke!.colour);
      }
    }
    // A grey edge white words read on is kept, and the smear (vermilion cannot read there) turns white; a light edge no word colour reads on is not.
    const grey = build(["go:b send:h@500"], undefined, { colours: { primary: "#FFFFFF", highlight: "#FF442F", accent: "#808080", shadow: "#000000" } });
    expect((byId(grey.pieces, "overdrive:0:w0") as TextPiece).stroke!.colour).toBe("#808080");
    expect((byId(grey.pieces, "overdrive:0:w1near") as TextPiece).fill).toBe("#FFFFFF");
    const pale = build(["go:b send:h@500"], undefined, { colours: { primary: "#FFFFFF", highlight: "#FF442F", accent: "#B0B0B0", shadow: "#000000" } });
    expect((byId(pale.pieces, "overdrive:0:w0") as TextPiece).stroke!.colour).toBe("#090A10");
  });

  test("a received edge that the words read on is kept: the smear falls back to vermilion, then to the word colour", () => {
    const draw = (primary: string, highlight: string, accent: string) => {
      const { pieces } = build(["go:b send:h@500"], undefined, { colours: { primary, highlight, accent, shadow: "#000000" } });
      const go = byId(pieces, "overdrive:0:w0") as TextPiece;
      return { ink: go.fill, edge: go.stroke!.colour, smear: (byId(pieces, "overdrive:0:w1near") as TextPiece).fill };
    };
    // Brand blue and purple edges: vermilion cannot read on them, white words can, so the smear turns white and the edge stays.
    for (const accent of ["#1E40AF", "#5B2DD8"]) expect(draw("#FFFFFF", "#FF442F", accent)).toEqual({ ink: "#FFFFFF", edge: accent, smear: "#FFFFFF" });
    // Black words on a yellow edge keep both; the smear takes the word colour.
    expect(draw("#111111", "#FF442F", "#FFD60A")).toEqual({ ink: "#111111", edge: "#FFD60A", smear: "#111111" });
    // A smear pick that reads on the kept edge is used.
    expect(draw("#FFFFFF", "#FFD60A", "#1E40AF").smear).toBe("#FFD60A");
    // The other way: an edge no word colour reads on goes back to the style's edge.
    expect(draw("#777777", "#FF442F", "#B0B0B0")).toEqual({ ink: "#777777", edge: "#090A10", smear: "#FF442F" });
  });

  test("sweep: every edge some word colour reads on is the edge drawn, and every drawn pair reads", () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const hex = () => `#${Array.from({ length: 3 }, () => Math.floor(next() * 256).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
    const reads = (a: string, b: string) => captionColourContrast(a, b) >= CAPTION_SCENE_BRAND_MIN_CONTRAST;
    let kept = 0;
    for (let i = 0; i < 300; i++) {
      const colours = { primary: next() < 0.5 ? "#FFFFFF" : hex(), highlight: next() < 0.5 ? "#FF442F" : hex(), accent: hex(), shadow: "#000000" };
      const { pieces } = build(["go:b send:h@500"], undefined, { colours });
      const go = byId(pieces, "overdrive:0:w0") as TextPiece;
      const near = byId(pieces, "overdrive:0:w1near") as TextPiece;
      expect(reads(go.fill, go.stroke!.colour)).toBe(true);
      expect(reads(near.fill, go.stroke!.colour)).toBe(true);
      if (reads(colours.primary, colours.accent) || reads("#FFFFFF", colours.accent)) {
        expect(go.stroke!.colour, JSON.stringify(colours)).toBe(colours.accent);
        kept++;
      }
      if (reads(colours.primary, go.stroke!.colour)) expect(go.fill).toBe(colours.primary);
    }
    expect(kept).toBeGreaterThan(100);
  });

  test("brand colours that read on the edge are used as they are", () => {
    const { pieces } = build(["go:b send:h@500"], undefined, { colours: { primary: "#9BE7FF", highlight: "#FFD60A", accent: "#0B1F3A", shadow: "#000000" } });
    const go = byId(pieces, "overdrive:0:w0") as TextPiece;
    expect(go.fill).toBe("#9BE7FF");
    expect(go.stroke!.colour).toBe("#0B1F3A");
    expect((byId(pieces, "overdrive:0:w1near") as TextPiece).fill).toBe("#FFD60A");
    expect((byId(pieces, "overdrive:0:w1far") as TextPiece).fill).toBe("#FFD60A");
    for (const face of faces(pieces)) expect(captionColourContrast(face.fill, face.stroke!.colour)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
  });
});

describe("overdrive smear hidden and direction", () => {
  const hidden = { hidden: ["smear"] };
  test("hiding the smear gives its room back: a long key word grows, an Urdu key word centres, and the key word takes the ordinary drop", () => {
    const shown = build(["you:b have:b championships:h@700"]);
    const off = build(["you:b have:b championships:h@700"], undefined, hidden);
    const size = (pieces: readonly Piece[]) => (byId(pieces, "overdrive:0:w2") as TextPiece).sizePx;
    expect(size(off.pieces)).toBeGreaterThan(size(shown.pieces));
    expect(off.pieces.some((piece) => /(near|far|l9\d)$/.test(piece.id))).toBe(false);
    const hero = byId(off.pieces, "overdrive:0:w2") as TextPiece;
    expect(hero.shadows).toEqual([{ dx: 0.035 * hero.sizePx, dy: 0.035 * hero.sizePx, blur: 0, colour: "#090A10", alpha: 1 }]);
    for (const cue of off.cues) checkCue(off.pieces, cue);
    // An upright Urdu key word sits within its settle of the lane's centre.
    const urdu = build(["یہ:m بہت:b اچھا:h@600"], "ur", hidden);
    const b = box(byId(urdu.pieces, "overdrive:0:w2"), settled(urdu.cues[0]!))!;
    expect(Math.abs(centre(b).x - 540)).toBeLessThanOrEqual(12);
    const urduShown = build(["یہ:m بہت:b اچھا:h@600"], "ur");
    expect(Math.abs(centre(box(byId(urduShown.pieces, "overdrive:0:w2"), settled(urduShown.cues[0]!))!).x - 540)).toBeGreaterThan(12);
  });

  test("an English key word in an Urdu cue smears behind its lean, as it does in an English cue", () => {
    const urdu = build(["یہ:m Studio:h@600 ہے:m"], "ur");
    const english = build(["is:m Studio:h@600 here:m"]);
    const face = byId(urdu.pieces, "overdrive:0:w1");
    const near = byId(urdu.pieces, "overdrive:0:w1near");
    const peak = near.fromMs + 60;
    expect(evaluatePiece(near, peak).x).toBeLessThan(evaluatePiece(face, peak).x - 10);
    expect(evaluatePiece(face, face.fromMs).x).toBeLessThan(evaluatePiece(face, face.toMs - 1).x);
    // At rest its hard offset sits right and down of it, as in an English cue.
    expect(evaluatePiece(near, near.toMs - 1).x).toBeGreaterThan(evaluatePiece(face, face.toMs - 1).x);
    const at = (pieces: readonly Piece[], cue: SceneCue) => centre(box(byId(pieces, "overdrive:0:w1"), settled(cue))!).x;
    expect(at(urdu.pieces, urdu.cues[0]!)).toBeCloseTo(at(english.pieces, english.cues[0]!), 3);
    checkCue(urdu.pieces, urdu.cues[0]!);
    // A Nastaliq key word in the same kind of cue still trails to the right.
    const nastaliq = build(["یہ:m بہت:b اچھا:h@600"], "ur");
    const nf = byId(nastaliq.pieces, "overdrive:0:w2");
    const nn = byId(nastaliq.pieces, "overdrive:0:w2near");
    expect(evaluatePiece(nn, nn.fromMs + 60).x).toBeGreaterThan(evaluatePiece(nf, nn.fromMs + 60).x + 10);
  });
});

describe("overdrive frame by frame", () => {
  test("no two words touch on any frame of entrance, smear and hold, and every word's leaning ink stays in the safe area", () => {
    const fixtures = [
      demoCues(OVERDRIVE_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      build(["یہ:m Studio:b 18:b بہت:h@600"], "ur").cues,
      fastRun(60),
    ];
    let checked = 0;
    for (const cues of fixtures) {
      for (const fps of [24, 30, 60]) {
        const pieces = overdriveProgram.build(input(cues, { fps })).pieces;
        for (const cue of cues) {
          const own = pieces.filter((piece) => cueOf(piece) === cue.index);
          if (!own.length) continue;
          const from = Math.min(...own.map((piece) => piece.fromMs));
          const to = Math.max(...own.map((piece) => piece.toMs));
          for (const t of exportFrameTimes(from, to, fps)) checked += checkAt(pieces, cue.index, t);
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("a word that paints on one frame keeps its edge and drop; a key word keeps its hard offset as a still part (24, 25, 30 fps)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@70 thing:h@70", "go@70", "on:m@70", "we@70 stop:h@70", "one@70 more:m@70 step@80", "yes:h@70", "right@70 now:h@70", "ok@70"];
    let stillParts = 0;
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = overdriveProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of faces(built)) {
          expect(face.stroke?.colour).toBe("#090A10");
          const word = run[cueOf(face)]!.words[Number(faceRe.exec(face.id)![2])]!;
          if (word.role !== "hero") expect(face.shadows?.length).toBe(1);
          else {
            const offset = built.find((piece) => piece.id === `${face.id}near` || (piece.id.startsWith(`${face.id.replace(/l\d+$/, "")}l9`) && cueOf(piece) === cueOf(face)));
            expect(offset, `${face.id} keeps its hard offset`).toBeDefined();
            if (/l9\d$/.test(offset!.id)) {
              stillParts++;
              for (const track of Object.values(offset!.track)) expect(new Set(track!.map((frame) => frame[1])).size).toBe(1);
            }
          }
        }
      }
    }
    expect(stillParts).toBeGreaterThan(0);
  });

  test("long clips and pathological tokens stay within the piece budget under every look and keep all their text", () => {
    const outline = { widthPx: 6, colour: "#000000" };
    const shadow = { kind: "soft" as const, colour: "#000000" };
    const looks: (SceneLookPaint | undefined)[] = [undefined, { outline }, { shadow }, { outline, shadow }];
    const layers = (pieces: readonly Piece[], cue: number) => pieces.filter((piece) => cueOf(piece) === cue).reduce((sum, piece) => sum + 1 + (piece.shadows?.length ?? 0), 0);
    const check = (built: readonly Piece[], cue: number) => {
      for (const look of looks) {
        const dressed = look ? applySceneLook({ pieces: built }, look).pieces : built;
        expect(layers(dressed, cue), `cue ${cue} with look ${JSON.stringify(look)}`).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      }
    };
    const run = fastRun(60);
    const built = overdriveProgram.build(input(run, { measure: fakeMeasure })).pieces;
    for (const cue of run) check(built, cue.index);
    for (const length of [360, 1080]) {
      const token = "问".repeat(length);
      const huge = build([`${token}:b@2000`, `${token}:h@2000`, "next:b"], "zh");
      for (const cue of [0, 1]) {
        check(huge.pieces, cue);
        expect(faces(huge.pieces, cue).length).toBeLessThanOrEqual(8);
        expect(faces(huge.pieces, cue).map((piece) => piece.text).join("")).toBe(token);
      }
    }
    const nine = build(["one:h two:h three:h four:h five:h six:h seven:h eight:h nine:h@400"]);
    check(nine.pieces, 0);
    checkCue(nine.pieces, nine.cues[0]!);
  });
});

describe("overdrive real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key word smears`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("overdrive", cues, { fps })).toEqual([]);
        const built = overdriveProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero")).map((cue) => cue.index);
        const smeared = heroCues.filter((cue) => smears(built, cue, "far").length > 0);
        // The smear needs three painted frames before the cue ends; a shorter key word keeps its still offset.
        const roomy = heroCues.filter((cue) => {
          const w = cues[cue]!.words.findIndex((word) => word.role === "hero");
          const face = built.find((piece) => piece.id === `overdrive:${cue}:w${w}` || piece.id === `overdrive:${cue}:w${w}l0`)!;
          return exportFrameTimes(face.fromMs, Math.min(face.toMs, face.fromMs + 240), fps).length >= 3;
        });
        console.log(`overdrive ${language} ${fps} fps: smear ${smeared.length}/${heroCues.length} (${roomy.length} with three frames)`);
        expect(smeared).toEqual(roomy);
        expect(smeared.length).toBeGreaterThanOrEqual(heroCues.length - 1);
      }
    });
  }
});

test("the outline is locked: no outline, or a user outline, leaves every word's dark edge and the scene unchanged", () => {
  const cues = demoCues(OVERDRIVE_DEMO).cues;
  const colours = { primary: "#FFFFFF", highlight: "#FF442F", accent: "#1E40AF" };
  const plain = buildCaptionScene("overdrive", { ...input(cues), colours }).pieces;
  for (const outline of ["none", { widthPx: 6, colour: "#000000" }, { widthPx: 16, colour: "#FFFFFF" }] as const) {
    const scene = buildCaptionScene("overdrive", { ...input(cues), colours, look: { outline } });
    expect(scene.pieces, JSON.stringify(outline)).toEqual(plain);
  }
});
