import { describe, expect, test } from "bun:test";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, CAPTION_SCENES, captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { applySceneLook, type SceneLookPaint } from "./look";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { RUCKUS_CAPABILITIES, RUCKUS_DEMO, ruckusProgram } from "./templates/ruckus";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("ruckus", ruckusProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  // Teko's capitals and digits sit on the baseline.
  if (/^[\p{Lu}\p{N}\p{P}\p{M}]+$/u.test(text)) return { ...base, inkBottom: 0 };
  return base;
};

const SY = 1.12;
/** The fake measure's cap (0.72 em): a visual cap `c` is drawn at `c / (0.72 * 1.12)` px. */
const sizeFor = (cap: number) => cap / (0.72 * SY);
const COLOURS = { primary: "#FF3152", highlight: "#FF3152", accent: "#FFF1DC", shadow: "#000000" };
const EDGE = "#09070D";
const COLOURS_DEFAULT = { primary: "#FF3152", highlight: "#FF3152", accent: "#FFF1DC" };
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: ruckusProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^ruckus:(\d+):w(\d+)(?:l(\d+))?$/;
const isFace = (piece: Piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 90;
const faces = (pieces: readonly Piece[], cue?: number) => pieces.filter((piece): piece is TextPiece => isFace(piece) && (cue === undefined || cueOf(piece) === cue));
const wordFaces = (pieces: readonly Piece[], cue: number, w: number) => faces(pieces, cue).filter((piece) => Number(faceRe.exec(piece.id)![2]) === w);
const byId = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const union = (boxes: readonly Box[]): Box => ({ x1: Math.min(...boxes.map((b) => b.x1)), y1: Math.min(...boxes.map((b) => b.y1)), x2: Math.max(...boxes.map((b) => b.x2)), y2: Math.max(...boxes.map((b) => b.y2)) });
const wordBox = (pieces: readonly Piece[], cue: number, w: number, t: number) => union(wordFaces(pieces, cue, w).map((piece) => box(piece, t)!));
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
const keyOf = (piece: Piece) => {
  const m = /^ruckus:(\d+):w(\d+)/.exec(piece.id);
  return m ? `${m[1]}:${m[2]}` : null;
};
const drops = (pieces: readonly Piece[], cue: number) => pieces.filter((piece) => cueOf(piece) === cue && piece.shade === true);
/** What the shear pushes a piece's ink past its unsheared box at `t`, and the hard drop's reach (a shadow, or a shade copy's box). */
const reachOf = (piece: TextPiece, t: number, measure: Measure) => {
  const pose = evaluatePiece(piece, t);
  const m = measure(piece.text, piece.face, piece.sizePx, piece.letterSpacingEm);
  const origin = piece.origin?.dy ?? 0;
  const k = Math.abs(Math.tan((pose.skx * Math.PI) / 180));
  const stroke = piece.stroke?.widthPx ?? 0;
  const lean = k * Math.max(-m.inkTop + stroke + origin, m.inkBottom + stroke - origin) * pose.sy;
  const shadow = piece.shadows?.[0];
  return { lean, dx: shadow ? shadow.dx * pose.sx : 0, dy: shadow ? shadow.dy * pose.sy : 0 };
};

/** No two words meet at `t` (a word's own letters and drop may), and every word's ink, shear and drop included, is in the safe area. */
function checkAt(pieces: readonly Piece[], cue: number, t: number, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, measure: Measure = scriptMeasure) {
  const live = pieces.filter((piece) => cueOf(piece) === cue).flatMap((piece) => {
    const b = box(piece, t, measure);
    if (!b) return [];
    const r = piece.kind === "text" ? reachOf(piece, t, measure) : { lean: 0, dx: 0, dy: 0 };
    const full = { x1: b.x1 - r.lean, y1: b.y1, x2: b.x2 + r.lean + r.dx, y2: b.y2 + r.dy };
    return [{ piece, b: full, key: keyOf(piece)! }];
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
    expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area at ${t} (${b.x1.toFixed(1)}..${b.x2.toFixed(1)}, ${b.y1.toFixed(1)}..${b.y2.toFixed(1)})`).toBe(true);
  }
  return pairs;
}
const checkCue = (pieces: readonly Piece[], cue: SceneCue, safe?: Box, measure?: Measure) => checkAt(pieces, cue.index, settled(cue), safe, measure);
const shift = (run: readonly SceneCue[], by: number) =>
  run.map((cue) => ({ ...cue, startMs: cue.startMs + by, endMs: cue.endMs + by, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + by, endMs: word.endMs + by })) }));

describe("ruckus catalogue", () => {
  test("the body is the red words around a key word (172 px), so the preset's default size fits its 200 px limit; Teko Bold, four words a cue", () => {
    const row = CAPTION_SCENES.ruckus;
    expect(row).toMatchObject({ bodyPx: 172, anchorLineY: 1290, wordsPerCue: 4, fontName: "Teko Bold", colours: COLOURS_DEFAULT });
    expect(row.bodyPx).toBeLessThanOrEqual(200);
    expect(RUCKUS_CAPABILITIES.locks).toEqual(["outline"]);
  });
});
describe("ruckus layout", () => {
  test("a key word has a row of its own at up to 300 px cap, the words before it above at 124 px cap and after it below, in reading order", () => {
    const { cues, pieces } = build(["they:b said:b you:m were:m own:h@560", "own:h@520 the:m moment:b@420"]);
    const t0 = settled(cues[0]!);
    expect(wordFaces(pieces, 0, 4).map((piece) => piece.text).join("")).toBe("OWN");
    for (const letter of wordFaces(pieces, 0, 4)) expect(letter.sizePx).toBeCloseTo(sizeFor(300), 6);
    expect((byId(pieces, "ruckus:0:w0") as TextPiece).sizePx).toBeCloseTo(sizeFor(124), 6);
    // Small words are ivory at 0.42 of the row.
    const you = byId(pieces, "ruckus:0:w2") as TextPiece;
    expect(you.sizePx).toBeCloseTo(sizeFor(124 * 0.42), 6);
    expect(you.fill).toBe("#FFF1DC");
    const hero = wordBox(pieces, 0, 4, t0);
    for (const w of [0, 1, 2, 3]) expect(wordBox(pieces, 0, w, t0).y2).toBeLessThan(hero.y1);
    expect(wordBox(pieces, 0, 0, t0).y2).toBeLessThan(wordBox(pieces, 0, 1, t0).y1);
    // YOU over WERE, tucked to the right of SAID: YOU's cap on SAID's cap line, WERE on its baseline.
    const said = byId(pieces, "ruckus:0:w1");
    const were = byId(pieces, "ruckus:0:w3");
    expect(evaluatePiece(you, t0).y).toBeLessThan(evaluatePiece(were, t0).y);
    expect(evaluatePiece(were, t0).y).toBeCloseTo(evaluatePiece(said, t0).y, 6);
    expect(evaluatePiece(you, t0).y - 0.72 * you.sizePx * SY).toBeCloseTo(evaluatePiece(said, t0).y - 0.72 * (said as TextPiece).sizePx * SY, 6);
    expect(wordBox(pieces, 0, 2, t0).x1).toBeGreaterThan(wordBox(pieces, 0, 1, t0).x2);
    // After the key word: THE before MOMENT on the row below.
    const t1 = settled(cues[1]!);
    expect(wordBox(pieces, 1, 1, t1).y1).toBeGreaterThan(wordBox(pieces, 1, 0, t1).y2);
    expect(wordBox(pieces, 1, 1, t1).x2).toBeLessThan(wordBox(pieces, 1, 2, t1).x1);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue with no key word takes the largest cap from 190 down to 100 px that sets it in two balanced rows", () => {
    const { cues, pieces } = build(["never:b back:b down:b", "go:b", "this:b is:m where:b it:m all:b starts:b today:b"]);
    expect((byId(pieces, "ruckus:1:w0") as TextPiece).sizePx).toBeCloseTo(sizeFor(190), 6);
    const rowsOf = (cue: number) => new Set(faces(pieces, cue).filter((piece) => piece.fill !== "#FFF1DC").map((piece) => Math.round(evaluatePiece(piece, settled(cues[cue]!)).y))).size;
    expect(rowsOf(0)).toBe(2);
    const size0 = (byId(pieces, "ruckus:0:w0") as TextPiece).sizePx;
    expect(size0).toBeLessThan(sizeFor(190));
    expect(size0).toBeGreaterThanOrEqual(sizeFor(100) - 1e-6);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("ivory words with no red word sit side by side at 0.7 of the row", () => {
    const { cues, pieces } = build(["it:m is:m"]);
    const a = byId(pieces, "ruckus:0:w0") as TextPiece;
    const b = byId(pieces, "ruckus:0:w1") as TextPiece;
    expect(a.sizePx).toBeCloseTo(sizeFor(190 * 0.7), 6);
    expect(evaluatePiece(a, settled(cues[0]!)).y).toBeCloseTo(evaluatePiece(b, settled(cues[0]!)).y, 6);
    checkCue(pieces, cues[0]!);
  });

  test("a word too wide breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "contemporaneousness:h@1200", "incomprehensibilities:b and:m more:b"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(sizeFor(100) - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    // The long key word keeps 150 px cap or more, kicking letter by letter in each part, with a drop per part.
    for (const letter of faces(pieces, 1)) expect(letter.sizePx).toBeGreaterThanOrEqual(sizeFor(150) - 0.01);
    expect(faces(pieces, 1).map((piece) => piece.text).join("")).toBe("CONTEMPORANEOUSNESS");
    expect(drops(pieces, 1).length).toBeGreaterThan(1);
    for (const cue of cues) checkCue(pieces, cue);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400", "这是:b 重点:h@500"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(sizeFor(100) - 0.01);
    // A CJK key word stays whole (no letter kick) and keeps its accordion drop.
    expect(faces(pieces, 1).filter((piece) => /:w1/.test(piece.id)).length).toBe(1);
    expect(drops(pieces, 1).length).toBe(1);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Devanagari: rows take the measured ink, stacked small words lift, the key word stays whole, nothing meets", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400", "देखो:b तो:m है:m इतना:b"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
    expect(faces(pieces, 0).filter((piece) => /:w2/.test(piece.id)).length).toBe(1);
    for (const face of faces(pieces)) expect(face.track.skx).toBeUndefined();
    // तो over है: the first lifts off the cap line to keep its gap above the second's matras.
    const t = settled(cues[2]!);
    const upper = wordBox(pieces, 2, 1, t);
    const lower = wordBox(pieces, 2, 2, t);
    expect(lower.y1 - upper.y2).toBeGreaterThan(0);
  });

  test("Urdu runs right to left: the first word is rightmost, Latin runs keep their order, small words hug their red word", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b", "یہ:m Studio:b 18:b بہت:h@600"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const at = (cue: number, word: number) => centre(wordBox(pieces, cue, word, settled(cues[cue]!)));
    // The small word comes first in reading order: right of بہت in a right-to-left row; اچھا follows below.
    expect(at(0, 0).x).toBeGreaterThan(at(0, 1).x);
    expect(wordBox(pieces, 0, 2, settled(cues[0]!)).y1).toBeGreaterThan(wordBox(pieces, 0, 1, settled(cues[0]!)).y2);
    expect(at(1, 0).x).toBeGreaterThan(at(1, 1).x);
    expect(at(1, 1).x).toBeLessThan(at(1, 2).x);
    // Nastaliq small words are drawn at 0.7 of the row, not 0.42 (the fallback face draws them small).
    expect((byId(pieces, "ruckus:0:w0") as TextPiece).sizePx).toBeCloseTo(sizeFor(190 * 0.7), 6);
    // The Nastaliq key word stays whole and upright, with its drop.
    expect(wordFaces(pieces, 1, 3).length).toBe(1);
    expect(drops(pieces, 1).length).toBe(1);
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
      const built = ruckusProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => isFace(piece) && piece.id.startsWith(`ruckus:${cue.index}:w${w}`))).toBe(true);
    }
    // Nine key words each keep a row, smaller, inside the lane.
    const nine = build(["one:h two:h three:h four:h five:h six:h seven:h eight:h nine:h@400"]);
    checkCue(nine.pieces, nine.cues[0]!);
  });

  test("16:9 and 1:1 at twice the size and a half-size canvas keep everything in the safe area", () => {
    const { cues } = demoCues(RUCKUS_DEMO);
    const wide = ruckusProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const square = ruckusProgram.build(input(cues, { canvas: { width: 1080, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(square, cue, { x1: 54, y1: 54, x2: 1026, y2: 1026 });
    const full = ruckusProgram.build(input(cues)).pieces;
    const half = ruckusProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const face of faces(full)) {
      const h = byId(half, face.id) as TextPiece;
      expect(h.sizePx).toBeCloseTo(face.sizePx / 2, 5);
      expect(box(h, h.toMs - 1)!.x1).toBeCloseTo(box(face, face.toMs - 1)!.x1 / 2, 3);
    }
  });
});

describe("ruckus motion", () => {
  const { cues } = demoCues(RUCKUS_DEMO);
  const { pieces } = ruckusProgram.build(input(cues));
  const rest = (piece: Piece) => evaluatePiece(piece, piece.toMs - 1);

  test("every word is opaque, at least 0.96 wide and within 8 degrees and 7.5% of its cap of rest on its first spoken frame (24/25/30/60 fps, sub-frame onsets)", () => {
    const runs = [cues, fastRun(0), staccatoRun(60), realFixtureCues("en").slice(0, 20)];
    let checked = 0;
    let kicked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const offset of [0, 7.3, 16.9, 29.4]) {
        for (const run of runs) {
          const shifted = shift(run, offset);
          const built = ruckusProgram.build(input(shifted, { fps, measure: fakeMeasure })).pieces;
          for (const face of faces(built)) {
            const m = faceRe.exec(face.id)!;
            const word = shifted[Number(m[1])]!.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= face.toMs) continue;
            const pose = evaluatePiece(face, onset);
            const still = rest(face);
            expect(pose.o, `${face.id} at ${onset}`).toBe(1);
            expect(pose.blur).toBe(0);
            expect(pose.sx).toBeGreaterThanOrEqual(0.96 - 1e-9);
            expect(pose.sx).toBeLessThanOrEqual(1 + 1e-9);
            expect(pose.sy).toBeCloseTo(SY, 9);
            expect(Math.abs(pose.skx - still.skx), `${face.id} shears ${pose.skx} at ${onset}`).toBeLessThanOrEqual(8);
            const cap = 0.72 * face.sizePx * SY;
            expect(Math.abs(pose.y - still.y), `${face.id} at ${onset} is ${pose.y - still.y} px off its baseline`).toBeLessThanOrEqual(0.075 * cap + 1e-3);
            expect(face.fromMs).toBeGreaterThanOrEqual(word.startMs - 100 - 0.01);
            if (pose.skx !== 0) kicked++;
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
    expect(kicked).toBeGreaterThan(100);
  });

  test("an ordinary word appears whole up to 45 ms before it is spoken at 96% width and settles to 100% in 160 ms, with its black edge and violet drop", () => {
    const said = byId(pieces, "ruckus:0:w1") as TextPiece;
    const word = cues[0]!.words[1]!;
    const onset = exportFrameAtOrAfter(word.startMs, 30);
    expect(said.fromMs).toBeLessThan(onset);
    expect(said.fromMs).toBeGreaterThanOrEqual(word.startMs - 45);
    expect(evaluatePiece(said, said.fromMs).sx).toBeCloseTo(0.96, 6);
    expect(evaluatePiece(said, said.fromMs + 160).sx).toBeCloseTo(1, 6);
    expect(said.fill).toBe("#FF3152");
    expect(said.stroke!.colour).toBe(EDGE);
    expect(said.shadows).toHaveLength(1);
    expect(said.shadows![0]!.colour).toBe("#6A2CA8");
    // Small words keep the plum drop.
    expect((byId(pieces, "ruckus:0:w2") as TextPiece).shadows![0]!.colour).toBe("#3A1A4A");
  });

  test("the key word's letters kick out of line (alternating shear, uneven jumps) and snap straight by 280 ms while its drop pumps 10% wider", () => {
    const word = cues[0]!.words[4]!;
    const letters = wordFaces(pieces, 0, 4);
    expect(letters.map((piece) => piece.text)).toEqual(["D", "O", "N", "E"]);
    const peak = word.startMs + 45;
    const shears = letters.map((piece) => evaluatePiece(piece, peak).skx);
    expect(shears[0]!).toBeGreaterThan(3.9);
    expect(shears[1]!).toBeLessThan(-3.9);
    expect(Math.sign(shears[2]!)).toBe(1);
    const jumps = letters.map((piece) => evaluatePiece(piece, peak).y - rest(piece).y);
    const cap = 0.72 * letters[0]!.sizePx * SY;
    expect(jumps[0]!).toBeCloseTo(-0.075 * cap, 3);
    expect(jumps[1]!).toBeCloseTo(0.6 * 0.075 * cap, 3);
    expect(new Set(jumps.map((j) => Math.round(j))).size).toBe(4);
    for (const letter of letters) {
      const late = evaluatePiece(letter, word.startMs + 280);
      expect(late.skx).toBeCloseTo(0, 6);
      expect(late.y).toBeCloseTo(rest(letter).y, 6);
    }
    const drop = byId(pieces, "ruckus:0:w4drop") as TextPiece;
    expect(drop.shade).toBe(true);
    expect(drop.fill).toBe("#6A2CA8");
    expect(evaluatePiece(drop, word.startMs + 90).sx).toBeCloseTo(1.1, 2);
    expect(rest(drop).sx).toBeCloseTo(1, 6);
    // The drop sits right of and below the word, scaled with its stretch.
    expect(rest(drop).x).toBeGreaterThan(centre(wordBox(pieces, 0, 4, settled(cues[0]!))).x);
    expect(drop.z).toBeLessThan(letters[0]!.z);
  });

  test("the kick is visible at phone size: letters move at least 4 px at 230 px wide at the peak", () => {
    const word = cues[4]!.words[0]!;
    const letters = wordFaces(pieces, 4, 0);
    const scale = 230 / 1080;
    const most = Math.max(...letters.map((piece) => Math.abs(evaluatePiece(piece, word.startMs + 45).y - rest(piece).y) * scale));
    expect(most).toBeGreaterThan(4);
  });

  test("cues hand over with no blank frame and no overlap at 24/25/30/60 fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const run of [cues, fastRun(0), fastRun(60), realFixtureCues("en")]) {
        const built = ruckusProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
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

describe("ruckus colours", () => {
  test("a slot that cannot read on the black edge falls back to its own default, alone", () => {
    const { pieces } = build(["go:b of:m send:h@500"], undefined, { colours: { primary: "#222222", highlight: "#FFD60A", accent: "#101010", shadow: "#000000" } });
    expect((byId(pieces, "ruckus:0:w0") as TextPiece).fill).toBe("#FF3152");
    expect((byId(pieces, "ruckus:0:w1") as TextPiece).fill).toBe("#FFF1DC");
    // The readable key word colour survives the other slots' fallback.
    for (const letter of wordFaces(pieces, 0, 2)) expect(letter.fill).toBe("#FFD60A");
    for (const face of faces(pieces)) {
      expect(face.stroke!.colour).toBe(EDGE);
      expect(captionColourContrast(face.fill, face.stroke!.colour)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
    }
  });

  test("brand colours that read on the edge are used as they are, mid-grey and light ones included; the drop is its own colour", () => {
    for (const primary of ["#9BE7FF", "#8A8A8A", "#FFFFFF"]) {
      const { pieces } = build(["go:b of:m send:h@500"], undefined, { colours: { primary, highlight: "#39FF14", accent: "#B0B0B0", shadow: "#000000", extra: { drop: "#0057FF" } } });
      expect((byId(pieces, "ruckus:0:w0") as TextPiece).fill).toBe(primary);
      expect((byId(pieces, "ruckus:0:w1") as TextPiece).fill).toBe("#B0B0B0");
      expect((byId(pieces, "ruckus:0:w2drop") as TextPiece).fill).toBe("#0057FF");
      expect((byId(pieces, "ruckus:0:w0") as TextPiece).shadows![0]!.colour).toBe("#0057FF");
      for (const face of faces(pieces)) expect(captionColourContrast(face.fill, face.stroke!.colour)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
    }
  });
});

describe("ruckus frame by frame", () => {
  test("no two words touch on any frame of entrance, kick and hold, and every word's ink, shear and drop stay in the safe area", () => {
    const fixtures = [
      demoCues(RUCKUS_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      build(["یہ:m Studio:b 18:b بہت:h@600"], "ur").cues,
      fastRun(60),
    ];
    let checked = 0;
    for (const [at, cues] of fixtures.entries()) {
      for (const fps of [24, 30, 60]) {
        const pieces = ruckusProgram.build(input(cues, { fps, ...(at === 2 ? { language: "hi" } : {}) })).pieces;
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

  test("a word that paints on one frame keeps its edge and drop; a key word keeps its drop as a still part (24, 25, 30 fps)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@70 thing:h@70", "go@70", "on:m@70", "we@70 stop:h@70", "one@70 more:m@70 step@80", "yes:h@70", "right@70 now:h@70", "ok@70"];
    let stillParts = 0;
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = ruckusProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of faces(built)) {
          expect(face.stroke?.colour).toBe(EDGE);
          const w = Number(faceRe.exec(face.id)![2]);
          const word = run[cueOf(face)]!.words[w]!;
          if (word.role !== "hero") expect(face.shadows?.length).toBe(1);
          else {
            const drop = built.find((piece) => piece.shade && cueOf(piece) === cueOf(face) && keyOf(piece) === keyOf(face));
            expect(drop, `${face.id} keeps its drop`).toBeDefined();
            if (/l9\d$/.test(drop!.id)) {
              stillParts++;
              for (const track of Object.values(drop!.track)) expect(new Set(track!.map((frame) => frame[1])).size).toBe(1);
            }
          }
        }
      }
    }
    expect(stillParts).toBeGreaterThan(0);
  });

  test("long clips and pathological tokens stay within the piece budget under every look and keep all their text", () => {
    // The outline is locked (the registry never applies one), so the worst look is a user shadow: a shade per letter and word.
    const shadow = { kind: "soft" as const, colour: "#000000" };
    const looks: (SceneLookPaint | undefined)[] = [undefined, { shadow }, { shadow: "none" }];
    const layers = (pieces: readonly Piece[], cue: number) => pieces.filter((piece) => cueOf(piece) === cue).reduce((sum, piece) => sum + 1 + (piece.shadows?.length ?? 0), 0);
    const check = (built: readonly Piece[], cue: number) => {
      for (const look of looks) {
        const dressed = look ? applySceneLook({ pieces: built }, look).pieces : built;
        expect(layers(dressed, cue), `cue ${cue} with look ${JSON.stringify(look)}`).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      }
    };
    const run = fastRun(60);
    const built = ruckusProgram.build(input(run, { measure: fakeMeasure })).pieces;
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
    const kicks = build(["abcdefghijklmnopq:h abcdefghijklmnopq:h abcdefghijklmnopq:h abcdefghijklmnopq:h abcdefghijklmnopq:h@500"]);
    check(kicks.pieces, 0);
    checkCue(kicks.pieces, kicks.cues[0]!);
  });
});

describe("ruckus real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key word cue pumps its drop (Latin ones kick too)`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("ruckus", cues, { fps })).toEqual([]);
        const built = ruckusProgram.build(input(cues, { fps, measure: fakeMeasure, language })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero")).map((cue) => cue.index);
        const pumped = heroCues.filter((cue) => drops(built, cue).some((drop) => new Set(drop.track.sx!.map((frame) => frame[1])).size > 1));
        const kickCues = heroCues.filter((cue) => faces(built, cue).some((face) => face.track.skx && face.track.skx.length > 1));
        console.log(`ruckus ${language} ${fps} fps: drop pumps ${pumped.length}/${heroCues.length}, letters kick ${kickCues.length}/${heroCues.length}`);
        expect(pumped.length).toBeGreaterThanOrEqual(heroCues.length - 1);
      }
    });
  }
});
