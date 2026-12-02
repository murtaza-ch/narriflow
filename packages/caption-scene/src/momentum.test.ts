import { describe, expect, test } from "bun:test";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { realFixtureCues } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type ShapePiece, type TextPiece } from "./scene";
import { buildCaptionScene } from "./registry";
import { MOMENTUM_DEMO, momentumProgram } from "./templates/momentum";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("momentum", momentumProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

/** Of 38 key words after their cue's first word in the English fixture; the rest follow a first word under two frames earlier. */
const WHIP_FLOOR_EN = 34;
const COLOURS = { primary: "#FFFFFF", highlight: "#39FF14", accent: "#FFE600", shadow: "#000000" };
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: momentumProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^momentum:(\d+):w(\d+)(?:l(\d+))?$/;
const faces = (pieces: readonly Piece[], cue: number) => pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && cueOf(piece) === cue);
const bandsOf = (pieces: readonly Piece[], cue: number, word?: number) =>
  pieces.filter((piece): piece is ShapePiece => piece.kind === "shape" && cueOf(piece) === cue && piece.element === "band" && (word === undefined || new RegExp(`:w${word}(l\\d+)?band|:w${word}l9\\d$`).test(piece.id)));
/** The bands of one word face (a whole word, or one part of a broken word): its jitter steps and its still one-frame band. */
const bandsOfFace = (pieces: readonly Piece[], face: TextPiece) => {
  const m = faceRe.exec(face.id)!;
  const still = `momentum:${m[1]}:w${m[2]}l${90 + Number(m[3] ?? 0)}`;
  return pieces.filter((piece): piece is ShapePiece => piece.kind === "shape" && piece.element === "band" && (piece.id.startsWith(`${face.id}band`) || piece.id === still));
};
const bandUnder = (pieces: readonly Piece[], face: TextPiece, t: number) => bandsOfFace(pieces, face).find((piece) => t >= piece.fromMs && t < piece.toMs);
const baselineOf = (piece: TextPiece, t: number) => evaluatePiece(piece, t).y - (piece.origin?.dy ?? 0);
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
const liveBand = (pieces: readonly Piece[], cue: number, word: number, t: number) => bandsOf(pieces, cue, word).find((piece) => t >= piece.fromMs && t < piece.toMs);

/** Whether the band's drawn edge at `t` (core plus peaks, every outline point over the ink's span) holds the ink box. */
function onBand(band: ShapePiece, ink: Box, t: number): boolean {
  const pose = evaluatePiece(band, t);
  if (!pose.visible) return false;
  const lx1 = (ink.x1 - pose.x) / pose.sx;
  const lx2 = (ink.x2 - pose.x) / pose.sx;
  const ly1 = (ink.y1 - pose.y) / pose.sy;
  const ly2 = (ink.y2 - pose.y) / pose.sy;
  const points = band.path.flatMap((cmd) => (cmd[0] === "M" || cmd[0] === "L" ? [[cmd[1], cmd[2]] as const] : []));
  const xs = points.map(([x]) => x);
  if (Math.min(...xs) > lx1 || Math.max(...xs) < lx2) return false;
  return points.every(([x, y]) => x < lx1 || x > lx2 || (y < 0 ? y <= ly1 + 0.01 : y >= ly2 - 0.01));
}

/** Words apart, each key word on its band, chevrons clear of every word, and everything in the band of the safe area. */
function checkCue(pieces: readonly Piece[], cue: SceneCue, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, measure: Measure = scriptMeasure) {
  const t = settled(cue);
  const own = pieces.filter((piece) => cueOf(piece) === cue.index);
  const words = faces(own, cue.index).map((piece) => ({ piece, b: box(piece, t, measure)! }));
  for (const [i, a] of words.entries()) for (const b of words.slice(i + 1)) expect(meets(a.b, b.b), `${a.piece.id} meets ${b.piece.id}`).toBe(false);
  for (const piece of own) {
    const b = box(piece, t, measure);
    if (!b) continue;
    expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area ${JSON.stringify(b)}`).toBe(true);
    if (piece.kind !== "shape") continue;
    // No decoration meets a word it does not carry: chevrons never, a band only its own key word.
    for (const word of words) {
      const ownBand = piece.element === "band" && piece.id.startsWith(word.piece.id.replace(/l\d+$/, ""));
      if (!ownBand) expect(meets(b, word.b), `${piece.id} meets ${word.piece.id}`).toBe(false);
    }
  }
  // Every key word's ink inside its band's core.
  for (const word of words.filter(({ piece }) => piece.fill === "#0A0A0C")) {
    const band = bandUnder(own, word.piece, t);
    expect(band, `${word.piece.id} has a band at ${t}`).toBeDefined();
    expect(onBand(band!, word.b, t), `${word.piece.id} on its band`).toBe(true);
  }
}

describe("momentum layout", () => {
  test("a key word has a row to itself in reading order; ordinary words share balanced rows", () => {
    const { cues, pieces } = build(["ready:b to:m win:h@520", "grind:h@560 beats:b talent:b", "play:b like:m a:m legend:h@620"]);
    const at = (cue: number, word: number) => centre(box(faces(pieces, cue).find((piece) => piece.id === `momentum:${cue}:w${word}`)!, settled(cues[cue]!))!);
    const base = (cue: number, word: number) => baselineOf(faces(pieces, cue).find((piece) => piece.id === `momentum:${cue}:w${word}`)!, settled(cues[cue]!));
    expect(base(0, 0)).toBeCloseTo(base(0, 1), 3);
    expect(at(0, 2).y).toBeGreaterThan(at(0, 1).y);
    expect(at(1, 0).y).toBeLessThan(at(1, 1).y);
    expect(at(2, 3).y).toBeGreaterThan(at(2, 0).y);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("text is drawn in the language's capitals, a key word dark on its band, small words in the accent", () => {
    const { pieces } = build(["ready:b to:m win:h@520"]);
    const [ready, to, win] = faces(pieces, 0);
    expect([ready!.text, to!.text, win!.text]).toEqual(["READY", "TO", "WIN"]);
    expect(ready!.fill).toBe("#FFFFFF");
    expect(to!.fill).toBe("#FFE600");
    expect(win!.fill).toBe("#0A0A0C");
    expect(bandsOf(pieces, 0, 2).length).toBeGreaterThan(3);
  });

  test("every key word of a cue gets its own band", () => {
    const { cues, pieces } = build(["we:m shot:b 384:h episodes:h@420"]);
    expect(bandsOf(pieces, 0, 2).length).toBeGreaterThan(0);
    expect(bandsOf(pieces, 0, 3).length).toBeGreaterThan(0);
    checkCue(pieces, cues[0]!);
  });

  test("a word too wide for the column breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(70 - 0.01);
    const widths = parts.map((piece) => piece.text.length);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    checkCue(pieces, cues[0]!);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("a long key word keeps its band on every part", () => {
    const { cues, pieces } = build(["it's:m CONTEMPORANEOUSNESSCONTEMPORANEOUSNESS:h@900"]);
    const parts = faces(pieces, 0).filter((piece) => piece.fill === "#0A0A0C");
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(80 - 0.01);
    checkCue(pieces, cues[0]!);
  });

  test("a long key word shortens its band's overhang and shrinks before it would break", () => {
    const { cues, pieces } = build(["so:m comfortable:h@600", "it's:m incredible:h@600"]);
    for (const cue of cues) {
      const hero = faces(pieces, cue.index).find((piece) => piece.fill === "#0A0A0C")!;
      expect(hero.id).toMatch(/:w1$/);
      expect(hero.sizePx).toBeGreaterThanOrEqual(80 - 0.01);
      checkCue(pieces, cue);
    }
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(70 - 0.01);
    checkCue(pieces, cues[0]!);
  });

  test("Devanagari: rows and the band grow to the measured ink", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Urdu runs right to left: the first word is rightmost", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:h@600 ہے:m", "میں نے آج سیکھا:b"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const t = settled(cues[1]!);
    const x = (word: number) => centre(box(pieces.find((piece) => piece.id === `momentum:1:w${word}`)!, t)!).x;
    expect(x(0)).toBeGreaterThan(x(1));
  });

  test("NFC and NFD spellings lay out the same; mixed Latin, digits and the edge demos stay apart and in the band", () => {
    const nfc = build(["café:b crème:b brûlée:h@400 déjà:b"]);
    const nfd = build(["café:b crème:b brûlée:h@400 déjà:b".normalize("NFD")]);
    const t = settled(nfc.cues[0]!);
    for (const [i, piece] of faces(nfc.pieces, 0).entries()) {
      expect(faces(nfd.pieces, 0)[i]!.text).toBe(piece.text);
      expect(box(faces(nfd.pieces, 0)[i]!, t)).toEqual(box(piece, t));
    }
    checkCue(nfc.pieces, nfc.cues[0]!);
    const mixed = build(["we:m shipped:b 384:b episodes:h@420", "in:m 2026:b we:m did:b 1,000,000:h@600"]);
    for (const cue of mixed.cues) checkCue(mixed.pieces, cue);
    for (const edge of ["long-word", "nine-words", "urdu", "one-word", "no-hero", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = momentumProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
    }
  });

  test("16:9 at twice the size, and a half-size canvas, keep the block in the safe area with the same proportions", () => {
    const { cues } = demoCues(MOMENTUM_DEMO);
    const wide = momentumProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const full = momentumProgram.build(input(cues)).pieces;
    const half = momentumProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const piece of faces(full, 2)) {
      const small = half.find((other) => other.id === piece.id) as TextPiece;
      expect(small.sizePx).toBeCloseTo(piece.sizePx / 2, 3);
    }
  });
});

describe("momentum motion", () => {
  const { cues } = demoCues(MOMENTUM_DEMO);
  const { pieces } = momentumProgram.build(input(cues));
  const piece = (id: string) => pieces.find((one) => one.id === id)!;

  test("words are opaque on their first frame, 80 ms before they are spoken, and punch in from larger", () => {
    for (const cue of cues) {
      for (const face of faces(pieces, cue.index)) {
        expect(evaluatePiece(face, face.fromMs).o).toBe(1);
      }
    }
    const win = piece("momentum:0:w2") as TextPiece;
    const word = cues[0]!.words[2]!;
    expect(win.fromMs).toBeCloseTo(word.startMs - 80, 5);
    expect(evaluatePiece(win, win.fromMs).sx).toBeGreaterThan(1.1);
  });

  test("on its first spoken frame every word is opaque, unblurred, in its slot and within 0.85-1.15 of its rest size", () => {
    const zeroLead = demoCues({ lines: MOMENTUM_DEMO.lines, options: { lead: 0, gap: 0, cueGap: 0, tail: 300 } }).cues;
    const runs: [string, SceneCue[]][] = [
      ["demo", cues], ["zero lead", zeroLead], ["fast", fastRun(0)], ["fast gap", fastRun(60)], ["staccato", staccatoRun(0)],
      ["real en", realFixtureCues("en")], ["real hi", realFixtureCues("hi")],
    ];
    let checked = 0;
    for (const [name, run] of runs) {
      for (const fps of [24, 25, 30, 60]) {
        for (const offset of [0, 7.3, 23]) {
          const shifted = run.map((cue) => ({ ...cue, startMs: cue.startMs + offset, endMs: cue.endMs + offset, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + offset, endMs: word.endMs + offset })) }));
          const built = momentumProgram.build(input(shifted, { fps, measure: name.startsWith("real") ? scriptMeasure : fakeMeasure })).pieces;
          for (const piece of built) {
            const m = faceRe.exec(piece.id);
            if (!m || piece.kind !== "text") continue;
            const cue = shifted[Number(m[1])]!;
            const word = cue.words[Number(m[2])]!;
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            if (onset >= Math.min(word.endMs, cue.endMs)) continue;
            const pose = evaluatePiece(piece, onset);
            const rest = evaluatePiece(piece, Math.min(piece.toMs, word.endMs) - 0.5);
            const at = `${name} ${fps} fps +${offset}: ${piece.id} at ${onset}`;
            expect(pose.visible && pose.o >= 0.99, at).toBe(true);
            expect(pose.blur ?? 0, at).toBe(0);
            expect(pose.sx, at).toBeGreaterThanOrEqual(0.85);
            expect(pose.sx, at).toBeLessThanOrEqual(1.15);
            expect(pose.sy, at).toBeLessThanOrEqual(1.15);
            expect(Math.abs(pose.rz ?? 0), at).toBeLessThanOrEqual(8);
            expect(Math.abs(pose.x - rest.x) + Math.abs(pose.y - rest.y), at).toBeLessThan(0.01);
            expect(piece.clip, at).toBeUndefined();
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(4000);
  }, 60_000);

  test("the band whips out ahead of its key word and keeps jittering at 12 fps while the word holds", () => {
    const word = cues[0]!.words[2]!;
    const bands = bandsOf(pieces, 0, 2);
    const first = Math.min(...bands.map((band) => band.fromMs));
    expect(first).toBeLessThan(word.startMs - 100);
    expect(first).toBeGreaterThanOrEqual(word.startMs - 140 - 0.01);
    // A fresh path every step, steps of two to three 30 fps frames.
    const paths = new Set(bands.map((band) => JSON.stringify(band.path)));
    expect(paths.size).toBe(bands.length);
    const steps = bands.slice(1, -1).map((band) => band.toMs - band.fromMs);
    for (const step of steps) expect(step).toBeGreaterThan(60);
    for (const step of steps) expect(step).toBeLessThan(110);
    // Whipping out: narrow at its start, full width once the word has settled.
    const early = box(liveBand(pieces, 0, 2, first + 20)!, first + 20)!;
    const late = box(liveBand(pieces, 0, 2, word.startMs + 300)!, word.startMs + 300)!;
    expect(early.x2 - early.x1).toBeLessThan(0.75 * (late.x2 - late.x1));
  });

  test("the key word's ink stays on the band's solid core on every frame it shows, punch included", () => {
    for (const fps of [24, 25, 30, 60]) {
      const built = momentumProgram.build(input(cues, { fps })).pieces;
      for (const cue of cues) {
        for (const face of faces(built, cue.index).filter((one) => one.fill === "#0A0A0C")) {
          for (const t of exportFrameTimes(face.fromMs, face.toMs, fps)) {
            const ink = box(face, t);
            if (!ink) continue;
            const band = bandUnder(built, face, t);
            expect(band, `${face.id} without its band at ${t} (${fps} fps)`).toBeDefined();
            expect(onBand(band!, ink, t), `${face.id} off its band at ${t} (${fps} fps)`).toBe(true);
          }
        }
      }
    }
  });

  test("chevrons slide in from the lane's edges, jolt outward with every spoken word, and go hollow", () => {
    const cue = cues[1]!;
    const lo = piece("momentum:1:chevlo") as ShapePiece;
    const li = piece("momentum:1:chevli") as ShapePiece;
    const start = lo.fromMs;
    const x = (p: Piece, t: number) => evaluatePiece(p, t).x;
    expect(x(li, start + 400)).toBeGreaterThan(x(li, start + 10) + 100);
    const word = cue.words[1]!;
    expect(x(li, word.startMs + 1)).toBeLessThan(x(li, word.startMs - 1) - 6);
    expect(evaluatePiece(lo, start + 600).o).toBeCloseTo(0.16, 2);
    expect(evaluatePiece(piece("momentum:1:chevloline"), start + 600).o).toBe(1);
  });

  test("the exit starts after the reading hold, and the next cue paints on the frame after", () => {
    const paused = demoCues({ lines: ["one:m more:b round:b", "grind:h@400"], options: { lead: 400, gap: 30, cueGap: 900, tail: 500 } }).cues;
    const built = momentumProgram.build(input(paused)).pieces;
    const spokenEnd = Math.max(...paused[0]!.words.map((word) => word.endMs));
    for (const face of faces(built, 0)) {
      const firstFading = exportFrameTimes(face.fromMs, face.toMs, 30).find((t) => evaluatePiece(face, t).o < 1)!;
      expect(firstFading).toBeGreaterThan(spokenEnd + 150);
    }
    const lastOld = Math.max(...built.filter((p) => cueOf(p) === 0).flatMap((p) => exportFrameTimes(p.fromMs, p.toMs, 30).filter((t) => box(p, t))));
    const firstNew = Math.min(...built.filter((p) => cueOf(p) === 1).flatMap((p) => exportFrameTimes(p.fromMs, p.toMs, 30).filter((t) => box(p, t))));
    expect(firstNew).toBeGreaterThan(lastOld);
  });

  test("back-to-back cues hand over with no blank frame", () => {
    for (const fps of [24, 25, 30, 60]) {
      const built = momentumProgram.build(input(cues, { fps })).pieces;
      for (const cue of cues.slice(0, -1)) {
        const next = cues[cue.index + 1]!;
        for (const t of exportFrameTimes(cue.words[0]!.startMs, next.words[0]!.startMs, fps)) {
          const ink = built.some((p) => p.kind === "text" && (cueOf(p) === cue.index || cueOf(p) === next.index) && box(p, t) && evaluatePiece(p, t).o > 0.5);
          expect(ink, `${fps} fps: no word on screen at ${t}`).toBe(true);
        }
      }
    }
  });
});

describe("momentum colours", () => {
  test("ink that cannot read falls back to the style's own colours", () => {
    const { pieces } = build(["ready:b to:m win:h@400"], undefined, { colours: { primary: "#101010", highlight: "#151515", accent: "#202020", shadow: "#000000" } });
    const [ready, to] = faces(pieces, 0);
    expect(ready!.fill).toBe("#FFFFFF");
    expect(to!.fill).toBe("#FFE600");
    expect(bandsOf(pieces, 0, 2)[0]!.fill!.colour).toBe("#39FF14");
  });

  test("a brand band and brand words that read are used as they are, the band's offset copy darkened from it", () => {
    const { pieces } = build(["ready:b to:m win:h@400"], undefined, { colours: { primary: "#E8F4FF", highlight: "#FF8A00", accent: "#7CE0FF", shadow: "#000000" } });
    const [ready, to] = faces(pieces, 0);
    expect(ready!.fill).toBe("#E8F4FF");
    expect(to!.fill).toBe("#7CE0FF");
    const band = bandsOf(pieces, 0, 2)[0]!;
    expect(band.fill!.colour).toBe("#FF8A00");
    expect(band.shadows![0]!.colour).not.toBe("#0B6B12");
  });

  test("with the band hidden the key word turns light with the dark edge", () => {
    const { pieces } = build(["ready:b to:m win:h@400"], undefined, { hidden: ["band"] });
    const win = faces(pieces, 0)[2]!;
    expect(win.fill).toBe("#FFFFFF");
    expect(win.shadows?.length).toBe(2);
  });

  test("chevrons swap their two colours cue by cue and take the user's", () => {
    const { pieces } = build(["one:b", "two:b"], undefined, { colours: { ...COLOURS, extra: { "chevron-a": "#123456" } } });
    const outer = (cue: number) => (pieces.find((p) => p.id === `momentum:${cue}:chevlo`) as ShapePiece).fill!.colour;
    expect(outer(0)).toBe("#123456");
    expect(outer(1)).toBe("#FF2FD6");
  });
});

describe("momentum frames", () => {
  test("no two pieces of different words or a chevron and a word ever touch: entrance, hold and exit", () => {
    const fixtures = [
      build(["ready:b to:m win:h@520", "one:m more:b round:b", "grind:h@560 beats:b talent:b", "never:m quit:h@480 again:b", "no:m excuses:b", "play:b like:m a:m legend:h@620"]),
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b"]),
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi"),
      { cues: demoCues(MOMENTUM_DEMO).cues, pieces: momentumProgram.build(input(demoCues(MOMENTUM_DEMO).cues)).pieces },
    ];
    /** Who a piece belongs to: a word (its face and its band) or the frame. */
    const ownerOf = (piece: Piece) => {
      const m = /^momentum:(\d+):(w\d+)/.exec(piece.id);
      return m ? `${m[1]}:${m[2]}` : `${cueOf(piece)}:frame`;
    };
    let checked = 0;
    for (const { cues, pieces } of fixtures) {
      for (const cue of cues) {
        const own = pieces.filter((piece) => cueOf(piece) === cue.index);
        const end = Math.max(...own.map((piece) => piece.toMs));
        for (const t of exportFrameTimes(cue.words[0]!.startMs - 100, end, 30)) {
          const live = own.flatMap((piece) => {
            const b = box(piece, t);
            return b ? [{ owner: ownerOf(piece), b, piece }] : [];
          });
          for (const [i, a] of live.entries()) {
            for (const other of live.slice(i + 1)) {
              if (a.owner === other.owner) continue;
              if (a.owner.endsWith("frame") && other.owner.endsWith("frame")) continue;
              checked++;
              expect(meets(a.b, other.b), `${a.piece.id} touches ${other.piece.id} at ${t}`).toBe(false);
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("a key word that paints on one frame keeps a still band under it (24, 25, 30 fps, contiguous 70-120 ms words)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on@70", "we@100 stop:h@120", "one@70 more@70 step@80", "yes:h@100", "right@90 now:h@100"];
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = momentumProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        let bare = 0;
        for (const text of built.filter((piece): piece is TextPiece => piece.kind === "text" && piece.fill === "#0A0A0C")) {
          for (const t of exportFrameTimes(text.fromMs, text.toMs, fps)) {
            const ink = box(text, t, fakeMeasure);
            if (!ink) continue;
            const band = bandUnder(built, text, t);
            if (!band || !onBand(band, ink, t)) bare++;
          }
        }
        expect(bare, `${fps} fps: key words painted off their band`).toBe(0);
      }
    }
  });

  test("a long clip at 60 fps keeps every cue within the piece budget, and pathological tokens keep all their text", () => {
    const built = momentumProgram.build(input(fastRun(60), { fps: 60, measure: fakeMeasure })).pieces;
    const count = (pieces: readonly Piece[], cue: number) => pieces.filter((piece) => cueOf(piece) === cue).reduce((sum, piece) => sum + 1 + (piece.shadows?.length ?? 0), 0);
    for (const cue of fastRun(60)) expect(count(built, cue.index) + 2 * faces(built, cue.index).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
    for (const length of [360, 1080]) {
      const token = "问".repeat(length);
      const huge = build([`${token}:b@2000`, "next:b"], "zh");
      expect(count(huge.pieces, 0) + 2 * faces(huge.pieces, 0).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      expect(faces(huge.pieces, 0).length).toBeLessThanOrEqual(10);
      expect(faces(huge.pieces, 0).map((piece) => piece.text).join("")).toBe(token);
      const hero = build([`go:b ${token}:h@3000`, "next:b"], "zh");
      expect(count(hero.pieces, 0) + 2 * faces(hero.pieces, 0).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      expect(faces(hero.pieces, 0).slice(1).map((piece) => piece.text).join("")).toBe(token);
    }
    // Several long tokens in one cue, key words and not, Latin and CJK, under every look (an outline alone keeps both template
    // shadows as shade pieces and adds the outline copy: the costliest), with the band shown and hidden.
    const cjk = "问".repeat(90);
    const latin = "pneumonoultramicroscopicsilicovolcanoconiosis";
    const cases = [
      Array.from({ length: 5 }, () => `${cjk}:h@500`).join(" "),
      Array.from({ length: 5 }, () => `${cjk}:b@500`).join(" "),
      Array.from({ length: 9 }, () => `${cjk}:b@500`).join(" "),
      Array.from({ length: 9 }, () => `${latin}:h@500`).join(" "),
      Array.from({ length: 9 }, () => `${latin}:b@500`).join(" "),
      Array.from({ length: 9 }, (_, i) => `${i % 2 ? cjk : latin}:${i % 3 ? "h" : "b"}@500`).join(" "),
      [`${"问".repeat(1080)}:h@900`, `${latin}:h@500`, `${cjk}:b@500`, "go:m", `${latin}:h@500`].join(" "),
    ];
    const LOOKS = {
      none: undefined,
      outline: { outline: { widthPx: 6, colour: "#112233" } },
      shadow: { shadow: { kind: "hard" as const, colour: "#000000" } },
      both: { outline: { widthPx: 6, colour: "#112233" }, shadow: { kind: "soft" as const, colour: "#000000" } },
    };
    for (const line of cases) {
      const { cues } = demoCues({ lines: [line, "next:b"], language: line.includes("问") ? "zh" : undefined, options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
      for (const [lookName, look] of Object.entries(LOOKS)) {
        for (const hidden of [[], ["band"]]) {
          const scene = buildCaptionScene("momentum", input(cues, { measure: fakeMeasure, hidden, ...(look ? { look } : {}) })).pieces;
          const cost = count(scene, 0);
          expect(cost, `${line.slice(0, 40)}… look ${lookName}${hidden.length ? ", band hidden" : ""}`).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
          // Every grapheme of every word is kept, in its own word's faces.
          cues[0]!.words.forEach((word, w) => {
            const own = faces(scene, 0).filter((piece) => faceRe.exec(piece.id)![2] === String(w));
            expect(own.map((piece) => piece.text).join("")).toBe(word.text.toUpperCase());
          });
        }
      }
    }
    // A long hold: the band keeps jittering but within the budget.
    const long = build(["ready:b to:m win:h@6000"]);
    expect(count(long.pieces, 0) + 2 * faces(long.pieces, 0).length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
  }, 60_000);
});

/** Key words after their cue's first word whose band whips out: it paints on two or more frames before the word's first painted
 * frame, under 0.75 of its settled width on the first of them. */
function whips(cues: readonly SceneCue[], pieces: readonly Piece[], fps: number, measure: Measure): { whipped: number; total: number } {
  let whipped = 0;
  let total = 0;
  for (const cue of cues) {
    cue.words.forEach((word, at) => {
      if (word.role !== "hero" || at === 0) return;
      const face = faces(pieces, cue.index).find((piece) => piece.id === `momentum:${cue.index}:w${at}` || piece.id === `momentum:${cue.index}:w${at}l0`);
      if (!face) return;
      total++;
      const first = exportFrameTimes(face.fromMs, face.toMs, fps).find((t) => box(face, t, measure));
      if (first === undefined) return;
      const bands = bandsOfFace(pieces, face);
      const widthAt = (t: number) => {
        const band = bands.find((piece) => t >= piece.fromMs && t < piece.toMs);
        const b = band ? box(band, t, measure) : null;
        return b ? b.x2 - b.x1 : 0;
      };
      const before = exportFrameTimes(Math.min(...bands.map((band) => band.fromMs)), first, fps).filter((t) => widthAt(t) > 1);
      const settledWidth = widthAt(Math.min(face.toMs, word.endMs) - 1);
      if (before.length >= 2 && widthAt(before[0]!) < 0.75 * settledWidth) whipped++;
    });
  }
  return { whipped, total };
}

describe("momentum real speech", () => {
  test("the band whips out ahead of every demo key word that does not open its cue, at 24, 25, 30 and 60 fps", () => {
    const { cues } = demoCues(MOMENTUM_DEMO);
    for (const fps of [24, 25, 30, 60]) {
      const counts = whips(cues, momentumProgram.build(input(cues, { fps })).pieces, fps, scriptMeasure);
      expect(counts.total).toBe(3);
      expect(counts.whipped, `${fps} fps`).toBe(3);
    }
  });

  test("real English: the band whips out ahead of the key word at every frame rate", () => {
    const cues = realFixtureCues("en");
    for (const fps of [24, 25, 30, 60]) {
      const counts = whips(cues, momentumProgram.build(input(cues, { fps })).pieces, fps, scriptMeasure);
      console.log(`momentum whip en ${fps} fps: ${counts.whipped}/${counts.total}`);
      expect(counts.whipped, `${fps} fps`).toBeGreaterThanOrEqual(WHIP_FLOOR_EN);
    }
  }, 60_000);

  for (const language of ["en", "hi"] as const) {
    test(`${language}: every key word sits on its band on its first spoken frame at 24, 25, 30 and 60 fps`, () => {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        const built = momentumProgram.build(input(cues, { fps })).pieces;
        let heroCues = 0;
        let banded = 0;
        for (const cue of cues) {
          const heroes = cue.words.flatMap((word, at) => (word.role === "hero" ? [at] : []));
          if (!heroes.length) continue;
          heroCues++;
          const ok = heroes.every((at) => {
            const bands = bandsOf(built, cue.index, at);
            const face = faces(built, cue.index).find((piece) => piece.id === `momentum:${cue.index}:w${at}` || piece.id === `momentum:${cue.index}:w${at}l0`);
            if (!face || !bands.length) return false;
            const onset = exportFrameAtOrAfter(cue.words[at]!.startMs, fps);
            const band = bandUnder(built, face, onset);
            const ink = box(face, onset);
            return band !== undefined && ink !== null && onBand(band, ink, onset);
          });
          if (ok) banded++;
        }
        expect(heroCues).toBeGreaterThan(5);
        expect(banded, `${language} ${fps} fps: ${banded}/${heroCues}`).toBe(heroCues);
      }
    }, 60_000);
  }
});
