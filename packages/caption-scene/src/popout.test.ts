import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes, paintedFrameCount } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { applySceneLook } from "./look";
import { buildCaptionScene } from "./registry";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { POPOUT_CAPABILITIES, POPOUT_DEMO, popoutProgram } from "./templates/popout";
import { fakeMeasure, sceneInput } from "./test-support";

// The frame-by-frame sweeps build dozens of clips; the machine is shared.
setDefaultTimeout(180_000);

describeSpeechConformance("popout", popoutProgram, { anchorLineY: 1290 });

/** Rubik Mono One caps: 0.85 em each, 0.70 em high on the baseline; Devanagari and Arabic ink reaches higher and lower; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = { ...fakeMeasure(text, face, size, spacing), advance: [...text].length * 0.85 * size, inkTop: -0.71 * size, inkBottom: 0.01 * size };
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, advance: [...text].length * 0.5 * size, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, advance: [...text].length * 0.45 * size, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#FFF6DB", highlight: "#06C9EF", accent: "#FFDD00", shadow: "#000000" };
const SIDE = "#17181D";
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: popoutProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^popout:(\d+):w(\d+)(?:l(\d+))?$/;
/** Faces only: a part number of 100 or more is a one-frame word's side copy. */
const isFace = (piece: Piece) => {
  const m = faceRe.exec(piece.id);
  return Boolean(m) && piece.copy !== true && (m![3] === undefined || Number(m![3]) < 100);
};
const faces = (pieces: readonly Piece[], cue?: number) =>
  pieces.filter((piece): piece is TextPiece => piece.kind === "text" && isFace(piece) && (cue === undefined || cueOf(piece) === cue));
const byId = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const sidesOf = (pieces: readonly Piece[], cue: number, word: number) =>
  pieces.filter((piece): piece is TextPiece => cueOf(piece) === cue && piece.copy === true && new RegExp(`^popout:${cue}:w${word}(?:\\D|l\\d|$)`).test(piece.id));
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
const union = (boxes: readonly Box[]): Box => ({ x1: Math.min(...boxes.map((b) => b.x1)), y1: Math.min(...boxes.map((b) => b.y1)), x2: Math.max(...boxes.map((b) => b.x2)), y2: Math.max(...boxes.map((b) => b.y2)) });
/** What a piece belongs to: `<cue>:<word>` for every piece of a word (face, letters, side copies). */
const keyOf = (piece: Piece) => {
  const m = /^popout:(\d+):w(\d+)/.exec(piece.id);
  return m ? `${m[1]}:${m[2]}` : null;
};
/** A word's whole drawing (faces and sides) at `t`. */
const wordBox = (pieces: readonly Piece[], cue: number, word: number, t: number) =>
  union(pieces.filter((piece) => cueOf(piece) === cue && keyOf(piece) === `${cue}:${word}`).flatMap((piece) => box(piece, t) ?? []));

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
const shift = (run: readonly SceneCue[], by: number) =>
  run.map((cue) => ({ ...cue, startMs: cue.startMs + by, endMs: cue.endMs + by, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + by, endMs: word.endMs + by })) }));

describe("popout layout", () => {
  test("a key word has its own row at up to 200 px; the words before stack above and after below at 88 px", () => {
    const { cues, pieces } = build(["one:b more:b TRY:h@520 now:b", "i:m almost:b had:b it:m"]);
    const t = settled(cues[0]!);
    const letters = faces(pieces, 0).filter((piece) => piece.id.startsWith("popout:0:w2l"));
    expect(letters.map((piece) => piece.text)).toEqual(["T", "R", "Y"]);
    for (const letter of letters) expect(letter.sizePx).toBe(200);
    for (const w of [0, 1, 3]) expect((byId(pieces, `popout:0:w${w}`) as TextPiece).sizePx).toBe(88);
    const key = wordBox(pieces, 0, 2, t);
    expect(wordBox(pieces, 0, 0, t).y2).toBeLessThan(key.y1);
    expect(wordBox(pieces, 0, 1, t).y2).toBeLessThan(key.y1);
    expect(wordBox(pieces, 0, 3, t).y1).toBeGreaterThan(key.y2);
    expect(centre(wordBox(pieces, 0, 0, t)).x).toBeLessThan(centre(wordBox(pieces, 0, 1, t)).x);
    // Each row's ink with its side is centred on the anchor (the sample's half-side nudge).
    expect(Math.abs(centre(key).x - 540)).toBeLessThan(3);
    expect(Math.abs(centre(union([wordBox(pieces, 0, 0, t), wordBox(pieces, 0, 1, t)])).x - 540)).toBeLessThan(3);
    // The sample's gap between line boxes: 0.2 x 200 px between the words above and the key row.
    const supportBottom = evaluatePiece(byId(pieces, "popout:0:w0"), t).y + 0.263 * 88 + 0.187 * 88;
    const keyTop = evaluatePiece(letters[0]!, t).y + 0.263 * 200 - 0.813 * 200;
    expect(keyTop - supportBottom).toBeGreaterThanOrEqual(0.2 * 200 - 0.01);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("words around a key word shrink from 88 to 72 px to stay on one row before they wrap", () => {
    const { cues, pieces } = build(["that:m jump:b was:m INSANE:h@600", "we:m really:b wanted:b this:b WIN:h@500"]);
    const support = faces(pieces, 0).filter((piece) => !piece.id.startsWith("popout:0:w3"));
    expect(new Set(support.map((piece) => piece.sizePx)).size).toBe(1);
    expect(support[0]!.sizePx).toBe(80);
    expect(new Set(support.map((piece) => Math.round(evaluatePiece(piece, settled(cues[0]!)).y))).size).toBe(1);
    // INSANE takes the largest size that fits 820 px with its spread and deepest side (148 px, as in the sample).
    expect(faces(pieces, 0).filter((piece) => piece.id.startsWith("popout:0:w3"))[0]!.sizePx).toBe(148);
    const many = faces(pieces, 1).filter((piece) => !piece.id.startsWith("popout:1:w4"));
    expect(many[0]!.sizePx).toBe(88);
    expect(new Set(many.map((piece) => Math.round(evaluatePiece(piece, settled(cues[1]!)).y))).size).toBe(2);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue without a key word sets its words at 112 px in balanced centred rows, smaller only past three rows", () => {
    const { cues, pieces } = build(["okay:b we:m go:b again:b right:b now:b", "i:m almost:b had:b it:m", "one:b two:b three:b four:b five:b six:b seven:b eight:b nine:b"]);
    expect(faces(pieces, 0).map((piece) => piece.sizePx)).toEqual([112, 112, 112, 112, 112, 112]);
    const rows = (cue: number) => new Set(faces(pieces, cue).map((piece) => Math.round(evaluatePiece(piece, settled(cues[cue]!)).y))).size;
    expect(rows(0)).toBe(3);
    expect(rows(1)).toBe(2);
    expect(faces(pieces, 2)[0]!.sizePx).toBeLessThan(112);
    expect(rows(2)).toBeLessThanOrEqual(5);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("words of a row keep 0.3 em apart, so a side never reaches the next word", () => {
    const { cues, pieces } = build(["okay:b we:m go:b again:b right:b now:b"]);
    const t0 = settled(cues[0]!);
    const row = [0, 1].map((w) => ({ face: box(byId(pieces, `popout:0:w${w}`), t0)!, all: wordBox(pieces, 0, w, t0) }));
    // Face boxes carry their rim (0.045 em): the advance gap is 0.3 em.
    expect(row[1]!.face.x1 - row[0]!.face.x2).toBeCloseTo(0.3 * 112 - 2 * 0.045 * 112, 1);
    expect(row[1]!.all.x1 - row[0]!.all.x2).toBeGreaterThan(10);
  });

  test("a word too wide breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "the:m contemporaneousness:h@1200"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(72 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    const keyParts = faces(pieces, 1).filter((piece) => piece.id.startsWith("popout:1:w1"));
    expect(keyParts.length).toBeGreaterThan(1);
    expect(keyParts.map((piece) => piece.text).join("")).toBe("CONTEMPORANEOUSNESS");
    for (const part of keyParts) expect(part.sizePx).toBeGreaterThanOrEqual(72 - 0.01);
    for (const cue of cues) checkCue(pieces, cue);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("a key word too wide for its spread pops whole, shrinking to 72 px before it breaks", () => {
    const { cues, pieces } = build(["sit:m comfortable:h@500 now:b", "orientations:h@500 and:m black:b bars:b"]);
    const comfortable = faces(pieces, 0).filter((piece) => piece.id.startsWith("popout:0:w1"));
    expect(comfortable.map((piece) => piece.id)).toEqual(["popout:0:w1"]);
    expect(comfortable[0]!.sizePx).toBeLessThan(100);
    expect(comfortable[0]!.sizePx).toBeGreaterThanOrEqual(72);
    expect(faces(pieces, 1).filter((piece) => piece.id.startsWith("popout:1:w0")).map((piece) => piece.text)).toEqual(["ORIENTATIONS"]);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400", "这是:b 重点:h@500"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(72 - 0.01);
    // A CJK key word pops whole: one face, no turned letters.
    expect(faces(pieces, 1).filter((piece) => piece.id.startsWith("popout:1:w1")).map((piece) => piece.id)).toEqual(["popout:1:w1"]);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Devanagari: rows grow to the measured ink, the key word pops whole and nothing meets", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
    expect(faces(pieces, 0).filter((piece) => piece.id.startsWith("popout:0:w2")).map((piece) => piece.id)).toEqual(["popout:0:w2"]);
    const t = settled(cues[1]!);
    const top = wordBox(pieces, 1, 0, t);
    const key = wordBox(pieces, 1, 3, t);
    expect(key.y1).toBeGreaterThan(top.y2);
  });

  test("Urdu runs right to left: the first word is rightmost and a Latin run keeps its order", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b", "یہ:m Studio:b 18:b بہت:h@600"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const at = (cue: number, word: number) => centre(box(byId(pieces, `popout:${cue}:w${word}`), settled(cues[cue]!))!);
    expect(at(0, 0).x).toBeGreaterThan(at(0, 1).x);
    expect(at(1, 1).x).toBeLessThan(at(1, 2).x);
    expect(at(1, 0).x).toBeGreaterThan(at(1, 2).x);
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay apart inside the band", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkCue(pieces, cue);
    // An accented key word spreads by grapheme: each accent stays on its letter.
    expect(faces(pieces, 1).filter((piece) => piece.id.startsWith("popout:1:w2")).map((piece) => piece.text)).toEqual(["B", "R", "Û", "L", "É", "E"]);
    const nfd = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b".normalize("NFD")]);
    for (const face of faces(pieces, 1)) {
      const other = byId(nfd.pieces, face.id);
      expect(other.text).toBe(face.text);
      expect(box(other, other.toMs - 1)).toEqual(box(face, face.toMs - 1));
    }
    for (const edge of ["long-word", "nine-words", "urdu", "one-word", "no-hero", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = popoutProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => isFace(piece) && piece.id.startsWith(`popout:${cue.index}:w${w}`))).toBe(true);
    }
  });

  test("16:9 at twice the size and a half-size canvas keep everything in the safe area and to scale", () => {
    const { cues } = demoCues(POPOUT_DEMO);
    const wide = popoutProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const tall = popoutProgram.build(input(cues, { scale: 2 })).pieces;
    for (const cue of cues) checkCue(tall, cue);
    const full = popoutProgram.build(input(cues)).pieces;
    const half = popoutProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    expect(half.length).toBe(full.length);
    for (const piece of full) {
      const h = byId(half, piece.id) as TextPiece;
      expect(h.sizePx).toBeCloseTo((piece as TextPiece).sizePx / 2, 5);
      for (const t of [piece.fromMs, (piece.fromMs + piece.toMs) / 2, piece.toMs - 1]) {
        expect(evaluatePiece(h, t).x).toBeCloseTo(evaluatePiece(piece, t).x / 2, 1);
        expect(evaluatePiece(h, t).y).toBeCloseTo(evaluatePiece(piece, t).y / 2, 1);
      }
    }
  });
});

describe("popout motion", () => {
  const { cues } = demoCues(POPOUT_DEMO);
  const { pieces } = popoutProgram.build(input(cues));

  test("every word is opaque from its first painted frame, at most one sample frame early, and near rest on its first spoken frame (24/25/30/60 fps)", () => {
    const runs = [cues, fastRun(0), staccatoRun(60), realFixtureCues("en").slice(0, 20)];
    let checked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const offset of [0, 7.3, 16.9, 29.4]) {
        for (const run of runs) {
          const shifted = shift(run, offset);
          const built = popoutProgram.build(input(shifted, { fps, measure: fakeMeasure })).pieces;
          for (const face of faces(built)) {
            const m = faceRe.exec(face.id)!;
            const word = shifted[Number(m[1])]!.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= face.toMs) continue;
            for (const t of [face.fromMs, onset]) {
              const pose = evaluatePiece(face, t);
              expect(pose.o, `${face.id} at ${t}`).toBe(1);
              expect(pose.sx).toBeGreaterThanOrEqual(0.95 - 1e-9);
              expect(pose.sx).toBeLessThanOrEqual(1 + 1e-9);
            }
            // On the first spoken frame: within 0.85-1.15x and 8 degrees of rest.
            expect(Math.abs(evaluatePiece(face, onset).rz)).toBeLessThan(8);
            expect(face.fromMs).toBeGreaterThanOrEqual(word.startMs - 100 - 0.01);
            if (Number(m[2]) > 0) expect(exportFrameTimes(face.fromMs, onset, fps).length).toBeLessThanOrEqual(fps === 60 ? 2 : 1);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  test("a word appears at 95% and settles to full size in 180 ms, its side scaling with it", () => {
    const face = byId(pieces, "popout:1:w1");
    expect(evaluatePiece(face, face.fromMs).sx).toBeCloseTo(0.95, 4);
    expect(evaluatePiece(face, face.fromMs + 90).sx).toBeGreaterThan(0.98);
    expect(evaluatePiece(face, face.fromMs + 180).sx).toBeCloseTo(1, 6);
    const sides = sidesOf(pieces, 1, 1);
    expect(sides.length).toBe(4);
    for (const side of sides) {
      expect(side.copy).toBe(true);
      expect(side.element).toBe("sides");
      expect(side.fill).toBe(SIDE);
      expect(side.z).toBeLessThan((face as TextPiece).z);
      expect(evaluatePiece(side, face.fromMs).sx).toBeCloseTo(0.95, 4);
    }
    // The side runs down-right to 0.075 em at rest.
    const rest = face.toMs - 1;
    expect(Math.max(...sides.map((side) => -side.origin!.dx))).toBeCloseTo(0.075 * 112, 4);
    for (const side of sides) expect(evaluatePiece(side, rest).x).toBe(evaluatePiece(face, rest).x);
  });

  test("the key word pops: letters ease 8 px apart with alternating 4 degree turns, faces lift and sides deepen, then lock back by 510 ms", () => {
    const s = cues[2]!.words[3]!.startMs;
    const letters = [0, 1, 2, 3, 4, 5].map((i) => byId(pieces, `popout:2:w3l${i}`) as TextPiece);
    expect(letters.map((letter) => letter.text).join("")).toBe("INSANE");
    expect(letters.every((letter) => letter.fill === COLOURS.accent)).toBe(true);
    const xAt = (piece: Piece, t: number) => evaluatePiece(piece, t).x;
    const rest = s + 600;
    const peak = s + 160;
    const turned = (x: number, y: number, deg: number) => {
      const r = (deg * Math.PI) / 180;
      return { x: x * Math.cos(r) - y * Math.sin(r), y: x * Math.sin(r) + y * Math.cos(r) };
    };
    const lift = 18 - 0.075 * 148;
    // Spread: letter i moves (i - 2.5) x 8 px sideways, its face lifted (-lift, -lift) inside its turned cell.
    letters.forEach((letter, i) => {
      const face = turned(-lift, -lift, i % 2 === 0 ? -4 : 4);
      expect(xAt(letter, peak) - xAt(letter, rest)).toBeCloseTo((i - 2.5) * 8 + face.x, 1);
      expect(evaluatePiece(letter, peak).y - evaluatePiece(letter, rest).y).toBeCloseTo(face.y, 1);
    });
    letters.forEach((letter, i) => {
      expect(evaluatePiece(letter, peak).rz).toBeCloseTo(i % 2 === 0 ? -4 : 4, 3);
      expect(evaluatePiece(letter, rest).rz).toBeCloseTo(0, 6);
      expect(evaluatePiece(letter, s).rz).toBeCloseTo(0, 6);
    });
    // The back copy stays on the resting plane; the front moves up-left with the face by 18 - 0.075 x 148 px.
    const sides = sidesOf(pieces, 2, 3).filter((piece) => !/c\d+s\d+$/.test(piece.id));
    expect(sides.length).toBe(9);
    const back = sides[0]!;
    const pivotRest = { x: xAt(letters[0]!, rest), y: evaluatePiece(letters[0]!, rest).y };
    const backAt = turned(0.075 * 148, 0.075 * 148, -4);
    expect(xAt(back, peak) - pivotRest.x).toBeCloseTo(-20 + backAt.x, 1);
    expect(evaluatePiece(back, peak).y - pivotRest.y).toBeCloseTo(backAt.y, 1);
    // Back together at rest.
    expect(xAt(back, rest) - pivotRest.x).toBeCloseTo(0.075 * 148, 3);
    for (const piece of [...letters, ...sides]) expect(evaluatePiece(piece, s + 510).rz).toBeCloseTo(0, 6);
    // Every side under every face.
    const sideZ = Math.max(...pieces.filter((piece) => cueOf(piece) === 2 && piece.copy).map((piece) => piece.z));
    expect(sideZ).toBeLessThan(Math.min(...letters.map((letter) => letter.z)));
  });

  test("key colours alternate per key-word cue: highlight, then accent, then highlight", () => {
    expect(faces(pieces, 0).filter((piece) => piece.id.startsWith("popout:0:w2"))[0]!.fill).toBe(COLOURS.highlight);
    expect(faces(pieces, 2).filter((piece) => piece.id.startsWith("popout:2:w3"))[0]!.fill).toBe(COLOURS.accent);
    expect(faces(pieces, 4)[0]!.fill).toBe(COLOURS.highlight);
    for (const cue of [1, 3]) for (const face of faces(pieces, cue)) expect(face.fill).toBe(COLOURS.primary);
  });

  test("at 24/25/60 fps the pop shows on at least five painted frames and settles before its cue cuts", () => {
    for (const fps of [24, 25, 30, 60]) {
      const built = popoutProgram.build(input(cues, { fps })).pieces;
      for (const [cue, word] of [[0, 2], [2, 3], [4, 0]] as const) {
        const letter = byId(built, `popout:${cue}:w${word}l1`);
        const turns = exportFrameTimes(letter.fromMs, letter.toMs, fps).filter((t) => Math.abs(evaluatePiece(letter, t).rz) > 0.5);
        expect(turns.length, `${cue}:${word} at ${fps}`).toBeGreaterThanOrEqual(5);
        expect(evaluatePiece(letter, letter.toMs - 1).rz).toBeCloseTo(0, 6);
      }
    }
  });

  test("a key word cut 120-180 ms after its onset pops on the painted frames it has and is back at rest by the cut", () => {
    for (const keyMs of [120, 150, 180]) {
      const run = demoCues({ lines: ["it's:b about:b time:h@" + keyMs, "to:m go:b home:b"], options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues;
      for (const fps of [24, 25, 30, 60]) {
        const built = popoutProgram.build(input(run, { fps })).pieces;
        const letters = faces(built, 0).filter((piece) => piece.id.startsWith("popout:0:w2l"));
        expect(letters.length).toBe(4);
        const s = Math.max(run[0]!.words[2]!.startMs, letters[0]!.fromMs);
        const frames = exportFrameTimes(s, letters[0]!.toMs, fps);
        const turned = frames.filter((t) => Math.abs(evaluatePiece(letters[1]!, t).rz) > 1);
        expect(turned.length, `${keyMs} ms at ${fps} fps`).toBeGreaterThanOrEqual(2);
        // Out on the first spoken frame (a turn within 4 degrees, so near rest), back at rest at the cut.
        expect(Math.abs(evaluatePiece(letters[1]!, frames[0]!).rz)).toBeLessThanOrEqual(4 + 1e-9);
        expect(Math.abs(evaluatePiece(letters[1]!, letters[1]!.toMs - 0.01).rz)).toBeLessThan(0.05);
      }
    }
  });

  test("cues hand over with no blank frame and no overlap at 24/25/30/60 fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const run of [cues, fastRun(0), fastRun(60), realFixtureCues("en")]) {
        const built = popoutProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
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

describe("popout colours", () => {
  test("colours that cannot read on the charcoal rim fall back to the style's own colour for that slot", () => {
    const { pieces } = build(["one:b more:b TRY:h@520", "that:m was:m INSANE:h@600"], undefined, { colours: { primary: "#333333", highlight: "#1A0A0A", accent: "#202830", shadow: "#000000" } });
    expect((byId(pieces, "popout:0:w0") as TextPiece).fill).toBe("#FFF6DB");
    expect((byId(pieces, "popout:0:w2l0") as TextPiece).fill).toBe("#06C9EF");
    expect((byId(pieces, "popout:1:w2l0") as TextPiece).fill).toBe("#FFDD00");
  });

  test("a brand colour that reads on the rim is used as it is, and every drawn face keeps 3:1 against it", () => {
    for (const colours of [
      { primary: "#B48CFF", highlight: "#7CFFB2", accent: "#FF8A3D", shadow: "#000000" },
      { primary: "#9A9A9A", highlight: "#808080", accent: "#FFFFFF", shadow: "#000000" },
      { primary: "#5A5A5A", highlight: "#6B6B6B", accent: "#4A4A4A", shadow: "#000000" },
    ]) {
      const { pieces } = build(["one:b more:b TRY:h@520", "that:m was:m INSANE:h@600"], undefined, { colours });
      const expected = (colour: string, slot: "primary" | "highlight" | "accent") => (captionColourContrast(colour, SIDE) >= CAPTION_SCENE_BRAND_MIN_CONTRAST ? colour : COLOURS[slot]);
      expect((byId(pieces, "popout:0:w0") as TextPiece).fill).toBe(expected(colours.primary, "primary"));
      expect((byId(pieces, "popout:0:w2l0") as TextPiece).fill).toBe(expected(colours.highlight, "highlight"));
      expect((byId(pieces, "popout:1:w2l0") as TextPiece).fill).toBe(expected(colours.accent, "accent"));
      for (const piece of faces(pieces)) {
        expect(captionColourContrast(piece.fill, SIDE)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
        expect(piece.stroke).toEqual({ widthPx: 0.045 * piece.sizePx, colour: SIDE });
      }
    }
    const kept = build(["one:b more:b TRY:h@520"], undefined, { colours: { primary: "#B48CFF", highlight: "#7CFFB2", accent: "#FF8A3D", shadow: "#000000" } }).pieces;
    expect((byId(kept, "popout:0:w0") as TextPiece).fill).toBe("#B48CFF");
    expect((byId(kept, "popout:0:w2l0") as TextPiece).fill).toBe("#7CFFB2");
  });

  test("hiding the sides leaves every word whole with its charcoal rim", () => {
    const { pieces } = build(["one:b more:b TRY:h@520"]);
    const hidden = applySceneLook({ pieces }, { hidden: ["sides"] }).pieces;
    expect(hidden.some((piece) => piece.copy)).toBe(false);
    expect(faces(hidden).length).toBe(5);
    for (const face of faces(hidden)) expect(face.stroke!.colour).toBe(SIDE);
    const programHidden = build(["one:b more:b TRY:h@520"], undefined, { hidden: ["sides"] }).pieces;
    expect(programHidden.some((piece) => piece.copy)).toBe(false);
    expect(faces(programHidden).length).toBe(5);
  });
});

describe("popout locked look", () => {
  const scene = (lines: readonly string[], overrides: Partial<SceneInput> = {}, language?: string) => {
    const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
    return (look?: SceneInput["look"]) => buildCaptionScene("popout", { ...input(cues, overrides), ...(look ? { look } : {}) }).pieces;
  };

  test("outline and shadow are locked: no user outline, outline removal or shadow changes a piece, sides shown or hidden", () => {
    expect(POPOUT_CAPABILITIES.locks).toEqual(["outline", "shadow"]);
    const looks: NonNullable<SceneInput["look"]>[] = [
      { outline: { widthPx: 8, colour: "#FFFFFF" } },
      { outline: { widthPx: 6, colour: "#808080" } },
      { outline: "none" },
      { shadow: { kind: "hard", colour: "#FF0000" } },
      { shadow: { kind: "glow", colour: "#FFFFFF" } },
      { shadow: "none" },
      { outline: { widthPx: 8, colour: "#FFFFFF" }, shadow: { kind: "soft", colour: "#000000" } },
    ];
    for (const hidden of [[], ["sides"]]) {
      for (const colours of [
        { primary: "#FFFFFF", highlight: "#FFFFFF", accent: "#FFFFFF", shadow: "#000000" },
        { primary: "#6B6B6B", highlight: "#808080", accent: "#9A9A9A", shadow: "#000000" },
      ]) {
        const build = scene(["one:b more:b TRY:h@520", "that:m was:m INSANE:h@600"], { colours, hidden });
        const plain = build();
        for (const look of looks) {
          const dressed = build(look);
          expect(dressed.some((piece) => piece.id.includes(":look-"))).toBe(false);
          expect(dressed).toEqual(plain);
        }
        // Every drawn face keeps its charcoal rim and reads on it, whatever colours were received.
        for (const face of faces(plain)) {
          expect(face.stroke).toEqual({ widthPx: 0.045 * face.sizePx, colour: SIDE });
          expect(captionColourContrast(face.fill, SIDE)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
        }
        expect(plain.some((piece) => piece.copy)).toBe(hidden.length === 0);
      }
    }
  });

  test("hidden sides give their room back: no half-side nudge, a larger fit, rows closer, and the pop is spread and turn without lift", () => {
    const lines = ["one:b AAAAAAAAAAAA:h@600", "one:b more:b TRY:h@520", "okay:b we:m go:b again:b right:b now:b"];
    const shown = build(lines);
    const hidden = build(lines, undefined, { hidden: ["sides"] });
    const t = (cue: number) => settled(shown.cues[cue]!);
    const span = (pieces: readonly Piece[], cue: number) => union(pieces.filter((piece) => cueOf(piece) === cue).flatMap((piece) => box(piece, t(cue)) ?? []));
    // A key word too wide for its spread takes the side's room as size.
    const keySize = (pieces: readonly Piece[]) => faces(pieces, 0).find((piece) => piece.id.startsWith("popout:0:w1"))!.sizePx;
    expect(keySize(hidden.pieces)).toBeGreaterThan(keySize(shown.pieces));
    for (const cue of [0, 1, 2]) {
      // With sides the ink and its side centre on the anchor; without them the faces alone do.
      expect(Math.abs(centre(span(shown.pieces, cue)).x - 540)).toBeLessThan(3);
      expect(Math.abs(centre(span(hidden.pieces, cue)).x - 540)).toBeLessThan(1);
      checkCue(hidden.pieces, hidden.cues[cue]!);
    }
    const one = byId(hidden.pieces, "popout:1:w0");
    expect(Math.abs(centre(union([box(one, t(1))!, box(byId(hidden.pieces, "popout:1:w1"), t(1))!])).x - 540)).toBeLessThan(1);
    // Rows sit closer: the bottom of each row no longer reserves the side.
    const rowsY = (pieces: readonly Piece[]) => [0, 2, 4].map((w) => evaluatePiece(byId(pieces, `popout:2:w${w}`), t(2)).y);
    const gaps = (ys: number[]) => ys.slice(1).map((y, i) => y - ys[i]!);
    for (const [a, b] of gaps(rowsY(hidden.pieces)).map((g, i) => [g, gaps(rowsY(shown.pieces))[i]!])) expect(a!).toBeLessThanOrEqual(b!);
    // The pop without sides: letters spread and turn, faces do not lift.
    const s = shown.cues[1]!.words[2]!.startMs;
    const letter = byId(hidden.pieces, "popout:1:w2l0");
    expect(evaluatePiece(letter, s + 160).rz).toBeCloseTo(-4, 3);
    expect(evaluatePiece(letter, s + 160).y).toBeCloseTo(evaluatePiece(letter, s + 600).y, 3);
  });

  test("hidden sides with tall joined-script ink: rows stay apart, centred, inside the band", () => {
    for (const [lines, language] of [[["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi"], [["یہ:m Studio:b 18:b بہت:h@600", "یہ:m بہت:b اچھا:b"], "ur"]] as const) {
      for (const hidden of [[], ["sides"]]) {
        const { cues, pieces } = build(lines, language, { hidden });
        for (const cue of cues) {
          checkCue(pieces, cue);
          const span = union(pieces.filter((piece) => cueOf(piece) === cue.index).flatMap((piece) => box(piece, settled(cue)) ?? []));
          expect(Math.abs(centre(span).x - 540)).toBeLessThan(hidden.length ? 1 : 4);
        }
      }
    }
  });
});

describe("popout frame by frame", () => {
  test("no two words touch on any frame: entrances, settle, pop and hold", () => {
    const fixtures = [
      demoCues(POPOUT_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      build(["یہ:m Studio:b 18:b بہت:h@600"], "ur").cues,
      fastRun(60),
      staccatoRun(0),
    ];
    let checked = 0;
    for (const cues of fixtures) {
      for (const fps of [24, 30, 60]) {
        const pieces = popoutProgram.build(input(cues, { fps })).pieces;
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

  test("a word that paints on one frame keeps its side, drawn still as parts of the word (24, 25, 30 fps)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on:m@70", "we@100 stop:h@120", "one@70 more:m@70 step@80", "yes:h@100", "right@90 now:h@100"];
    let oneFrame = 0;
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = popoutProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of faces(built)) {
          expect(face.stroke?.colour).toBe(SIDE);
          const m = faceRe.exec(face.id)!;
          const sides = sidesOf(built, Number(m[1]), Number(m[2]));
          expect(sides.length, `${face.id} at ${fps} fps has its side`).toBeGreaterThanOrEqual(2);
          if (paintedFrameCount(face.fromMs, face.toMs, fps) < 2) {
            oneFrame++;
            for (const side of sides) {
              expect(side.id).toMatch(/^popout:\d+:w\d+l1\d\d$/);
              expect(Object.values(side.track).every((track) => track!.length === 1)).toBe(true);
            }
          }
        }
      }
    }
    expect(oneFrame).toBeGreaterThan(0);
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
    const built = popoutProgram.build(input(run, { measure: fakeMeasure })).pieces;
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
    // An 18-letter key word among eight long words: copies thin out, the text stays.
    const crowd = build([Array.from({ length: 9 }, (_, i) => (i === 4 ? "abcdefghijklmnopqr:h@900" : `contemporaneousness${i}:b@600`)).join(" ")]);
    within(crowd.pieces, 0);
    expect(faces(crowd.pieces, 0).filter((piece) => piece.id.startsWith("popout:0:w4")).map((piece) => piece.text).join("")).toBe("ABCDEFGHIJKLMNOPQR");
    const nine = build(["one:h two:h three:h four:h five:h six:h seven:h eight:h nine:h@400"]);
    within(nine.pieces, 0);
    checkCue(nine.pieces, nine.cues[0]!);
    const letters = build(["abcdefghijklmnopqr:h@900"]);
    within(letters.pieces, 0);
    checkCue(letters.pieces, letters.cues[0]!);
  });
});

describe("popout real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key word with two painted frames after its onset pops`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("popout", cues, { fps })).toEqual([]);
        const built = popoutProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const keyCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero")).map((cue) => cue.index);
        let short = 0;
        const popped = keyCues.filter((cue) => {
          const w = cues[cue]!.words.findIndex((word) => word.role === "hero");
          const face = faces(built, cue).find((piece) => Number(faceRe.exec(piece.id)![2]) === w)!;
          const s = Math.max(cues[cue]!.words[w]!.startMs, face.fromMs);
          const frames = exportFrameTimes(s, face.toMs, fps);
          if (face.toMs - s < 306) short++;
          expect(frames.length, `cue ${cue} at ${fps} fps`).toBeGreaterThanOrEqual(2);
          // A visibly changed pose (face lifted or letter turned) on at least two painted frames, back at rest by the cut.
          const rest = evaluatePiece(face, face.toMs - 0.01);
          expect(Math.abs(rest.rz)).toBeLessThan(0.05);
          return frames.filter((t) => Math.abs(evaluatePiece(face, t).y - rest.y) > 0.5 || Math.abs(evaluatePiece(face, t).rz) > 0.5).length >= 2;
        });
        console.log(`popout ${language} ${fps} fps: pop ${popped.length}/${keyCues.length} (${short} planned frame by frame)`);
        expect(popped).toEqual(keyCues);
      }
    });
  }
});
