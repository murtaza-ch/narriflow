import { describe, expect, test } from "bun:test";
import { captionColourContrast } from "@narriflow/validators";
import { describeSpeechConformance, fastRun, staccatoRun } from "./conformance-support";
import { demoCues, sceneEdgeDemo } from "./demo";
import { exportFrameAtOrAfter, exportFrameAtOrBefore, exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { realFixtureCues, unreadableWords } from "./readability-support";
import { type Box, evaluatePiece, type Measure, mixColour, type Piece, pieceBounds, SCENE_PIECE_BUDGET, type ShapePiece, type TextPiece } from "./scene";
import { SCOREBOARD_DEMO, scoreboardGrid, scoreboardProgram } from "./templates/scoreboard";
import { fakeMeasure, sceneInput } from "./test-support";

describeSpeechConformance("scoreboard", scoreboardProgram, { anchorLineY: 1290 });

/**
 * Silkscreen Bold words measured as the face draws them (advance and ink from the bulb table, 8 cells to the em); Devanagari and
 * Arabic ink reaches higher and lower than Latin; CJK is square.
 */
const scriptMeasure: Measure = (text, face, size, spacing) => {
  const base = fakeMeasure(text, face, size, spacing);
  const grid = scoreboardGrid(text);
  if (grid && Math.abs(spacing + 0.125) < 1e-9) return { ...base, advance: grid.cols * 0.125 * size, inkTop: -(grid.maxRow + 1) * 0.125 * size, inkBottom: -grid.minRow * 0.125 * size };
  if (/\p{Script=Devanagari}/u.test(text)) return { ...base, inkTop: -0.98 * size, inkBottom: 0.34 * size };
  if (/\p{Script=Arabic}/u.test(text)) return { ...base, inkTop: -0.9 * size, inkBottom: 0.45 * size };
  if (/\p{Script=Han}/u.test(text)) return { ...base, advance: [...text].length * size, inkTop: -0.86 * size, inkBottom: 0.1 * size };
  return base;
};

const COLOURS = { primary: "#FFF0D4", highlight: "#FFAE12", accent: "#FF3A3A", shadow: "#000000" };
const MODULE = "#0B0A10";
const input = (cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}) =>
  sceneInput(cues, { fps: 30, anchor: { xPct: 50, yPct: (1290 / 1920) * 100 }, measure: scriptMeasure, colours: COLOURS, ...overrides });
const build = (lines: readonly string[], language?: string, overrides: Partial<SceneInput> = {}) => {
  const { cues } = demoCues({ lines, ...(language ? { language } : {}), options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
  return { cues, pieces: scoreboardProgram.build(input(cues, overrides)).pieces };
};
const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const faceRe = /^scoreboard:(\d+):w(\d+)(?:l(\d+))?$/;
/** Word texts (a broken word's parts), one-frame backing parts aside. */
const faces = (pieces: readonly Piece[], cue: number) =>
  pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id) && cueOf(piece) === cue);
/** A module's housing: `w<n>[l<p>]plate`, or a one-frame word's `w<n>l8x` with x = 0 mod 8. */
const isPlate = (piece: Piece) => /plate$/.test(piece.id) || (piece.kind === "shape" && faceRe.test(piece.id) && Number(faceRe.exec(piece.id)![3]) % 8 === 0);
const box = (piece: Piece, t: number, measure: Measure = scriptMeasure) => (evaluatePiece(piece, t).visible ? pieceBounds(piece, t, measure) : null);
const meets = (a: Box, b: Box) => a.x1 + 0.5 < b.x2 && b.x1 + 0.5 < a.x2 && a.y1 + 0.5 < b.y2 && b.y1 + 0.5 < a.y2;
const inside = (a: Box, b: Box) => a.x1 >= b.x1 - 0.5 && a.x2 <= b.x2 + 0.5 && a.y1 >= b.y1 - 0.5 && a.y2 <= b.y2 + 0.5;
const settled = (cue: SceneCue) => Math.max(...cue.words.map((word) => word.endMs)) - 10;
const centre = (b: Box) => ({ x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 });
const find = (pieces: readonly Piece[], id: string) => pieces.find((piece) => piece.id === id)!;

/** No two modules meet, every word's text box is inside its own module, and everything is in the safe area. */
function checkCue(pieces: readonly Piece[], cue: SceneCue, safe: Box = { x1: 54, y1: 96, x2: 1026, y2: 1824 }, at?: number, measure: Measure = scriptMeasure) {
  const t = at ?? settled(cue);
  const own = pieces.filter((piece) => cueOf(piece) === cue.index);
  const plates = own.filter(isPlate).flatMap((piece) => {
    const b = box(piece, t, measure);
    return b ? [{ piece, b }] : [];
  });
  for (const [i, a] of plates.entries()) {
    for (const other of plates.slice(i + 1)) expect(meets(a.b, other.b), `${a.piece.id} meets ${other.piece.id} at ${t}`).toBe(false);
  }
  for (const face of faces(own, cue.index)) {
    const b = box(face, t, measure);
    const plate = own.find((piece) => piece.id === `${face.id}plate`);
    if (b && plate) expect(inside(b, box(plate, t, measure)!), `${face.id} inside its module at ${t}`).toBe(true);
  }
  for (const piece of own) {
    const b = box(piece, t, measure);
    if (b) expect(b.x1 >= safe.x1 - 1 && b.x2 <= safe.x2 + 1 && b.y1 >= safe.y1 - 1 && b.y2 <= safe.y2 + 1, `${piece.id} in the safe area ${JSON.stringify(b)}`).toBe(true);
  }
}

describe("scoreboard bulbs", () => {
  test("the bulb table follows Silkscreen Bold: H is two stems and a bar, letters sit one bulb apart, and Ł or Devanagari has no bulbs", () => {
    const h = scoreboardGrid("H")!;
    expect(h.cols).toBe(7);
    expect(h.minRow).toBe(0);
    expect(h.maxRow).toBe(4);
    expect(h.lit.filter(([, row]) => row === 2).length).toBe(5);
    expect(scoreboardGrid("HH")!.cols).toBe(13);
    expect(scoreboardGrid("É")!.maxRow).toBeGreaterThan(4);
    expect(scoreboardGrid("ŁÓDŹ")).toBeNull();
    expect(scoreboardGrid("बहुत")).toBeNull();
    expect(scoreboardGrid("can't")).not.toBeNull();
  });

  test("the lattice has a hole on every lit cell, under the text's own pixels; the key word's cores sit at the lit cells' centres", () => {
    const { pieces } = build(["so:m start:b now:h@560"]);
    for (const at of [1, 2]) {
      const text = find(pieces, `scoreboard:0:w${at}`) as TextPiece;
      const lattice = find(pieces, `scoreboard:0:w${at}dots`) as ShapePiece;
      const grid = scoreboardGrid(text.text)!;
      const pitch = text.sizePx * 0.125;
      // Holes: every `M` after the outer rectangle starts a circle at (cx + r, cy).
      const starts = lattice.path.filter((cmd) => cmd[0] === "M").slice(1) as (readonly ["M", number, number])[];
      const r = (at === 2 ? 0.44 : 0.4) * pitch;
      const centres = new Set(starts.map(([, x, y]) => `${Math.round((x - r) / pitch - 0.5)}:${Math.round(-y / pitch - 0.5)}`));
      for (const [col, row] of grid.lit) expect(centres.has(`${col}:${row}`), `${text.text} cell ${col},${row}`).toBe(true);
      // The lattice and the text share their origin (the text's left edge on the baseline).
      expect(lattice.track.x).toEqual(text.track.x);
      expect(lattice.track.y).toEqual(text.track.y);
      expect(lattice.z).toBeGreaterThan(text.z);
      expect(text.anchor).toBe("baseline-left");
      expect(text.letterSpacingEm).toBe(-0.125);
    }
    const cores = find(pieces, "scoreboard:0:w2core") as ShapePiece;
    expect(cores.path.filter((cmd) => cmd[0] === "M").length).toBe(scoreboardGrid("NOW")!.lit.length);
    expect(pieces.some((piece) => piece.id === "scoreboard:0:w1core")).toBe(false);
  });

  test("a word with no bulb glyphs is drawn in the fallback face on its module, over the unlit grid, without a lattice", () => {
    const { pieces } = build(["display:b बहुत:h@420"], "hi");
    expect(pieces.some((piece) => piece.id === "scoreboard:0:w0dots")).toBe(true);
    expect(pieces.some((piece) => piece.id === "scoreboard:0:w1dots")).toBe(false);
    expect(pieces.some((piece) => piece.id === "scoreboard:0:w1grid")).toBe(true);
    const hindi = find(pieces, "scoreboard:0:w1") as TextPiece;
    expect(hindi.letterSpacingEm).toBe(0);
    expect(hindi.fill).toBe(COLOURS.highlight);
  });
});

describe("scoreboard letter masks", () => {
  test("W gets two prongs and two feet, M a V: those lit pixels are drawn as unlit bulbs, and the cores skip them", () => {
    const w = scoreboardGrid("W")!;
    expect(w.masked.map(([col, row]) => `${col}:${row}`).sort()).toEqual(["3:0", "3:3", "4:0", "4:3"]);
    for (const [col, row] of w.masked) expect(w.lit.some(([c, r]) => c === col && r === row)).toBe(false);
    expect(scoreboardGrid("M")!.masked.length).toBe(2);
    expect(scoreboardGrid("N")!.masked.length).toBe(0);
    expect(scoreboardGrid("win")!.masked.length).toBe(4);
    const { pieces } = build(["we:b win:h@560", "mom:b nine:b"]);
    const mask = find(pieces, "scoreboard:0:w1mask") as ShapePiece;
    expect(mask.path.filter((cmd) => cmd[0] === "M").length).toBe(4);
    expect(mask.z).toBeGreaterThan(find(pieces, "scoreboard:0:w1glow").z);
    expect(find(pieces, "scoreboard:0:w1core").kind === "shape" && (find(pieces, "scoreboard:0:w1core") as ShapePiece).path.filter((cmd) => cmd[0] === "M").length).toBe(scoreboardGrid("WIN")!.lit.length);
    expect(pieces.some((piece) => piece.id === "scoreboard:1:w0mask")).toBe(true);
    expect(pieces.some((piece) => piece.id === "scoreboard:1:w1mask")).toBe(false);
    // A swept W word's mask sweeps with it: the same clip as its text, so no masked bulb shows ahead of the columns.
    const sweep = build(["so:m now:h@560"]).pieces;
    const now = find(sweep, "scoreboard:0:w1") as TextPiece;
    expect(now.clip).toBeDefined();
    expect(find(sweep, "scoreboard:0:w1mask").clip).toEqual(now.clip);
    // With the glow hidden the masked bulbs take no glow spill: the plain unlit shade.
    const plainShade = (hidden: string[]) => (find(build(["so:m now:h@560"], undefined, { hidden }).pieces, "scoreboard:0:w1mask") as ShapePiece).fill!.colour;
    expect(plainShade(["glow"])).toBe(mixColour(mixColour(mixColour(MODULE, COLOURS.highlight, 0.07), COLOURS.primary, 0.11 * (0.3 / 0.4) ** 2), COLOURS.highlight, 0));
    expect(plainShade([])).not.toBe(plainShade(["glow"]));
    // With the modules hidden (no mask), the cores cover the font's whole W.
    const solid = find(build(["so:m now:h@560"], undefined, { hidden: ["modules"] }).pieces, "scoreboard:0:w1core") as ShapePiece;
    const nowGrid = scoreboardGrid("NOW")!;
    expect(solid.path.filter((cmd) => cmd[0] === "M").length).toBe(nowGrid.lit.length + nowGrid.masked.length);
    // With the modules hidden, the font's own letters stay.
    expect(build(["we:b win:h@560"], undefined, { hidden: ["modules"] }).pieces.some((piece) => /mask$/.test(piece.id) && piece.element === undefined)).toBe(false);
  });
});

describe("scoreboard layout", () => {
  test("rows follow reading order and every key word has a row of its own; a row of modules shares one height", () => {
    const { cues, pieces } = build(["consistency:h@500 beats:b it:m", "right:m before:m the:m big:b win:h@600"]);
    const y = (cue: number, word: number) => centre(box(find(pieces, `scoreboard:${cue}:w${word}`), settled(cues[cue]!))!).y;
    expect(y(0, 0)).toBeLessThan(y(0, 1));
    expect(Math.abs(y(0, 1) - y(0, 2))).toBeLessThan(1);
    expect(y(1, 4)).toBeGreaterThan(y(1, 3));
    const plate = (word: number) => box(find(pieces, `scoreboard:0:w${word}plate`), settled(cues[0]!))!;
    expect(plate(1).y1).toBeCloseTo(plate(2).y1, 3);
    expect(plate(1).y2).toBeCloseTo(plate(2).y2, 3);
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("the key word is bigger and alternates amber and red by key-word cue; ordinary words keep the bulb colour", () => {
    const { cues, pieces } = build(["press:b play:h@560", "you:m just:m keep:b going:b", "one:b more:b try:h@600", "level:b complete:h@720"]);
    const word = (cue: number, at: number) => find(pieces, `scoreboard:${cue}:w${at}`) as TextPiece;
    expect(word(0, 1).sizePx).toBeGreaterThan(word(0, 0).sizePx * 1.3);
    expect(word(0, 1).fill).toBe(COLOURS.highlight);
    expect(word(2, 2).fill).toBe(COLOURS.accent);
    expect(word(3, 1).fill).toBe(COLOURS.highlight);
    expect(word(1, 2).fill).toBe(COLOURS.primary);
    expect((find(pieces, "scoreboard:0:w1plate") as ShapePiece).fill?.colour).toBe(mixColour(MODULE, COLOURS.highlight, 0.07));
    for (const cue of cues) checkCue(pieces, cue);
  });

  test("a word too wide for the column shrinks its bulbs to the floor, then breaks into even modules; a joined script shrinks instead", () => {
    const whole = build(["consistency:b beats:b"]);
    expect(faces(whole.pieces, 0).map((piece) => piece.text)).toEqual(["CONSISTENCY", "BEATS"]);
    const { cues, pieces } = build(["pneumonoultramicroscopicsilicovolcanoconiosis:b@1400"]);
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((piece) => piece.text).join("")).toBe("PNEUMONOULTRAMICROSCOPICSILICOVOLCANOCONIOSIS");
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(80 - 0.01);
    // Even by width: no part is wider than another by more than its widest letter.
    const widths = parts.map((piece) => scoreboardGrid(piece.text)!.cols);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(7);
    checkCue(pieces, cues[0]!);
    const hindi = build(["अंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरणअंतर्राष्ट्रीयकरण:b@1400"], "hi");
    expect(faces(hindi.pieces, 0).length).toBe(1);
    checkCue(hindi.pieces, hindi.cues[0]!);
  });

  test("CJK with no spaces wraps into parts, never below the floor", () => {
    const { cues, pieces } = build(["我们今天要讨论的是一个非常重要的问题:b@1400"], "zh");
    const parts = faces(pieces, 0);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(80 - 0.01);
    checkCue(pieces, cues[0]!);
  });

  test("Devanagari: its row grows to the measured ink and the cue stays in the band", () => {
    const { cues, pieces } = build(["display:b glare:b बहुत:h@420", "और:m अगर:b इसे:m सीधा:h@400"], "hi");
    for (const cue of cues) checkCue(pieces, cue);
    const t = settled(cues[1]!);
    const ink = box(find(pieces, "scoreboard:1:w1"), t)!;
    const plate = box(find(pieces, "scoreboard:1:w1plate"), t)!;
    expect(plate.y1).toBeLessThan(ink.y1);
    expect(plate.y2).toBeGreaterThan(ink.y2);
  });

  test("Urdu runs right to left: the first word is rightmost, and its columns sweep from the right", () => {
    const { cues, pieces } = build(["یہ:m بہت:b اچھا:b ہے:h@600"], "ur");
    checkCue(pieces, cues[0]!);
    const t = settled(cues[0]!);
    const x = (word: number) => centre(box(find(pieces, `scoreboard:0:w${word}`), t)!).x;
    expect(x(0)).toBeGreaterThan(x(1));
    const word = find(pieces, "scoreboard:0:w2") as TextPiece;
    expect(word.clip).toBeDefined();
    const lead = exportFrameTimes(word.fromMs, exportFrameAtOrAfter(cues[0]!.words[2]!.startMs, 30), 30);
    const shown = lead.map((at) => box(word, at)!);
    const whole = box(word, settled(cues[0]!))!;
    expect(shown[0]!.x2).toBeCloseTo(whole.x2, 3);
    expect(shown[0]!.x1).toBeGreaterThan(whole.x1 + 1);
  });

  test("mixed Latin and digits, accented Latin (NFC and NFD alike) and the edge demos stay inside the band without overlap", () => {
    const { cues, pieces } = build(["we:m shipped:b 384:b episodes:h@420", "café:b crème:b brûlée:h@400 déjà:b"]);
    for (const cue of cues) checkCue(pieces, cue);
    expect(faces(pieces, 1).every((face) => face.letterSpacingEm === -0.125)).toBe(true);
    const nfdCues = cues.map((cue) => ({ ...cue, words: cue.words.map((word) => ({ ...word, text: word.text.normalize("NFD") })) }));
    expect(JSON.stringify(scoreboardProgram.build(input(nfdCues)).pieces)).toBe(JSON.stringify(pieces));
    for (const edge of ["long-word", "nine-words", "urdu", "one-word", "no-hero", "two-speakers"] as const) {
      const demo = sceneEdgeDemo(edge);
      const built = scoreboardProgram.build(input(demo.cues)).pieces;
      for (const cue of demo.cues) if (edge !== "two-speakers") checkCue(built, cue);
    }
  });

  test("16:9 at twice the size keeps every piece in the safe area; a half-size canvas lays out exactly half the 1080 layout", () => {
    const { cues } = demoCues(SCOREBOARD_DEMO);
    const wide = scoreboardProgram.build(input(cues, { canvas: { width: 1920, height: 1080 }, scale: 2 })).pieces;
    for (const cue of cues) checkCue(wide, cue, { x1: 96, y1: 54, x2: 1824, y2: 1026 });
    const full = scoreboardProgram.build(input(cues)).pieces;
    const half = scoreboardProgram.build(input(cues, { canvas: { width: 540, height: 960 } })).pieces;
    for (const piece of full.filter((piece) => faceRe.test(piece.id) || isPlate(piece))) {
      const other = find(half, piece.id);
      const t = settled(cues[cueOf(piece)]!);
      const a = box(piece, t)!;
      const b = box(other, t)!;
      expect(b.x1 * 2).toBeCloseTo(a.x1, 0);
      expect(b.y2 * 2).toBeCloseTo(a.y2, 0);
    }
  });
});

describe("scoreboard motion", () => {
  const { cues } = demoCues(SCOREBOARD_DEMO);
  const pieces = scoreboardProgram.build(input(cues)).pieces;

  test("a later word's columns step on in its lead, left to right, and the word is whole on its spoken frame", () => {
    const word = cues[1]!.words[1]!; // "start"
    const text = find(pieces, "scoreboard:1:w1") as TextPiece;
    const glow = find(pieces, "scoreboard:1:w1glow");
    const plate = find(pieces, "scoreboard:1:w1plate");
    const onset = exportFrameAtOrAfter(word.startMs, 30);
    const lead = exportFrameTimes(text.fromMs, onset, 30);
    expect(lead.length).toBeGreaterThanOrEqual(2);
    expect(text.fromMs).toBeGreaterThanOrEqual(word.startMs - 80);
    const whole = box(text, onset)!;
    const widths = lead.map((t) => box(text, t)!.x2 - whole.x1);
    for (const [i, w] of widths.entries()) {
      expect(w).toBeGreaterThan(0);
      expect(w).toBeLessThan(whole.x2 - whole.x1 - 1);
      if (i > 0) expect(w).toBeGreaterThanOrEqual(widths[i - 1]!);
    }
    expect(box(glow, lead[0]!)!.x2).toBeCloseTo(box(text, lead[0]!)!.x2, 3);
    // The module and its unlit bulbs are up whole from the sweep's first frame.
    expect(box(plate, lead[0]!)).toEqual(box(plate, onset));
  });

  test("on the first spoken frame every word is whole, opaque and unclipped (24, 25, 30, 60 fps, sub-frame onsets)", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const offset of [0, 7, 23]) {
        const shifted = cues.map((cue) => ({ ...cue, startMs: cue.startMs + offset, endMs: cue.endMs + offset, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + offset, endMs: word.endMs + offset })) }));
        const built = scoreboardProgram.build(input(shifted, { fps })).pieces;
        for (const cue of shifted) {
          for (const [at, word] of cue.words.entries()) {
            const text = find(built, `scoreboard:${cue.index}:w${at}`);
            const onset = exportFrameAtOrAfter(word.startMs, fps);
            const pose = evaluatePiece(text, onset);
            expect(pose.o, `${text.id} at ${fps} fps +${offset}`).toBe(1);
            expect(box(text, onset)).toEqual(pieceBounds({ ...text, clip: undefined }, onset, scriptMeasure));
          }
        }
      }
    }
  });

  test("a cue's first word is lit whole on the board's first frame", () => {
    for (const cue of cues) {
      const text = find(pieces, `scoreboard:${cue.index}:w0`) as TextPiece;
      expect(text.clip).toBeUndefined();
      expect(text.fromMs).toBeGreaterThanOrEqual(cue.words[0]!.startMs - 80);
      const first = Math.min(...pieces.filter((piece) => cueOf(piece) === cue.index).map((piece) => piece.fromMs));
      expect(text.fromMs).toBe(first);
    }
  });

  test("the key word blinks twice on painted frames: dim (bulbs dimmed, halo low, cores off), then hot (module flushed)", () => {
    const word = cues[1]!.words[3]!; // "now"
    const text = find(pieces, "scoreboard:1:w3") as TextPiece;
    const glow = find(pieces, "scoreboard:1:w3glow");
    const core = find(pieces, "scoreboard:1:w3core");
    const plate = find(pieces, "scoreboard:1:w3plate");
    const lattice = find(pieces, "scoreboard:1:w3dots");
    const frames = exportFrameTimes(word.startMs, word.endMs, 30);
    const states = frames.map((t) => {
      const o = evaluatePiece(text, t).o;
      const flushed = evaluatePiece(plate, t).colour !== (plate as ShapePiece).fill?.colour;
      return o < 1 ? "dim" : flushed ? "hot" : "rest";
    });
    expect(states.join(" ").replace(/(\w+)( \1)+/g, "$1")).toBe("rest dim hot dim hot rest");
    // Each dim and hot phase holds at least two painted frames.
    const runs: { state: string; frames: number }[] = [];
    for (const state of states) {
      const last = runs.at(-1);
      if (last?.state === state) last.frames++;
      else runs.push({ state, frames: 1 });
    }
    for (const run of runs) if (run.state !== "rest") expect(run.frames).toBeGreaterThanOrEqual(2);
    const dim = frames[states.indexOf("dim")]!;
    const hot = frames[states.indexOf("hot")]!;
    expect(evaluatePiece(text, dim).o).toBeGreaterThan(0.6);
    expect(evaluatePiece(glow, dim).o).toBeLessThan(0.2);
    expect(evaluatePiece(core, dim).o).toBe(0);
    expect(evaluatePiece(glow, hot).o).toBe(1);
    expect(evaluatePiece(lattice, hot).colour).toBe(evaluatePiece(plate, hot).colour);
    expect(evaluatePiece(plate, hot).colour).toBe(mixColour(MODULE, COLOURS.highlight, 0.2));
    expect(evaluatePiece(text, exportFrameAtOrBefore(word.endMs - 1, 30)).o).toBe(1);
  });

  test("a short key word blinks once or not at all, never dimming its last spoken frame (24, 25, 30, 60 fps)", () => {
    for (const fps of [24, 25, 30, 60]) {
      for (const duration of [180, 260, 330, 420]) {
        const { cues: short } = demoCues({ lines: ["go:b", `now:h@${duration}`, "next:b"], options: { lead: 400, gap: 0, cueGap: 0, tail: 300 } });
        const built = scoreboardProgram.build(input(short, { fps })).pieces;
        const word = short[1]!.words[0]!;
        const text = find(built, "scoreboard:1:w0");
        for (const t of exportFrameTimes(exportFrameAtOrBefore(word.endMs - 1, fps), word.endMs + 150, fps)) {
          if (t >= text.toMs) break;
          expect(evaluatePiece(text, t).o, `${fps} fps ${duration} ms at ${t}`).toBe(1);
        }
      }
    }
  });

  test("cues hand over on one frame: the outgoing board holds until the incoming board's first frame, and nothing overlaps", () => {
    for (const fps of [24, 30, 60]) {
      const built = scoreboardProgram.build(input(cues, { fps })).pieces;
      for (const cue of cues.slice(1)) {
        const incoming = built.filter((piece) => cueOf(piece) === cue.index);
        const outgoing = built.filter((piece) => cueOf(piece) === cue.index - 1);
        const first = Math.min(...incoming.flatMap((piece) => exportFrameTimes(piece.fromMs, piece.toMs, fps).filter((t) => box(piece, t))));
        const before = exportFrameTimes(first - 200, first, fps).at(-1)!;
        expect(outgoing.some((piece) => box(piece, before)), `${fps} fps: cue ${cue.index - 1} up at ${before}`).toBe(true);
        expect(outgoing.some((piece) => box(piece, first)), `${fps} fps: cue ${cue.index - 1} gone at ${first}`).toBe(false);
      }
    }
  });
});

describe("scoreboard colours", () => {
  test("bulbs that cannot read on the module fall back to the style's own colours", () => {
    const { pieces } = build(["it:m starts:b now:h@400"], undefined, { colours: { primary: "#1A1A1A", highlight: "#200020", accent: "#FF3A3A", shadow: "#000000" } });
    expect((find(pieces, "scoreboard:0:w1") as TextPiece).fill).toBe("#FFF0D4");
    expect((find(pieces, "scoreboard:0:w2") as TextPiece).fill).toBe("#FFAE12");
  });

  test("a brand colour that reads on the module is used as it is, and reads at every step of the blink", () => {
    const brand = { primary: "#E8F4FF", highlight: "#39FF14", accent: "#FFB000", shadow: "#000000" };
    const { cues, pieces } = build(["it:m starts:b now:h@560", "and:m then:b more:h@560"], undefined, { colours: brand });
    expect((find(pieces, "scoreboard:0:w1") as TextPiece).fill).toBe("#E8F4FF");
    expect((find(pieces, "scoreboard:0:w2") as TextPiece).fill).toBe("#39FF14");
    expect((find(pieces, "scoreboard:1:w2") as TextPiece).fill).toBe("#FFB000");
    for (const cue of cues) {
      const text = find(pieces, `scoreboard:${cue.index}:w2`) as TextPiece;
      const plate = find(pieces, `scoreboard:${cue.index}:w2plate`);
      for (const t of exportFrameTimes(text.fromMs, text.toMs, 60)) {
        const under = evaluatePiece(plate, t).colour;
        const drawn = mixColour(under, text.fill, evaluatePiece(text, t).o);
        expect(captionColourContrast(drawn, under), `${text.id} at ${t}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  test("a grey key colour keeps 3:1 when dimmed: the dim phase is shallower", () => {
    const { cues, pieces } = build(["it:m starts:b now:h@560"], undefined, { colours: { ...COLOURS, highlight: "#8A8A8A" } });
    const text = find(pieces, "scoreboard:0:w2") as TextPiece;
    expect(text.fill).toBe("#8A8A8A");
    const plate = find(pieces, "scoreboard:0:w2plate");
    const lowest = Math.min(...exportFrameTimes(cues[0]!.words[2]!.startMs, text.toMs, 30).map((t) => evaluatePiece(text, t).o));
    expect(lowest).toBeGreaterThan(0.65);
    expect(captionColourContrast(mixColour((plate as ShapePiece).fill!.colour, text.fill, lowest), (plate as ShapePiece).fill!.colour)).toBeGreaterThanOrEqual(3);
  });

  test("the module colour is a user colour the lattice follows; a module too light for the bulbs falls back", () => {
    const navy = build(["go:b now:h@400"], undefined, { colours: { ...COLOURS, extra: { module: "#101A3A" } } }).pieces;
    expect((find(navy, "scoreboard:0:w0plate") as ShapePiece).fill?.colour).toBe("#101A3A");
    expect((find(navy, "scoreboard:0:w0dots") as ShapePiece).fill?.colour).toBe("#101A3A");
    const light = build(["go:b now:h@400"], undefined, { colours: { ...COLOURS, extra: { module: "#F0F0F0" } } }).pieces;
    expect((find(light, "scoreboard:0:w0plate") as ShapePiece).fill?.colour).toBe(MODULE);
  });

  test("readable picks survive: a module is kept with bulbs that read on it, and a key colour that reads on the module is drawn", () => {
    const pick = (colours: Record<string, unknown>) => {
      const { pieces } = build(["go:b now:h@560", "and:m more:h@560"], undefined, { colours: { ...COLOURS, ...colours } as SceneInput["colours"] });
      return {
        module: (find(pieces, "scoreboard:0:w0plate") as ShapePiece).fill!.colour,
        bulbs: (find(pieces, "scoreboard:0:w0") as TextPiece).fill,
        key: (find(pieces, "scoreboard:0:w1") as TextPiece).fill,
        alternate: (find(pieces, "scoreboard:1:w1") as TextPiece).fill,
        grid: (find(pieces, "scoreboard:0:w0grid") as ShapePiece).fill!.colour,
      };
    };
    // Only the module (and bulbs that read on it) picked: the module is drawn.
    for (const [module, bulbs] of [["#1E3A8A", "#FFFFFF"], ["#14532D", "#FFFFFF"], ["#7F1D1D", "#FFFFFF"], ["#333333", "#FFFFFF"], ["#FFFFFF", "#111111"], ["#FFF4D6", "#1A1A1A"]]) {
      const drawn = pick({ primary: bulbs, extra: { module } });
      expect(drawn.module, module).toBe(module);
      expect(drawn.bulbs, module).toBe(bulbs);
      // The unlit bulbs are mixed toward the bulbs, so they show on a light module as on a dark one.
      expect(drawn.grid, module).not.toBe(module);
      expect(drawn.grid).toBe(mixColour(module, bulbs, 0.11 * (0.3 / 0.4) ** 2));
    }
    // A violet brand key colour that reads on the module is drawn, not replaced by amber.
    expect(pick({ highlight: "#7C3AED" }).key).toBe("#7C3AED");
    expect(pick({ accent: "#3B5BDB" }).alternate).toBe("#3B5BDB");
    // A key slot with no reading colour (neither the picked nor the style's red reads on a blue module) takes the other key colour.
    expect(pick({ accent: "#2040A0", extra: { module: "#1D4ED8" }, primary: "#FFFFFF", highlight: "#FFFF00" }).alternate).toBe("#FFFF00");
  });

  test("random palettes: every module carrying the picked bulbs is kept, every key colour reading on it is drawn, every pair reads as drawn", () => {
    let seed = 11;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const hex = () => `#${[0, 0, 0].map(() => Math.floor(random() * 256).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
    const { cues } = demoCues({ lines: ["go:b now:h@560", "and:m more:h@560"], options: { lead: 400, gap: 30, cueGap: 120, tail: 500 } });
    let kept = 0;
    let keys = 0;
    for (let i = 0; i < 300; i++) {
      const module = hex();
      const primary = captionColourContrast("#FFFFFF", module) >= captionColourContrast("#000000", module) ? "#FFFFFF" : "#000000";
      const highlight = hex();
      const accent = hex();
      const pieces = scoreboardProgram.build(input(cues, { measure: fakeMeasure, colours: { primary, highlight, accent, shadow: "#000000", extra: { module } } })).pieces;
      const plate = (find(pieces, "scoreboard:0:w0plate") as ShapePiece).fill!.colour;
      if (captionColourContrast(primary, module) >= 3) {
        expect(plate, module).toBe(module);
        kept++;
      }
      for (const [cue, slot] of [[0, highlight], [1, accent]] as const) {
        if (plate === module && captionColourContrast(slot, module) >= 3) {
          expect((find(pieces, `scoreboard:${cue}:w1`) as TextPiece).fill, `${slot} on ${module}`).toBe(slot);
          keys++;
        }
      }
      for (const text of pieces.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id))) {
        const under = find(pieces, `${text.id}plate`);
        for (const t of exportFrameTimes(text.fromMs, text.toMs, 30)) {
          const colour = evaluatePiece(under, t).colour;
          expect(captionColourContrast(mixColour(colour, text.fill, evaluatePiece(text, t).o), colour), `${text.id} on ${module} at ${t}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
    expect(kept).toBe(300);
    expect(keys).toBeGreaterThan(100);
  });

  test("a light or middle-grey module that cannot carry every fallback resets with the palette; the final palette reads as drawn", () => {
    for (const module of ["#5A5A5A", "#8C8C8C", "#C8C8C8", "#1C2A1C"]) {
      const { cues, pieces } = build(["go:b now:h@560", "and:m more:h@560"], undefined, { colours: { ...COLOURS, primary: "#9A9A9A", highlight: "#7A7A7A", extra: { module } } });
      for (const cue of cues) {
        for (const text of faces(pieces, cue.index)) {
          const plate = find(pieces, `${text.id}plate`);
          for (const t of exportFrameTimes(text.fromMs, text.toMs, 30)) {
            const under = evaluatePiece(plate, t).colour;
            expect(captionColourContrast(mixColour(under, text.fill, evaluatePiece(text, t).o), under), `${module}: ${text.id} at ${t}`).toBeGreaterThanOrEqual(3);
          }
        }
      }
    }
  });

  test("with the modules hidden, the pixel text carries a dark outline of its own", () => {
    const hidden = build(["go:b now:h@400"], undefined, { hidden: ["modules"] }).pieces;
    expect((find(hidden, "scoreboard:0:w0") as TextPiece).stroke?.colour).toBe(MODULE);
    expect((find(hidden, "scoreboard:0:w0glow") as TextPiece).stroke).toBeUndefined();
    expect((find(build(["go:b now:h@400"]).pieces, "scoreboard:0:w0") as TextPiece).stroke).toBeUndefined();
  });
});

describe("scoreboard review checks", () => {
  test("no module touches another on any frame of entrance, blink and hold", () => {
    const fixtures = [
      build(["it's:b time:b to:m say:h@420", "that's:b fine.:h@380", "it:m starts:b when:m you:m press:h@480", "consistency:h@500 beats:b talent:b", "so:h@400 much:b more:h@500"]),
      build(["inch:b matte:h@400 display:h@420 glare:b", "display:b glare:b बहुत:h@420"], "hi"),
      { cues: demoCues(SCOREBOARD_DEMO).cues, pieces: scoreboardProgram.build(input(demoCues(SCOREBOARD_DEMO).cues)).pieces },
    ];
    let checked = 0;
    for (const { cues, pieces } of fixtures) {
      for (const cue of cues) {
        const own = pieces.filter((piece) => cueOf(piece) === cue.index);
        const plates = own.filter(isPlate);
        const end = Math.max(...own.map((piece) => piece.toMs));
        for (const t of exportFrameTimes(cue.words[0]!.startMs - 100, end, 30)) {
          const live = plates.flatMap((piece) => {
            const b = box(piece, t);
            return b ? [{ id: piece.id, b }] : [];
          });
          for (const [i, a] of live.entries()) {
            for (const other of live.slice(i + 1)) {
              checked++;
              expect(meets(a.b, other.b), `${a.id} touches ${other.id} at ${t}`).toBe(false);
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  test("a word that paints on one frame keeps its module, grid and lattice (24, 25 and 30 fps, contiguous 70-120 ms words)", () => {
    const lines = ["so:m here:b@70 is:m@70 the:m@80 thing:h@100", "go@70", "on@70", "we@100 stop:h@120", "one@70 more@70 step@80", "yes:h@100", "right@90 now:h@100"];
    for (const fps of [24, 25, 30]) {
      for (const run of [demoCues({ lines, options: { lead: 400, gap: 0, cueGap: 0, tail: 400 } }).cues, staccatoRun(0)]) {
        const built = scoreboardProgram.build(input(run, { fps })).pieces;
        let bare = 0;
        let painted = 0;
        for (const text of built.filter((piece): piece is TextPiece => piece.kind === "text" && faceRe.test(piece.id))) {
          for (const t of exportFrameTimes(text.fromMs, text.toMs, fps)) {
            const ink = box(text, t);
            if (!ink) continue;
            painted++;
            const key = text.id.replace(/l\d+$/, "");
            const backed = built.some((piece) => piece !== text && piece.kind === "shape" && piece.z < text.z && piece.id.startsWith(key) && (() => {
              const b = box(piece, t);
              return b !== null && inside(ink, b);
            })());
            const trimmed = built.some((piece) => piece.kind === "shape" && piece.z > text.z && piece.id.startsWith(key) && box(piece, t) !== null);
            if (!backed || (scoreboardGrid(text.text) && !trimmed)) bare++;
          }
        }
        expect(painted).toBeGreaterThan(0);
        expect(bare, `${fps} fps: words painted without their module or lattice`).toBe(0);
      }
    }
  });

  test("a long clip keeps every cue in the band without overlap", () => {
    const run = fastRun(60);
    const long = [...run, ...run.map((cue) => ({ ...cue, index: cue.index + run.length, startMs: cue.startMs + 9000, endMs: cue.endMs + 9000, words: cue.words.map((word) => ({ ...word, startMs: word.startMs + 9000, endMs: word.endMs + 9000 })) }))];
    const built = scoreboardProgram.build(input(long)).pieces;
    for (const cue of long) checkCue(built, cue);
  });

  test("long tokens keep the floor after the fit at 9:16 and 1:1; pathological tokens stay within the piece budget", () => {
    for (const canvas of [{ width: 1080, height: 1920 }, { width: 1080, height: 1080 }]) {
      const u = Math.min(canvas.width, canvas.height) / 1080;
      const latin = build(["it's:m CONTEMPORANEOUSNESS:h@600"], undefined, { canvas });
      for (const face of faces(latin.pieces, 0).filter((piece) => piece.text.length > 3)) expect(face.sizePx).toBeGreaterThanOrEqual(80 * u - 0.01);
      checkCue(latin.pieces, latin.cues[0]!, { x1: 0.05 * canvas.width, y1: 0.05 * canvas.height, x2: 0.95 * canvas.width, y2: 0.95 * canvas.height });
    }
    const han = "我们今天要讨论的是一个非常重要的问题".repeat(5);
    const cjk = build([`${han}:h@1400`], "zh");
    const parts = faces(cjk.pieces, 0);
    expect(parts.map((piece) => piece.text).join("")).toBe(han);
    for (const part of parts) expect(part.sizePx).toBeGreaterThanOrEqual(80 - 0.01);
    for (const [length, token] of [[360, "问"], [1080, "问"], [360, "a"], [1080, "a"]] as const) {
      const text = token.repeat(length);
      const huge = build([`${text}:b@2000`, "next:b"], token === "a" ? undefined : "zh");
      const own = huge.pieces.filter((piece) => cueOf(piece) === 0);
      expect(own.length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      expect(faces(huge.pieces, 0).length).toBeLessThanOrEqual(10);
      expect(faces(huge.pieces, 0).map((piece) => piece.text).join("").toLowerCase()).toBe(text);
      checkCue(huge.pieces, huge.cues[0]!);
    }
    const many = build(["a:b b:b c:b d:b e:b f:b g:b h:b i:h j:b k:b l:b m:b n:b o:b p:b q:b r:b s:b t:b u:b v:b w:b x:h y:b z:b"]);
    expect(many.pieces.length).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
    expect(faces(many.pieces, 0).length).toBe(26);
  });

  test("real speech at 24, 25, 30 and 60 fps: every word reads, every word that can sweep does, every key word that can blink does", () => {
    for (const language of ["en", "hi"] as const) {
      const cues = realFixtureCues(language);
      for (const fps of [24, 25, 30, 60]) {
        expect(unreadableWords("scoreboard", cues, { fps })).toEqual([]);
        const built = scoreboardProgram.build(input(cues, { fps })).pieces;
        const textOf = (cue: SceneCue, at: number) => built.find((piece) => piece.id === `scoreboard:${cue.index}:w${at}` || piece.id === `scoreboard:${cue.index}:w${at}l0`);
        let sweepable = 0;
        let swept = 0;
        let blinkable = 0;
        let blinked = 0;
        for (const cue of cues) {
          const first = Math.min(...built.filter((piece) => cueOf(piece) === cue.index).map((piece) => piece.fromMs));
          for (const [at, word] of cue.words.entries()) {
            const text = textOf(cue, at);
            if (!text || exportFrameTimes(text.fromMs, text.toMs, fps).length < 2) continue;
            // A later word can sweep when two export frames lie before its spoken frame, after the board's first frame and the
            // previous word's onset frame, and no more than 100 ms early.
            if (at > 0) {
              const onset = exportFrameAtOrAfter(word.startMs, fps);
              const room = exportFrameTimes(Math.max(first, word.startMs - 100, exportFrameAtOrAfter(cue.words[at - 1]!.startMs, fps)), onset, fps);
              if (room.length >= 2) {
                sweepable++;
                expect(text.clip, `${text.id} "${word.text}" at ${fps} fps sweeps`).toBeDefined();
              }
              if (text.clip) swept++;
            }
            // A key word can blink when a dim and a hot phase (two painted frames, at least 67 ms each) fit from the frame after its
            // spoken frame to the end of its time on screen.
            if (word.role === "hero") {
              const step = Math.max(2, Math.round((67 * fps) / 1000));
              const beat = built.some((piece) => piece.id.startsWith(text.id) && ((piece.track.o?.length ?? 0) > 1 || (piece.track.colour?.length ?? 0) > 1));
              if (exportFrameTimes(exportFrameAtOrAfter(word.startMs, fps) + 1, text.toMs, fps).length >= 2 * step) {
                blinkable++;
                expect(beat, `${text.id} "${word.text}" at ${fps} fps blinks`).toBe(true);
              }
              if (beat) blinked++;
              // Never dimmed on its last spoken frame.
              const last = exportFrameAtOrBefore(Math.min(word.endMs, cue.endMs) - 1, fps);
              if (last >= text.fromMs && last < text.toMs) expect(evaluatePiece(text, last).o, `${text.id} at ${last}`).toBe(1);
            }
          }
          const end = exportFrameAtOrBefore(Math.max(...cue.words.map((word) => word.endMs)) - 1, fps);
          checkCue(built, cue, undefined, end);
        }
        const keyWords = cues.flatMap((cue) => cue.words.filter((word) => word.role === "hero")).length;
        console.log(`scoreboard ${language} ${fps} fps: swept ${swept}/${sweepable} words with room (${cues.reduce((sum, cue) => sum + cue.words.length - 1, 0)} later words); blinked ${blinked}/${blinkable} key words with room (${keyWords} key words)`);
      }
    }
  }, 120_000);

  test("Sol's fixtures: short key words with time on screen blink, and a lead on the 24 fps grid sweeps", () => {
    const en = realFixtureCues("en");
    const hi = realFixtureCues("hi");
    for (const fps of [24, 25, 30, 60]) {
      const builtEn = scoreboardProgram.build(input(en, { fps })).pieces;
      const builtHi = scoreboardProgram.build(input(hi, { fps })).pieces;
      for (const [built, cues, index, text] of [[builtEn, en, 35, "Wouldn't"], [builtEn, en, 63, "want"], [builtHi, hi, 36, "नहीं"]] as const) {
        const at = cues[index]!.words.findIndex((word) => word.text.startsWith(text) && word.role === "hero");
        expect(at, `${text} is a key word of cue ${index}`).toBeGreaterThanOrEqual(0);
        const glow = find(built, `scoreboard:${index}:w${at}glow`);
        expect(glow.track.o!.length, `${text} at ${fps} fps`).toBeGreaterThan(1);
      }
    }
    const word = en[14]!.words.find((candidate) => candidate.startMs === 8750)!;
    const at = en[14]!.words.indexOf(word);
    const text = find(scoreboardProgram.build(input(en, { fps: 24 })).pieces, `scoreboard:14:w${at}`);
    expect(text.clip).toBeDefined();
    expect(text.fromMs).toBe(8667);
  });

  test("a long key word keeps the hierarchy: the words around it shrink with it", () => {
    const { pieces } = build(["beats:b consistency:h@600", "it's:m CONTEMPORANEOUSNESS:h@600"]);
    for (const cue of [0, 1]) {
      const own = faces(pieces, cue);
      const hero = Math.min(...own.filter((piece) => piece.fill === COLOURS.highlight || piece.fill === COLOURS.accent).map((piece) => piece.sizePx));
      const body = Math.max(...own.filter((piece) => piece.fill === COLOURS.primary).map((piece) => piece.sizePx));
      expect(hero, `cue ${cue}`).toBeGreaterThan(body);
    }
  });
});
