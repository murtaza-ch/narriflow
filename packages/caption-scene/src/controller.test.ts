import { describe, expect, test } from "bun:test";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { realFixtureCues } from "./readability-support";
import { type Box, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type ShapePiece, type TextPiece } from "./scene";
import { captionColourContrast } from "@narriflow/validators";
import { CONTROLLER_DEMO, controllerProgram } from "./templates/controller";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("controller", controllerProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#FFFFFF", highlight: "#2F5BFF", accent: "#0A0E1F", shadow: "#000000" };
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: controllerProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^controller:(\d+):w(\d+)(?:l(\d+))?$/;
const faces = (pieces: readonly Piece[], cue: number) => pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && cueOf(piece) === cue);
const face = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const inside = (a: Box, b: Box) => a.x1 >= b.x1 - 0.5 && a.x2 <= b.x2 + 0.5 && a.y1 >= b.y1 - 0.5 && a.y2 <= b.y2 + 0.5;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
const isPlate = (piece: Piece) => piece.kind === "shape" && (/:bar\d+$/.test(piece.id) || /l9\d$/.test(piece.id));
const glyphOf = (pieces: readonly Piece[], cue: number) => pieces.find((piece) => piece.id === `controller:${cue}:glyph`) as ShapePiece | undefined;

/** Every word apart from every other, bar words on their plate, the glyph clear of every word, everything in the band. */
function checkCue(pieces: readonly Piece[], cue: SceneCue, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, measure: Measure = scriptMeasure) {
  const t = settled(cue);
  const own = pieces.filter((piece) => cueOf(piece) === cue.index);
  const words = faces(own, cue.index).map((piece) => ({ piece, b: box(piece, t, measure)! }));
  for (const [i, a] of words.entries()) for (const b of words.slice(i + 1)) expect(meets(a.b, b.b), `${a.piece.id} "${a.piece.text}" meets ${b.piece.id} "${b.piece.text}"`).toBe(false);
  const plates = own.filter(isPlate).map((piece) => box(piece, t, measure)!).filter(Boolean);
  const glyph = glyphOf(own, cue.index);
  const glyphBox = glyph ? box(glyph, t, measure) : null;
  for (const { piece, b } of words) {
    if (glyphBox) expect(meets(glyphBox, b), `glyph over ${piece.id}`).toBe(false);
    if (!piece.stroke && plates.length) {
      expect(plates.some((plate) => inside(b, plate)), `${piece.id} "${piece.text}" inside its plate`).toBe(true);
    }
  }
  for (const piece of own) {
    const b = box(piece, t, measure);
    if (b) expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area`).toBe(true);
  }
}

describe("controller layout", () => {
  test("rows follow reading order: words, then the pixel key word with its glyph, then the bar", () => {
    const { cues, pieces } = build(["stop:b waiting:b ready:h@500 is:m a:m myth:b", "fear:h@470 is:m just:m noise:b"]);
    const t0 = settled(cues[0]!);
    const y = (cue: number, word: number, t: number) => centre(box(face(pieces, `controller:${cue}:w${word}`), t)!).y;
    expect(y(0, 0, t0)).toBeLessThan(y(0, 2, t0));
    expect(y(0, 2, t0)).toBeLessThan(y(0, 3, t0));
    expect((face(pieces, "controller:0:w2") as TextPiece).face).toBe("Silkscreen Bold");
    expect((face(pieces, "controller:0:w4") as TextPiece).face).toBe("Archivo Expanded Regular");
    expect((face(pieces, "controller:0:w5") as TextPiece).face).toBe("Archivo Expanded ExtraBold");
    // Prefaced: the glyph sits before the key word; opening the cue: after it.
    const g0 = centre(box(glyphOf(pieces, 0)!, t0)!).x;
    expect(g0).toBeLessThan(centre(box(face(pieces, "controller:0:w2"), t0)!).x);
    const t1 = settled(cues[1]!);
    expect(centre(box(glyphOf(pieces, 1)!, t1)!).x).toBeGreaterThan(centre(box(face(pieces, "controller:1:w0"), t1)!).x);
    expect(y(1, 0, t1)).toBeLessThan(y(1, 1, t1));
    // Flush left inside the block: the bar's left edge is the first row's.
    const plate = box(pieces.find((piece) => piece.id === "controller:0:bar2")!, t0)!;
    expect(Math.abs(plate.x1 - (box(face(pieces, "controller:0:w0"), t0)!.x1))).toBeLessThan(8);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a cue without a key word stacks in at least two rows with the glyph after the first", () => {
    const { cues, pieces } = build(["no:b excuses:b", "play:b it:m like:m you:b mean:b it:m"]);
    for (const cue of cues) {
      const t = settled(cue);
      const ys = new Set(faces(pieces, cue.index).map((piece) => Math.round(centre(box(piece, t)!).y / 10)));
      expect(ys.size).toBeGreaterThanOrEqual(2);
      const glyph = box(glyphOf(pieces, cue.index)!, t)!;
      const first = faces(pieces, cue.index).filter((piece) => Math.abs(centre(box(piece, t)!).y - centre(glyph).y) < 40);
      expect(first.length).toBeGreaterThan(0);
      expect(glyph.x1).toBeGreaterThan(Math.max(...first.map((piece) => box(piece, t)!.x2)));
      checkCue(pieces, cue);
    }
  });

  test("only the first key word is the pixel word; later key words are heavy words on the bar", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:h episodes:h@420"]);
    expect((face(pieces, "controller:0:w2") as TextPiece).face).toBe("Silkscreen Bold");
    expect((face(pieces, "controller:0:w3") as TextPiece).face).toBe("Archivo Expanded ExtraBold");
    checkCue(pieces, cues[0]!);
  });

  test("a word too wide for its row breaks into even parts that keep the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(50 - 0.01);
    const widths = parts.map((piece) => piece.text.length);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    checkCue(pieces, cues[0]!);
    const hero = build(["it's:m CONTEMPORANEOUSNESS:h@600 now:b"]);
    const heroParts = faces(hero.pieces, 0).filter((piece) => piece.face === "Silkscreen Bold");
    for (const part of heroParts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    checkCue(hero.pieces, hero.cues[0]!);
    const hindi = build(["अविश्वसनीयरूपसेलंबाशब्दजोकभीनहींटूटताहैबिल्कुलभी:h@900"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps by grapheme, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(50 - 0.01);
    checkCue(pieces, cues[0]!);
  });

  test("Devanagari: rows and the bar plate grow to the measured ink, and the cue stays in the band", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420 और:m अगर:b", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Urdu runs right to left: flush right, first word rightmost, the bar grows from the right, the glyph mirrors", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:h@600 ہے:m اور:b", "بہت:b اچھا:b ہے:m"], "ur");
    for (const cue of cues) checkCue(pieces, cue);
    const t = settled(cues[0]!);
    const at = (word: number) => box(face(pieces, `controller:0:w${word}`), t)!;
    expect(centre(at(0)).x).toBeGreaterThan(centre(at(1)).x);
    expect(Math.abs(at(0).x2 - box(pieces.find((piece) => piece.id === "controller:0:bar2")!, t)!.x2)).toBeLessThan(8);
    // Prefaced key word: the glyph is on its reading start (right) side.
    expect(centre(box(glyphOf(pieces, 0)!, t)!).x).toBeGreaterThan(centre(at(2)).x);
    // The bar's reveal edge travels leftward: its clip's left edge steps down at each word.
    const plate = pieces.find((piece) => piece.id === "controller:0:bar2")!;
    const edges = plate.clip!.x1.map((frame) => frame[1]);
    expect(edges[0]!).toBeGreaterThan(edges.at(-1)!);
    // The no-key-word cue: the glyph after the first row, on its left.
    const t1 = settled(cues[1]!);
    expect(centre(box(glyphOf(pieces, 1)!, t1)!).x).toBeLessThan(centre(box(face(pieces, "controller:1:w0"), t1)!).x);
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay inside the band without overlap", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkCue(pieces, cue);
    const nfd = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b".normalize("NFD")]);
    const ids = (list: readonly Piece[]) => faces(list, 1).map((piece) => [piece.text, box(piece, settled(cues[1]!))]);
    expect(ids(nfd.pieces)).toEqual(ids(pieces));
    for (const edge of ["one-word", "nine-words", "long-word", "no-hero", "urdu", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = controllerProgram.build(input(demo.cues)).pieces;
      if (edge !== "two-speakers") for (const cue of demo.cues) checkCue(built, cue);
      for (const cue of demo.cues) expect(faces(built, cue.index).length).toBeGreaterThanOrEqual(cue.words.length);
    }
  });

  test("16:9 at twice the size keeps everything in the safe area; a half-size canvas is the 1080 layout halved", () => {
    const { cues } = demoCues(CONTROLLER_DEMO);
    const built = controllerProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(built, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const full = controllerProgram.build(input(cues)).pieces;
    const half = controllerProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const cue of cues) {
      const t = settled(cue);
      for (const piece of faces(full, cue.index)) {
        const a = box(piece, t)!;
        const b = box(half.find((other) => other.id === piece.id)!, t)!;
        expect(b.x1).toBeCloseTo(a.x1 / 2, 0);
        expect(b.y2).toBeCloseTo(a.y2 / 2, 0);
      }
    }
  });
});

describe("controller motion", () => {
  const { cues } = demoCues(CONTROLLER_DEMO);
  const { pieces } = controllerProgram.build(input(cues));

  test("grotesk and bar words rise into place at full opacity, readable on their first frame", () => {
    const stop = face(pieces, "controller:0:w0") as TextPiece;
    expect(evaluatePiece(stop, stop.fromMs).y - evaluatePiece(stop, stop.fromMs + 300).y).toBeCloseTo(18, 0);
    const myth = face(pieces, "controller:0:w5") as TextPiece;
    expect(evaluatePiece(myth, myth.fromMs).y - evaluatePiece(myth, myth.fromMs + 300).y).toBeCloseTo(20, 0);
    for (const cue of cues) for (const piece of faces(pieces, cue.index)) expect(evaluatePiece(piece, piece.fromMs).o).toBe(1);
  });

  test("a prefaced key word builds by hard row steps before its onset and is whole on the onset frame; one that opens its cue is whole from its first frame", () => {
    const ready = face(pieces, "controller:0:w2") as TextPiece;
    const onset = exportFrameAtOrAfter(cues[0]!.words[2]!.startMs, 30);
    const before = exportFrameTimes(ready.fromMs, onset, 30);
    expect(before.length).toBeGreaterThanOrEqual(2);
    const whole = pieceBounds({ ...ready, clip: undefined }, onset, scriptMeasure)!;
    const heights = before.map((t) => pieceBounds(ready, t, scriptMeasure)!.y2);
    for (const [i, h] of heights.entries()) {
      expect(h).toBeLessThan(whole.y2 - 1);
      if (i) expect(h).toBeGreaterThan(heights[i - 1]!);
    }
    expect(pieceBounds(ready, onset, scriptMeasure)).toEqual(whole);
    const fear = face(pieces, "controller:2:w0") as TextPiece;
    expect(fear.clip).toBeUndefined();
  });

  test("the blue fill climbs from the bottom in rows on painted frames and covers the key word within 350 ms", () => {
    const fill = face(pieces, "controller:2:w0fill") as TextPiece;
    const start = cues[2]!.words[0]!.startMs;
    const done = exportFrameAtOrAfter(start + 350, 30);
    const tops = exportFrameTimes(fill.fromMs, done + 1, 30).map((t) => pieceBounds(fill, t, scriptMeasure)!.y1);
    for (const [i, top] of tops.entries()) if (i) expect(top).toBeLessThanOrEqual(tops[i - 1]!);
    expect(new Set(tops.map(Math.round)).size).toBeGreaterThanOrEqual(4);
    const whole = pieceBounds({ ...fill, clip: undefined }, done, scriptMeasure)!;
    expect(pieceBounds(fill, done, scriptMeasure)).toEqual(whole);
  });

  test("the bar grows one word at a time, on each word's first frame", () => {
    const plate = face(pieces, "controller:0:bar2") as ShapePiece;
    for (const at of [3, 4]) {
      const word = face(pieces, `controller:0:w${at}`) as TextPiece;
      const t = word.fromMs;
      const reveal = pieceBounds(plate, t, scriptMeasure)!;
      expect(reveal.x2).toBeGreaterThan(box(word, t + 300)!.x2);
      const next = face(pieces, `controller:0:w${at + 1}`) as TextPiece;
      // The sample's step: the word's right edge plus the bar's end padding (26 px), short of the next word's ink.
      expect(reveal.x2).toBeLessThan(box(next, next.fromMs + 300)!.x1 + 10);
    }
  });

  test("the glyph pops with a spring and a quarter turn, settled within 260 ms; it is dropped when it cannot stay 167 ms", () => {
    const glyph = glyphOf(pieces, 0)!;
    const at = glyph.fromMs;
    expect(evaluatePiece(glyph, at).sx).toBeLessThan(0.1);
    expect(Math.abs(evaluatePiece(glyph, at).rz)).toBeGreaterThan(60);
    expect(Math.max(...exportFrameTimes(at, at + 260, 30).map((t) => evaluatePiece(glyph, t).sx))).toBeGreaterThan(1.05);
    expect(evaluatePiece(glyph, at + 270).sx).toBeCloseTo(1, 2);
    expect(evaluatePiece(glyph, at + 270).rz).toBeCloseTo(0, 1);
    const short = demoCues({ lines: ["go:h@50", "next:b"], options: { lead: 400, gap: 0, cueGap: 0, tail: 40 } }).cues;
    expect(glyphOf(controllerProgram.build(input(short)).pieces, 0)).toBeUndefined();
  });

  test("the exit is a two-frame sideways jolt at full opacity after the reading hold, then a cut", () => {
    const paused = demoCues({ lines: ["stop:b waiting:b ready:h@400 is:m a:m myth:b", "now:h@400"], options: { lead: 400, gap: 30, cueGap: 900, tail: 500 } }).cues;
    const built = controllerProgram.build(input(paused)).pieces;
    const spokenEnd = Math.max(...paused[0]!.words.map((word) => word.endMs));
    const own = built.filter((piece) => cueOf(piece) === 0);
    const end = Math.max(...own.map((piece) => piece.toMs));
    const frames = exportFrameTimes(spokenEnd, end, 30);
    const stop = face(built, "controller:0:w0") as TextPiece;
    const rest = evaluatePiece(stop, spokenEnd).x;
    const moved = frames.filter((t) => Math.abs(evaluatePiece(stop, t).x - rest) > 0.5);
    expect(moved.length).toBe(2);
    expect(evaluatePiece(stop, moved[0]!).x - rest).toBeCloseTo(7, 1);
    expect(evaluatePiece(stop, moved[1]!).x - rest).toBeCloseTo(-7, 1);
    expect(moved[0]!).toBeGreaterThan(spokenEnd + 150);
    for (const piece of own) for (const t of frames) if (box(piece, t)) expect(evaluatePiece(piece, t).o).toBe(1);
  });
});

describe("controller colours", () => {
  test("words that cannot read on their edge fall back to the style's own colours; a bar the text cannot read on too", () => {
    const { pieces } = build(["one:b more:b round:h@400 now:b"], undefined, { colours: { primary: "#202020", highlight: "#E8E8E8", accent: "#101010", shadow: "#000000" } });
    const word = face(pieces, "controller:0:w0") as TextPiece;
    expect(word.fill).toBe("#FFFFFF");
    expect(word.stroke!.colour).toBe("#0A0E1F");
    expect((face(pieces, "controller:0:bar2") as ShapePiece).fill!.colour).toBe("#2F5BFF");
    // The words fall back, and a blue they can read on stays.
    const dark = build(["one:b more:b round:h@400 now:b"], undefined, { colours: { primary: "#202020", highlight: "#7A1FA2", accent: "#101010", shadow: "#000000" } });
    expect((face(dark.pieces, "controller:0:bar2") as ShapePiece).fill!.colour).toBe("#7A1FA2");
  });

  test("a brand blue that reads with the words is used as it is, on the bar, the fill and the glyph", () => {
    const { pieces } = build(["one:b more:b round:h@400 now:b"], undefined, { colours: { ...COLOURS, highlight: "#C2185B" } });
    expect((face(pieces, "controller:0:bar2") as ShapePiece).fill!.colour).toBe("#C2185B");
    expect((face(pieces, "controller:0:w2fill") as TextPiece).fill).toBe("#C2185B");
    expect((face(pieces, "controller:0:glyph") as ShapePiece).fill!.colour).toBe("#C2185B");
  });

  test("bar words read as drawn with the bar shown and hidden, when the blue and the edge are validated apart (#555555 words, #FFFFFF edge)", () => {
    const colours = { primary: "#555555", highlight: "#555555", accent: "#FFFFFF", shadow: "#000000" };
    for (const hidden of [[], ["bar"]]) {
      const { pieces } = build(["one:b more:b round:h@400 now:b"], undefined, { colours, hidden });
      const now = face(pieces, "controller:0:w3") as TextPiece;
      const plate = pieces.find((piece) => piece.id === "controller:0:bar2") as ShapePiece;
      const ground = hidden.length ? now.stroke!.colour : plate.fill!.colour;
      expect(captionColourContrast(now.fill, ground), `${now.fill} on ${ground} (bar ${hidden.length ? "hidden" : "shown"})`).toBeGreaterThanOrEqual(3);
      if (hidden.length) expect(now.fill).toBe("#555555");
    }
  });

  test("without the bar, its words take the grotesk edge and shadow", () => {
    const { pieces } = build(["one:b more:b round:h@400 now:b"], undefined, { hidden: ["bar"] });
    const now = face(pieces, "controller:0:w3") as TextPiece;
    expect(now.stroke?.colour).toBe("#0A0E1F");
    expect(now.shadows?.length).toBe(1);
  });
});

describe("controller review checks", () => {
  /** The word a piece belongs to (`<cue>:<word>`), decorations of the cue aside. */
  const wordOf = (piece: Piece) => {
    const m = /^controller:(\d+):w(\d+)/.exec(piece.id);
    return m ? `${m[1]}:${m[2]}` : null;
  };

  test("no word touches another word, the glyph or another word's plate on any frame: entrance, hold and exit", () => {
    const fixtures = [
      build(["stop:b waiting:b ready:h@500 is:m a:m myth:b", "play:b it:m like:m you:b mean:b it:m", "fear:h@470 is:m just:m noise:b", "one:b more:b round:h@520"]),
      build(["display:b glare:b बहुत:h@420 और:m अगर:b", "और:m अगर:b इसे:m सीधा:h@400"], "hi"),
      build(["یہ:m بہت:b اچھا:h@600 ہے:m اور:b"], "ur"),
      { cues: demoCues(CONTROLLER_DEMO).cues, pieces: controllerProgram.build(input(demoCues(CONTROLLER_DEMO).cues)).pieces },
    ];
    let checked = 0;
    for (const { cues, pieces } of fixtures) {
      for (const cue of cues) {
        const own = pieces.filter((piece) => cueOf(piece) === cue.index && (faceRe.test(piece.id) || /:glyph$/.test(piece.id)));
        const end = Math.max(...own.map((piece) => piece.toMs));
        for (const t of exportFrameTimes(cue.words[0]!.startMs - 100, end, 30)) {
          const live = own.flatMap((piece) => {
            const b = box(piece, t);
            return b ? [{ key: wordOf(piece) ?? piece.id, b, id: piece.id }] : [];
          });
          for (const [i, a] of live.entries()) {
            for (const other of live.slice(i + 1)) {
              if (a.key === other.key) continue;
              checked++;
              expect(meets(a.b, other.b), `${a.id} touches ${other.id} at ${t}`).toBe(false);
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("a bar word that paints on one frame keeps its plate under it (24, 25 and 30 fps, contiguous 70-120 ms words)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100 now@70", "go:h@70 on@70", "we@100 stop:h@120 it@70", "one@70 more@70 step@80", "yes:h@100 sir@70", "right@90 now:h@100 ok@80"];
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = controllerProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        let bare = 0;
        let barWords = 0;
        for (const text of built.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && !piece.stroke)) {
          barWords++;
          for (const t of exportFrameTimes(text.fromMs, text.toMs, fps)) {
            const ink = box(text, t, fakeMeasure);
            if (!ink) continue;
            const under = built.some((piece) => isPlate(piece) && cueOf(piece) === cueOf(text) && piece.z < text.z && (() => {
              const b = box(piece, t, fakeMeasure);
              return b !== null && inside(ink, b);
            })());
            if (!under) bare++;
          }
        }
        expect(bare, `${fps} fps: bar words painted without their plate`).toBe(0);
        if (run.length === lines.length) expect(barWords).toBeGreaterThan(0);
      }
    }
  });

  test("a long clip at speed keeps every cue in the band; pathological tokens keep their text within the piece budget", () => {
    const run = fastRun(60);
    const built = controllerProgram.build(input(run, { measure: fakeMeasure })).pieces;
    for (const cue of run) checkCue(built, cue, undefined, fakeMeasure);
    const han = "我们今天要讨论的是一个非常重要的问题".repeat(5);
    const cjk = build([`${han}:h@1400`], "zh");
    expect(faces(cjk.pieces, 0).map((piece) => piece.text).join("")).toBe(han);
    for (const part of faces(cjk.pieces, 0)) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    for (const length of [360, 1080]) {
      const token = "问".repeat(length);
      for (const line of [`${token}:b@2000`, `go:h ${token}:b@2000`, `a:b b:b c:b d:b e:b f:b g:b h:b ${token}:b@2000`]) {
        const huge = build([line, "next:b"], "zh");
        const own = huge.pieces.filter((piece) => cueOf(piece) === 0);
        expect(own.length + faces(huge.pieces, 0).length * 2).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
        expect(faces(huge.pieces, 0).map((piece) => piece.text).join("").endsWith(token)).toBe(true);
      }
    }
  });

  test("real speech: every key-word cue builds or shows its pixel word, fills blue and pops its glyph (English and Hindi, 24-60 fps)", () => {
    const counts: string[] = [];
    for (const language of ["en", "hi"] as const) {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        const built = controllerProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const keyCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero"));
        const filled = keyCues.filter((cue) => built.some((piece) => cueOf(piece) === cue.index && /fill$/.test(piece.id)));
        const glyphs = keyCues.filter((cue) => glyphOf(built, cue.index));
        const pixel = keyCues.filter((cue) => faces(built, cue.index).some((piece) => piece.face === "Silkscreen Bold"));
        counts.push(`${language} ${fps}: pixel ${pixel.length}/${keyCues.length}, fill ${filled.length}/${keyCues.length}, glyph ${glyphs.length}/${keyCues.length}`);
        expect(pixel.length).toBe(keyCues.length);
        expect(filled.length).toBeGreaterThanOrEqual(keyCues.length - 2);
        expect(glyphs.length).toBeGreaterThanOrEqual(keyCues.length - 2);
      }
    }
    console.log(counts.join("\n"));
  });
});
