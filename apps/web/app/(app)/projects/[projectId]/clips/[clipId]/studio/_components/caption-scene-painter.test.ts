import { describe, expect, test } from "bun:test";
import { type Measure, type Piece, type SceneCue, type ShapePiece, type TextPiece, SCENE_PERSPECTIVE_PX, buildCaptionScene, buildSceneProgram, paintLayerAlphas, paintOrder, rectPath, sceneBuildKey, sceneInputFromPreset } from "@narriflow/caption-scene";
import { getCaptionPresetById } from "@narriflow/validators";
import {
  type CaptionSceneBuildInput,
  type MeasuredScene,
  blurScale,
  blursOutsideSimilarity,
  captionSceneInputKey,
  captionSceneKey,
  captionSceneLookKey,
  layersOf,
  lookedScene,
  mountWindowStart,
  mountedPieceIndexes,
  paintStacks,
  sceneClipPath,
  sceneTransform,
  stableByKey,
  withSceneUploads,
} from "./caption-scene-painter";

const rest = { x: 100, y: 200, sx: 1, sy: 1, rz: 0, rx: 0, ry: 0, skx: 0 };

describe("scene transform (the sample player's pose() order about the pivot)", () => {
  test("a resting piece only translates", () => {
    expect(sceneTransform(rest, 0.5)).toBe("translate(50px, 100px)");
  });

  test("scale, shear, turn, tilt in the order the player applies them: scale first, then shear, Z, Y, X with perspective", () => {
    const transform = sceneTransform({ ...rest, sx: 1.5, sy: 0.7, rz: 20, rx: 30, ry: 10, skx: 12 }, 1);
    expect(transform).toBe(`translate(100px, 200px) perspective(${SCENE_PERSPECTIVE_PX}px) rotateX(30deg) rotateY(10deg) rotate(20deg) skewX(12deg) scale(1.5, 0.7)`);
  });

  test("perspective scales with the display, and only appears when a piece tilts", () => {
    expect(sceneTransform({ ...rest, rx: 40 }, 0.5)).toContain(`perspective(${SCENE_PERSPECTIVE_PX * 0.5}px)`);
    expect(sceneTransform({ ...rest, rz: 5 }, 1)).not.toContain("perspective");
  });

  test("the camera is the one measured against libass", () => {
    expect(SCENE_PERSPECTIVE_PX).toBe(312.5);
  });
});

describe("scene clip (canvas px, not carried by the piece)", () => {
  const canvas = { width: 1080, height: 1920 };
  test("a rectangle becomes an inset of the full-canvas wrapper", () => {
    expect(sceneClipPath({ x1: 100, y1: 200, x2: 400, y2: 300, inverse: false }, canvas, 0.5)).toBe("inset(100px 340px 810px 50px)");
  });

  test("a reversed rectangle is normalised, an inverse clip keeps the outside", () => {
    expect(sceneClipPath({ x1: 400, y1: 300, x2: 100, y2: 200, inverse: false }, canvas, 1)).toBe("inset(200px 680px 1620px 100px)");
    expect(sceneClipPath({ x1: 100, y1: 200, x2: 400, y2: 300, inverse: true }, canvas, 1)).toContain("polygon(evenodd");
  });
});

const fakeMeasure: Measure = (text, _face, sizePx, letterSpacingEm) => ({
  advance: [...text].length * (0.55 + letterSpacingEm) * sizePx,
  inkTop: -0.72 * sizePx,
  inkBottom: 0.2 * sizePx,
  ascent: 1.1 * sizePx,
  descent: 0.3 * sizePx,
});

function cues(count: number, wordsPerCue: number): SceneCue[] {
  let t = 500;
  return Array.from({ length: count }, (_, index) => {
    const startMs = t;
    const words = Array.from({ length: wordsPerCue }, (_, at) => {
      const word = { text: `word${index}${at}`, startMs: t, endMs: t + 350, role: at === wordsPerCue - 1 ? ("hero" as const) : ("body" as const), key: `k${index}${at}` };
      t += 350;
      return word;
    });
    t += 100;
    return { index, startMs, endMs: t, speaker: index % 2, language: "en", words };
  });
}

describe("the scene is rebuilt when what it is built from changes, not when the editor hands over equal objects (fix 1)", () => {
  const preset = getCaptionPresetById("lyrics")!.preset;
  const input = () => ({ preset: { ...preset }, cues: cues(6, 5).map((cue) => ({ ...cue, words: cue.words.map((word) => ({ ...word })) })), canvas: { width: 1080, height: 1920 }, anchor: { xPct: 50, yPct: 64 }, language: "en" });

  test("the same content in new objects has the same key, and the stabiliser keeps the first input", () => {
    const first = input();
    const key = captionSceneInputKey(first);
    expect(key).not.toBeNull();
    const kept = stableByKey(null, key, first)!;
    // The editor derives fresh layer objects after a volume change or a logo drag: same cues, new identities.
    const again = input();
    expect(again).not.toBe(first);
    expect(stableByKey(kept, captionSceneInputKey(again), again)).toBe(kept);
    expect(kept.value).toBe(first);
  });

  test("fields the template does not read leave the key alone, the ones it reads change it", () => {
    const base = input();
    const key = captionSceneInputKey(base);
    expect(captionSceneInputKey({ ...base, preset: { ...base.preset, punctuation: false, outlineWidth: 4, emojis: true, animation: "none" } })).toBe(key);
    expect(captionSceneInputKey({ ...base, preset: { ...base.preset, primaryColor: "#123456" } })).not.toBe(key);
    expect(captionSceneInputKey({ ...base, preset: { ...base.preset, fontSize: base.preset.fontSize + 8 } })).not.toBe(key);
    expect(captionSceneInputKey({ ...base, anchor: { xPct: 50, yPct: 40 } })).not.toBe(key);
    expect(captionSceneInputKey({ ...base, canvas: { width: 1920, height: 1080 } })).not.toBe(key);
    const edited = { ...base, cues: base.cues.map((cue, at) => (at === 2 ? { ...cue, words: cue.words.map((word, w) => (w === 1 ? { ...word, text: "changed" } : word)) } : cue)) };
    const next = captionSceneInputKey(edited);
    expect(next).not.toBe(key);
    expect(stableByKey(stableByKey(null, key, base), next, edited)!.value).toBe(edited);
  });

  test("a cue a scene layout moved off the target's anchor changes the key and where the scene paints it", () => {
    const base = input();
    const key = captionSceneInputKey(base);
    const seam = { xPct: 50, yPct: 50 };
    // The plan anchors every cue; cues at the target's anchor leave the key alone, a moved one changes it.
    const same = { ...base, cues: base.cues.map((cue) => ({ ...cue, anchor: base.anchor })) };
    expect(captionSceneInputKey(same)).toBe(key);
    const moved = { ...base, cues: base.cues.map((cue, at) => ({ ...cue, anchor: at === 2 || at === 3 ? seam : base.anchor })) };
    expect(captionSceneInputKey(moved)).not.toBe(key);
    const at = (built: ReturnType<typeof buildSceneProgram>, cue: number) =>
      built.pieces.find((piece) => piece.kind === "text" && piece.id.split(":")[1] === String(cue));
    const build = (value: typeof base) => buildSceneProgram("lyrics", sceneInputFromPreset(value.preset, { cues: value.cues, canvas: value.canvas, measure: fakeMeasure, anchor: value.anchor }));
    const plain = build(base);
    const split = build(moved);
    // Cues 0, 1 and 4 keep their place; cue 2 is where a build at the seam puts it.
    expect(at(split, 0)!.track.y).toEqual(at(plain, 0)!.track.y);
    expect(at(split, 4)!.track.y).toEqual(at(plain, 4)!.track.y);
    expect(at(split, 2)!.track.y).not.toEqual(at(plain, 2)!.track.y);
  });

  test("inserted scenes: none (or an empty list) leave the key alone; the target's ranges enter it as the worker's input has them", () => {
    const base = input();
    const key = captionSceneInputKey(base);
    expect(captionSceneInputKey({ ...base, insertedScenes: [] })).toBe(key);
    const ranges = [{ startSec: 3.2, endSec: 5.2 }];
    const cut = captionSceneInputKey({ ...base, insertedScenes: ranges });
    expect(cut).not.toBe(key);
    expect(captionSceneInputKey({ ...input(), insertedScenes: [{ ...ranges[0]! }] })).toBe(cut);
    // The worker's input (`sceneInputForLayers`) is `sceneInputFromPreset` over the same layers and the same plan ranges.
    const worker = sceneInputFromPreset(base.preset, { cues: base.cues, canvas: base.canvas, measure: fakeMeasure, anchor: base.anchor, insertedScenes: ranges });
    expect(worker.insertedScenes).toEqual([{ fromMs: 3200, toMs: 5200 }]);
    expect(sceneBuildKey("lyrics", worker, "en")).toBe(cut!);
  });

  test("the clip's render rate enters the key as the worker passes it, and a 30 fps clip builds the scene it built without one", () => {
    const base = input();
    const keys = [24, 25, 30, 30000 / 1001, 50, 60].map((fps) => captionSceneInputKey({ ...base, fps }));
    expect(new Set(keys).size).toBe(keys.length);
    expect(captionSceneInputKey({ ...input(), fps: 30 })).toBe(keys[2]!);
    for (const fps of [24, 60]) {
      const worker = sceneInputFromPreset(base.preset, { cues: base.cues, canvas: base.canvas, measure: fakeMeasure, anchor: base.anchor, fps });
      expect(sceneBuildKey("lyrics", worker, "en")).toBe(captionSceneInputKey({ ...base, fps })!);
    }
    const build = (fps?: number) => JSON.stringify(buildCaptionScene("lyrics", sceneInputFromPreset(base.preset, { cues: base.cues, canvas: base.canvas, measure: fakeMeasure, anchor: base.anchor, ...(fps ? { fps } : {}) })));
    expect(build(30)).toBe(build());
  });

  test("a preset that is not a Scene Style has no key", () => {
    expect(captionSceneInputKey({ ...input(), preset: getCaptionPresetById("headline")!.preset })).toBeNull();
    expect(stableByKey(null, null, input())).toBeNull();
  });
});

describe("the Scene Look: a program key and a look key (two-stage cache)", () => {
  const signal = getCaptionPresetById("signal")!.preset;
  const input = (preset = signal) => ({ preset, cues: cues(3, 4), canvas: { width: 1080, height: 1920 }, language: "en" });
  const font = { id: "font_1", family: "Brand", style: "normal", weight: 400, fingerprint: "abc", accessUrl: null, face: { assName: "Brand Sans", ascent: 0.9, descent: 0.2 } as never };

  test("an outline or shadow changes only the look key; faces, case, colours and elements change the program key", () => {
    const program = captionSceneInputKey(input());
    const look = captionSceneLookKey(input());
    expect(look).toBe("");
    const outlined = input({ ...signal, sceneOutlineWidth: 6, sceneShadow: "glow" });
    expect(captionSceneInputKey(outlined)).toBe(program);
    expect(captionSceneLookKey(outlined)).not.toBe(look);
    expect(captionSceneKey(outlined)).not.toBe(captionSceneKey(input()));
    for (const changed of [{ sceneFontName: "Anton" as const }, { textTransform: "lowercase" as const }, { sceneColours: { "split-left": "#000000" } }, { sceneHidden: ["cursor"] }]) {
      expect(captionSceneInputKey(input({ ...signal, ...changed })), JSON.stringify(changed)).not.toBe(program);
    }
  });

  test("a locked control does not change the look key (Hollow's outline)", () => {
    const hollow = getCaptionPresetById("hollow")!.preset;
    expect(captionSceneLookKey(input({ ...hollow, sceneOutlineWidth: 0 }))).toBe(captionSceneLookKey(input(hollow)));
  });

  test("a loaded upload the preset names joins the program key; others are ignored", () => {
    const plain = input({ ...signal, fontAsset: { id: "font_1", fingerprint: "abc" } });
    expect(withSceneUploads(plain, [])).toBe(plain);
    expect(withSceneUploads(plain, [{ ...font, id: "other" }])).toBe(plain);
    const loaded = withSceneUploads(plain, [font]);
    expect(loaded.uploads).toEqual([font]);
    expect(captionSceneInputKey(loaded)).not.toBe(captionSceneInputKey(plain));
    expect(withSceneUploads(input(), [font])).toEqual(input());
  });

  test("a loaded upload named like a vendored caption face is drawn as that face, as the worker draws it", () => {
    const named = { ...font, face: { assName: "anton regular", ascent: 0.9, descent: 0.2 } as never };
    const loaded = withSceneUploads(input({ ...signal, fontAsset: { id: "font_1", fingerprint: "abc" } }), [named]);
    expect(captionSceneInputKey(loaded)).toBe(`${captionSceneInputKey(input({ ...signal, sceneFontName: "Anton" }))}\u0001font_1:abc`);
  });
});

describe("lookedScene: the look stage over a cached program build", () => {
  const preset = (id: string, extra = {}) => ({ ...getCaptionPresetById(id)!.preset, ...extra });
  const input = (look: ReturnType<typeof preset>): CaptionSceneBuildInput => ({ preset: look, cues: cues(3, 4), canvas: { width: 1080, height: 1920 }, language: "en" });
  const programOf = (built: CaptionSceneBuildInput): MeasuredScene => ({
    scene: buildSceneProgram(built.preset.scene!, sceneInputFromPreset(built.preset, { cues: built.cues, canvas: built.canvas, measure: fakeMeasure })),
    measure: fakeMeasure,
    language: "en",
    input: built,
    programKey: captionSceneInputKey(built)!,
  });
  const outlines = (built: MeasuredScene) => built.scene.pieces.filter((piece) => piece.id.endsWith(":look-outline")).length;

  test("a look edit on the same Style repaints over the cached program, the same object while its key holds", () => {
    const program = programOf(input(preset("signal")));
    const plain = lookedScene(program, input(preset("signal")));
    expect(plain.scene).toBe(program.scene);
    expect(plain.key).toBe(captionSceneKey(input(preset("signal")))!);
    const outlined = lookedScene(program, input(preset("signal", { sceneOutlineWidth: 6 })));
    expect(outlines(outlined)).toBeGreaterThan(0);
    expect(outlined.key).toBe(captionSceneKey(input(preset("signal", { sceneOutlineWidth: 6 })))!);
    // A new but equal input (every render makes one) is the same drawing.
    expect(lookedScene(program, input(preset("signal", { sceneOutlineWidth: 6 })))).toBe(outlined);
    // One entry per program: another look replaces it.
    const wider = lookedScene(program, input(preset("signal", { sceneOutlineWidth: 8 })));
    expect(wider).not.toBe(outlined);
    expect(lookedScene(program, input(preset("signal", { sceneOutlineWidth: 8 })))).toBe(wider);
  });

  test("after a Style switch whose program has not built yet, the program keeps its own look", () => {
    // Hollow (outline locked) built with an outline set, then Signal picked: Signal's look is not Hollow's, and Hollow's lock holds.
    const hollow = programOf(input(preset("hollow", { sceneOutlineWidth: 6 })));
    const drawn = lookedScene(hollow, input(preset("signal")));
    expect(outlines(drawn)).toBe(0);
    expect(drawn.scene).toBe(hollow.scene);
    expect(drawn.key).not.toBe(captionSceneKey(input(preset("signal"))));
    expect(lookedScene(hollow, input(preset("signal", { sceneOutlineWidth: 6 })))).toBe(drawn);
    // Signal built without a look, then Hollow picked with an outline: Signal does not draw it.
    const signal = programOf(input(preset("signal")));
    expect(outlines(lookedScene(signal, input(preset("hollow", { sceneOutlineWidth: 6 }))))).toBe(0);
  });
});

describe("only the pieces near the playhead are mounted, and the frame at the playhead is always among them (fix 2)", () => {
  const preset = getCaptionPresetById("wordform")!.preset;
  const scene = buildCaptionScene("wordform", sceneInputFromPreset(preset, { cues: cues(113, 4), canvas: { width: 1080, height: 1920 }, measure: fakeMeasure }));

  test("the window moves in steps of two seconds", () => {
    expect(mountWindowStart(0)).toBe(0);
    expect(mountWindowStart(1999)).toBe(0);
    expect(mountWindowStart(2000)).toBe(2000);
    expect(mountWindowStart(-1)).toBe(-2000);
  });

  test("every piece live at any time of a window is mounted for it, and a window holds a small part of a 3-minute scene", () => {
    expect(scene.pieces.length).toBeGreaterThan(3000);
    let mostMounted = 0;
    for (const ms of [0, 1234, 1999, 2000, 17_500, 59_999, 90_001, 150_000, 179_000, 400_000]) {
      const mounted = new Set(mountedPieceIndexes(scene.pieces, mountWindowStart(ms)));
      mostMounted = Math.max(mostMounted, mounted.size);
      scene.pieces.forEach((piece, at) => {
        if (ms >= piece.fromMs && ms < piece.toMs) expect(mounted.has(at)).toBe(true);
      });
    }
    // A seek lands in a window that holds the frame: nothing is missing, and almost nothing else is mounted.
    expect(mostMounted).toBeLessThan(scene.pieces.length * 0.12);
  });

  test("a scene cut at an inserted scene mounts both parts of a cut piece around it, and nothing inside it", () => {
    // A 3 s scene inserted at 3.5 s, between the third and fourth cues: everything after it moves 3 s later.
    const later = (ms: number) => (ms >= 3500 ? ms + 3000 : ms);
    const around = cues(12, 4).map((cue) => ({ ...cue, startMs: later(cue.startMs), endMs: later(cue.endMs), words: cue.words.map((word) => ({ ...word, startMs: later(word.startMs), endMs: later(word.endMs) })) }));
    const lyrics = buildCaptionScene("lyrics", sceneInputFromPreset(getCaptionPresetById("lyrics")!.preset, { cues: around, canvas: { width: 1080, height: 1920 }, measure: fakeMeasure, insertedScenes: [{ startSec: 3.5, endSec: 6.5 }] }));
    expect(lyrics.pieces.some((piece) => piece.id.includes("#"))).toBe(true);
    expect(new Set(lyrics.pieces.map((piece) => piece.id)).size).toBe(lyrics.pieces.length);
    for (const ms of [3490, 3500, 5000, 6490, 6500, 6510]) {
      const mounted = new Set(mountedPieceIndexes(lyrics.pieces, mountWindowStart(ms)));
      const live = lyrics.pieces.flatMap((piece, at) => (ms >= piece.fromMs && ms < piece.toMs ? [at] : []));
      for (const at of live) expect(mounted.has(at)).toBe(true);
      expect(live.length === 0).toBe(ms >= 3500 && ms < 6500);
    }
  });
});

describe("the painter paints what the export burns (motion graphics ticket 11)", () => {
  const still = (value: number) => [[0, value]] as const;
  const shape = (extra: Partial<ShapePiece>): ShapePiece => ({ id: "s", kind: "shape", z: 0, fromMs: 0, toMs: 1000, track: { x: still(0), y: still(0) }, path: rectPath(0, 0, 10, 10), fill: { colour: "#FFFFFF" }, ...extra });
  const shadow = { dx: 2, dy: 2, blur: 3, colour: "#000000", alpha: 0.5 };

  test("a shape layer's element opacity is the plan's alpha (a shadow carries the fill's, or the stroke's)", () => {
    for (const piece of [
      shape({ fill: { colour: "#FFFFFF", alpha: 0.5 }, shadows: [shadow], stroke: { widthPx: 2, colour: "#000000", alpha: 0.4 } }),
      shape({ fill: undefined, stroke: { widthPx: 2, colour: "#000000", alpha: 0.4 }, shadows: [shadow] }),
    ]) {
      for (const spec of layersOf(piece)) {
        const alphas = paintLayerAlphas(piece, spec.layer);
        expect(spec.alpha).toBeCloseTo(alphas.fill ?? alphas.outline ?? 1);
      }
    }
  });

  test("a text layer's element fades by the shadow alpha; its colours carry fillAlpha and the stroke alpha", () => {
    const text: TextPiece = { id: "t", kind: "text", z: 0, fromMs: 0, toMs: 1000, track: {}, text: "x", face: "Inter", sizePx: 10, letterSpacingEm: 0, fill: "#FFFFFF", fillAlpha: 0.5, stroke: { widthPx: 1, colour: "#000000", alpha: 0.8 }, shadows: [shadow], anchor: "baseline-left" };
    expect(layersOf(text).map((spec) => [spec.kind, spec.alpha])).toEqual([["shadow", 0.5], ["main", 1]]);
    // Element opacity × colour alpha = the plan: glyphs 0.5 × 0.5 and outline 0.5 × 1 for the shadow; 0.5 and 0.8 for the main layer.
    expect(layersOf(text).map((spec) => paintLayerAlphas(text, spec.layer))).toEqual([{ fill: 0.25, outline: 0.5 }, { fill: 0.5, outline: 0.8 }]);
  });

  test("layers are mounted in libass's order: equal-z shadows under fills, strokes over them", () => {
    const pieces: Piece[] = [shape({ id: "a", shadows: [shadow], stroke: { widthPx: 2, colour: "#000000" } }), shape({ id: "b", shadows: [shadow] })];
    expect(paintOrder(pieces, [0, 1]).map(({ pieceIndex, layer }) => `${pieces[pieceIndex]!.id}:${layer.kind}`)).toEqual(["a:shadow", "b:shadow", "a:fill", "b:fill", "a:stroke"]);
  });
});

describe("element stacks: a piece's consecutive layers share one, split only where libass's order or a screen-space blur needs it", () => {
  const still = (value: number) => [[0, value]] as const;
  const shape = (id: string, z: number, extra: Partial<ShapePiece> = {}): ShapePiece => ({ id, kind: "shape", z, fromMs: 0, toMs: 1000, track: { x: still(0), y: still(0) }, path: rectPath(0, 0, 10, 10), fill: { colour: "#FFFFFF" }, ...extra });
  const shadow = { dx: 2, dy: 2, blur: 3, colour: "#000000", alpha: 0.5 };
  const stacks = (pieces: Piece[]) => paintStacks(pieces, paintOrder(pieces, pieces.map((_, index) => index))).map(({ pieceIndex, layerIndexes }) => `${pieces[pieceIndex]!.id}:${layerIndexes.join("+")}`);

  test("pieces at different z keep one stack each; equal-z shadows and strokes split them in libass's order", () => {
    expect(stacks([shape("a", 0, { shadows: [shadow] }), shape("b", 1, { shadows: [shadow] })])).toEqual(["a:0+1", "b:0+1"]);
    expect(stacks([shape("a", 0, { shadows: [shadow], stroke: { widthPx: 2, colour: "#000000" } }), shape("b", 0, { shadows: [shadow] })])).toEqual(["a:0", "b:0", "a:1", "b:1", "a:2"]);
  });

  test("a piece blurred under a shear, a 3D turn or unequal scales gets a stack per layer", () => {
    expect(blursOutsideSimilarity(shape("a", 0, { shadows: [shadow], track: { sx: still(2), sy: still(2) } }))).toBe(false);
    expect(blursOutsideSimilarity(shape("a", 0, { shadows: [shadow], track: { sx: still(3), sy: still(1) } }))).toBe(true);
    expect(blursOutsideSimilarity(shape("a", 0, { track: { blur: still(2), skx: still(10) } }))).toBe(true);
    expect(blursOutsideSimilarity(shape("a", 0, { track: { sx: still(3), sy: still(1) } }))).toBe(false);
    expect(stacks([shape("a", 0, { shadows: [shadow], track: { sx: still(3), sy: still(1) } })])).toEqual(["a:0", "a:1"]);
  });
});

describe("a posed blur divides by a stepped scale (fewer filter rewrites, on-screen sigma within 1%)", () => {
  test("within 1% of the true scale, and constant across small scale changes", () => {
    for (const sx of [0.3, 0.97, 1, 1.004, 2.5, -2.5, 3]) expect(Math.abs(blurScale(sx) / Math.abs(sx) - 1)).toBeLessThanOrEqual(0.0101);
    expect(blurScale(1.001)).toBe(blurScale(1.004));
    expect(blurScale(1)).toBe(1);
  });
});

