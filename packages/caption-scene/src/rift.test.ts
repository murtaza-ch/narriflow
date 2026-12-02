import { describe, expect, test } from "bun:test";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { applySceneLook } from "./look";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { RIFT_DEMO, riftProgram } from "./templates/rift";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("rift", riftProgram, { anchorLineY: 1290 });

/** Russo One caps sit on the baseline (0.70 em high); Devanagari and Arabic ink reaches higher and lower; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = { ...fakeMeasure(text, face, size, spacing), inkTop: -0.71 * size, inkBottom: 0.01 * size };
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#F7FAFF", highlight: "#FF395D", accent: "#00E5FF", shadow: "#000000" };
const INK = "#080B13";
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: riftProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^rift:(\d+):w(\d+)(?:l(\d+))?$/;
const faces = (pieces: readonly Piece[], cue?: number) =>
  pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && (cue === undefined || cueOf(piece) === cue));
const byId = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const slicesOf = (pieces: readonly Piece[], cue: number) => pieces.filter((piece) => cueOf(piece) === cue && /:w\d+(?:l\d+)?s\d$/.test(piece.id)) as TextPiece[];
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
/** What a piece belongs to: `<cue>:<word>` for every piece of a word (face, parts, copies, slices, drop). */
const keyOf = (piece: Piece) => {
  const m = /^rift:(\d+):w(\d+)/.exec(piece.id);
  return m ? `${m[1]}:${m[2]}` : null;
};
/** The rest x of a piece's pivot (its last keyframe). */
const restX = (piece: Piece) => evaluatePiece(piece, piece.toMs - 1).x;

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

describe("rift layout", () => {
  test("an everyday long key word stays whole: it shrinks to 96 px before it breaks", () => {
    for (const line of ["it:m got:b UNPLUGGED.:h@560", "it:m was:b ACCIDENTALLY:h@560", "my:m GRADUATION.:h@560"]) {
      const { cues, pieces } = build([line]);
      const hero = cues[0]!.words.findIndex((word) => word.role === "hero");
      const parts = pieces.filter((piece): piece is TextPiece => piece.kind === "text" && new RegExp(`^rift:0:w${hero}(l\\d+)?$`).test(piece.id));
      expect(parts.map((piece) => piece.id), line).toEqual([`rift:0:w${hero}`]);
      expect(parts[0]!.sizePx, line).toBeGreaterThanOrEqual(96);
    }
    // Real speech: no key word is drawn in parts.
    const cues = realFixtureCues("en");
    const built = riftProgram.build(input(cues)).pieces;
    const brokenHeroes = cues.flatMap((cue) =>
      cue.words.flatMap((word, w) => (word.role === "hero" && built.some((piece) => piece.id === `rift:${cue.index}:w${w}l1`) ? [word.text] : [])),
    );
    expect(brokenHeroes).toEqual([]);
  });

  test("a key word has its own row at up to 210 px; the words before stack above and after below at 94 px", () => {
    const { cues, pieces } = build(["I:m almost:b RAGE:h@560 quit:b", "one:m more:b RUN:h@560"]);
    const at = (cue: number, w: number) => box(byId(pieces, `rift:${cue}:w${w}`), settled(cues[cue]!))!;
    const hero = byId(pieces, "rift:0:w2") as TextPiece;
    expect(hero.text).toBe("RAGE");
    expect(hero.sizePx).toBe(210);
    for (const w of [0, 1, 3]) expect((byId(pieces, `rift:0:w${w}`) as TextPiece).sizePx).toBe(94);
    expect(at(0, 0).y2).toBeLessThan(at(0, 2).y1);
    expect(at(0, 1).y2).toBeLessThan(at(0, 2).y1);
    expect(at(0, 3).y1).toBeGreaterThan(at(0, 2).y2);
    expect(centre(at(0, 0)).x).toBeLessThan(centre(at(0, 1)).x);
    // Every row centred on the anchor.
    for (const w of [2, 3]) expect(Math.abs(centre(at(0, w)).x - 540)).toBeLessThan(1);
    // The sample's gap between the words before the key word and its row box: 0.2 x 94 px between line boxes.
    const supportBottom = evaluatePiece(byId(pieces, "rift:0:w0"), settled(cues[0]!)).y + 0.1765 * 94;
    const heroTop = evaluatePiece(hero, settled(cues[0]!)).y - 0.8235 * 210;
    expect(heroTop - supportBottom).toBeCloseTo(0.2 * 94, 3);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue without a key word sets its words at 122 px in balanced centred rows, smaller only past three rows", () => {
    const { cues, pieces } = build(["then:b it:m finally:b clicked:b", "just:b keep:b playing:b", "one:b two:b three:b four:b five:b six:b seven:b eight:b nine:b"]);
    expect(faces(pieces, 0).map((piece) => piece.sizePx)).toEqual([122, 122, 122, 122]);
    expect(faces(pieces, 1).map((piece) => piece.sizePx)).toEqual([122, 122, 122]);
    const nine = faces(pieces, 2);
    expect(nine[0]!.sizePx).toBeLessThan(122);
    const rows = new Set(nine.map((piece) => Math.round(evaluatePiece(piece, settled(cues[2]!)).y)));
    expect(rows.size).toBeLessThanOrEqual(3);
    const boxes = faces(pieces, 0).map((piece) => box(piece, settled(cues[0]!))!);
    const span = { x1: Math.min(...boxes.map((b) => b.x1)), x2: Math.max(...boxes.map((b) => b.x2)) };
    expect(Math.abs((span.x1 + span.x2) / 2 - 540)).toBeLessThan(2);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("words of a row keep room for both neighbours' copies at their arrival offset", () => {
    const { cues, pieces } = build(["then:b it:m finally:b clicked:b"]);
    const t0 = settled(cues[0]!);
    const row = faces(pieces, 0).map((face) => ({ face, b: box(face, t0)! })).sort((a, b) => a.b.x1 - b.b.x1);
    for (let i = 1; i < row.length; i++) {
      if (Math.abs(centre(row[i]!.b).y - centre(row[i - 1]!.b).y) > 2) continue;
      // Face boxes carry their rim; the copies reach 11 px further each side on arrival.
      expect(row[i]!.b.x1 - row[i - 1]!.b.x2).toBeGreaterThanOrEqual(2 * 11 + 4 - 0.01);
    }
  });

  test("a word too wide breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "the:m contemporaneousness:h@1200"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(72 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    const heroParts = faces(pieces, 1).filter((piece) => piece.id.startsWith("rift:1:w1"));
    expect(heroParts.length).toBeGreaterThan(1);
    for (const part of heroParts) expect(part.sizePx).toBeGreaterThanOrEqual(120 - 0.01);
    // Every part of a broken key word tears.
    expect(slicesOf(pieces, 1).length).toBe(heroParts.length * 2 + heroParts.length);
    for (const cue of cues) checkCue(pieces, cue);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400", "这是:b 重点:h@500"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(72 - 0.01);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Devanagari: rows grow to the measured ink, the slices sit inside the key word's ink and nothing meets", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
    const hero = byId(pieces, "rift:0:w2") as TextPiece;
    const y = evaluatePiece(hero, settled(cues[0]!)).y;
    for (const slice of slicesOf(pieces, 0)) {
      expect(evaluatePiece(slice, slice.fromMs).y).toBeCloseTo(y, 5);
      expect(slice.clip!.y1[0]![1]).toBeGreaterThanOrEqual(y - 0.98 * hero.sizePx - 0.01);
      expect(slice.clip!.y2[0]![1]).toBeLessThanOrEqual(y + 0.34 * hero.sizePx + 0.01);
    }
  });

  test("Urdu runs right to left: the first word is rightmost and a Latin run keeps its order", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b", "یہ:m Studio:b 18:b بہت:h@600"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const at = (cue: number, word: number) => centre(box(byId(pieces, `rift:${cue}:w${word}`), settled(cues[cue]!))!);
    expect(at(0, 0).x).toBeGreaterThan(at(0, 1).x);
    expect(at(1, 1).x).toBeLessThan(at(1, 2).x);
    expect(at(1, 0).x).toBeGreaterThan(at(1, 2).x);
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
      const built = riftProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => faceRe.test(piece.id) && piece.id.startsWith(`rift:${cue.index}:w${w}`))).toBe(true);
    }
  });

  test("16:9 at twice the size and a half-size canvas keep everything in the safe area and to scale", () => {
    const { cues } = demoCues(RIFT_DEMO);
    const wide = riftProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const tall = riftProgram.build(input(cues, { scale: 2 })).pieces;
    for (const cue of cues) checkCue(tall, cue);
    const full = riftProgram.build(input(cues)).pieces;
    const half = riftProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const face of faces(full)) {
      const h = byId(half, face.id) as TextPiece;
      expect(h.sizePx).toBeCloseTo(face.sizePx / 2, 5);
      expect(box(h, h.toMs - 1)!.x1).toBeCloseTo(box(face, face.toMs - 1)!.x1 / 2, 3);
    }
    for (const slice of slicesOf(full, 0)) {
      const h = byId(half, slice.id);
      expect(evaluatePiece(h, h.fromMs).x).toBeCloseTo(evaluatePiece(slice, slice.fromMs).x / 2, 3);
    }
  });
});

describe("rift motion", () => {
  const { cues } = demoCues(RIFT_DEMO);
  const { pieces } = riftProgram.build(input(cues));

  test("every word is opaque, unscaled and still from its first painted frame, at most one sample frame early (24/25/30/60 fps)", () => {
    const runs = [cues, fastRun(0), staccatoRun(60), realFixtureCues("en").slice(0, 20)];
    let checked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const offset of [0, 7.3, 16.9, 29.4]) {
        for (const run of runs) {
          const shifted = run.map((cue) => ({ ...cue, startMs: cue.startMs + offset, endMs: cue.endMs + offset, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + offset, endMs: word.endMs + offset })) }));
          const built = riftProgram.build(input(shifted, { fps, measure: fakeMeasure })).pieces;
          for (const face of faces(built)) {
            const m = faceRe.exec(face.id)!;
            const word = shifted[Number(m[1])]!.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= face.toMs) continue;
            for (const t of [face.fromMs, onset]) {
              const pose = evaluatePiece(face, t);
              expect(pose.o, `${face.id} at ${t}`).toBe(1);
              expect(pose.sx).toBe(1);
              expect(pose.sy).toBe(1);
              expect(pose.x).toBeCloseTo(restX(face), 5);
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

  test("a word's colour copies arrive 11 px apart and converge to the 4 px edge in 140 ms, cyan left and red right", () => {
    const face = byId(pieces, "rift:1:w2");
    const cyan = byId(pieces, "rift:1:w2cyan");
    const red = byId(pieces, "rift:1:w2red");
    const x = restX(face);
    expect(evaluatePiece(cyan, face.fromMs).x - x).toBeCloseTo(-11, 1);
    expect(evaluatePiece(red, face.fromMs).x - x).toBeCloseTo(11, 1);
    expect(evaluatePiece(cyan, face.fromMs + 140).x - x).toBeCloseTo(-4, 1);
    expect(evaluatePiece(red, face.fromMs + 140).x - x).toBeCloseTo(4, 1);
    // Halfway, outExpo has done most of it.
    expect(evaluatePiece(red, face.fromMs + 70).x - x).toBeLessThan(5);
    expect(cyan.copy).toBe(true);
    expect(cyan.element).toBe("split");
    expect((cyan as TextPiece).z).toBeLessThan((face as TextPiece).z);
  });

  test("the key word tears in three two-frame steps: slices kick to fixed offsets under the face, the copies split and snap back", () => {
    const hero = byId(pieces, "rift:0:w2") as TextPiece;
    const frames = exportFrameTimes(hero.fromMs, hero.toMs, 30);
    const x = restX(hero);
    const slices = [0, 1, 2].map((k) => byId(pieces, `rift:0:w2s${k}`) as TextPiece);
    for (const slice of slices) expect(slice.z).toBeLessThan(hero.z);
    const offsets = frames.slice(0, 6).map((t) => slices.map((slice) => (box(slice, t) ? evaluatePiece(slice, t).x - x : null)));
    expect(offsets.map((row) => row.map((v) => (v === null ? null : Math.round(v))))).toEqual([
      [28, -26, 26], [28, -26, 26],
      [-24, 28, -26], [-24, 28, -26],
      [18, -20, null], [18, -20, null],
    ]);
    expect(box(slices[0]!, frames[6]!)).toBeNull();
    expect(slices.map((slice) => slice.fill)).toEqual(["#00E5FF", "#FF395D", "#00E5FF"]);
    const red = byId(pieces, "rift:0:w2red");
    const split = frames.slice(0, 6).map((t) => Math.round(evaluatePiece(red, t).x - x));
    expect(split).toEqual([12, 12, 10, 10, 8, 8]);
    expect(evaluatePiece(red, hero.fromMs + 220).x - x).toBeCloseTo(5, 1);
    expect(evaluatePiece(byId(pieces, "rift:0:w2cyan"), hero.fromMs + 220).x - x).toBeCloseTo(-5, 1);
    // The tear starts on the key word's first painted frame, one frame before its onset.
    expect(slices[0]!.fromMs).toBe(hero.fromMs);
    expect(exportFrameTimes(hero.fromMs, exportFrameAtOrAfter(cues[0]!.words[2]!.startMs, 30), 30).length).toBe(1);
  });

  test("at 24/25/60 fps the tear steps are two sample frames of the export grid", () => {
    for (const fps of [24, 25, 60]) {
      const built = riftProgram.build(input(cues, { fps })).pieces;
      const hero = byId(built, "rift:0:w2");
      const slice = byId(built, "rift:0:w2s0");
      const frames = exportFrameTimes(hero.fromMs, hero.toMs, fps);
      const per = fps === 60 ? 4 : 2;
      const xs = frames.slice(0, 3 * per).map((t) => Math.round((evaluatePiece(slice, t).x - restX(hero)) / 1));
      expect(xs).toEqual([...Array(per).fill(28), ...Array(per).fill(-24), ...Array(per).fill(18)]);
      expect(box(slice, frames[3 * per]!)).toBeNull();
    }
  });

  test("cues hand over with no blank frame and no overlap at 24/25/30/60 fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const run of [cues, fastRun(0), fastRun(60), realFixtureCues("en")]) {
        const built = riftProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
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

describe("rift colours", () => {
  test("colours that cannot read on the black rim fall back to the style's own colour for that slot", () => {
    const { pieces } = build(["I:m almost:b RAGE:h@560"], undefined, { colours: { primary: "#222222", highlight: "#1A0A0A", accent: "#101820", shadow: "#000000" } });
    expect((byId(pieces, "rift:0:w0") as TextPiece).fill).toBe("#F7FAFF");
    expect((byId(pieces, "rift:0:w0red") as TextPiece).fill).toBe("#FF395D");
    expect((byId(pieces, "rift:0:w0cyan") as TextPiece).fill).toBe("#00E5FF");
    expect((byId(pieces, "rift:0:w2s1") as TextPiece).fill).toBe("#FF395D");
  });

  test("a brand colour that reads on the rim is used as it is, and every drawn colour keeps 3:1 against it", () => {
    const { pieces } = build(["I:m almost:b RAGE:h@560"], undefined, { colours: { primary: "#FFE45C", highlight: "#B48CFF", accent: "#7CFFB2", shadow: "#000000" } });
    expect((byId(pieces, "rift:0:w0") as TextPiece).fill).toBe("#FFE45C");
    expect((byId(pieces, "rift:0:w0red") as TextPiece).fill).toBe("#B48CFF");
    expect((byId(pieces, "rift:0:w0cyan") as TextPiece).fill).toBe("#7CFFB2");
    expect((byId(pieces, "rift:0:w2s0") as TextPiece).fill).toBe("#7CFFB2");
    for (const piece of pieces) {
      if (piece.kind !== "text" || piece.shade) continue;
      expect(captionColourContrast(piece.fill, INK)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
      if (faceRe.test(piece.id)) expect(piece.stroke).toEqual({ widthPx: 0.05 * piece.sizePx, colour: INK });
    }
  });

  test("hiding the colour edges or the slices leaves every word whole with its rim", () => {
    const { pieces } = build(["I:m almost:b RAGE:h@560"]);
    const hidden = applySceneLook({ pieces }, { hidden: ["split", "tear"] }).pieces;
    expect(hidden.some((piece) => /(?:red|cyan|s\d)$/.test(piece.id))).toBe(false);
    expect(faces(hidden).length).toBe(3);
    for (const face of faces(hidden)) expect(face.stroke!.colour).toBe(INK);
  });
});

describe("rift frame by frame", () => {
  test("no two words touch on any frame: arrivals, tear, settle and hold", () => {
    const fixtures = [
      demoCues(RIFT_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      build(["یہ:m Studio:b 18:b بہت:h@600"], "ur").cues,
      fastRun(60),
      staccatoRun(0),
    ];
    let checked = 0;
    for (const cues of fixtures) {
      for (const fps of [24, 30, 60]) {
        const pieces = riftProgram.build(input(cues, { fps })).pieces;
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

  test("a word that paints on one frame keeps its own rim (24, 25, 30 fps)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on:m@70", "we@100 stop:h@120", "one@70 more:m@70 step@80", "yes:h@100", "right@90 now:h@100"];
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = riftProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of faces(built)) {
          expect(face.stroke?.colour).toBe(INK);
          expect(face.stroke!.widthPx).toBeCloseTo(0.05 * face.sizePx, 6);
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
    const built = riftProgram.build(input(run, { measure: fakeMeasure })).pieces;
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

describe("rift real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key-word cue tears`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("rift", cues, { fps })).toEqual([]);
        const built = riftProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero")).map((cue) => cue.index);
        const torn = heroCues.filter((cue) => {
          const slices = slicesOf(built, cue);
          // At least two distinct steps on painted frames.
          return slices.some((slice) => new Set(exportFrameTimes(slice.fromMs, slice.toMs, fps).map((t) => Math.round(evaluatePiece(slice, t).x))).size >= 2);
        });
        // Two steps of two painted frames need four frames of the key word on screen; a shorter key word keeps the plain convergence.
        const roomy = heroCues.filter((cue) => {
          const face = faces(built, cue).find((piece) => cues[cue]!.words[Number(faceRe.exec(piece.id)![2])]!.role === "hero")!;
          return exportFrameTimes(face.fromMs, face.toMs, fps).length >= 4;
        });
        console.log(`rift ${language} ${fps} fps: tear ${torn.length}/${heroCues.length} (${roomy.length} with four frames of the key word)`);
        expect(torn).toEqual(roomy);
        expect(torn.length).toBeGreaterThanOrEqual(heroCues.length - 1);
      }
    });
  }
});
