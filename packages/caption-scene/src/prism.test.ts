import { describe, expect, test } from "bun:test";
import { CAPTION_SCENE_BRAND_MIN_CONTRAST, captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { applySceneLook } from "./look";
import { buildCaptionScene } from "./registry";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceLocalBox, SCENE_PERSPECTIVE_PX, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { PRISM_DEMO, prismProgram } from "./templates/prism";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("prism", prismProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const MINT = "#C4FFE3";
const IVORY = "#FFF7F5";
const LILAC = "#B583FF";
const NAVY = "#17162F";
const COLOURS = { primary: MINT, highlight: IVORY, accent: LILAC, shadow: "#000000" };
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: prismProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^prism:(\d+):w(\d+)(?:l(\d+))?$/;
const faces = (pieces: readonly Piece[], cue?: number) =>
  pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 70 && (cue === undefined || cueOf(piece) === cue));
const byId = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
/** What a piece belongs to: `<cue>:<word>:<part>` for a word's own pieces (face and rims). */
const keyOf = (piece: Piece) => {
  const m = /^prism:(\d+):w(\d+)(?:l(\d+))?/.exec(piece.id);
  if (!m) return null;
  const part = m[3] === undefined ? 0 : Number(m[3]) % 10;
  return `${m[1]}:${m[2]}:${part}`;
};

type Pt = { x: number; y: number };
/** The piece's drawing box as the renderers place it at `t`: scale, shear X, then the turn on Y under the shared 312.5 px camera. */
function quadAt(piece: Piece, t: number, measure: Measure = scriptMeasure): Pt[] | null {
  if (t < piece.fromMs || t >= piece.toMs) return null;
  const pose = evaluatePiece(piece, t);
  if (!pose.visible || pose.o <= 0) return null;
  const local = pieceLocalBox(piece, measure);
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const shear = Math.tan((pose.skx * Math.PI) / 180);
  const ry = (pose.ry * Math.PI) / 180;
  return [[local.x1, local.y1], [local.x2, local.y1], [local.x2, local.y2], [local.x1, local.y2]].map(([lx, ly]) => {
    const x = (lx! - origin.dx) * pose.sx + shear * (ly! - origin.dy) * pose.sy;
    const y = (ly! - origin.dy) * pose.sy;
    const k = SCENE_PERSPECTIVE_PX / (SCENE_PERSPECTIVE_PX + x * Math.sin(ry));
    return { x: pose.x + x * Math.cos(ry) * k, y: pose.y + y * k };
  });
}
/** Two convex quads overlap by more than half a px (separating axes). */
function overlap(a: Pt[], b: Pt[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < 4; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % 4]!;
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const n = { x: (p.y - q.y) / len, y: (q.x - p.x) / len };
      const proj = (poly2: Pt[]) => poly2.map((v) => v.x * n.x + v.y * n.y);
      const pa = proj(a);
      const pb = proj(b);
      if (Math.max(...pa) < Math.min(...pb) + 0.5 || Math.max(...pb) < Math.min(...pa) + 0.5) return false;
    }
  }
  return true;
}
const boxOf = (q: Pt[]): Box => ({ x1: Math.min(...q.map((v) => v.x)), y1: Math.min(...q.map((v) => v.y)), x2: Math.max(...q.map((v) => v.x)), y2: Math.max(...q.map((v) => v.y)) });
const centre = (q: Pt[]) => {
  const b = boxOf(q);
  return { x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 };
};

/** No two words' pieces (face and rims, as drawn: turned, sheared, trailing) meet at `t`; everything is in the safe area. */
function checkAt(pieces: readonly Piece[], cue: number, t: number, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, measure: Measure = scriptMeasure) {
  const live = pieces.filter((piece) => cueOf(piece) === cue).flatMap((piece) => {
    const q = quadAt(piece, t, measure);
    return q ? [{ piece, q, key: keyOf(piece)! }] : [];
  });
  let pairs = 0;
  for (const [i, a] of live.entries()) {
    for (const other of live.slice(i + 1)) {
      if (a.key === other.key) continue;
      pairs++;
      expect(overlap(a.q, other.q), `${a.piece.id} meets ${other.piece.id} at ${t}`).toBe(false);
    }
  }
  for (const { piece, q } of live) {
    const b = boxOf(q);
    expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area at ${t}: ${JSON.stringify(b)}`).toBe(true);
  }
  return pairs;
}
const checkCue = (pieces: readonly Piece[], cue: SceneCue, safe?: Box, measure?: Measure) => checkAt(pieces, cue.index, settled(cue), safe, measure);
const at = (pieces: readonly Piece[], cue: SceneCue, id: string) => centre(quadAt(byId(pieces, `prism:${cue.index}:${id}`), settled(cue))!);

describe("prism layout", () => {
  test("a key word takes its own row, biggest; the words before it stack above and after it below at 108 px", () => {
    const { cues, pieces } = build(["he:m never:b saw:b it:m coming:h@600", "no:b mercy:h@560 now:b"]);
    const hero = byId(pieces, "prism:0:w4") as TextPiece;
    expect(hero.text).toBe("COMING");
    expect(hero.sizePx).toBeGreaterThan(150);
    for (const w of [0, 1, 2, 3]) {
      expect((byId(pieces, `prism:0:w${w}`) as TextPiece).sizePx).toBe(108);
      expect(at(pieces, cues[0]!, `w${w}`).y).toBeLessThan(at(pieces, cues[0]!, "w4").y);
    }
    expect(at(pieces, cues[0]!, "w0").x).toBeLessThan(at(pieces, cues[0]!, "w1").x);
    expect(at(pieces, cues[1]!, "w2").y).toBeGreaterThan(at(pieces, cues[1]!, "w1").y);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a word draws a navy under-rim, a lilac and an ivory rim and its mint face with a navy hairline", () => {
    const { pieces } = build(["full:b send:b"]);
    const face = byId(pieces, "prism:0:w0") as TextPiece;
    expect(face.text).toBe("FULL");
    expect(face.sizePx).toBe(150);
    expect(face.fill).toBe(MINT);
    expect(face.stroke).toEqual({ widthPx: 0.0225 * 150, colour: NAVY });
    const rims = ["n", "k", "i"].map((s) => byId(pieces, `prism:0:w0${s}`) as TextPiece);
    expect(rims.map((r) => r.fill)).toEqual([NAVY, LILAC, IVORY]);
    expect(rims.map((r) => r.stroke!.widthPx / 150)).toEqual([0.15, 0.105, 0.05]);
    expect(rims.map((r) => r.z)).toEqual([1, 2, 3]);
    expect(rims[0]!.origin!.dy - face.origin!.dy).toBeCloseTo(-0.06 * 150, 5);
    for (const rim of rims) expect(rim.copy).toBe(true);
  });

  test("a word too wide breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400", "contemporaneousness:h@1200"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(72 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    for (const part of faces(pieces, 1)) expect(part.sizePx).toBeGreaterThanOrEqual(72 - 0.01);
    for (const cue of cues) checkCue(pieces, cue);
    // An everyday long key word stays whole.
    const whole = build(["was:m unbelievable:h@700"]);
    expect(faces(whole.pieces, 0).length).toBe(2);
    for (const word of ["accidentally", "orientations", "graduation."]) expect(faces(build([`was:m ${word}:h@700`]).pieces, 0).length, word).toBe(2);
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

  test("Devanagari rows take the measured ink; only Latin, Greek, Cyrillic and digits lean", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
    expect(evaluatePiece(byId(pieces, "prism:0:w0"), settled(cues[0]!)).skx).toBeCloseTo(-8, 5);
    expect(evaluatePiece(byId(pieces, "prism:0:w2"), settled(cues[0]!)).skx).toBe(0);
  });

  test("Urdu runs right to left: the first word is rightmost, a Latin run keeps its order, and the swing mirrors", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b", "یہ:m Studio:b 18:b بہت:h@600"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const c0 = (w: number) => at(pieces, cues[0]!, `w${w}`);
    for (const [a, b] of [[0, 1], [1, 2]] as const) {
      if (Math.abs(c0(a).y - c0(b).y) < 2) expect(c0(a).x).toBeGreaterThan(c0(b).x);
      else expect(c0(b).y).toBeGreaterThan(c0(a).y);
    }
    expect(at(pieces, cues[1]!, "w1").x).toBeLessThan(at(pieces, cues[1]!, "w2").x);
    const hero = byId(pieces, "prism:1:w3");
    expect(evaluatePiece(hero, hero.fromMs).ry).toBeLessThan(-10);
  });

  test("in mixed cues each word turns and trails by its own script: English and numbers in Urdu keep the left to right swing", () => {
    const urdu = build(["یہ:m Studio:h@600 18:b بہت:b", "میں:m iPhone:b 18:b Pro:b دیکھا:h@600"], "ur");
    const english = build(["this:m is:b بہت:h@600 good:b"], "en");
    /** The first painted turn and the rim trail's widest kick, with its sign. */
    const swing = (pieces: readonly Piece[], cue: number, w: number) => {
      const face = byId(pieces, `prism:${cue}:w${w}`);
      const navy = byId(pieces, `prism:${cue}:w${w}n`);
      const frames = exportFrameTimes(face.fromMs, face.toMs, 30);
      const kicks = frames.map((t) => evaluatePiece(navy, t).x - evaluatePiece(face, t).x);
      const widest = kicks.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a), 0);
      return { ry: evaluatePiece(face, frames[0]!).ry, kick: widest };
    };
    const ltr = [[urdu, 0, 1], [urdu, 0, 2], [urdu, 1, 1], [urdu, 1, 2], [urdu, 1, 3], [english, 0, 0], [english, 0, 3]] as const;
    const rtl = [[urdu, 0, 0], [urdu, 0, 3], [urdu, 1, 0], [urdu, 1, 4], [english, 0, 2]] as const;
    for (const [built, cue, w] of ltr) {
      const { ry, kick } = swing(built.pieces, cue, w);
      expect(ry, `prism:${cue}:w${w} turns its left side near`).toBeGreaterThan(0);
      expect(kick, `prism:${cue}:w${w} trails right`).toBeGreaterThan(0);
    }
    for (const [built, cue, w] of rtl) {
      const { ry, kick } = swing(built.pieces, cue, w);
      expect(ry, `prism:${cue}:w${w} turns its right side near`).toBeLessThan(0);
      expect(kick, `prism:${cue}:w${w} trails left`).toBeLessThan(0);
    }
    expect(swing(urdu.pieces, 0, 1).ry).toBeGreaterThan(10);
    // The footprints the planner reserves follow the same sides: nothing touches on any frame, at 24/30/60 fps.
    for (const fps of [24, 30, 60]) {
      for (const [lines, language] of [[["یہ:m Studio:h@600 18:b بہت:b", "میں:m iPhone:b 18:b Pro:b دیکھا:h@600"], "ur"], [["this:m is:b بہت:h@600 good:b"], "en"]] as const) {
        const { cues, pieces } = build(lines, language, { fps });
        for (const cue of cues) {
          const own = pieces.filter((piece) => cueOf(piece) === cue.index);
          for (const t of exportFrameTimes(Math.min(...own.map((p) => p.fromMs)), Math.max(...own.map((p) => p.toMs)), fps)) checkAt(pieces, cue.index, t);
        }
      }
    }
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay apart inside the band", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkCue(pieces, cue);
    // The same timings, spelled decomposed.
    const nfdCues = cues.map((cue) => ({ ...cue, words: cue.words.map((word) => ({ ...word, text: word.text.normalize("NFD") })) }));
    const nfd = { pieces: prismProgram.build(input(nfdCues)).pieces };
    for (const face of faces(pieces, 1)) {
      const other = byId(nfd.pieces, face.id);
      expect(other.text).toBe(face.text);
      expect(quadAt(other, other.toMs - 1)).toEqual(quadAt(face, face.toMs - 1));
    }
    for (const edge of ["long-word", "nine-words", "urdu", "one-word", "no-hero", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = prismProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) for (const [w] of cue.words.entries()) expect(built.some((piece) => faceRe.test(piece.id) && piece.id.startsWith(`prism:${cue.index}:w${w}`))).toBe(true);
    }
  });

  test("16:9 at twice the size and a half-size canvas keep everything in the safe area on every frame", () => {
    const { cues } = demoCues(PRISM_DEMO);
    const wide = prismProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) {
      const own = wide.filter((piece) => cueOf(piece) === cue.index);
      for (const t of exportFrameTimes(Math.min(...own.map((p) => p.fromMs)), Math.max(...own.map((p) => p.toMs)), 30)) checkAt(wide, cue.index, t, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    }
    const full = prismProgram.build(input(cues)).pieces;
    const half = prismProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const face of faces(full)) {
      const h = byId(half, face.id) as TextPiece;
      expect(h.sizePx).toBeCloseTo(face.sizePx / 2, 5);
      for (const t of [face.fromMs, face.fromMs + 50, face.toMs - 1]) {
        const qh = quadAt(h, t)!;
        const qf = quadAt(face, t)!;
        qh.forEach((v, i) => {
          // Sampled tracks are kept within a quarter px either way.
          expect(Math.abs(v.x - qf[i]!.x / 2)).toBeLessThan(0.3);
          expect(Math.abs(v.y - qf[i]!.y / 2)).toBeLessThan(0.3);
        });
      }
    }
  });
});

describe("prism motion", () => {
  const { cues } = demoCues(PRISM_DEMO);
  const { pieces } = prismProgram.build(input(cues));
  const rest = (piece: Piece) => evaluatePiece(piece, piece.toMs - 1);

  test("on its first spoken frame every word is opaque, in its slot, within 0.85-1.15x and 8 degrees (24/25/30/60 fps, sub-frame onsets)", () => {
    const runs = [cues, fastRun(0), staccatoRun(60), realFixtureCues("en").slice(0, 20)];
    let checked = 0;
    for (const fps of [24, 25, 30, 60]) {
      for (const offset of [0, 7.3, 16.9, 29.4]) {
        for (const run of runs) {
          const shifted = run.map((cue) => ({ ...cue, startMs: cue.startMs + offset, endMs: cue.endMs + offset, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + offset, endMs: word.endMs + offset })) }));
          const built = prismProgram.build(input(shifted, { fps, measure: fakeMeasure })).pieces;
          for (const face of faces(built)) {
            const m = faceRe.exec(face.id)!;
            const word = shifted[Number(m[1])]!.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= face.toMs) continue;
            const pose = evaluatePiece(face, onset);
            const still = rest(face);
            expect(pose.o, `${face.id} at ${onset}`).toBe(1);
            expect(pose.blur).toBe(0);
            for (const s of [pose.sx / still.sx, pose.sy / still.sy]) {
              expect(s).toBeGreaterThanOrEqual(0.85);
              expect(s, `${face.id} scale at ${onset} (${fps} fps, +${offset})`).toBeLessThanOrEqual(1.15);
            }
            expect(Math.abs(pose.ry), `${face.id} turn at ${onset} (${fps} fps, +${offset})`).toBeLessThanOrEqual(8);
            expect(pose.x).toBe(still.x);
            expect(pose.y).toBe(still.y);
            expect(face.fromMs).toBeGreaterThanOrEqual(word.startMs - 100 - 0.01);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(2000);
  }, 60_000);

  test("a word enters turned 22 degrees (6.55 under the renderers' camera) at 105% and swings flat in 220 ms; its rims trail and close", () => {
    const never = byId(pieces, "prism:1:w1");
    const t0 = exportFrameAtOrAfter(never.fromMs, 30);
    const first = evaluatePiece(never, t0);
    expect(first.ry).toBeCloseTo(6.55, 1);
    expect(first.sy).toBeCloseTo(1.05, 5);
    expect(evaluatePiece(never, t0 + 220).ry).toBe(0);
    expect(evaluatePiece(never, t0 + 220).sy).toBe(1);
    const navy = byId(pieces, "prism:1:w1n");
    const kick = (t: number) => evaluatePiece(navy, t).x - evaluatePiece(never, t).x;
    expect(Math.max(...[33, 67, 100].map((dt) => kick(t0 + dt)))).toBeCloseTo(8, 0);
    expect(Math.abs(kick(t0 + 250))).toBeLessThan(1);
  });

  test("the key word swings +32 to -14 degrees, punches down from 110% and flashes ivory once at the far end of its swing", () => {
    const coming = byId(pieces, "prism:1:w4") as TextPiece;
    const t0 = exportFrameAtOrAfter(coming.fromMs, 30);
    const ry = (dt: number) => evaluatePiece(coming, t0 + dt).ry;
    expect(ry(0)).toBeCloseTo(12.24, 1);
    expect(evaluatePiece(coming, t0).sy).toBeCloseTo(1.1, 5);
    expect(Math.min(...Array.from({ length: 34 }, (_, i) => ry(i * 10)))).toBeCloseTo(-4.95, 1);
    expect(ry(330)).toBe(0);
    const colours = exportFrameTimes(coming.fromMs, coming.toMs, 30).map((t) => evaluatePiece(coming, t).colour);
    const flashed = colours.filter((c) => c === IVORY).length;
    expect(flashed).toBeGreaterThanOrEqual(2);
    expect(colours.at(-1)).toBe(MINT);
    // The key word's navy rim trails both ways: out on the swing, back on the return.
    const navy = byId(pieces, "prism:1:w4n");
    const kicks = Array.from({ length: 34 }, (_, i) => evaluatePiece(navy, t0 + i * 10).x - evaluatePiece(coming, t0 + i * 10).x);
    expect(Math.max(...kicks)).toBeGreaterThan(10);
    expect(Math.min(...kicks)).toBeLessThan(-3);
  });

  test("cues hand over with no blank frame and no overlap at 24/25/30/60 fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const run of [cues, fastRun(0), fastRun(60), realFixtureCues("en")]) {
        const built = prismProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        const painted = (cue: number) => {
          const frames = new Set<number>();
          for (const piece of built.filter((p) => cueOf(p) === cue)) for (const t of exportFrameTimes(piece.fromMs, piece.toMs, fps)) if (quadAt(piece, t, fakeMeasure)) frames.add(t);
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
  }, 60_000);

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

describe("prism colours and look", () => {
  test("colours that cannot read on the navy edge fall back to the style's own, for every slot and middle greys", () => {
    for (const grey of ["#1A1A2A", "#3A3A48", "#555566", "#777788", "#17162F"]) {
      const { pieces } = build(["was:m legendary:h@500"], undefined, { colours: { primary: grey, highlight: grey, accent: grey, shadow: "#000000" } });
      for (const piece of pieces) {
        if (piece.kind !== "text") continue;
        const fills = [piece.fill, ...(piece.track.colour ?? []).map((frame) => frame[1])];
        for (const fill of fills) if (fill !== NAVY) expect(captionColourContrast(fill, NAVY), `${piece.id} with ${grey}`).toBeGreaterThanOrEqual(CAPTION_SCENE_BRAND_MIN_CONTRAST);
      }
    }
    const dark = build(["was:m legendary:h@500"], undefined, { colours: { primary: "#1A1A2A", highlight: "#101010", accent: "#202030", shadow: "#000000" } }).pieces;
    expect((byId(dark, "prism:0:w0") as TextPiece).fill).toBe(MINT);
    expect((byId(dark, "prism:0:w0i") as TextPiece).fill).toBe(IVORY);
    expect((byId(dark, "prism:0:w0k") as TextPiece).fill).toBe(LILAC);
  });

  test("brand colours that read on the navy edge are used as they are, one slot at a time too", () => {
    const { pieces } = build(["was:m legendary:h@500"], undefined, { colours: { primary: "#FFE066", highlight: "#7CFFB2", accent: "#FF5C8A", shadow: "#000000" } });
    expect((byId(pieces, "prism:0:w0") as TextPiece).fill).toBe("#FFE066");
    expect((byId(pieces, "prism:0:w0i") as TextPiece).fill).toBe("#7CFFB2");
    expect((byId(pieces, "prism:0:w0k") as TextPiece).fill).toBe("#FF5C8A");
    expect((byId(pieces, "prism:0:w1") as TextPiece).track.colour!.some((frame) => frame[1] === "#7CFFB2")).toBe(true);
    // A readable pick survives when another slot falls back.
    const mixed = build(["was:m legendary:h@500"], undefined, { colours: { primary: "#FFE066", highlight: "#202020", accent: "#FF5C8A", shadow: "#000000" } }).pieces;
    expect((byId(mixed, "prism:0:w0") as TextPiece).fill).toBe("#FFE066");
    expect((byId(mixed, "prism:0:w0i") as TextPiece).fill).toBe(IVORY);
    expect((byId(mixed, "prism:0:w0k") as TextPiece).fill).toBe("#FF5C8A");
  });

  test("hiding the rims keeps the navy edge and the hairline", () => {
    const { pieces } = build(["was:m legendary:h@500"], undefined, { hidden: ["rims"] });
    expect(pieces.some((piece) => /[ik]$/.test(piece.id))).toBe(false);
    expect(byId(pieces, "prism:0:w0n")).toBeDefined();
    for (const face of faces(pieces)) expect(face.stroke!.colour).toBe(NAVY);
  });

  test("the outline is locked: a user outline leaves every face's navy hairline", () => {
    const { cues } = demoCues(PRISM_DEMO);
    for (const colour of ["#FFFFFF", "#C8C8D0", "#FF4F9A"]) {
      const scene = buildCaptionScene("prism", { ...input(cues), look: { outline: { widthPx: 6, colour } } });
      const words = scene.pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 70);
      expect(words.length).toBeGreaterThan(10);
      for (const face of words) expect(face.stroke?.colour, `${face.id} with a ${colour} outline`).toBe(NAVY);
      expect(scene.pieces.some((piece) => piece.id.endsWith(":look-outline"))).toBe(false);
    }
  });
});

describe("prism frame by frame", () => {
  test("no two words touch on any frame: entrance, swing, rim trail, hold", () => {
    const fixtures = [
      demoCues(PRISM_DEMO).cues,
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]).cues,
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi").cues,
      build(["یہ:m Studio:b 18:b بہت:h@600"], "ur").cues,
      fastRun(60),
      staccatoRun(0),
    ];
    let checked = 0;
    for (const cues of fixtures) {
      for (const fps of [24, 30, 60]) {
        const pieces = prismProgram.build(input(cues, { fps })).pieces;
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
  }, 120_000);

  test("a word that paints on one frame keeps its rims as still parts of the word (24, 25, 30 fps)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on:m@70", "we@100 stop:h@120", "one@70 more:m@70 step@80", "yes:h@100", "right@90 now:h@100"];
    let oneFrame = 0;
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = prismProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        for (const face of faces(built)) {
          expect(face.stroke?.colour).toBe(NAVY);
          if (exportFrameTimes(face.fromMs, face.toMs, fps).length < 2) {
            oneFrame++;
            const m = faceRe.exec(face.id)!;
            const part = Number(m[3] ?? 0);
            for (const rim of [70, 80, 90]) {
              const piece = byId(built, `prism:${m[1]}:w${m[2]}l${rim + part}`);
              expect(piece, `${face.id} keeps rim l${rim + part}`).toBeDefined();
              expect(Object.values(piece.track).every((track) => track!.length === 1)).toBe(true);
            }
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
    within(prismProgram.build(input(run, { measure: fakeMeasure })).pieces, run);
    for (const length of [360, 1080]) {
      const token = "问".repeat(length);
      const huge = build([`${token}:b@2000`, `${token}:h@2000`, "next:b"], "zh");
      within(huge.pieces, huge.cues);
      for (const cue of [0, 1]) {
        expect(faces(huge.pieces, cue).length).toBeLessThanOrEqual(8);
        expect(faces(huge.pieces, cue).map((piece) => piece.text).join("")).toBe(token);
        checkCue(huge.pieces, huge.cues[cue]!);
      }
    }
    const nine = build(["one:h two:h three:h four:h five:h six:h seven:h eight:h nine:h@400"]);
    within(nine.pieces, nine.cues);
    checkCue(nine.pieces, nine.cues[0]!);
    const many = build(["contemporaneousness:b@900 incomprehensibilities:h@900 counterrevolutionaries:b@900 antidisestablishmentarianism:b@900"]);
    within(many.pieces, many.cues);
    checkCue(many.pieces, many.cues[0]!);
  }, 60_000);
});

describe("prism real speech", () => {
  for (const language of ["en", "hi"] as const) {
    test(`${language}: every word readable at 24/25/30/60 fps, and every key word swings through and flashes`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("prism", cues, { fps })).toEqual([]);
        const built = prismProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero"));
        const swung = heroCues.filter((cue) => {
          const w = cue.words.findIndex((word) => word.role === "hero");
          const face = built.find((piece) => new RegExp(`^prism:${cue.index}:w${w}(l0)?$`).test(piece.id))!;
          const frames = exportFrameTimes(face.fromMs, face.toMs, fps).map((t) => evaluatePiece(face, t));
          // Turned toward its reading start on its first frame, through the far side, and two ivory frames.
          return frames[0]!.ry > 7 && frames.some((pose) => pose.ry < -2) && frames.filter((pose) => pose.colour === IVORY).length >= 2;
        });
        console.log(`prism ${language} ${fps} fps: swing and flash ${swung.length}/${heroCues.length}`);
        expect(swung.length).toBe(heroCues.length);
      }
    }, 60_000);
  }
});
