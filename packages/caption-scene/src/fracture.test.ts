import { describe, expect, test } from "bun:test";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { applySceneLook } from "./look";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { buildCaptionScene } from "./registry";
import { FRACTURE_DEMO, fractureProgram } from "./templates/fracture";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("fracture", fractureProgram, { anchorLineY: 1270 });

/**
 * Advances near the real faces (Barlow Condensed Bold about 0.43 em a capital, Rubik Glitch 0.72); caps sit on the baseline
 * (0.70 em high); Devanagari and Arabic ink reaches higher and lower; CJK is square.
 */
const perChar = (face: string) => (face === "Rubik Glitch" ? 0.72 : face === "Barlow Condensed Bold" ? 0.43 : 0.55);
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const advance = [...text].length * (perChar(face) + spacing) * size - spacing * size;
  const base = { ...fakeMeasure(text, face, size, spacing), advance, inkTop: -0.71 * size, inkBottom: 0.01 * size };
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#F0EEE4", highlight: "#F0EEE4", accent: "#A5323E", shadow: "#000000" };
const INK = "#100D14";
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1270 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: fractureProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^fracture:(\d+):w(\d+)(?:l(\d+))?$/;
/** The readable word faces (not the key word's rim, `l9x`). */
const isFace = (piece: Piece) => {
  const m = faceRe.exec(piece.id);
  return m !== null && (m[3] === undefined || Number(m[3]) < 90);
};
const faces = (pieces: readonly Piece[], cue?: number) =>
  pieces.filter((piece): piece is TextPiece => piece.kind === "text" && isFace(piece) && (cue === undefined || cueOf(piece) === cue));
const byId = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const cracksOf = (pieces: readonly Piece[], cue: number) => pieces.filter((piece) => cueOf(piece) === cue && /crack\d$/.test(piece.id)) as TextPiece[];
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
/** What a piece belongs to: `<cue>:<word>` for every piece of a word (face, parts, rim, offset, cracks). */
const keyOf = (piece: Piece) => {
  const m = /^fracture:(\d+):w(\d+)/.exec(piece.id);
  return m ? `${m[1]}:${m[2]}` : null;
};
/** The rest pose of a piece's pivot (its last keyframe). */
const rest = (piece: Piece) => evaluatePiece(piece, piece.toMs - 1);
const shiftRun = (run: readonly SceneCue[], offset: number) =>
  run.map((cue) => ({ ...cue, startMs: cue.startMs + offset, endMs: cue.endMs + offset, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + offset, endMs: word.endMs + offset })) }));

/** No two words' pieces meet at `t`; everything is in the safe area. Returns how many pairs it checked. */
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

describe("fracture layout", () => {
  test("a key word has its own row at up to 240 px; the words before stack above and after below at 100 px", () => {
    const { cues, pieces } = build(["it:m went:b DEAD:h@560 quiet:b", "just:b RUN:h@560"]);
    const at = (cue: number, w: number) => box(byId(pieces, `fracture:${cue}:w${w}`), settled(cues[cue]!))!;
    const hero = byId(pieces, "fracture:0:w2") as TextPiece;
    expect(hero.text).toBe("DEAD");
    expect(hero.face).toBe("Rubik Glitch");
    expect(hero.sizePx).toBe(240);
    for (const w of [0, 1, 3]) {
      const word = byId(pieces, `fracture:0:w${w}`) as TextPiece;
      expect(word.sizePx).toBe(100);
      expect(word.face).toBe("Barlow Condensed Bold");
    }
    expect(at(0, 0).y2).toBeLessThan(at(0, 2).y1);
    expect(at(0, 1).y2).toBeLessThan(at(0, 2).y1);
    expect(at(0, 3).y1).toBeGreaterThan(at(0, 2).y2);
    expect(centre(at(0, 0)).x).toBeLessThan(centre(at(0, 1)).x);
    for (const w of [2, 3]) expect(Math.abs(centre(at(0, w)).x - 540)).toBeLessThan(1);
    // The sample's 4 px between the support row's line box and the key word's.
    const supportBottom = evaluatePiece(byId(pieces, "fracture:0:w0"), settled(cues[0]!)).y + 0.0995 * 100;
    const heroTop = evaluatePiece(hero, settled(cues[0]!)).y - 0.833 * 240;
    expect(heroTop - supportBottom).toBeGreaterThanOrEqual(4 - 1e-6);
    expect(heroTop - supportBottom).toBeLessThan(4.5);
    // The block is centred on the anchor line, 1270.
    const lines = faces(pieces, 1).map((face) => evaluatePiece(face, settled(cues[1]!)).y);
    const top = lines[0]! - 0.9005 * 100;
    const bottom = lines[1]! + 0.167 * 240;
    expect((top + bottom) / 2).toBeCloseTo(1270, 0);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue without a key word sets its words at 150 px in up to two balanced centred rows, else the largest size that keeps two", () => {
    const { cues, pieces } = build(["then:b the:m lights:b went:b out:b", "don't:b turn:b around:b", "one:b two:b three:b four:b five:b six:b seven:b eight:b nine:b"]);
    expect(faces(pieces, 1).map((piece) => piece.sizePx)).toEqual([150, 150, 150]);
    // THEN THE LIGHTS is over 820 px at 150: the cue shrinks to the whole pixel that fits it on two rows (the sample scales that row).
    const five = faces(pieces, 0).map((piece) => piece.sizePx);
    expect(new Set(five).size).toBe(1);
    expect(five[0]!).toBeGreaterThan(115);
    expect(five[0]!).toBeLessThan(150);
    expect(Number.isInteger(five[0]!)).toBe(true);
    const nine = faces(pieces, 2);
    expect(nine[0]!.sizePx).toBeLessThan(150);
    expect(nine[0]!.sizePx).toBeGreaterThanOrEqual(90);
    for (const cue of [0, 1]) {
      const rows = new Set(faces(pieces, cue).map((piece) => Math.round(evaluatePiece(piece, settled(cues[cue]!)).y)));
      expect(rows.size).toBeLessThanOrEqual(2);
    }
    const boxes = faces(pieces, 1).map((piece) => box(piece, settled(cues[1]!))!);
    const span = { x1: Math.min(...boxes.map((b) => b.x1)), x2: Math.max(...boxes.map((b) => b.x2)) };
    expect(Math.abs((span.x1 + span.x2) / 2 - 540)).toBeLessThan(4);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("words of a row keep the sample's 0.2 em gap, past their offset and rim", () => {
    const { cues, pieces } = build(["don't:b turn:b around:b"]);
    const t0 = settled(cues[0]!);
    const row = faces(pieces, 0).map((face) => ({ face, b: box(face, t0)! })).sort((a, b) => centre(a.b).y - centre(b.b).y || a.b.x1 - b.b.x1);
    let pairs = 0;
    for (let i = 1; i < row.length; i++) {
      if (Math.abs(centre(row[i]!.b).y - centre(row[i - 1]!.b).y) > 2) continue;
      pairs++;
      // Face boxes carry their rim (0.0425 em a side); the advances sit 0.2 em apart.
      expect(row[i]!.b.x1 - row[i - 1]!.b.x2).toBeCloseTo(0.2 * 150 - 2 * 0.0425 * 150, 1);
    }
    expect(pairs).toBeGreaterThan(0);
  });

  test("a word too wide breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "the:m contemporaneousnesscontemporaneousness:h@1200"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(90 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    const heroParts = faces(pieces, 1).filter((piece) => piece.id.startsWith("fracture:1:w1"));
    expect(heroParts.length).toBeGreaterThan(1);
    for (const part of heroParts) expect(part.sizePx).toBeGreaterThanOrEqual(120 - 0.01);
    // Every part of a broken key word has its rim and cracks.
    for (const part of heroParts) {
      const p = Number(faceRe.exec(part.id)![3]);
      expect(byId(pieces, `fracture:1:w1l${90 + p}`)).toBeDefined();
    }
    expect(cracksOf(pieces, 1).length).toBe(heroParts.length * 2);
    for (const cue of cues) checkCue(pieces, cue);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400", "这是:b 重点:h@500"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(90 - 0.01);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Devanagari: rows grow to the measured ink and the crack bands sit on the key word's ink edges", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
    const hero = byId(pieces, "fracture:0:w2") as TextPiece;
    const y = evaluatePiece(hero, settled(cues[0]!)).y;
    const [top, bottom] = cracksOf(pieces, 0);
    const end = (piece: TextPiece) => piece.toMs - 0.001;
    // At rest (closed) the top band runs from 2 px over the ink top to 20% down; the bottom band mirrors it.
    const ink = { top: -0.98 * hero.sizePx, bottom: 0.34 * hero.sizePx };
    const h = (ink.bottom - ink.top) * 0.2;
    const clipAt = (piece: TextPiece, t: number) => ({ y1: evaluateFrames(piece.clip!.y1, t), y2: evaluateFrames(piece.clip!.y2, t) });
    expect(clipAt(top!, end(top!)).y1).toBeCloseTo(y + ink.top - 2, 0);
    expect(clipAt(top!, end(top!)).y2).toBeCloseTo(y + ink.top + h, 0);
    expect(clipAt(bottom!, end(bottom!)).y1).toBeCloseTo(y + ink.bottom - h, 0);
    expect(clipAt(bottom!, end(bottom!)).y2).toBeCloseTo(y + ink.bottom + 2, 0);
  });

  test("Urdu runs right to left: the first word is rightmost and a Latin run keeps its order", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b", "یہ:m Studio:b 18:b بہت:h@600"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const at = (cue: number, word: number) => centre(box(byId(pieces, `fracture:${cue}:w${word}`), settled(cues[cue]!))!);
    expect(at(0, 0).x).toBeGreaterThan(at(0, 1).x);
    expect(at(1, 1).x).toBeLessThan(at(1, 2).x);
    expect(at(1, 0).x).toBeGreaterThan(at(1, 2).x);
    // The hard offset still falls down and right.
    const word = byId(pieces, "fracture:0:w1");
    expect(rest(byId(pieces, "fracture:0:w1red")).x).toBeGreaterThan(rest(word).x);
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
      const built = fractureProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => isFace(piece) && piece.id.startsWith(`fracture:${cue.index}:w${w}`))).toBe(true);
    }
  });

  test("16:9 at twice the size and a half-size canvas keep everything in the safe area and to scale", () => {
    const { cues } = demoCues(FRACTURE_DEMO);
    const wide = fractureProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const square = fractureProgram.build(input(cues, { canvas: { width: 1080, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(square, cue, { x1: 54, y1: 54, x2: 1026, y2: 1026 });
    const tall = fractureProgram.build(input(cues, { scale: 2 })).pieces;
    for (const cue of cues) checkCue(tall, cue);
    const full = fractureProgram.build(input(cues)).pieces;
    const half = fractureProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const face of faces(full)) {
      const h = byId(half, face.id) as TextPiece;
      expect(h.sizePx).toBeCloseTo(face.sizePx / 2, 5);
      expect(box(h, h.toMs - 1)!.x1).toBeCloseTo(box(face, face.toMs - 1)!.x1 / 2, 3);
    }
    for (const crack of cracksOf(full, 0)) {
      const h = byId(half, crack.id);
      expect(evaluatePiece(h, h.fromMs).y).toBeCloseTo(evaluatePiece(crack, crack.fromMs).y / 2, 3);
    }
  });
});

/** A frames track's value at `t` (through the piece evaluator's own interpolation). */
function evaluateFrames(frames: readonly (readonly [number, number, unknown?])[], t: number): number {
  const probe: TextPiece = {
    id: "probe", kind: "text", z: 0, fromMs: -1e9, toMs: 1e9, text: "x", face: "Barlow Condensed Bold", sizePx: 10, letterSpacingEm: 0, fill: "#FFFFFF",
    anchor: "baseline-center", track: { y: frames as TextPiece["track"]["y"] },
  };
  return evaluatePiece(probe, t).y;
}

describe("fracture motion", () => {
  const { cues } = demoCues(FRACTURE_DEMO);
  const { pieces } = fractureProgram.build(input(cues));

  test("every word is opaque, unscaled and in its slot from its first painted frame, at most one sample frame early (24/25/30/60 fps)", () => {
    const runs = [cues, fastRun(0), staccatoRun(60), realFixtureCues("en").slice(0, 20)];
    let checked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const offset of [0, 7.3, 16.9, 29.4]) {
        for (const run of runs) {
          const shifted = shiftRun(run, offset);
          const built = fractureProgram.build(input(shifted, { fps, measure: fakeMeasure })).pieces;
          for (const face of faces(built)) {
            const m = faceRe.exec(face.id)!;
            const word = shifted[Number(m[1])]!.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= face.toMs) continue;
            const hero = face.face === "Rubik Glitch";
            const at = rest(face);
            for (const t of [face.fromMs, onset]) {
              const pose = evaluatePiece(face, t);
              expect(pose.o, `${face.id} at ${t}`).toBe(1);
              expect(pose.sx).toBe(1);
              expect(pose.sy).toBe(1);
              expect(pose.blur).toBe(0);
              expect(pose.x).toBeCloseTo(at.x, 5);
              // The key word is still; a support word is at most its 3 px drop above its slot.
              if (hero) expect(pose.y).toBeCloseTo(at.y, 5);
              else expect(at.y - pose.y).toBeLessThanOrEqual(3 * (face.sizePx / face.sizePx) + 1e-6);
            }
            expect(face.fromMs).toBeGreaterThanOrEqual(word.startMs - 100 - 0.01);
            if (Number(m[2]) > 0) expect(exportFrameTimes(face.fromMs, onset, fps).length).toBeLessThanOrEqual(fps === 60 ? 2 : 1);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  test("a support word drops 3 px into place in 140 ms, its offset with it, 0.035 / 0.05 em down and right", () => {
    const face = byId(pieces, "fracture:1:w2") as TextPiece;
    const red = byId(pieces, "fracture:1:w2red") as TextPiece;
    const em = face.sizePx;
    const at = rest(face);
    expect(evaluatePiece(face, face.fromMs).y - at.y).toBeCloseTo(-3, 1);
    expect(evaluatePiece(face, face.fromMs + 140).y).toBeCloseTo(at.y, 3);
    // ease out: most of it early.
    expect(evaluatePiece(face, face.fromMs + 70).y - at.y).toBeGreaterThan(-1);
    for (const t of [face.fromMs, face.fromMs + 50, face.fromMs + 200]) {
      expect(evaluatePiece(red, t).x - evaluatePiece(face, t).x).toBeCloseTo(0.035 * em, 3);
      expect(evaluatePiece(red, t).y - evaluatePiece(face, t).y).toBeCloseTo(0.05 * em, 3);
    }
    expect(red.z).toBeLessThan(face.z);
    expect(red.element).toBe("offset");
    expect(face.stroke).toEqual({ widthPx: 0.0425 * em, colour: INK });
  });

  test("the key word cracks: two bands pull 8 px up and down over its rim and under its face, hold two frames, close by 240 ms", () => {
    const hero = byId(pieces, "fracture:0:w2") as TextPiece;
    const rim = byId(pieces, "fracture:0:w2l90") as TextPiece;
    const [top, bottom] = cracksOf(pieces, 0);
    expect(rim.z).toBeLessThan(top!.z);
    expect(top!.z).toBeLessThan(hero.z);
    expect(rim.stroke).toEqual({ widthPx: 0.0425 * 240, colour: INK });
    expect(hero.stroke).toBeUndefined();
    const y = rest(hero).y;
    const frames = exportFrameTimes(hero.fromMs, hero.toMs, 30);
    const split = (piece: Piece, t: number) => (box(piece, t) ? evaluatePiece(piece, t).y - y : null);
    // Open on the first frame, two frames held, then the close starts.
    for (const t of frames.slice(0, 3)) {
      expect(split(top!, t)!).toBeCloseTo(-8, 1);
      expect(split(bottom!, t)!).toBeCloseTo(8, 1);
    }
    // inOut: still well open 100 ms in, half by about 153 ms, shut by 240.
    expect(-split(top!, hero.fromMs + 100)!).toBeGreaterThan(7);
    expect(-split(top!, hero.fromMs + 153)!).toBeCloseTo(4, 0);
    expect(box(top!, hero.fromMs + 240)).toBeNull();
    // The clip travels with its band.
    for (const t of frames.slice(0, 7)) {
      const clip = top!.clip!;
      expect(evaluateFrames(clip.y1, t) - evaluatePiece(top!, t).y).toBeCloseTo(evaluateFrames(clip.y1, top!.toMs - 1) - evaluatePiece(top!, top!.toMs - 1).y, 3);
    }
    // Face and rim never move.
    for (const t of frames.slice(0, 8)) {
      expect(evaluatePiece(hero, t).y).toBe(y);
      expect(evaluatePiece(rim, t).y).toBe(y);
      expect(evaluatePiece(hero, t).x).toBe(rest(hero).x);
    }
    // The crack starts on the key word's first painted frame, one frame before its onset.
    expect(top!.fromMs).toBe(hero.fromMs);
    expect(exportFrameTimes(hero.fromMs, exportFrameAtOrAfter(cues[0]!.words[2]!.startMs, 30), 30).length).toBe(1);
  });

  test("the key word's red under-copy slams in from 2.6 times its offset and settles by 220 ms", () => {
    const hero = byId(pieces, "fracture:2:w3") as TextPiece;
    const red = byId(pieces, "fracture:2:w3red") as TextPiece;
    const at = rest(hero);
    const off = (t: number) => ({ x: evaluatePiece(red, t).x - at.x, y: evaluatePiece(red, t).y - at.y });
    expect(off(hero.fromMs).x).toBeCloseTo(0.03 * 2.6 * hero.sizePx, 1);
    expect(off(hero.fromMs).y).toBeCloseTo(0.04 * 2.6 * hero.sizePx, 1);
    expect(off(hero.fromMs + 220).x).toBeCloseTo(0.03 * hero.sizePx, 1);
    expect(off(hero.fromMs + 220).y).toBeCloseTo(0.04 * hero.sizePx, 1);
    expect(off(hero.fromMs + 60).y).toBeLessThan(0.04 * 1.6 * hero.sizePx);
  });

  test("at 24/25/60 fps the crack holds two sample frames of the export grid at full travel, then visibly closes", () => {
    for (const fps of [24, 25, 60]) {
      const built = fractureProgram.build(input(cues, { fps })).pieces;
      const hero = byId(built, "fracture:0:w2");
      const crack = byId(built, "fracture:0:w2crack0");
      const frames = exportFrameTimes(hero.fromMs, crack.toMs, fps);
      const per = fps === 60 ? 4 : 2;
      const travel = frames.map((t) => Math.round((rest(hero).y - evaluatePiece(crack, t).y) * 10) / 10);
      expect(travel.slice(0, per + 1)).toEqual(Array(per + 1).fill(8));
      // At least two more frames of the close, each visibly apart, ending near zero.
      const closing = travel.slice(per + 1);
      expect(closing.length).toBeGreaterThanOrEqual(2);
      expect(closing.some((v) => v > 2 && v < 7.5)).toBe(true);
      expect(Math.min(...closing)).toBeLessThan(1);
    }
  });

  test("cues hand over with no blank frame and no overlap at 24/25/30/60 fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const run of [cues, fastRun(0), fastRun(60), realFixtureCues("en")]) {
        const built = fractureProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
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

describe("fracture colours", () => {
  const drawnPairs = (pieces: readonly Piece[]) => {
    const text = pieces.filter((piece): piece is TextPiece => piece.kind === "text");
    for (const face of text.filter(isFace)) {
      // Every face reads on the rim: its own outline or its rim copy.
      expect(captionColourContrast(face.fill, INK)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
      const red = text.find((piece) => piece.id === `${face.id}red`);
      if (red) {
        for (const other of text.filter(isFace)) expect(captionColourContrast(red.fill, other.fill)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
        expect(red.stroke!.colour).toBe(red.fill);
      }
    }
    for (const crack of text.filter((piece) => /crack\d$/.test(piece.id))) expect(crack.fill).toBe((byId(pieces, crack.id.replace(/crack\d$/, "")) as TextPiece).fill);
  };

  test("faces that cannot read on the black rim fall back to the style's own; so does an offset that cannot read against them", () => {
    const { pieces } = build(["it:m went:b DEAD:h@560"], undefined, { colours: { primary: "#222222", highlight: "#1A0A0A", accent: "#E8E4DA", shadow: "#000000" } });
    expect((byId(pieces, "fracture:0:w0") as TextPiece).fill).toBe("#F0EEE4");
    expect((byId(pieces, "fracture:0:w2") as TextPiece).fill).toBe("#F0EEE4");
    expect((byId(pieces, "fracture:0:w2l90") as TextPiece).fill).toBe("#F0EEE4");
    expect((byId(pieces, "fracture:0:w0red") as TextPiece).fill).toBe("#A5323E");
    drawnPairs(pieces);
  });

  test("brand colours that read are used as they are, and every drawn pair keeps 3:1", () => {
    const { pieces } = build(["it:m went:b DEAD:h@560"], undefined, { colours: { primary: "#FFE45C", highlight: "#B48CFF", accent: "#1E3A8A", shadow: "#000000" } });
    expect((byId(pieces, "fracture:0:w0") as TextPiece).fill).toBe("#FFE45C");
    expect((byId(pieces, "fracture:0:w2") as TextPiece).fill).toBe("#B48CFF");
    expect((byId(pieces, "fracture:0:w2crack0") as TextPiece).fill).toBe("#B48CFF");
    expect((byId(pieces, "fracture:0:w0red") as TextPiece).fill).toBe("#1E3A8A");
    expect((byId(pieces, "fracture:0:w2red") as TextPiece).fill).toBe("#1E3A8A");
    drawnPairs(pieces);
  });

  test("a readable face survives a red that cannot read against it: the offset turns to the rim's black", () => {
    // Middle grey and a light rose both read on the rim; neither the picked offset nor the dried red reads against them.
    for (const [primary, highlight] of [["#9A9A9A", "#F0EEE4"], ["#F0EEE4", "#E86A7A"], ["#C8C8C8", "#8C8C8C"]] as const) {
      const { pieces } = build(["it:m went:b DEAD:h@560"], undefined, { colours: { primary, highlight, accent: "#B03040", shadow: "#000000" } });
      expect((byId(pieces, "fracture:0:w0") as TextPiece).fill).toBe(primary);
      expect((byId(pieces, "fracture:0:w2") as TextPiece).fill).toBe(highlight);
      expect((byId(pieces, "fracture:0:w0red") as TextPiece).fill).toBe(INK);
      drawnPairs(pieces);
    }
    // A user offset that reads against both faces is kept even when the dried red would not.
    const { pieces } = build(["it:m went:b DEAD:h@560"], undefined, { colours: { primary: "#9A9A9A", highlight: "#B0B0B0", accent: "#14213D", shadow: "#000000" } });
    expect((byId(pieces, "fracture:0:w0red") as TextPiece).fill).toBe("#14213D");
    drawnPairs(pieces);
  });

  test("hiding the offset or the cracks leaves every word whole with its rim", () => {
    const { pieces } = build(["it:m went:b DEAD:h@560"]);
    const hidden = applySceneLook({ pieces }, { hidden: ["offset", "crack"] }).pieces;
    expect(hidden.some((piece) => /(?:red|crack\d)$/.test(piece.id))).toBe(false);
    expect(faces(hidden).length).toBe(3);
    expect((byId(hidden, "fracture:0:w0") as TextPiece).stroke!.colour).toBe(INK);
    expect((byId(hidden, "fracture:0:w2l90") as TextPiece).stroke!.colour).toBe(INK);
  });

  test("outline and shadow are locked: no outline, a light or mid-grey outline, and every shadow leave the scene as it is", () => {
    const { cues } = demoCues({ lines: [...FRACTURE_DEMO.lines, "the:m contemporaneousnesscontemporaneousness:h@1200"], options: FRACTURE_DEMO.options });
    for (const hidden of [[], ["offset", "crack"]]) {
      const base = { ...input(cues), hidden };
      const plain = buildCaptionScene("fracture", base).pieces;
      // Every word keeps its dark rim: support words as their outline, every key-word part as its rim copy.
      const broken = faces(plain).filter((face) => face.face === "Rubik Glitch" && faceRe.exec(face.id)![3] !== undefined);
      expect(broken.length).toBeGreaterThan(1);
      for (const face of faces(plain)) {
        const m = faceRe.exec(face.id)!;
        const rim = face.face === "Rubik Glitch" ? (byId(plain, `fracture:${m[1]}:w${m[2]}l${90 + Number(m[3] ?? 0)}`) as TextPiece) : face;
        expect(rim.stroke).toEqual({ widthPx: 0.0425 * face.sizePx, colour: INK });
      }
      const looks = [
        { outline: "none" },
        { outline: { widthPx: 6, colour: "#F0EEE4" } },
        { outline: { widthPx: 16, colour: "#8C8C8C" } },
        { shadow: { kind: "hard", colour: "#000000" } },
        { shadow: { kind: "soft", colour: "#000000" } },
        { shadow: "none" },
        { outline: { widthPx: 6, colour: "#000000" }, shadow: { kind: "hard", colour: "#000000" } },
      ] as const;
      for (const look of looks) expect(buildCaptionScene("fracture", { ...base, look }).pieces, JSON.stringify(look)).toEqual(plain);
    }
  });
});

describe("fracture frame by frame", () => {
  test("no two words touch on any frame: drops, slam, crack and hold", () => {
    const fixtures = [
      demoCues(FRACTURE_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      build(["یہ:m Studio:b 18:b بہت:h@600"], "ur").cues,
      fastRun(60),
      staccatoRun(0),
    ];
    let checked = 0;
    for (const cues of fixtures) {
      for (const fps of [24, 30, 60]) {
        const pieces = fractureProgram.build(input(cues, { fps })).pieces;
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

  // A key word holds to its cue's end, so it paints on two frames or more here; its rim is still named as a part of the word
  // (`l9x`), so the one-frame filter could never leave its light face bare.
  test("a word that paints on one frame keeps its dark rim (24, 25, 30 fps)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on:m@70", "we@100 stop:h@120", "one@70 more:m@70 step@80", "yes:h@100", "right@90 now:h@100"];
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = fractureProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of faces(built)) {
          if (face.face === "Rubik Glitch") {
            const m = faceRe.exec(face.id)!;
            const rim = byId(built, `fracture:${m[1]}:w${m[2]}l${90 + Number(m[3] ?? 0)}`) as TextPiece;
            expect(rim.stroke).toEqual({ widthPx: 0.0425 * face.sizePx, colour: INK });
            expect([rim.fromMs, rim.toMs]).toEqual([face.fromMs, face.toMs]);
          } else {
            expect(face.stroke).toEqual({ widthPx: 0.0425 * face.sizePx, colour: INK });
          }
        }
      }
    }
  });

  test("long clips and pathological tokens stay within the piece budget under every look and keep all their text", () => {
    const looks = [undefined, { outline: { widthPx: 6, colour: "#000000" } }, { shadow: { kind: "soft" as const, colour: "#000000" } }, { outline: { widthPx: 6, colour: "#000000" }, shadow: { kind: "hard" as const, colour: "#000000" } }];
    const within = (pieces: readonly Piece[], cue: number) => {
      for (const look of looks) {
        const dressed = look ? applySceneLook({ pieces }, look).pieces : pieces;
        expect(dressed.filter((piece) => cueOf(piece) === cue).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      }
    };
    const run = fastRun(60);
    const built = fractureProgram.build(input(run, { measure: fakeMeasure })).pieces;
    for (const cue of run) within(built, cue.index);
    for (const length of [360, 1080]) {
      const token = "问".repeat(length);
      const huge = build([`${token}:b@2000`, `${token}:h@2000`, "next:b"], "zh");
      for (const cue of [0, 1]) {
        within(huge.pieces, cue);
        expect(faces(huge.pieces, cue).length).toBeLessThanOrEqual(8);
        expect(faces(huge.pieces, cue).map((piece) => piece.text).join("")).toBe(token);
      }
    }
    const nine = build(["one:h two:h three:h four:h five:h six:h seven:h eight:h nine:h@400"]);
    within(nine.pieces, 0);
    checkCue(nine.pieces, nine.cues[0]!);
    const crowd = build([Array.from({ length: 9 }, (_, i) => `contemporaneousness${i}:${i === 4 ? "h" : "b"}@600`).join(" ")]);
    within(crowd.pieces, 0);
  });
});

describe("fracture real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key-word cue cracks visibly`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("fracture", cues, { fps })).toEqual([]);
        const built = fractureProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero")).map((cue) => cue.index);
        const cracked = heroCues.filter((cue) => {
          const top = cracksOf(built, cue).find((piece) => piece.id.endsWith("crack0"));
          if (!top) return false;
          const face = byId(built, top.id.replace(/crack0$/, ""));
          // Visible: at least two painted frames pulled 4 px or more from the settled face.
          return exportFrameTimes(top.fromMs, top.toMs, fps).filter((t) => rest(face).y - evaluatePiece(top, t).y >= 4).length >= 2;
        });
        // The crack needs two painted frames of the key word; a key word on screen once keeps its still stack.
        const roomy = heroCues.filter((cue) => {
          const face = faces(built, cue).find((piece) => piece.face === "Rubik Glitch")!;
          return exportFrameTimes(face.fromMs, face.toMs, fps).length >= 2;
        });
        console.log(`fracture ${language} ${fps} fps: crack ${cracked.length}/${heroCues.length} (${roomy.length} with two frames of the key word)`);
        expect(cracked).toEqual(roomy);
        expect(cracked.length).toBeGreaterThanOrEqual(heroCues.length - 1);
      }
    });
  }
});
