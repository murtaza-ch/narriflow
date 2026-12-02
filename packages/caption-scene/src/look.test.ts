import { describe, expect, test } from "bun:test";
import { CAPTION_SCENE_NAMES, type CaptionSceneName, getCaptionPresetById } from "@narriflow/validators";
import { demoCues, SCENE_EDGE_DEMOS, sceneEdgeDemo } from "./demo";
import type { SceneCue } from "./input";
import { type SceneLookPaint, applySceneLook, faceMappedMeasure, isDressedPiece, remapPieceFaces, sceneCase, sceneFaceMap, sceneLocked, sceneLookKey } from "./look";
import { exportFrameTimes } from "./frame-grid";
import { adversarialInputs, isWordPiece, looseText, occludedWords, realFixtureCues, unreadableWords, wordReadableAt, wordSamples } from "./readability-support";
import { buildCaptionScene, buildSceneProgram, captionSceneCapabilities, captionSceneDemo, drawableCues, finishCaptionScene, sceneBuildKey, sceneInputFromPreset, sceneLookBuildKey } from "./registry";
import { type CaptionScene, type Measure, type Piece, SCENE_PIECE_BUDGET, type TextPiece } from "./scene";
import { fakeMeasure, sceneInput } from "./test-support";

/**
 * The Scene Look (ADR 0026): the look stage's unit behaviour, the program stage, the preset mapping and keys, and the one
 * conformance suite every template with capabilities owes (the T2 waves tag templates against it): it loops over every Scene
 * Style that declares capabilities, so a wave adds a template by declaring them.
 */

/** Every Scene Style that declares Scene Look capabilities. */
const CAPABLE = CAPTION_SCENE_NAMES.filter((name) => captionSceneCapabilities(name) !== null);
const UNTAGGED = CAPTION_SCENE_NAMES.filter((name) => captionSceneCapabilities(name) === null);

/** A measure that tells faces apart: each face draws at its own width, so a mapped face re-fits the layout. */
const faceMeasure: Measure = (text, face, sizePx, letterSpacingEm) => {
  const width = 0.45 + (face.length % 7) * 0.04;
  return { advance: [...text].length * (width + letterSpacingEm) * sizePx - letterSpacingEm * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx };
};

const realCues = realFixtureCues();

/** Long tokens, short cues and an emphasis joined to its punctuation. */
const stressCues = demoCues({ lines: ["extraordinarily-long-hyphenated-token:h@900 ok", "go", "it:m added:b $4.2M:h@820", "WAIT!:h@400", "a:m b:b"] }).cues;

function inputsOf(name: CaptionSceneName): Record<string, readonly SceneCue[]> {
  return {
    demo: captionSceneDemo(name).cues,
    ...Object.fromEntries(SCENE_EDGE_DEMOS.map((kind) => [kind, sceneEdgeDemo(kind).cues])),
    real: realCues,
    stress: stressCues,
  };
}

/** `sceneInput`'s own colours, so the default build stands in for a build with these. */
const BASE_COLOURS = { primary: "#FFFFFF", highlight: "#FFE9A8", accent: "#FFFFFF", shadow: "#000000" } as const;
/** Colour probes far apart in hue and lightness, so no template's contrast fallback rejects all of them. */
const COLOUR_PROBES = ["#13579B", "#F2C14E", "#E0457B"] as const;
const ALL_LOOK: SceneLookPaint = { outline: { widthPx: 6, colour: "#112233" }, shadow: { kind: "soft", colour: "#000000" } };
const LOOK_ID = /^[a-z0-9-]{1,32}$/;

const cueOf = (piece: Piece) => Number(piece.id.split(":")[1]);
const LOOK_SUFFIX = /:look-(outline|shade\d*)$/;
const isLookPiece = (piece: Piece) => LOOK_SUFFIX.test(piece.id);

function build(name: CaptionSceneName, cues: readonly SceneCue[], extra: Parameters<typeof sceneInput>[1] = {}): CaptionScene {
  return buildCaptionScene(name, sceneInput(cues, extra));
}

/** Pieces in the Studio's paint order: by z, then as listed (libass sorts events by layer, then in read order). */
const paintOrder = (pieces: readonly Piece[]) => pieces.map((piece, index) => ({ piece, index })).sort((a, b) => a.piece.z - b.piece.z || a.index - b.index).map(({ piece }) => piece);

describe("applySceneLook", () => {
  const word = (id: string, z: number, extra: Partial<TextPiece> = {}): TextPiece => ({
    id,
    kind: "text",
    z,
    fromMs: 0,
    toMs: 1000,
    track: { x: [[0, 100]], y: [[0, 100]], colour: [[0, "#FFFFFF"], [500, "#FF0000"]] },
    text: "hello",
    face: "Anton",
    sizePx: 100,
    letterSpacingEm: 0,
    fill: "#FFFFFF",
    anchor: "baseline-center",
    ...extra,
  });
  const plate: Piece = { id: "t:0:plate", kind: "shape", z: 0, fromMs: 0, toMs: 1000, track: {}, path: [["M", 0, 0], ["L", 10, 0], ["Z"]], element: "plate" };
  const scene: CaptionScene = {
    pieces: [
      plate,
      word("t:0:w0", 1, { stroke: { widthPx: 4, colour: "#000000" }, shadows: [{ dx: 0, dy: 2, blur: 0, colour: "#000000", alpha: 1 }] }),
      word("t:0:w1", 1, { stroke: { widthPx: 2, colour: "#FFFFFF" } }),
      word("t:0:w1:shade", 0, { shade: true }),
      word("t:0:echo", 1, { copy: true, fillAlpha: 0, stroke: { widthPx: 4, colour: "#FF0000" } }),
      word("t:1:w0", 1),
    ],
  };

  test("no look, or an empty one, is the same scene", () => {
    expect(applySceneLook(scene, undefined)).toBe(scene);
    expect(applySceneLook(scene, {})).toBe(scene);
    expect(applySceneLook(scene, { hidden: [] })).toBe(scene);
    expect(sceneLookKey({ hidden: [] })).toBe("");
  });

  test("hidden drops its element, ignores unknown ids and keeps every other piece object", () => {
    const looked = applySceneLook(scene, { hidden: ["plate", "nope"] });
    expect(looked.pieces.map((piece) => piece.id)).toEqual(scene.pieces.slice(1).map((piece) => piece.id));
    for (const [at, piece] of looked.pieces.entries()) expect(piece).toBe(scene.pieces[at + 1]!);
  });

  test("an outline strips template outlines of words and copies, keeps glyph weight and hollow strokes, and draws one copy per word under its layer", () => {
    const looked = applySceneLook(scene, { outline: { widthPx: 6, colour: "#00FF00" } });
    const byId = new Map(looked.pieces.map((piece) => [piece.id, piece as TextPiece]));
    expect(byId.get("t:0:w0")!.stroke).toBeUndefined();
    expect(byId.get("t:0:w1")!.stroke).toEqual({ widthPx: 2, colour: "#FFFFFF" });
    expect(byId.get("t:0:echo")).toBe(scene.pieces[4] as TextPiece);
    expect(byId.get("t:1:w0")).toBe(scene.pieces[5] as TextPiece);
    const copies = looked.pieces.filter((piece) => piece.id.endsWith(":look-outline")) as TextPiece[];
    expect(copies.map((piece) => piece.id)).toEqual(["t:0:w0:look-outline", "t:0:w1:look-outline", "t:1:w0:look-outline"]);
    for (const copy of copies) {
      expect(copy).toMatchObject({ copy: true, fillAlpha: 0, fill: "#00FF00" });
      expect(copy.track.colour).toBeUndefined();
      expect(copy.shadows).toBeUndefined();
    }
    // The copy over a glyph-weight stroke reaches past it by the user's width.
    expect(copies[1]!.stroke).toEqual({ widthPx: 8, colour: "#00FF00" });
    // Both cue-0 copies paint before (under) the first word of cue 0's layer; cue 1's before its own word.
    const ids = looked.pieces.map((piece) => piece.id);
    expect(ids.indexOf("t:0:w1:look-outline")).toBeLessThan(ids.indexOf("t:0:w0"));
    expect(ids.indexOf("t:1:w0:look-outline")).toBe(ids.indexOf("t:1:w0") - 1);
    // `"none"` strips without copies.
    const stripped = applySceneLook(scene, { outline: "none" });
    expect(stripped.pieces.some((piece) => piece.id.endsWith(":look-outline"))).toBe(false);
    expect((stripped.pieces[1] as TextPiece).stroke).toBeUndefined();
  });

  test("a shadow is a shade piece per filled word, in em of its size, never a `shadows` entry; the template's are dropped; none removes them", () => {
    const soft = applySceneLook(scene, { shadow: { kind: "soft", colour: "#123456" } });
    // The template's shadow piece and the word's own shadows go.
    expect(soft.pieces.some((piece) => piece.id === "t:0:w1:shade")).toBe(false);
    expect((soft.pieces.find((piece) => piece.id === "t:0:w0") as TextPiece).shadows).toBeUndefined();
    const shade = soft.pieces.find((piece) => piece.id === "t:0:w0:look-shade") as TextPiece;
    expect(shade).toMatchObject({ shade: true, fill: "#123456", origin: { dx: 0, dy: -4 }, track: { o: [[0, 0.55]], blur: [[0, 8]] } });
    // Its silhouette includes the word's outline band; no colour track and no shadows of its own.
    expect(shade.stroke).toEqual({ widthPx: 4, colour: "#123456" });
    expect(shade.track.colour).toBeUndefined();
    expect(shade.shadows).toBeUndefined();
    // Copies and elements keep theirs; hollow pieces get none.
    expect(soft.pieces.find((piece) => piece.id === "t:0:echo")).toBe(scene.pieces[4]!);
    expect(soft.pieces.some((piece) => piece.id === "t:0:echo:look-shade")).toBe(false);
    const none = applySceneLook(scene, { shadow: "none" });
    expect((none.pieces.find((piece) => piece.id === "t:0:w0") as TextPiece).shadows).toBeUndefined();
    expect(none.pieces.some((piece) => piece.shade)).toBe(false);
    expect(none.pieces.find((piece) => piece.id === "t:1:w0")).toBe(scene.pieces[5]!);
  });

  test("a word's opacity and blur carry into its shade", () => {
    const fading: CaptionScene = { pieces: [word("t:0:w0", 1, { track: { o: [[0, 0], [200, 1, "out"]], blur: [[0, 6]] } })] };
    const shade = applySceneLook(fading, { shadow: { kind: "glow", colour: "#000000" } }).pieces[0] as TextPiece;
    expect(shade.track.o).toEqual([[0, 0], [200, 0.85, "out"]]);
    expect(shade.track.blur![0]![0]).toBe(0);
    expect(shade.track.blur![0]![1]).toBeCloseTo(Math.hypot(6, 14), 9);
  });

  test("with an outline and a shadow, each layer paints shades, then outline copies, then words", () => {
    const looked = applySceneLook(scene, { outline: { widthPx: 6, colour: "#00FF00" }, shadow: { kind: "hard", colour: "#123456" } });
    const cue0 = looked.pieces.filter((piece) => piece.id.startsWith("t:0:") && piece.z === 1).map((piece) => piece.id);
    expect(cue0).toEqual(["t:0:w0:look-shade", "t:0:w1:look-shade", "t:0:w0:look-outline", "t:0:w1:look-outline", "t:0:w0", "t:0:w1", "t:0:echo"]);
  });

  test("a copy marked `ink` is dressed as a word: its own shade and outline copy keep its element and clip, at the head of its layer", () => {
    const clip = { x1: [[0, 0]], x2: [[0, 50]], y1: [[0, -60]], y2: [[0, 60]] } as const;
    const inked: CaptionScene = {
      pieces: [word("t:0:w0", 1), { ...plate, id: "t:0:fill", z: 2, element: "flood" }, word("t:0:w0flood", 3, { copy: true, ink: true, element: "flood", clip })],
    };
    const looked = applySceneLook(inked, { outline: { widthPx: 6, colour: "#00FF00" }, shadow: { kind: "soft", colour: "#000000" } });
    expect(looked.pieces.map((piece) => piece.id)).toEqual(["t:0:w0:look-shade", "t:0:w0:look-outline", "t:0:w0", "t:0:fill", "t:0:w0flood:look-shade", "t:0:w0flood:look-outline", "t:0:w0flood"]);
    for (const id of ["t:0:w0flood:look-shade", "t:0:w0flood:look-outline"]) {
      const piece = looked.pieces.find((item) => item.id === id)!;
      expect(piece).toMatchObject({ element: "flood", clip, z: 3 });
      expect(piece.ink).toBeUndefined();
    }
    // Hidden with its element, it takes its look pieces with it.
    const hidden = applySceneLook(inked, { outline: { widthPx: 6, colour: "#00FF00" }, hidden: ["flood"] });
    expect(hidden.pieces.map((piece) => piece.id)).toEqual(["t:0:w0:look-outline", "t:0:w0"]);
  });

  test("an outline alone turns the shadows a word keeps into shade pieces under its outline copy", () => {
    const looked = applySceneLook(scene, { outline: { widthPx: 6, colour: "#00FF00" } });
    expect((looked.pieces.find((piece) => piece.id === "t:0:w0") as TextPiece).shadows).toBeUndefined();
    const ids = looked.pieces.map((piece) => piece.id);
    expect(ids.indexOf("t:0:w0:look-shade0")).toBeLessThan(ids.indexOf("t:0:w0:look-outline"));
    expect(looked.pieces.find((piece) => piece.id === "t:0:w0:look-shade0")).toMatchObject({ fill: "#000000", track: { o: [[0, 1]] } });
  });
});

describe("the program stage", () => {
  test("sceneCase keeps the user's case and the template's own rule otherwise", () => {
    expect(sceneCase({}, "taste")).toBe("TASTE");
    expect(sceneCase({ keepCase: true }, "taste")).toBe("taste");
    expect(sceneCase({}, "taste", (text) => `<${text}>`)).toBe("<taste>");
  });

  test("faces map inside the measure once and on the pieces, decorations in the face included", () => {
    const capabilities = captionSceneCapabilities("signal")!;
    const map = sceneFaceMap(capabilities, { text: { face: "Chakra Petch" } })!;
    // The text face takes the template's hero face; the hero face is left alone (the mapping is applied once, not chained).
    expect([...map.entries()]).toEqual([["JetBrains Mono Medium", { face: "Chakra Petch" }]]);
    const calls: string[] = [];
    const spy: Measure = (text, face, sizePx, letterSpacingEm) => {
      calls.push(face);
      return fakeMeasure(text, face, sizePx, letterSpacingEm);
    };
    faceMappedMeasure(spy, map)("a", "JetBrains Mono Medium", 10, 0);
    faceMappedMeasure(spy, map)("a", "Chakra Petch", 10, 0);
    expect(calls).toEqual(["Chakra Petch", "Chakra Petch"]);
    const { cues } = captionSceneDemo("signal");
    const mapped = build("signal", cues, { measure: faceMeasure, faces: { text: { face: "Anton" }, hero: "Caveat Brush" } });
    const faces = new Set(mapped.pieces.flatMap((piece) => (piece.kind === "text" ? [piece.face] : [])));
    expect([...faces].sort()).toEqual(["Anton", "Caveat Brush"]);
    // The counter is a decoration in the text face: it follows the text face.
    expect((mapped.pieces.find((piece) => piece.id === "signal:1:counter") as TextPiece).face).toBe("Anton");
    // The layout re-fits: a different face width moves the words.
    const plain = build("signal", cues, { measure: faceMeasure });
    expect(JSON.stringify(mapped.pieces.find((piece) => piece.id === "signal:0:w0")!.track)).not.toBe(JSON.stringify(plain.pieces.find((piece) => piece.id === "signal:0:w0")!.track));
  });

  test("an upload with no catalog face keeps the template face as its fallback", () => {
    const upload = { id: "font_1", fingerprint: "abc" };
    const map = sceneFaceMap(captionSceneCapabilities("bulletin")!, { text: { upload } })!;
    expect(map.get("Inter Tight Bold")).toEqual({ face: "Inter Tight Bold", upload });
    expect(map.get("Archivo Black")).toBeUndefined();
    const pieces = remapPieceFaces(build("bulletin", captionSceneDemo("bulletin").cues).pieces, map);
    for (const piece of pieces) if (piece.kind === "text") expect(piece.upload === undefined).toBe(piece.face === "Archivo Black");
  });

  // The last untagged style (late in the waves' order); skipped once every style declares capabilities.
  const untagged = UNTAGGED.at(-1);
  test.skipIf(untagged === undefined)("an untagged template ignores the Scene Look", () => {
    const name = untagged!;
    const { cues } = captionSceneDemo(name);
    const plain = build(name, cues);
    const looked = build(name, cues, { faces: { text: { face: "Anton" } }, keepCase: true, hidden: ["x"], look: ALL_LOOK });
    expect(JSON.stringify(looked)).toBe(JSON.stringify(plain));
  });

  test("a locked control is ignored (Hollow's outline is its design)", () => {
    const { cues } = captionSceneDemo("hollow");
    const plain = build("hollow", cues);
    expect(JSON.stringify(build("hollow", cues, { look: { outline: "none" } }))).toBe(JSON.stringify(plain));
    expect(sceneLookBuildKey("hollow", { look: { outline: "none" } })).toBe("");
  });

  test("hidden elements come from the input's `hidden` alone", () => {
    expect(sceneLookBuildKey("signal", { hidden: ["cursor"] })).not.toBe("");
    const { cues } = captionSceneDemo("signal");
    expect(build("signal", cues, { hidden: ["cursor"] }).pieces.some((piece) => piece.element === "cursor")).toBe(false);
  });

  test("buildCaptionScene is the program stage finished by the look stage", () => {
    const input = sceneInput(captionSceneDemo("trail").cues, { look: ALL_LOOK, hidden: ["ticks"] });
    expect(JSON.stringify(finishCaptionScene("trail", buildSceneProgram("trail", input), input))).toBe(JSON.stringify(buildCaptionScene("trail", input)));
  });
});

describe("sceneInputFromPreset and the keys", () => {
  const signal = getCaptionPresetById("signal")!.preset;
  const canvas = { width: 1080, height: 1920 };
  const cues = captionSceneDemo("signal").cues;
  const of = (preset: typeof signal, uploadName?: string) => sceneInputFromPreset(preset, { cues, canvas, measure: fakeMeasure, ...(uploadName ? { uploadName: () => uploadName } : {}) });

  test("a catalogue preset sets no Scene Look and its build key has no look entry", () => {
    const input = of(signal);
    for (const key of ["faces", "keepCase", "hidden", "look"] as const) expect(input[key]).toBeUndefined();
    expect(input.colours.extra).toBeUndefined();
    // The key's last entry is the frame rate (null here); a program look adds one entry after it.
    const plain = JSON.parse(sceneBuildKey("signal", input, "en")) as unknown[];
    expect(plain.at(-1)).toBeNull();
    expect((JSON.parse(sceneBuildKey("signal", { ...input, keepCase: true }, "en")) as unknown[]).length).toBe(plain.length + 1);
  });

  test("the look fields become program and look inputs", () => {
    const upload = { id: "font_1", fingerprint: "abc" };
    const input = of({ ...signal, sceneFontName: "Anton", heroFontName: "Unbounded", fontAsset: upload, textTransform: "lowercase", sceneHidden: ["cursor"], sceneColours: { "split-left": "#123456" }, sceneOutlineWidth: 4, outlineColor: "#00FF00", sceneShadow: "glow", shadowColor: "#FF0000" });
    expect(input.faces).toEqual({ text: { face: "Anton", upload }, hero: "Unbounded" });
    expect(input.keepCase).toBe(true);
    expect(input.hidden).toEqual(["cursor"]);
    expect(input.colours.extra).toEqual({ "split-left": "#123456" });
    expect(input.look).toEqual({ outline: { widthPx: 4, colour: "#00FF00" }, shadow: { kind: "glow", colour: "#FF0000" } });
    expect(of({ ...signal, sceneOutlineWidth: 0, sceneShadow: "none" }).look).toEqual({ outline: "none", shadow: "none" });
    // Twice the size, twice the outline (the template's scale).
    expect(of({ ...signal, fontSize: signal.fontSize * 2, sceneOutlineWidth: 4 }).look?.outline).toEqual({ widthPx: 8, colour: signal.outlineColor });
  });

  test("an upload named like a vendored caption face is drawn as that face (the Text Layer rule)", () => {
    const upload = { id: "font_1", fingerprint: "abc" };
    expect(of({ ...signal, fontAsset: upload }, "ANTON REGULAR").faces).toEqual({ text: { face: "Anton" } });
    expect(of({ ...signal, fontAsset: upload, sceneFontName: "Unbounded" }, "Anton Regular").faces).toEqual({ text: { face: "Anton" } });
    expect(of({ ...signal, fontAsset: upload }, "Brand Sans").faces).toEqual({ text: { upload } });
    expect(of({ ...signal, fontAsset: upload }).faces).toEqual({ text: { upload } });
  });

  test("the program key covers program inputs only; the look key covers the look", () => {
    const base = of(signal);
    const key = sceneBuildKey("signal", base, "en");
    const looked = of({ ...signal, sceneOutlineWidth: 6, sceneShadow: "hard" });
    expect(sceneBuildKey("signal", looked, "en")).toBe(key);
    expect(sceneLookBuildKey("signal", looked)).not.toBe(sceneLookBuildKey("signal", base));
    for (const changed of [{ sceneFontName: "Anton" as const }, { heroFontName: "Anton" as const }, { textTransform: "uppercase" as const }, { sceneHidden: ["cursor"] }, { sceneColours: { "split-left": "#000000" } }, { fontAsset: { id: "f", fingerprint: "x" } }]) {
      expect(sceneBuildKey("signal", of({ ...signal, ...changed }), "en"), JSON.stringify(changed)).not.toBe(key);
    }
  });
});

describe("templates without capabilities", () => {
  test("tag no piece as an element, a copy or a shade", () => {
    for (const name of UNTAGGED) {
      for (const cues of [captionSceneDemo(name).cues, sceneEdgeDemo("one-word").cues]) {
        const tagged = build(name, cues).pieces.find((piece) => piece.element !== undefined || piece.copy || piece.shade);
        expect(tagged?.id, `${name} tags ${tagged?.id}`).toBeUndefined();
      }
    }
  }, 300_000);
});

/** A scene's word pieces by the cue their id names; a piece naming no cue is a candidate for every cue (`wordReadableAt`). */
function wordPiecesOf(scene: CaptionScene): (cue: number) => readonly TextPiece[] {
  const byCue = new Map<number, TextPiece[]>();
  const loose: TextPiece[] = [];
  for (const piece of scene.pieces) {
    if (!isWordPiece(piece)) continue;
    const part = piece.id.split(":")[1];
    if (part === undefined || !/^\d+$/.test(part)) loose.push(piece);
    else {
      const list = byCue.get(Number(part));
      if (list) list.push(piece);
      else byCue.set(Number(part), [piece]);
    }
  }
  return (cue) => (loose.length === 0 ? (byCue.get(cue) ?? []) : [...(byCue.get(cue) ?? []), ...loose]);
}

interface WordSample {
  readonly cue: number;
  readonly text: string;
  readonly t: number;
}

/** Each sampled time (10 ms) of each spoken word at which `plain` shows it. */
function shownSamples(cues: readonly SceneCue[], plain: CaptionScene): WordSample[] {
  const words = wordPiecesOf(plain);
  const shown: WordSample[] = [];
  drawableCues(cues).forEach((cue, number) => {
    const pieces = words(number);
    for (const word of cue.words) {
      if (looseText(word.text) === "") continue;
      for (let t = word.startMs; t < word.endMs; t += 10) if (wordReadableAt(pieces, number, word.text, t)) shown.push({ cue: number, text: word.text, t });
    }
  });
  return shown;
}

/** The samples the default scene shows (`shownSamples`) at which `looked` does not. */
function lessVisible(shown: readonly WordSample[], looked: CaptionScene): string[] {
  const words = wordPiecesOf(looked);
  return shown.filter((sample) => !wordReadableAt(words(sample.cue), sample.cue, sample.text, sample.t)).map((sample) => `"${sample.text}" of cue ${sample.cue} at ${sample.t}`);
}

for (const name of CAPABLE) {
  describe(`${name}: Scene Look conformance`, () => {
    const capabilities = captionSceneCapabilities(name)!;
    const everyElement = capabilities.elements.map((element) => element.id);
    const inputs = inputsOf(name);
    // Each input's program is built once and shared by the tests (a build is the suite's main cost); a look-only variant
    // finishes that program (`buildCaptionScene` is the program finished by the look stage, tested above).
    const programs = new Map<string, CaptionScene>();
    const programOf = (input: string): CaptionScene => {
      const cached = programs.get(input);
      if (cached) return cached;
      const program = buildSceneProgram(name, sceneInput(inputs[input]!));
      programs.set(input, program);
      return program;
    };
    const lookOf = (input: string, look?: SceneLookPaint): CaptionScene => finishCaptionScene(name, programOf(input), look ? { look } : {});
    const plainOf = (input: string) => lookOf(input);

    test("declares well-formed capabilities", () => {
      const elementIds = capabilities.elements.map((element) => element.id);
      const colourIds = (capabilities.extraColours ?? []).map((colour) => colour.id);
      for (const id of [...elementIds, ...colourIds]) expect(id, id).toMatch(LOOK_ID);
      expect(new Set(elementIds).size).toBe(elementIds.length);
      expect(new Set(colourIds).size).toBe(colourIds.length);
      expect(elementIds.length).toBeLessThanOrEqual(32);
      expect(colourIds.length).toBeLessThanOrEqual(12);
      for (const colour of capabilities.extraColours ?? []) expect(colour.default, colour.id).toMatch(/^#[0-9A-F]{6}$/i);
      // Face groups: the text face first, ids unique, no face in two groups.
      expect(capabilities.faces[0]?.id).toBe("text");
      expect(new Set(capabilities.faces.map((group) => group.id)).size).toBe(capabilities.faces.length);
      const faces = capabilities.faces.flatMap((group) => group.faces);
      expect(new Set(faces).size, "a face is in two groups").toBe(faces.length);
    });

    test("declares element ids that are exactly the tags its pieces use, faces its pieces draw, and every face its words draw", () => {
      const used = new Set<string>();
      const drawn = new Set<string>();
      const wordFaces = new Set<string>();
      const declaredFaces = new Set<string>(capabilities.faces.flatMap((group) => group.faces));
      for (const input of Object.keys(inputs)) {
        for (const piece of plainOf(input).pieces) {
          if (piece.element !== undefined) used.add(piece.element);
          if (piece.kind === "text") drawn.add(piece.face);
          if (isWordPiece(piece)) wordFaces.add(piece.face);
        }
      }
      expect([...used].sort()).toEqual([...everyElement].sort());
      for (const face of capabilities.faces.flatMap((group) => group.faces)) expect(drawn.has(face), `${face} is declared but never drawn`).toBe(true);
      // Every word face is in a group, or "Text font" would change only some letters (unless the template locks faces).
      if (!sceneLocked(capabilities, "faces")) expect([...wordFaces].filter((face) => !declaredFaces.has(face)), "word faces in no group").toEqual([]);
    }, 60_000);

    test("every word piece draws a spoken word of its cue", () => {
      for (const [input, cues] of Object.entries(inputs)) {
        const drawn = drawableCues(cues);
        for (const piece of plainOf(input).pieces) {
          if (!isWordPiece(piece)) continue;
          const cue = drawn[cueOf(piece)]!;
          expect(cue.words.some((word) => looseText(word.text).includes(looseText(piece.text))), `${input}: ${piece.id} draws "${piece.text}"`).toBe(true);
        }
      }
    }, 60_000);

    test("hiding elements or adding a look never makes a word less visible than the default scene", () => {
      for (const [input, cues] of Object.entries(inputs)) {
        const shown = shownSamples(cues, plainOf(input));
        const variants: [string, Parameters<typeof sceneInput>[1]][] = [
          ["every element hidden", { hidden: everyElement }],
          ["every element hidden, every look on", { hidden: everyElement, look: ALL_LOOK }],
          ["outline none, shadow none", { look: { outline: "none", shadow: "none" } }],
          ...(input === "real" ? everyElement.map((id): [string, Parameters<typeof sceneInput>[1]] => [`${id} hidden`, { hidden: [id] }]) : []),
        ];
        for (const [label, extra] of variants) {
          const looked = extra.hidden ? build(name, cues, extra) : lookOf(input, extra.look);
          if (extra.hidden?.length === everyElement.length) expect(looked.pieces.some((piece) => piece.element !== undefined), `${input}: an element survived`).toBe(false);
          expect(lessVisible(shown, looked).slice(0, 5), `${input} (${label})`).toEqual([]);
        }
      }
    }, 300_000);

    test("the look adds no `shadows`: its shadows and outlines are pieces", () => {
      for (const input of Object.keys(inputs)) {
        const program = new Map(plainOf(input).pieces.map((piece) => [piece.id, piece]));
        for (const look of [ALL_LOOK, { shadow: { kind: "glow", colour: "#000000" } }, { outline: { widthPx: 4, colour: "#FFFFFF" } }] as const satisfies readonly SceneLookPaint[]) {
          for (const piece of lookOf(input, look).pieces) {
            if (!piece.shadows) continue;
            expect(isLookPiece(piece), `${input}: ${piece.id}`).toBe(false);
            expect(piece.shadows, `${input}: ${piece.id} gained shadows`).toEqual(program.get(piece.id)?.shadows ?? []);
          }
        }
      }
    }, 60_000);

    test("no template piece paints between a look piece (outline copy or shade) and its word (it would be covered)", () => {
      for (const input of Object.keys(inputs)) {
        const ordered = paintOrder(lookOf(input, ALL_LOOK).pieces);
        const at = new Map(ordered.map((piece, index) => [piece.id, index]));
        for (const [index, look] of ordered.entries()) {
          if (!isLookPiece(look)) continue;
          const wordAt = at.get(look.id.replace(LOOK_SUFFIX, ""))!;
          expect(wordAt, `${input}: ${look.id} paints after its word`).toBeGreaterThan(index);
          for (const between of ordered.slice(index + 1, wordAt)) {
            if (isDressedPiece(between) || isLookPiece(between)) continue;
            const overlaps = between.fromMs < look.toMs && look.fromMs < between.toMs;
            expect(overlaps, `${input}: ${between.id} paints between ${look.id} and its word`).toBe(false);
          }
        }
      }
    }, 60_000);

    test("stays inside the piece budget per cue with every look on", () => {
      for (const input of Object.keys(inputs)) {
        const { pieces } = lookOf(input, ALL_LOOK);
        const cost = new Map<number, number>();
        for (const piece of pieces) {
          const cue = cueOf(piece);
          // A clip-wide piece (Chronicle's timeline, `chronicle:tl:…`) belongs to no cue; the look adds nothing to it.
          if (Number.isNaN(cue)) continue;
          cost.set(cue, (cost.get(cue) ?? 0) + 1 + (piece.shadows?.length ?? 0));
        }
        for (const [cue, count] of cost) expect(count, `${input} cue ${cue}`).toBeLessThanOrEqual(SCENE_PIECE_BUDGET);
      }
    }, 60_000);

    test("the user's case is kept and the template's own capitals are skipped (a template that locks case ignores it)", () => {
      const lower = captionSceneDemo(name).cues.map((cue) => ({ ...cue, words: cue.words.map((word) => ({ ...word, text: word.text.toLowerCase() })) }));
      const kept = build(name, lower, { keepCase: true });
      if (sceneLocked(capabilities, "case")) {
        expect(kept).toEqual(build(name, lower));
        return;
      }
      for (const piece of kept.pieces.filter(isWordPiece)) expect(piece.text, piece.id).toBe(piece.text.toLowerCase());
    }, 30_000);

    test("a colour slot changes the scene exactly when the template labels it", () => {
      // Several probes: a template's contrast fallback may reject any one colour.
      // Across inputs: a slot may paint only on some cues (Punchline's burst, only on a punchline).
      for (const slot of ["primary", "highlight", "accent", "shadow"] as const) {
        const changes = (["demo", "real"] as const).some((input) => COLOUR_PROBES.some((probe) => !Bun.deepEquals(build(name, inputs[input]!, { colours: { ...BASE_COLOURS, [slot]: probe } }), plainOf(input))));
        const labelled = capabilities.colours[slot] !== undefined;
        expect(changes, `${slot} is ${labelled ? "labelled but paints nothing" : "unlabelled but paints"}`).toBe(labelled);
      }
    }, 60_000);

    test("each extra colour changes the scene", () => {
      // Any change counts: a fill, a stroke, a colour keyframe or a shadow.
      for (const colour of capabilities.extraColours ?? []) {
        const changes = (["demo", "real"] as const).some((input) => COLOUR_PROBES.some((probe) => !Bun.deepEquals(build(name, inputs[input]!, { colours: { ...BASE_COLOURS, extra: { [colour.id]: probe } } }), plainOf(input))));
        expect(changes, `${name}: ${colour.id} paints nothing`).toBe(true);
      }
    }, 60_000);
  });
}

/** The readability inputs of `name`: its demo, every edge demo, the real English and Hindi fixtures (not the stress probes). */
function readabilityInputs(name: CaptionSceneName, hindi: readonly SceneCue[]): [string, readonly SceneCue[]][] {
  return Object.entries({ ...inputsOf(name), hindi }).filter(([input]) => input !== "stress");
}

/** The English real fixture again at film, PAL and the highest sampled frame rate (programs plan by painted frames). */
const READABILITY_FPS = [24, 25, 60] as const;

/**
 * Timing the fixtures lack (`adversarialInputs`): back-to-back cues with tails of 0, 7 and 33 ms from a first word at t = 0, a
 * cue starting on a key word, a one-word 90 ms cue, words under a frame long; each at the default rate and at 60 fps.
 */
const ADVERSARIAL: readonly (readonly [string, readonly SceneCue[], number | undefined])[] = Object.entries(adversarialInputs()).flatMap(([input, cues]) => [
  [input, cues, undefined] as const,
  [`${input}@60`, cues, 60] as const,
]);
const fpsOf = (fps: number | undefined) => (fps === undefined ? {} : { fps });

/**
 * Absolute readability: on every template's default scene, every spoken word is on screen (some piece carrying it has opacity
 * > 0.5, is unsquashed and not clipped away) on every painted frame of its spoken interval (cut at its cue's end), on the real
 * English and Hindi fixtures, the template's demo and every edge demo, the English fixture at 24, 25 and 60 fps, and the
 * adversarial inputs (`ADVERSARIAL`). No grace frames: an exit waits for the last spoken word (`exitAfterSpeech`), and a word's
 * entrance is readable on its first painted frame.
 */
describe("every word stays readable through its spoken time", () => {
  const hindi = realFixtureCues("hi");
  for (const name of CAPTION_SCENE_NAMES) {
    test(name, () => {
      const misses = [
        ...readabilityInputs(name, hindi).flatMap(([input, cues]) => unreadableWords(name, cues).map((miss) => ({ input, miss }))),
        ...READABILITY_FPS.flatMap((fps) => unreadableWords(name, realCues, { fps }).map((miss) => ({ input: `real@${fps}`, miss }))),
        ...ADVERSARIAL.flatMap(([input, cues, fps]) => unreadableWords(name, cues, fpsOf(fps)).map((miss) => ({ input, miss }))),
      ].map(({ input, miss }) => `${input} cue ${miss.cue} "${miss.text}" ${miss.startMs}-${miss.endMs}: ${miss.missingMs.join(",")}`);
      expect(misses).toEqual([]);
    }, 60_000);
  }
});

/**
 * Spoken-word occlusion: on the same inputs, no piece of another cue spoken before or after it (any speaker; overlapping speech
 * is the template's to keep apart) with opacity > 0.3 covers a word's readable carrier on a painted frame of its spoken interval:
 * text over or under it, or a shape painted above it (`occludedWords`). The handoff rule (`separateCueHandoffs`) owes this for
 * every program.
 */
describe("no other cue covers a spoken word", () => {
  const hindi = realFixtureCues("hi");
  for (const name of CAPTION_SCENE_NAMES) {
    test(name, () => {
      const hits = [
        ...readabilityInputs(name, hindi).flatMap(([input, cues]) => occludedWords(name, cues).map((hit) => ({ input, hit }))),
        ...READABILITY_FPS.flatMap((fps) => occludedWords(name, realCues, { fps }).map((hit) => ({ input: `real@${fps}`, hit }))),
        ...ADVERSARIAL.flatMap(([input, cues, fps]) => occludedWords(name, cues, fpsOf(fps)).map((hit) => ({ input, hit }))),
      ].map(({ input, hit }) => `${input} cue ${hit.cue} "${hit.text}" at ${hit.atMs} under ${hit.by}`);
      expect(hits).toEqual([]);
    }, 60_000);
  }
});

describe("the readability detector", () => {
  const phrase = (clip?: TextPiece["clip"]): TextPiece => ({
    id: "t:0:hero",
    kind: "text",
    z: 1,
    fromMs: 0,
    toMs: 1000,
    track: { x: [[0, 100]], y: [[0, 500]] },
    text: "APPLE PENCIL",
    face: "Inter Tight Bold",
    sizePx: 100,
    letterSpacingEm: 0,
    fill: "#FFFFFF",
    anchor: "baseline-left",
    ...(clip ? { clip } : {}),
  });

  test("a joined phrase credits its tokens only while its clip leaves the whole phrase", () => {
    // fakeMeasure: 55 px a character, so APPLE covers x 100-375 and PENCIL starts after the space at 430.
    const cutToApple = phrase({ x1: [[0, 0]], y1: [[0, 0]], x2: [[0, 375]], y2: [[0, 1920]] });
    expect(wordReadableAt([cutToApple], 0, "PENCIL", 500)).toBe(false);
    expect(wordReadableAt([phrase()], 0, "PENCIL", 500)).toBe(true);
    // Ticker's ribbon: a clip wider than the phrase leaves it whole.
    const ribbon = phrase({ x1: [[0, 0]], y1: [[0, 0]], x2: [[0, 1080]], y2: [[0, 1920]] });
    expect(wordReadableAt([ribbon], 0, "PENCIL", 500)).toBe(true);
    const inverse = phrase({ x1: [[0, 0]], y1: [[0, 0]], x2: [[0, 10]], y2: [[0, 10]], inverse: true });
    expect(wordReadableAt([inverse], 0, "PENCIL", 500)).toBe(false);
  });

  test("a word spoken past its cue's end is owed only until the cue's end, and every frame before it", () => {
    const cue: SceneCue = { index: 0, startMs: 1000, endMs: 2000, speaker: 0, language: "en", words: [{ text: "FIRST", startMs: 1000, endMs: 2200, role: "body", key: null }] };
    expect(wordSamples(cue.words[0]!, cue)).toEqual(exportFrameTimes(1000, 2000));
    const next: SceneCue = { index: 1, startMs: 2000, endMs: 2900, speaker: 0, language: "en", words: [{ text: "SECOND", startMs: 2000, endMs: 2800, role: "body", key: null }] };
    // Track cuts the overrun word at the cue's end (Sol's false failure: 2000-2167 used to be reported missing).
    expect(unreadableWords("track", [cue, next])).toEqual([]);
  });
});
