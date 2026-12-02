import { describe, expect, test } from "bun:test";
import type { CaptionSceneName } from "@narriflow/validators";
import { demoCues } from "./demo";
import { covers, separateCueHandoffs } from "./handoff";
import type { SceneCue } from "./input";
import { occludedWords, realFixtureCues } from "./readability-support";
import { CAPTION_SCENE_PROGRAMS, buildSceneProgram, drawableCues } from "./registry";
import type { Piece, ShapePiece, TextPiece } from "./scene";
import { fakeMeasure, sceneInput } from "./test-support";

/**
 * The handoff rule (`separateCueHandoffs`): two cues spoken one after the other (any speakers) never paint over each other's
 * words; where they would, they hand over at one time X = clamp(A's last covering end, lo, hi), lo = A's last word end (cut at
 * A's end), hi = B's first word start, and no word loses a spoken frame. Overlapping speech is never cut.
 */

const cue = (index: number, startMs: number, endMs: number, words: [string, number, number][], speaker: number | null = 0): SceneCue => ({
  index,
  startMs,
  endMs,
  speaker,
  language: "en",
  words: words.map(([text, start, end]) => ({ text, startMs: start, endMs: end, role: "body", key: null })),
});

const word = (id: string, text: string, fromMs: number, toMs: number, extra: Partial<TextPiece> = {}): TextPiece => ({
  id,
  kind: "text",
  z: 5,
  fromMs,
  toMs,
  track: { x: [[0, 540]], y: [[0, 1300]] },
  text,
  face: "Inter Tight Bold",
  sizePx: 80,
  letterSpacingEm: 0,
  fill: "#FFFFFF",
  anchor: "baseline-center",
  ...extra,
});

const card = (id: string, fromMs: number, toMs: number, z: number): ShapePiece => ({
  id,
  kind: "shape",
  z,
  fromMs,
  toMs,
  track: { x: [[0, 540]], y: [[0, 1270]] },
  path: [["M", -300, -80], ["L", 300, -80], ["L", 300, 80], ["L", -300, 80], ["Z"]],
  fill: { colour: "#222222" },
});

// A says FIRST 1000-1900 (cue ends 2000), B says SECOND from 2000; both drawn in the same place.
const CUES = [cue(0, 1000, 2000, [["FIRST", 1000, 1900]]), cue(1, 2000, 2900, [["SECOND", 2000, 2800]])];
const windowOf = (pieces: readonly Piece[], id: string) => {
  const piece = pieces.find((candidate) => candidate.id === id);
  return piece ? [piece.fromMs, piece.toMs] : null;
};

describe("separateCueHandoffs", () => {
  test("an exit running over the next cue's word and that cue's lead are cut at one handoff time", () => {
    // A's exit runs to 2060 (into SECOND's speech), B leads from 1940 (into FIRST's tail): X = clamp(2060, 1900, 2000) = 2000.
    const pieces = [word("t:0:w0", "FIRST", 900, 2060), word("t:1:w0", "SECOND", 1940, 2900)];
    const cut = separateCueHandoffs(pieces, CUES, fakeMeasure);
    expect(windowOf(cut, "t:0:w0")).toEqual([900, 2000]);
    expect(windowOf(cut, "t:1:w0")).toEqual([2000, 2900]);
  });

  test("a word drawn as letters leaves whole: the letters that do not cross B go with the ones that do", () => {
    // FIRST drawn as two parts: "FI" sits over SECOND, "RST" off to the right; both exit until 2060. Cutting only "FI" would
    // leave "RST" beside SECOND (Wallpaper's "ME" of "TIME" beside "TO").
    const right = { x: [[0, 1000]] as [number, number][], y: [[0, 1300]] as [number, number][] };
    const pieces = [
      word("t:0:w0l0", "FI", 900, 2060),
      word("t:0:w0l1", "RST", 900, 2060, { track: right }),
      word("t:0:w1", "ON", 900, 2060, { track: { x: [[0, 2000]], y: [[0, 300]] } }),
      word("t:1:w0", "SECOND", 2000, 2900),
    ];
    const cut = separateCueHandoffs(pieces, CUES, fakeMeasure);
    expect(windowOf(cut, "t:0:w0l0")).toEqual([900, 2000]);
    expect(windowOf(cut, "t:0:w0l1")).toEqual([900, 2000]);
    // Another word of A that crosses nothing keeps its own exit.
    expect(windowOf(cut, "t:0:w1")).toEqual([900, 2060]);
  });

  test("the handoff is A's own end when that falls between A's last word and B's first: only B's lead waits", () => {
    const pieces = [word("t:0:w0", "FIRST", 900, 1950), word("t:1:w0", "SECOND", 1800, 2900)];
    const cut = separateCueHandoffs(pieces, CUES, fakeMeasure);
    expect(windowOf(cut, "t:0:w0")).toEqual([900, 1950]);
    expect(windowOf(cut, "t:1:w0")).toEqual([1950, 2900]);
  });

  test("B's whole entrance waits, not just the piece that covers: a cut piece keeps its track and joins partway", () => {
    const fade: TextPiece = word("t:1:w0", "SECOND", 1800, 2900, { track: { x: [[0, 540]], y: [[0, 1300]], o: [[1800, 0], [2100, 1]] } });
    const pieces = [word("t:0:w0", "FIRST", 900, 1950), fade, card("t:1:card", 1800, 2900, 1)];
    const cut = separateCueHandoffs(pieces, CUES, fakeMeasure);
    expect(windowOf(cut, "t:1:card")).toEqual([1950, 2900]);
    expect((cut.find((piece) => piece.id === "t:1:w0") as TextPiece).track).toBe(fade.track);
  });

  test("no collision or a clip-wide piece: the same pieces back", () => {
    const apart = [word("t:0:w0", "FIRST", 900, 2060), word("t:1:w0", "SECOND", 1940, 2900, { track: { x: [[0, 540]], y: [[0, 700]] } })];
    expect(separateCueHandoffs(apart, CUES, fakeMeasure)).toBe(apart);
    const clipWide = [word("t:0:w0", "FIRST", 900, 1950), word("t:frame", "LIVE", 0, 5000)];
    expect(separateCueHandoffs(clipWide, CUES, fakeMeasure)).toBe(clipWide);
  });

  test("a speaker change drawn in the same place hands over as one speaker does; speakers in their own lanes never meet", () => {
    // Dossier at 14133 drew speaker 4's JUST over speaker 2's OPEN while it was spoken.
    const speakers = [CUES[0]!, { ...CUES[1]!, speaker: 1 }];
    const sharedPlace = [word("t:0:w0", "FIRST", 900, 2060), word("t:1:w0", "SECOND", 1940, 2900)];
    const cut = separateCueHandoffs(sharedPlace, speakers, fakeMeasure);
    expect(windowOf(cut, "t:0:w0")).toEqual([900, 2000]);
    expect(windowOf(cut, "t:1:w0")).toEqual([2000, 2900]);
    expect(separateCueHandoffs(sharedPlace, [CUES[0]!, { ...CUES[1]!, speaker: null }], fakeMeasure)).toEqual(cut);
    const lanes = [word("t:0:w0", "FIRST", 900, 2060), word("t:1:w0", "SECOND", 1940, 2900, { track: { x: [[0, 540]], y: [[0, 400]] } })];
    expect(separateCueHandoffs(lanes, speakers, fakeMeasure)).toBe(lanes);
  });

  test("overlapping speech is never cut: no handoff time keeps both voices' spoken frames", () => {
    // B starts speaking at 1500, while A's FIRST is spoken to 1900: cutting at any time would take frames from one of them.
    const overlap = [cue(0, 1000, 2000, [["FIRST", 1000, 1900]]), cue(1, 1500, 2900, [["SECOND", 1500, 2800]], 1)];
    const pieces = [word("t:0:w0", "FIRST", 900, 2000), word("t:1:w0", "SECOND", 1400, 2900)];
    expect(separateCueHandoffs(pieces, overlap, fakeMeasure)).toBe(pieces);
    expect(separateCueHandoffs(pieces, [overlap[0]!, { ...overlap[1]!, speaker: 0 }], fakeMeasure)).toBe(pieces);
  });

  test("a later cue that collides with an earlier one beyond the next is still found (windows that reach past a cue)", () => {
    // A's word is held to 3500 over cue 2's word; cue 1 sits elsewhere.
    const cues = [...CUES, cue(2, 3000, 3900, [["THIRD", 3000, 3800]])];
    const pieces = [word("t:0:w0", "FIRST", 900, 3500), word("t:1:w0", "SECOND", 1940, 2900, { track: { x: [[0, 540]], y: [[0, 400]] } }), word("t:2:w0", "THIRD", 2900, 3900)];
    const cut = separateCueHandoffs(pieces, cues, fakeMeasure);
    expect(windowOf(cut, "t:0:w0")).toEqual([900, 3000]);
    expect(windowOf(cut, "t:2:w0")).toEqual([3000, 3900]);
  });

  test("a shape covers a word only painted above it: a card the next cue's words sit on is no collision", () => {
    const below = [card("t:0:card", 900, 5000, 1), word("t:0:w0", "FIRST", 900, 1950), word("t:1:w0", "SECOND", 2000, 2900)];
    expect(separateCueHandoffs(below, CUES, fakeMeasure)).toBe(below);
    const above = [word("t:0:w0", "FIRST", 900, 1950), word("t:1:w0", "SECOND", 2000, 2900), card("t:0:card", 900, 2400, 9)];
    expect(windowOf(separateCueHandoffs(above, CUES, fakeMeasure), "t:0:card")).toEqual([900, 2000]);
    const box = { x1: 0, y1: 0, x2: 10, y2: 10 };
    expect(covers({ box, kind: "text", z: 1, order: 0 }, { box, kind: "text", z: 5, order: 1 })).toBe(true);
    expect(covers({ box, kind: "shape", z: 5, order: 0 }, { box, kind: "text", z: 5, order: 1 })).toBe(false);
    expect(covers({ box, kind: "shape", z: 5, order: 2 }, { box, kind: "text", z: 5, order: 1 })).toBe(true);
  });

  test("A's pieces that cover nothing keep their times: a backdrop shared by a run of cues outlives the cut", () => {
    // Index's card: named for the run's first cue, it carries the next cues' words above it.
    const pieces = [card("t:0:card", 800, 6000, 1), word("t:0:w0", "FIRST", 900, 2060), word("t:1:w0", "SECOND", 1940, 2900)];
    const cut = separateCueHandoffs(pieces, CUES, fakeMeasure);
    expect(windowOf(cut, "t:0:card")).toEqual([800, 6000]);
    expect(windowOf(cut, "t:0:w0")).toEqual([900, 2000]);
  });

  test("a piece left with no time is dropped, and A's word spoken past its cue's end hands over at the cue's end", () => {
    // FIRST is spoken to 2200, past its cue's end at 2000 (the overrun cut): lo = 2000, B's lead from 1500 waits until 2000.
    const cues = [cue(0, 1000, 2000, [["FIRST", 1000, 2200]]), cue(1, 2000, 2900, [["SECOND", 2000, 2800]])];
    const pieces = [word("t:0:w0", "FIRST", 900, 2000), word("t:1:w0", "SECOND", 1500, 2900), word("t:1:spark", "SECOND", 1500, 1800)];
    const cut = separateCueHandoffs(pieces, cues, fakeMeasure);
    expect(windowOf(cut, "t:1:w0")).toEqual([2000, 2900]);
    expect(windowOf(cut, "t:1:spark")).toBeNull();
  });
});

describe("every program through the registry", () => {
  // Sol's two-cue probe (`sol/probe.json`): FIRST 1000-2000 then SECOND 2000-2900 collided in these programs before the rule.
  const probe = demoCues({ lines: ["FIRST@1000", "SECOND@2000"] }).cues;
  const NAMES: CaptionSceneName[] = ["dossier", "hollow", "ticker", "chrome", "reveal", "spine", "boom", "aura", "verified", "tape", "beat", "stretch", "hype", "slice", "heft", "popup", "signal", "bulletin"];

  test.each(NAMES)("%s: the two-cue probe hands over without covering a spoken word, with one speaker and across a speaker change", (name) => {
    expect(occludedWords(name, probe)).toEqual([]);
    const change = probe.map((cue, index) => ({ ...cue, speaker: index }));
    expect(occludedWords(name, change)).toEqual([]);
  });

  test("pieces that cover nothing keep their times on the real fixture: Index's run card and Dialogue's thread", () => {
    // Fable's S3 regression: the card `index:0:card:a` was cut from [-132, 27013) to [-132, 470), and Dialogue's earlier bubbles
    // left the thread at the next cue. Each still ends where the template ends it (a bubble's start may wait for its own handoff).
    const cues = drawableCues(realFixtureCues());
    for (const [name, kept] of [["index", /^index:0:card/], ["dialogue", /^dialogue:\d+:body$/]] as const) {
      const input = sceneInput(cues);
      const own = CAPTION_SCENE_PROGRAMS[name].program.build({ ...input, measure: fakeMeasure }).pieces.filter((piece) => kept.test(piece.id));
      const after = new Map(buildSceneProgram(name, input).pieces.map((piece) => [piece.id, piece.toMs]));
      expect(own.length, name).toBeGreaterThan(0);
      for (const piece of own) expect(after.get(piece.id), piece.id).toBe(piece.toMs);
    }
  });

  test("the rule runs after the program and before the face remap: a template that never collides builds unchanged", () => {
    const input = sceneInput(drawableCues(probe));
    const own = CAPTION_SCENE_PROGRAMS.lyrics.program.build({ ...input, cues: drawableCues(probe) }).pieces;
    expect(buildSceneProgram("lyrics", input).pieces).toEqual(own);
  });
});
