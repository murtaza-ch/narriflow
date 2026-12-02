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
import { ALLOY_DEMO, alloyProgram } from "./templates/alloy";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("alloy", alloyProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#F5F7FF", highlight: "#FF83BF", accent: "#5FB6FF", shadow: "#000000" };
const EDGE = "#0A0B1C";
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: alloyProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^alloy:(\d+):w(\d+)(?:l(\d+))?$/;
const faces = (pieces: readonly Piece[], cue?: number) =>
  pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 80 && (cue === undefined || cueOf(piece) === cue));
const byId = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (t >= piece.fromMs && t < piece.toMs && evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
/** What a piece belongs to: `<cue>:<word>:<part>` for a word's own pieces (face, depth, bands). */
const keyOf = (piece: Piece) => {
  const m = /^alloy:(\d+):w(\d+)(?:l(\d+))?/.exec(piece.id);
  if (!m) return null;
  const part = m[3] === undefined ? 0 : Number(m[3]) % 10;
  return `${m[1]}:${m[2]}:${part}`;
};
const bandsOf = (pieces: readonly Piece[], cue: number) => pieces.filter((piece) => cueOf(piece) === cue && /b\d$/.test(piece.id));

/** No two words' pieces (face, depth, bands) meet at `t`; everything is in the safe area. */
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

describe("alloy layout", () => {
  test("a key word has its own row at 168 px in chrome; the words before it stack above and after it below at 78 px", () => {
    const { cues, pieces } = build(["this:m combo:b is:m insane:h@560", "watch:b replay:h@600 now:b"]);
    const at = (cue: number, id: string) => box(byId(pieces, `alloy:${cue}:${id}`), settled(cues[cue]!))!;
    const hero = byId(pieces, "alloy:0:w3") as TextPiece;
    expect(hero.text).toBe("INSANE");
    expect(hero.sizePx).toBe(168);
    expect(hero.fill).toBe(EDGE);
    expect(bandsOf(pieces, 0).map((piece) => (piece as TextPiece).fill)).toEqual(["#F5F7FF", "#5FB6FF", "#142051", "#57285C", "#FF83BF", "#FFD9EC"]);
    for (const w of [0, 1, 2]) {
      expect((byId(pieces, `alloy:0:w${w}`) as TextPiece).sizePx).toBe(78);
      expect(at(0, `w${w}`).y2).toBeLessThan(at(0, "w3").y1);
    }
    expect(centre(at(0, "w0")).x).toBeLessThan(centre(at(0, "w1")).x);
    expect(at(1, "w2").y1).toBeGreaterThan(at(1, "w1").y2);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue without a key word sets its words at 104 px in centred rows, silver over a rim and a slab", () => {
    const { cues, pieces } = build(["nobody:b saw:b it:m coming:b", "run:b it:m back:b"]);
    expect(faces(pieces, 0).map((piece) => piece.sizePx)).toEqual([104, 104, 104, 104]);
    const face = byId(pieces, "alloy:1:w0") as TextPiece;
    expect(face.fill).toBe("#F5F7FF");
    expect(face.stroke).toEqual({ widthPx: 0.055 * 104, colour: EDGE });
    const slab = byId(pieces, "alloy:1:w0d") as TextPiece;
    expect(slab.fill).toBe("#33174A");
    expect(slab.origin!.dy).toBeCloseTo(-0.075 * 104, 5);
    expect(bandsOf(pieces, 0)).toEqual([]);
    const rows = faces(pieces, 0).map((piece) => box(piece, settled(cues[0]!))!);
    const span = { x1: Math.min(...rows.map((b) => b.x1)), x2: Math.max(...rows.map((b) => b.x2)) };
    expect(Math.abs((span.x1 + span.x2) / 2 - 540)).toBeLessThan(2);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("the chrome bands sit on the key word's measured ink and cover it with no gap", () => {
    const { cues, pieces } = build(["that:m was:m legendary:h@720"]);
    const t = settled(cues[0]!);
    const face = byId(pieces, "alloy:0:w2") as TextPiece;
    const pose = evaluatePiece(face, t);
    const m = scriptMeasure(face.text, face.face, face.sizePx, face.letterSpacingEm);
    const bands = bandsOf(pieces, 0).map((piece) => evaluatePiece(piece, t).clip!);
    expect(bands[1]!.y1).toBeCloseTo(pose.y + m.inkTop + 0.17 * (m.inkBottom - m.inkTop), 3);
    expect(bands[4]!.y2).toBeCloseTo(pose.y + m.inkTop + 0.85 * (m.inkBottom - m.inkTop), 3);
    for (let i = 1; i < bands.length; i++) expect(bands[i]!.y1).toBe(bands[i - 1]!.y2);
    expect(bands[0]!.y1).toBeLessThan(pose.y + m.inkTop - 20);
    expect(bands.at(-1)!.y2).toBeGreaterThan(pose.y + m.inkBottom + 20);
  });

  test("a key word outside the template's face keeps the four light bands; Latin keeps all six", () => {
    const dark = ["#142051", "#57285C"];
    for (const [lines, language] of [[["یہ:m سب:h@500 ہے:b"], "ur"], [["और:m मन:h@500"], "hi"], [["这是:b 三十:h@500"], "zh"]] as const) {
      const { cues, pieces } = build(lines, language);
      const bands = bandsOf(pieces, 0) as TextPiece[];
      expect(bands.length, language).toBe(4);
      expect(bands.map((piece) => piece.fill)).toEqual(["#F5F7FF", "#5FB6FF", "#FF83BF", "#FFD9EC"]);
      for (const piece of bands) expect(dark).not.toContain(piece.fill);
      // The light bands still tile the ink with no gap, sky to the middle and pink from there.
      const t = settled(cues[0]!);
      const clips = bands.map((piece) => evaluatePiece(piece, t).clip!);
      for (let i = 1; i < clips.length; i++) expect(clips[i]!.y1).toBe(clips[i - 1]!.y2);
      checkCue(pieces, cues[0]!);
    }
    for (const word of ["insane", "café", "384"]) {
      const { pieces } = build([`was:m ${word}:h@500`]);
      expect(bandsOf(pieces, 0).length, word).toBe(6);
    }
  });

  test("a word too wide breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "contemporaneousness:h@1200"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    for (const part of faces(pieces, 1)) expect(part.sizePx).toBeGreaterThanOrEqual(96 - 0.01);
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

  test("Devanagari: rows take the measured ink and the bands span it", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
    const face = byId(pieces, "alloy:1:w3") as TextPiece;
    const t = settled(cues[1]!);
    const y = evaluatePiece(face, t).y;
    const clip = evaluatePiece(byId(pieces, "alloy:1:w3b1"), t).clip!;
    expect(clip.y1).toBeCloseTo(y - 0.98 * face.sizePx + 0.17 * 1.32 * face.sizePx, 3);
  });

  test("Urdu runs right to left: the first word is rightmost and a Latin run keeps its order", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b", "یہ:m Studio:b 18:b بہت:h@600"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const at = (cue: number, word: number) => centre(box(byId(pieces, `alloy:${cue}:w${word}`), settled(cues[cue]!))!);
    for (const [a, b] of [[0, 1], [1, 2]] as const) {
      if (Math.abs(at(0, a).y - at(0, b).y) < 2) expect(at(0, a).x).toBeGreaterThan(at(0, b).x);
      else expect(at(0, b).y).toBeGreaterThan(at(0, a).y);
    }
    expect(at(1, 1).x).toBeLessThan(at(1, 2).x);
    expect(at(1, 3).y).toBeGreaterThan(at(1, 2).y);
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
      const built = alloyProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => faceRe.test(piece.id) && piece.id.startsWith(`alloy:${cue.index}:w${w}`))).toBe(true);
    }
  });

  test("16:9 at twice the size and a half-size canvas keep everything in the safe area", () => {
    const { cues } = demoCues(ALLOY_DEMO);
    const wide = alloyProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const full = alloyProgram.build(input(cues)).pieces;
    const half = alloyProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const face of faces(full)) {
      const h = byId(half, face.id) as TextPiece;
      expect(h.sizePx).toBeCloseTo(face.sizePx / 2, 5);
      expect(box(h, h.toMs - 1)!.x1).toBeCloseTo(box(face, face.toMs - 1)!.x1 / 2, 3);
    }
  });
});

describe("alloy motion", () => {
  const { cues } = demoCues(ALLOY_DEMO);
  const { pieces } = alloyProgram.build(input(cues));
  const rest = (piece: Piece) => evaluatePiece(piece, piece.toMs - 1);

  test("on its first spoken frame every word is opaque, near rest, within 0.85-1.15x and 8 degrees (24/25/30/60 fps, sub-frame onsets)", () => {
    const runs = [cues, fastRun(0), staccatoRun(60), realFixtureCues("en").slice(0, 20)];
    let checked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const offset of [0, 7.3, 16.9, 29.4]) {
        for (const run of runs) {
          const shifted = run.map((cue) => ({ ...cue, startMs: cue.startMs + offset, endMs: cue.endMs + offset, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + offset, endMs: word.endMs + offset })) }));
          const built = alloyProgram.build(input(shifted, { fps, measure: fakeMeasure })).pieces;
          for (const face of faces(built)) {
            const m = faceRe.exec(face.id)!;
            const word = shifted[Number(m[1])]!.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= face.toMs) continue;
            const pose = evaluatePiece(face, onset);
            const still = rest(face);
            expect(pose.o, `${face.id} at ${onset}`).toBe(1);
            expect(pose.blur).toBe(0);
            expect(pose.sx).toBe(1);
            expect(pose.sy).toBeGreaterThanOrEqual(0.85);
            expect(Math.abs(pose.rx)).toBeLessThanOrEqual(8);
            expect(pose.x).toBeCloseTo(still.x, 5);
            expect(Math.abs(pose.y - still.y), `${face.id} near rest at ${onset} (${fps} fps, +${offset})`).toBeLessThanOrEqual(0.12 * face.sizePx);
            expect(face.fromMs).toBeGreaterThanOrEqual(word.startMs - 100 - 0.01);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
  });

  test("a word rises 10 px and straightens from its tilt in 200 ms; the key word rises 18 px while its depth grows from 4 to 14 px", () => {
    const saw = byId(pieces, "alloy:1:w1");
    const t0 = exportFrameAtOrAfter(saw.fromMs, 30);
    const first = evaluatePiece(saw, t0);
    expect(first.y - rest(saw).y).toBeCloseTo(10, 5);
    expect(first.rx).toBeCloseTo(2.36, 1);
    expect(first.sy).toBeLessThan(1);
    expect(evaluatePiece(saw, t0 + 200).y).toBeCloseTo(rest(saw).y, 5);
    expect(evaluatePiece(saw, t0 + 200).rx).toBe(0);
    // The key word: the rise, the tilt, and the depth growing under it.
    const insane = byId(pieces, "alloy:0:w3");
    const h0 = exportFrameAtOrAfter(insane.fromMs, 30);
    expect(evaluatePiece(insane, h0).y - rest(insane).y).toBeCloseTo(18, 5);
    expect(evaluatePiece(insane, h0).rx).toBeCloseTo(3.17, 1);
    const slab = byId(pieces, "alloy:0:w3d");
    const depth = (t: number) => evaluatePiece(slab, t).y - evaluatePiece(insane, t).y;
    expect(depth(h0)).toBeCloseTo(4, 0);
    expect(depth(h0 + 150)).toBeGreaterThan(9);
    expect(depth(h0 + 300)).toBeCloseTo(14, 1);
    // A fitted key word keeps the sample's 4 to 14 px depth.
    const fitted = build(["that:m was:m extraordinary:h@720"]).pieces;
    const legendary = byId(fitted, "alloy:0:w2") as TextPiece;
    expect(legendary.sizePx).toBeLessThan(120);
    const l0 = exportFrameAtOrAfter(legendary.fromMs, 30);
    const legendarySlab = byId(fitted, "alloy:0:w2d");
    const deep = (t: number) => evaluatePiece(legendarySlab, t).y - evaluatePiece(legendary, t).y;
    expect(deep(l0)).toBeCloseTo(4, 0);
    expect(deep(l0 + 300)).toBeCloseTo(14, 1);
    // The bands ride the rise: the sky band's top edge moves up with the word.
    const band = byId(pieces, "alloy:0:w3b1");
    const edge = (t: number) => evaluatePiece(band, t).clip!.y1 - evaluatePiece(insane, t).y;
    expect(Math.abs(edge(h0) - edge(h0 + 300))).toBeLessThan(4);
    expect(evaluatePiece(band, h0).clip!.y1 - evaluatePiece(band, h0 + 300).clip!.y1).toBeGreaterThan(10);
  });

  test("cues hand over with no blank frame and no overlap at 24/25/30/60 fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const run of [cues, fastRun(0), fastRun(60), realFixtureCues("en")]) {
        const built = alloyProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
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

describe("alloy colours and look", () => {
  test("colours that cannot read on the rim fall back to the style's own", () => {
    const { pieces } = build(["was:m legendary:h@500"], undefined, { colours: { primary: "#1A1A2A", highlight: "#101010", accent: "#202030", shadow: "#000000" } });
    expect((byId(pieces, "alloy:0:w0") as TextPiece).fill).toBe("#F5F7FF");
    expect(bandsOf(pieces, 0).map((piece) => (piece as TextPiece).fill)).toEqual(["#F5F7FF", "#5FB6FF", "#142051", "#57285C", "#FF83BF", "#FFD9EC"]);
    // The complete palette as drawn, fallbacks included, reads on the fixed rim: middle greys, near-rim tones and accepted ones.
    for (const grey of ["#555566", "#3A3A48", "#777788", "#0A0B1C", "#9A9AA8"]) {
      const drawn = build(["was:m legendary:h@500"], undefined, { colours: { primary: grey, highlight: grey, accent: grey, shadow: "#000000" } }).pieces;
      const slots = [...faces(drawn).filter((face) => face.fill !== EDGE), ...bandsOf(drawn, 0).filter((_, band) => [0, 1, 4].includes(band))] as TextPiece[];
      for (const piece of slots) expect(captionColourContrast(piece.fill, EDGE), `${piece.id} with ${grey}`).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
    }
  });

  test("brand colours that read on the rim are used as they are", () => {
    const { pieces } = build(["was:m legendary:h@500"], undefined, { colours: { primary: "#FFE066", highlight: "#7CFFB2", accent: "#B39DFF", shadow: "#000000" } });
    expect((byId(pieces, "alloy:0:w0") as TextPiece).fill).toBe("#FFE066");
    const fills = bandsOf(pieces, 0).map((piece) => (piece as TextPiece).fill);
    expect([fills[0], fills[1], fills[4]]).toEqual(["#FFE066", "#B39DFF", "#7CFFB2"]);
    for (const face of faces(pieces)) if (face.fill !== EDGE) expect(captionColourContrast(face.fill, EDGE)).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
  });

  test("the depth tones are extra colours; hiding the chrome draws the key word silver, hiding the depth keeps every rim", () => {
    const tinted = build(["was:m legendary:h@500"], undefined, { colours: { ...COLOURS, extra: { depth: "#202060", "key-depth": "#603020" } } });
    expect((byId(tinted.pieces, "alloy:0:w0d") as TextPiece).fill).toBe("#202060");
    expect((byId(tinted.pieces, "alloy:0:w1d") as TextPiece).fill).toBe("#603020");
    const plain = build(["was:m legendary:h@500"], undefined, { hidden: ["chrome"] });
    expect((byId(plain.pieces, "alloy:0:w1") as TextPiece).fill).toBe("#F5F7FF");
    expect(bandsOf(plain.pieces, 0)).toEqual([]);
    const flat = build(["was:m legendary:h@500"], undefined, { hidden: ["depth"] });
    expect(flat.pieces.some((piece) => /[od]$/.test(piece.id))).toBe(false);
    for (const face of faces(flat.pieces)) expect(face.stroke!.colour).toBe(EDGE);
  });
});

test("the outline is locked: a user outline leaves every face's dark rim", () => {
  const { cues } = demoCues(ALLOY_DEMO);
  for (const colour of ["#FFFFFF", "#C8C8D0", "#FF4F9A"]) {
    const scene = buildCaptionScene("alloy", { ...input(cues), look: { outline: { widthPx: 6, colour } } });
    const words = scene.pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 80);
    expect(words.length).toBeGreaterThan(10);
    for (const face of words) expect(face.stroke?.colour, `${face.id} with a ${colour} outline`).toBe(EDGE);
    expect(scene.pieces.some((piece) => piece.id.endsWith(":look-outline"))).toBe(false);
  }
});

describe("alloy frame by frame", () => {
  test("no two words touch on any frame: entrance, rise, depth growth, hold", () => {
    const fixtures = [
      demoCues(ALLOY_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      build(["یہ:m Studio:b 18:b بہت:h@600"], "ur").cues,
      fastRun(60),
      staccatoRun(0),
    ];
    let checked = 0;
    for (const cues of fixtures) {
      for (const fps of [24, 30, 60]) {
        const pieces = alloyProgram.build(input(cues, { fps })).pieces;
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

  test("a word that paints on one frame keeps its rim, draws silver (never a dark chrome base), and keeps its depth as still parts (24, 25, 30 fps)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on:m@70", "we@100 stop:h@120", "one@70 more:m@70 step@80", "yes:h@100", "right@90 now:h@100"];
    let oneFrame = 0;
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = alloyProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of faces(built)) {
          expect(face.stroke?.colour).toBe(EDGE);
          const bands = built.filter((piece) => piece.id.startsWith(`${face.id}b`));
          if (face.fill === EDGE) expect(bands.length, `${face.id} keeps its chrome`).toBe(6);
          if (exportFrameTimes(face.fromMs, face.toMs, fps).length < 2) {
            oneFrame++;
            expect(face.fill).not.toBe(EDGE);
            const m = faceRe.exec(face.id)!;
            const part = Number(m[3] ?? 0);
            expect(built.some((piece) => piece.id === `alloy:${m[1]}:w${m[2]}l${80 + part}`)).toBe(true);
            expect(built.some((piece) => piece.id === `alloy:${m[1]}:w${m[2]}l${90 + part}`)).toBe(true);
          }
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
        for (const cue of cues) expect(dressed.filter((piece) => cueOf(piece) === cue.index).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      }
    };
    const run = fastRun(60);
    within(alloyProgram.build(input(run, { measure: fakeMeasure })).pieces, run);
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

describe("alloy real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key word in chrome rises and deepens`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("alloy", cues, { fps })).toEqual([]);
        const built = alloyProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero"));
        const moved = heroCues.filter((cue) => {
          const w = cue.words.findIndex((word) => word.role === "hero");
          const face = built.find((piece) => new RegExp(`^alloy:${cue.index}:w${w}(l0)?$`).test(piece.id))!;
          const frames = exportFrameTimes(face.fromMs, face.toMs, fps);
          const ys = frames.map((t) => evaluatePiece(face, t).y);
          return bandsOf(built, cue.index).length >= 4 && new Set(ys.map((v) => v.toFixed(2))).size >= 2 && ys[0]! > ys.at(-1)! + 5;
        });
        console.log(`alloy ${language} ${fps} fps: chrome rise ${moved.length}/${heroCues.length}`);
        expect(moved.length).toBe(heroCues.length);
      }
    });
  }
});
