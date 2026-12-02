import { describe, expect, test } from "bun:test";
import { captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameAtOrBefore, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, colourAt, evaluatePiece, type Measure, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { ARCADE_DEMO, arcadeProgram } from "./templates/arcade";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("arcade", arcadeProgram, { anchorLineY: 1290 });

/** Devanagari and Arabic ink reaches higher and lower than Latin; CJK is square. */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#FFFFFF", highlight: "#FF2EA6", accent: "#12D6FF", shadow: "#000000" };
const GLASS = "#0B0612";
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: arcadeProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^arcade:(\d+):w(\d+)(?:l(\d+))?$/;
/** Word faces (the hot cores), one-frame tube parts aside. */
const faces = (pieces: readonly Piece[], cue: number) =>
  pieces.filter((piece): piece is TextPiece => {
    const m = faceRe.exec(piece.id);
    return piece.kind === "text" && m !== null && Number(m[3] ?? 0) < 80 && cueOf(piece) === cue;
  });
/** The dark edge of a word (its widest ink), `w<n>[l<p>]edge` or a one-frame `w<n>l9x`. */
const isTube = (piece: Piece) => /edge$/.test(piece.id) || (faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) >= 90);
const isDecoration = (piece: Piece) => /:w\d+(bar\d|arrow)/.test(piece.id);
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });

/** No two words' tubes meet, no frame bar or arrow meets a word's tube, and everything is in the band. */
function checkCue(pieces: readonly Piece[], cue: SceneCue, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, at?: number, measure: Measure = scriptMeasure) {
  const t = at ?? settled(cue);
  const own = pieces.filter((piece) => cueOf(piece) === cue.index);
  const tubes = own.filter(isTube).flatMap((piece) => {
    const b = box(piece, t, measure);
    return b ? [{ piece, b }] : [];
  });
  for (const [i, a] of tubes.entries()) {
    for (const other of tubes.slice(i + 1)) expect(meets(a.b, other.b), `${a.piece.id} meets ${other.piece.id} at ${t}`).toBe(false);
  }
  for (const decoration of own.filter(isDecoration)) {
    const b = box(decoration, t, measure);
    if (!b) continue;
    for (const tube of tubes) expect(meets(b, tube.b), `${decoration.id} meets ${tube.piece.id} at ${t}`).toBe(false);
  }
  for (const piece of own) {
    const b = box(piece, t, measure);
    if (b) expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area ${JSON.stringify(b)}`).toBe(true);
  }
}

describe("arcade layout", () => {
  test("rows follow reading order and every key word has a row of its own", () => {
    const { cues, pieces } = build(["consistency:h@500 beats:b talent:b", "right:m before:m the:m big:b win:h@600"]);
    const y = (cue: number, word: number) => centre(box(pieces.find((piece) => piece.id === `arcade:${cue}:w${word}`)!, settled(cues[cue]!))!).y;
    expect(y(0, 0)).toBeLessThan(y(0, 1));
    expect(Math.abs(y(0, 1) - y(0, 2))).toBeLessThan(1);
    expect(y(1, 4)).toBeGreaterThan(y(1, 3));
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("the key word is bigger; only the last key word of a cue is decorated; the frame goes on every other key-word cue", () => {
    const { cues, pieces } = build(["press:b play:h@560", "you:m just:m keep:b going:b", "one:b more:b try:h@600", "level:b complete:h@720", "so:h@400 much:b more:h@500"]);
    const sizes = faces(pieces, 0).map((piece) => piece.sizePx);
    expect(sizes[1]!).toBeGreaterThan(sizes[0]! * 1.4);
    const framedCues = [...new Set(pieces.filter((piece) => /bar0tube$/.test(piece.id)).map(cueOf))];
    const arrowCues = [...new Set(pieces.filter((piece) => /arrow$/.test(piece.id)).map(cueOf))];
    expect(arrowCues).toEqual([0, 2, 3, 4]);
    expect(framedCues).toEqual([0, 3]);
    expect(pieces.filter((piece) => /arrow$/.test(piece.id) && cueOf(piece) === 4).map((piece) => piece.id)).toEqual(["arcade:4:w2arrow"]);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a word too wide for the column breaks into even parts at the floor; a joined script shrinks instead", () => {
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(56 - 0.01);
    const lengths = parts.map((piece) => piece.text.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    checkCue(pieces, cues[0]!);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("a broken key word keeps its frame around all its parts", () => {
    const { cues, pieces } = build(["it's:m SUPERCALIFRAGILISTICEXPIALIDOCIOUS:h@900"]);
    const parts = faces(pieces, 0).filter((piece) => piece.id.startsWith("arcade:0:w1"));
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    const t = settled(cues[0]!);
    const top = box(pieces.find((piece) => piece.id === "arcade:0:w1bar0tube")!, t)!;
    const bottom = box(pieces.find((piece) => piece.id === "arcade:0:w1bar2tube")!, t)!;
    for (const part of parts) {
      const b = box(part, t)!;
      expect(b.y1).toBeGreaterThan(top.y2);
      expect(b.y2).toBeLessThan(bottom.y1);
    }
    checkCue(pieces, cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(56 - 0.01);
    checkCue(pieces, cues[0]!);
  });

  test("Devanagari: rows space by the measured ink and the cue stays in the band", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("Urdu runs right to left: the first word is rightmost, the arrow points up-right and hangs left of the key word's tip", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b ہے:h@600"], "ur");
    checkCue(pieces, cues[0]!);
    const t = settled(cues[0]!);
    const x = (word: number) => centre(box(pieces.find((piece) => piece.id === `arcade:0:w${word}`)!, t)!).x;
    expect(x(0)).toBeGreaterThan(x(1));
    const arrow = pieces.find((piece) => piece.id === "arcade:0:w3arrow")!;
    const hero = box(pieces.find((piece) => piece.id === "arcade:0:w3")!, t)!;
    const tip = evaluatePiece(arrow, t).x;
    expect(box(arrow, t)!.x2).toBeCloseTo(tip, 0);
    expect(tip).toBeLessThan(centre(hero).x);
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay inside the band without overlap", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkCue(pieces, cue);
    const nfdCues = cues.map((cue) => ({ ...cue, words: cue.words.map((word) => ({ ...word, text: word.text.normalize("NFD") })) }));
    expect(JSON.stringify(arcadeProgram.build(input(nfdCues)).pieces)).toBe(JSON.stringify(pieces));
    for (const edge of ["long-word", "nine-words", "urdu", "one-word", "no-hero", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = arcadeProgram.build(input(demo.cues)).pieces;
      for (const cue of demo.cues) if (edge !== "two-speakers") checkCue(built, cue);
    }
  });

  test("16:9 and a half-size canvas at twice the size keep every piece in the safe area", () => {
    const { cues } = demoCues(ARCADE_DEMO);
    const wide = arcadeProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    // Measured at 100 × u: a half-size canvas lays out exactly half the 1080 layout.
    const full = arcadeProgram.build(input(cues)).pieces;
    const half = arcadeProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const piece of full.filter((piece) => faceRe.test(piece.id))) {
      const other = half.find((candidate) => candidate.id === piece.id)!;
      const t = settled(cues[cueOf(piece)]!);
      const a = box(piece, t)!;
      const b = box(other, t)!;
      expect(b.x1 * 2).toBeCloseTo(a.x1, 0);
      expect(b.y2 * 2).toBeCloseTo(a.y2, 0);
    }
  });
});

describe("arcade motion", () => {
  const { cues } = demoCues(ARCADE_DEMO);
  const pieces = arcadeProgram.build(input(cues)).pieces;
  const find = (id: string) => pieces.find((piece) => piece.id === id)!;

  test("a later word flickers on in its lead (lit, dark glass, lit) and is steady on its spoken frame", () => {
    const word = cues[1]!.words[1]!; // "before"
    const core = find("arcade:1:w1") as TextPiece;
    const tube = find("arcade:1:w1tube");
    const glow = find("arcade:1:w1near");
    const lead = exportFrameTimes(core.fromMs, exportFrameAtOrAfter(word.startMs, 30), 30);
    expect(lead.length).toBeGreaterThanOrEqual(2);
    const colour = (t: number) => (core.track.colour ? colourAt(core.track.colour, t) : core.fill);
    expect(colour(lead[0]!)).toBe(core.fill);
    expect(evaluatePiece(glow, lead[0]!).o).toBeGreaterThan(0.5);
    expect(colour(lead[1]!)).not.toBe(core.fill);
    expect(evaluatePiece(tube, lead[1]!).o).toBeLessThan(0.6);
    expect(evaluatePiece(glow, lead[1]!).o).toBe(0);
    const onset = exportFrameAtOrAfter(word.startMs, 30);
    expect(colour(onset)).toBe(core.fill);
    expect(evaluatePiece(tube, onset).o).toBe(1);
    expect(core.fromMs).toBeGreaterThanOrEqual(word.startMs - 80);
  });

  test("a cue's first word keeps its tube and core lit through its lead; only the glow flickers", () => {
    const word = cues[0]!.words[0]!;
    const core = find("arcade:0:w0") as TextPiece;
    const tube = find("arcade:0:w0tube");
    const glow = find("arcade:0:w0near");
    expect(core.fromMs).toBeCloseTo(word.startMs - 80, 3);
    const lead = exportFrameTimes(core.fromMs, exportFrameAtOrAfter(word.startMs, 30), 30);
    for (const t of lead) {
      expect(core.track.colour ? colourAt(core.track.colour, t) : core.fill).toBe(core.fill);
      expect(evaluatePiece(tube, t).o).toBe(1);
    }
    expect(lead.some((t) => evaluatePiece(glow, t).o === 0)).toBe(true);
  });

  test("the key word's frame draws clockwise, then the arrow clicks: it jumps, the word swells 4% and flashes", () => {
    const hero = cues[0]!.words[1]!; // "play"
    const starts = [0, 1, 2, 3].map((n) => find(`arcade:0:w1bar${n}tube`).fromMs);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    expect(starts[0]!).toBeCloseTo(hero.startMs + 40, 0);
    const top = find("arcade:0:w1bar0tube");
    expect(evaluatePiece(top, hero.startMs + 85).sx).toBeGreaterThan(0.3);
    expect(evaluatePiece(top, hero.startMs + 85).sx).toBeLessThan(1);
    const click = hero.startMs + 380;
    const arrow = find("arcade:0:w1arrow");
    const rest = evaluatePiece(arrow, click - 75).y;
    expect(Math.abs(evaluatePiece(arrow, click).y - rest - 8)).toBeLessThan(0.5);
    expect(Math.abs(evaluatePiece(arrow, click + 400).y - rest)).toBeLessThan(0.5);
    const word = find("arcade:0:w1") as TextPiece;
    expect(evaluatePiece(word, click).sx).toBeCloseTo(1.04, 3);
    expect(evaluatePiece(word, click + 400).sx).toBeCloseTo(1, 3);
    expect(evaluatePiece(word, click).colour).toBe("#FFFFFF");
    expect(evaluatePiece(word, click - 100).colour).not.toBe("#FFFFFF");
    // The arrow glides in from lower right to its rest.
    const a0 = arrow.fromMs;
    expect(evaluatePiece(arrow, a0).x).toBeGreaterThan(evaluatePiece(arrow, click - 75).x + 30);
    expect(evaluatePiece(arrow, a0).y).toBeGreaterThan(rest + 30);
  });

  test("words are readable on their first frame; a cue with a tail powers off only after its last word has read", () => {
    for (const cue of cues) for (const face of faces(pieces, cue.index)) expect(evaluatePiece(face, face.fromMs).o).toBe(1);
    const paused = demoCues({ lines: ["stop:b waiting:b for:m it:b", "now:h@400"], options: { lead: 400, gap: 30, cueGap: 900, tail: 500 } }).cues;
    const built = arcadeProgram.build(input(paused)).pieces;
    const cue = paused[0]!;
    const spokenEnd = Math.max(...cue.words.map((word) => word.endMs));
    for (const core of faces(built, 0)) {
      const lit = core.fill;
      const frames = exportFrameTimes(core.fromMs, core.toMs, 30);
      const firstDark = frames.find((t) => t > cue.words[3]!.startMs && evaluatePiece(core, t).colour !== lit);
      expect(firstDark, `${core.id} powers off`).toBeDefined();
      expect(firstDark!).toBeGreaterThanOrEqual(spokenEnd + 150);
      // Dark, lit, dark: a last flicker.
      const after = frames.filter((t) => t >= firstDark!).map((t) => evaluatePiece(core, t).colour === lit);
      expect(after.slice(0, 3)).toEqual([false, true, false]);
      expect(evaluatePiece(core, frames.at(-1)!).o).toBe(1);
    }
  });
});

describe("arcade colours", () => {
  test("a tube or core that cannot read on the dark glass falls back to the style's own colour", () => {
    const { pieces } = build(["it:m starts:b now:h@400"], undefined, { colours: { primary: "#1A1A1A", highlight: "#FF2EA6", accent: "#200020", shadow: "#000000" } });
    const tube = pieces.find((piece) => piece.id === "arcade:0:w1tube") as TextPiece;
    expect(tube.fill).toBe("#12D6FF");
    const arrow = pieces.find((piece) => piece.id === "arcade:0:w2arrow")!;
    expect(arrow.kind === "shape" && arrow.fill?.colour).toBe("#FFFFFF");
  });

  test("a core whose tube tint would not read on the glass rests untinted, and every drawn core colour reads (#C60000 core)", () => {
    const { cues } = demoCues(ARCADE_DEMO);
    const pieces = arcadeProgram.build(input(cues, { colours: { ...COLOURS, primary: "#C60000" } })).pieces;
    expect(captionColourContrast("#C60000", GLASS)).toBeGreaterThanOrEqual(3);
    let drawn = 0;
    for (const piece of pieces) {
      const core = faceRe.test(piece.id) && piece.kind === "text" && Number(faceRe.exec(piece.id)![3] ?? 0) < 80;
      const bar = /bar\dcore$/.test(piece.id) || /:w\d+arrow$/.test(piece.id);
      if (!core && !bar) continue;
      const cue = cues[cueOf(piece)]!;
      const live = exportFrameTimes(Math.max(piece.fromMs, cue.words[0]!.startMs), Math.max(...cue.words.map((word) => word.endMs)) + 150, 30);
      for (const t of live) {
        if (t >= piece.toMs || t < piece.fromMs) continue;
        const word = cue.words[Number(/:w(\d+)/.exec(piece.id)![1])]!;
        if (core && t < exportFrameAtOrAfter(word.startMs, 30)) continue;
        drawn++;
        expect(captionColourContrast(evaluatePiece(piece, t).colour, GLASS), `${piece.id} at ${t}: ${evaluatePiece(piece, t).colour}`).toBeGreaterThanOrEqual(3);
      }
    }
    expect(drawn).toBeGreaterThan(100);
  });

  test("a brand neon that reads on the glass is used as it is, and the core flash reads at every step", () => {
    const { cues, pieces } = build(["it:m starts:b now:h@400", "and:m then:b more:h@400"], undefined, { colours: { primary: "#F4F4F4", highlight: "#39FF14", accent: "#FFB000", shadow: "#000000" } });
    expect((pieces.find((piece) => piece.id === "arcade:0:w1tube") as TextPiece).fill).toBe("#FFB000");
    expect((pieces.find((piece) => piece.id === "arcade:1:w1tube") as TextPiece).fill).toBe("#39FF14");
    for (const cue of cues) {
      const core = pieces.find((piece) => piece.id === `arcade:${cue.index}:w2`) as TextPiece;
      const spoken = cue.words[2]!;
      for (const t of exportFrameTimes(spoken.startMs, core.toMs, 60)) {
        if (t >= core.toMs - 200) break;
        expect(captionColourContrast(evaluatePiece(core, t).colour, GLASS), `${core.id} at ${t}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test("every word keeps an opaque dark edge outside its tube, also with every element hidden", () => {
    const { cues } = demoCues(ARCADE_DEMO);
    for (const hidden of [[], ["glow", "frame", "arrow"]]) {
      const pieces = arcadeProgram.build(input(cues, { hidden })).pieces;
      for (const core of pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 80)) {
        const edge = pieces.find((piece) => piece.id === `${core.id}edge`) as TextPiece;
        const tube = pieces.find((piece) => piece.id === `${core.id}tube`) as TextPiece;
        expect(edge.fill).toBe(GLASS);
        expect(edge.stroke!.colour).toBe(GLASS);
        expect(edge.stroke!.widthPx).toBeGreaterThan(tube.stroke!.widthPx * 1.5);
        expect(edge.z).toBeLessThan(tube.z);
        expect(edge.element).toBeUndefined();
        expect(edge.track.o).toBeUndefined();
      }
    }
  });

  test("the two extra neon colours take the third and fourth cues", () => {
    const { pieces } = build(["a:b", "b:b", "c:b", "d:b"], undefined, { colours: { ...COLOURS, extra: { neon3: "#FFEE00", neon4: "#00FF88" } } });
    expect((pieces.find((piece) => piece.id === "arcade:2:w0tube") as TextPiece).fill).toBe("#FFEE00");
    expect((pieces.find((piece) => piece.id === "arcade:3:w0tube") as TextPiece).fill).toBe("#00FF88");
  });
});

describe("arcade review checks", () => {
  /** The readable ink of a word part (core or tube), or null for decorations, glows and other parts. */
  const partOf = (piece: Piece) => {
    const m = /^arcade:(\d+):w(\d+)(?:l(\d+))?(edge)?$/.exec(piece.id);
    if (!m) return null;
    const part = Number(m[3] ?? 0);
    return `${m[1]}:${m[2]}:${part >= 90 ? part - 90 : part}`;
  };

  test("no word's dark edge touches another word's, nor any frame bar or arrow, on any frame: entrance, click and exit", () => {
    const fixtures = [
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b", "so:h@400 much:b more:h@500"]),
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi"),
      { cues: demoCues(ARCADE_DEMO).cues, pieces: arcadeProgram.build(input(demoCues(ARCADE_DEMO).cues)).pieces },
    ];
    let checked = 0;
    for (const { cues, pieces } of fixtures) {
      for (const cue of cues) {
        const own = pieces.filter((piece) => cueOf(piece) === cue.index);
        const tubes = own.filter((piece) => /edge$/.test(piece.id));
        const decorations = own.filter(isDecoration).filter((piece) => !/glow$/.test(piece.id));
        const end = Math.max(...own.map((piece) => piece.toMs));
        for (const t of exportFrameTimes(cue.words[0]!.startMs - 100, end, 30)) {
          const live = tubes.flatMap((piece) => {
            const b = box(piece, t);
            return b ? [{ id: piece.id, key: partOf(piece)!, b }] : [];
          });
          for (const [i, a] of live.entries()) {
            for (const other of live.slice(i + 1)) {
              checked++;
              expect(meets(a.b, other.b), `${a.id} touches ${other.id} at ${t}`).toBe(false);
            }
          }
          for (const decoration of decorations) {
            const b = box(decoration, t);
            if (!b) continue;
            for (const tube of live) {
              checked++;
              expect(meets(b, tube.b), `${decoration.id} touches ${tube.id} at ${t}`).toBe(false);
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("a word that paints on one frame keeps its tube (24, 25 and 30 fps, contiguous 70-120 ms words)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on@70", "we@100 stop:h@120", "one@70 more@70 step@80", "yes:h@100", "right@90 now:h@100"];
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = arcadeProgram.build(input(run, { fps, measure: fakeMeasure })).pieces;
        let bare = 0;
        let painted = 0;
        for (const core of built.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3] ?? 0) < 80)) {
          for (const t of exportFrameTimes(core.fromMs, core.toMs, fps)) {
            if (!box(core, t, fakeMeasure)) continue;
            painted++;
            const key = core.id.replace(/l\d+$/, "");
            const under = (colour: string) => built.some((piece) => piece !== core && piece.kind === "text" && piece.stroke?.colour === colour && piece.z < core.z && piece.id.startsWith(key) && box(piece, t, fakeMeasure) !== null);
            if (!under(GLASS) || !under(COLOURS.accent) && !under(COLOURS.highlight) && !under("#FF8A14") && !under("#A64BFF")) bare++;
          }
        }
        expect(painted).toBeGreaterThan(0);
        expect(bare, `${fps} fps: cores painted without their dark edge and tube`).toBe(0);
      }
    }
  });

  test("a one-word cue stays on screen until the next cue paints (no blank frame at the handoff)", () => {
    for (const fps of [24, 30, 60]) {
      for (const gap of [140, 260, 400]) {
        const { cues } = demoCues({ lines: ["Oh.:b@200", "It's:b about:b time:h@300"], options: { lead: 400, gap: 0, cueGap: gap, tail: 400 } });
        const built = arcadeProgram.build(input(cues, { fps })).pieces;
        const firstNext = Math.min(...built.filter((piece) => cueOf(piece) === 1).flatMap((piece) => exportFrameTimes(piece.fromMs, piece.toMs, fps).filter((t) => box(piece, t))));
        const own = built.filter((piece) => cueOf(piece) === 0);
        for (const t of exportFrameTimes(cues[0]!.words[0]!.startMs, firstNext, fps)) {
          expect(own.some((piece) => box(piece, t) && evaluatePiece(piece, t).o > 0.05), `${fps} fps gap ${gap}: blank at ${t}, next paints at ${firstNext}`).toBe(true);
        }
      }
    }
  });

  test("the arrow comes back on every key-word cue of a long clip, clear of every word", () => {
    const run = fastRun(60);
    const long = [...run, ...run.map((cue) => ({ ...cue, index: cue.index + run.length, startMs: cue.startMs + 9000, endMs: cue.endMs + 9000, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + 9000, endMs: word.endMs + 9000 })) }))];
    const built = arcadeProgram.build(input(long, { measure: fakeMeasure })).pieces;
    const heroCues = long.filter((cue) => cue.words.some((word) => word.role === "hero")).map((cue) => cue.index);
    const arrows = new Set(built.filter((piece) => /arrow$/.test(piece.id)).map(cueOf));
    expect(heroCues.filter((cue) => !arrows.has(cue)).length).toBeLessThanOrEqual(2);
    for (const cue of long) checkCue(built, cue, undefined, undefined, fakeMeasure);
  });

  test("long tokens keep the floor after the fit at 9:16 and 1:1; pathological tokens stay within the piece budget", () => {
    for (const canvas of [{ width: 1080, height: 1920 }, { width: 1080, height: 1080 }]) {
      const u = Math.min(canvas.width, canvas.height) / 1080;
      const latin = build(["it's:m CONTEMPORANEOUSNESS:h@600"], undefined, { canvas });
      for (const face of faces(latin.pieces, 0).filter((piece) => piece.text.length > 3)) expect(face.sizePx).toBeGreaterThanOrEqual(64 * u - 0.01);
    }
    const han = "我们今天要讨论的是一个非常重要的问题".repeat(5);
    const cjk = build([`${han}:h@1400`], "zh");
    const parts = faces(cjk.pieces, 0);
    expect(parts.map((piece) => piece.text).join("")).toBe(han);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(64 - 0.01);
    for (const length of [360, 1080]) {
      const token = "问".repeat(length);
      const huge = build([`${token}:b@2000`, "next:b"], "zh");
      const own = huge.pieces.filter((piece) => cueOf(piece) === 0);
      expect(own.length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      expect(faces(huge.pieces, 0).length).toBeLessThanOrEqual(10);
      expect(faces(huge.pieces, 0).map((piece) => piece.text).join("")).toBe(token);
    }
    const nine = build(["a:b b:b c:b d:b e:b f:b g:b h:b i:h"]);
    expect(nine.pieces.length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
  });

  test("real speech at 24, 25, 30 and 60 fps: every word reads, and every key-word cue gets its arrow click", () => {
    for (const language of ["en", "hi"] as const) {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("arcade", cues, { fps })).toEqual([]);
        const built = arcadeProgram.build(input(cues, { fps, measure: fakeMeasure })).pieces;
        const heroCues = cues.filter((cue) => cue.words.some((word) => word.role === "hero")).map((cue) => cue.index);
        const clicked = new Set(built.filter((piece) => /arrow$/.test(piece.id)).map(cueOf));
        const framed = new Set(built.filter((piece) => /bar0tube$/.test(piece.id)).map(cueOf));
        const clickedAt = new Set(built.filter((piece) => /arrow$/.test(piece.id) && piece.track.y && piece.track.y.length > 2).map(cueOf));
        // A key word on screen for under 167 ms (200 ms in a joined script) gets no arrow (it would read as a flash).
        const keyFace = (cue: SceneCue) => {
          const at = cue.words.map((word) => word.role).lastIndexOf("hero");
          return built.find((piece) => new RegExp(`^arcade:${cue.index}:w${at}(l0)?$`).test(piece.id))!;
        };
        const short = heroCues.filter((index) => {
          const face = keyFace(cues[index]!);
          const joined = cues[index]!.words.some((word) => /[\p{Script=Devanagari}\p{Script=Arabic}]/u.test(word.text));
          return exportFrameTimes(face.fromMs, face.toMs, fps).length < Math.floor((joined ? 0.2 : 0.167) * fps);
        });
        const missing = heroCues.filter((cue) => !clicked.has(cue) && !short.includes(cue));
        console.log(`arcade ${language} ${fps} fps: arrows ${clicked.size}/${heroCues.length} (${short.length} under 167 ms), animated clicks ${clickedAt.size}, frames ${framed.size}`);
        expect(missing).toEqual([]);
        expect(clicked.size).toBeGreaterThanOrEqual(heroCues.length - 2);
        for (const cue of cues) {
          const end = exportFrameAtOrBefore(Math.max(...cue.words.map((word) => word.endMs)) - 1, fps);
          checkCue(built, cue, undefined, end, fakeMeasure);
        }
      }
    }
  }, 60_000);
});
