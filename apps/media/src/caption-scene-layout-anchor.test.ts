import { describe, expect, test } from "bun:test";
import { buildCaptionScene, sceneBuildKey, sceneCuesFromLayers, sceneInputFromPreset } from "@narriflow/caption-scene";
import { type CompositionCaptionVisualLayer, layoutEvidenceFixture, planClipComposition } from "@narriflow/composition-plan";
import { captionPresetSchema, editorDocumentSchema, getCaptionPresetById, studioEditsSchema } from "@narriflow/validators";
import { SceneMeasurer, sceneInputForLayers } from "./caption-scene-ass";

/**
 * A Scene Style follows each cue's planned anchor: a clip that is Fill, then Three, then Fill puts the middle cues on Three's
 * seam and the others where Fill puts them. The worker (`sceneInputForLayers`) and the Studio (`sceneInputFromPreset` over
 * `sceneCuesFromLayers`, as the overlay and painter call it) build the same scene.
 */

const CANVAS = { width: 1080, height: 1920 };
const SOURCE = { identity: "layout-anchor", kind: "video" as const, width: 1920, height: 1080 };
// Two words a second, two words a cue: a cue each second, six in all.
const WORDS = Array.from({ length: 12 }, (_, index) => ({ word: `word${index}`, startSec: index * 0.5 + 0.05, endSec: index * 0.5 + 0.45, confidence: 1 }));

function layersFor(presetOverrides: Record<string, unknown> = {}, pinThree = true) {
  return planned({ presetOverrides, three: pinThree ? { startSec: 2, endSec: 4 } : null });
}

/** The vertical target's caption layers of a Fill clip with a Three scene over `three` (pinned, or chosen when null). */
function planned(input: {
  readonly presetOverrides?: Record<string, unknown>;
  readonly three: { readonly startSec: number; readonly endSec: number } | null;
  readonly words?: typeof WORDS;
}) {
  const three = input.three ?? { startSec: 2, endSec: 4 };
  const words = input.words ?? WORDS;
  const base = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 6,
    captionPreset: captionPresetSchema.parse({ ...getCaptionPresetById("doodle")!.preset, wordsPerCue: 2, ...input.presetOverrides }),
    transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "A", startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec, text: words.map((w) => w.word).join(" "), confidence: 1, words }],
    studioEdits: studioEditsSchema.parse(
      input.three ? { layout: { scenes: [{ id: "three", aspectRatio: "9:16", ...three, layout: "three" }] } } : {},
    ),
    brollUrl: null,
    deletedRanges: [],
  });
  const result = planClipComposition({
    document: base,
    captionLanguage: "en",
    source: SOURCE,
    evidence: {
      layout: layoutEvidenceFixture({
        sourceIdentity: SOURCE.identity,
        document: base,
        scenes: [
          { startSec: 0, endSec: three.startSec, subjects: [{ cx: 0.5 }] },
          { ...three, subjects: [{ cx: 0.2 }, { cx: 0.5 }, { cx: 0.8 }] },
          { startSec: three.endSec, endSec: 6, subjects: [{ cx: 0.5 }] },
        ],
      }),
    },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "vertical", aspectRatio: "9:16", ...CANVAS }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan.targets[0]!.visualLayers.filter((layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption");
}

const measurer = () => new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), "en");

/** The lowest pivot y of a cue's text pieces at the end of their motion, canvas px. */
function cueY(scene: ReturnType<typeof buildCaptionScene>, cue: number): number {
  const ys = scene.pieces
    .filter((piece) => piece.kind === "text" && Number(piece.id.split(":")[1]) === cue)
    .map((piece) => piece.track.y?.[piece.track.y.length - 1]?.[1] ?? Number.NaN);
  return Math.max(...ys);
}

describe("Scene Style captions follow the planned anchor of each cue", () => {
  const layers = layersFor();
  const fillY = layers[0]!.anchor.yPct;
  const seamY = layers[2]!.anchor.yPct;

  test("the plan moves the middle cues to the Three seam and leaves the others", () => {
    expect(layers.length).toBeGreaterThanOrEqual(5);
    expect(seamY).not.toBe(fillY);
    for (const layer of layers) {
      const inThree = layer.activeRange.startSec >= 2 && layer.activeRange.startSec < 4;
      expect(layer.anchor.yPct).toBe(inThree ? seamY : fillY);
    }
  });

  test("the export's scene input carries each cue's anchor, and Fill → Three → Fill is painted at the three places", () => {
    const { name, input } = sceneInputForLayers(layers, CANVAS, measurer().measure);
    expect(input.cues.map((cue) => cue.anchor?.yPct)).toEqual(layers.map((layer) => layer.anchor.yPct));
    const scene = buildCaptionScene(name, input);
    const shift = ((seamY - fillY) / 100) * CANVAS.height;
    const first = layers.findIndex((layer) => layer.anchor.yPct === seamY);
    const last = layers.length - 1;
    // A cue's pieces sit as far from the first Fill cue as its anchor sits from the Fill anchor.
    expect(cueY(scene, first) - cueY(scene, 0)).toBeCloseTo(shift, 0);
    expect(cueY(scene, last) - cueY(scene, 0)).toBeCloseTo(0, 0);
  });

  test("the Studio builds the scene the export builds", () => {
    const worker = sceneInputForLayers(layers, CANVAS, measurer().measure);
    const measure = measurer().measure;
    const studio = sceneInputFromPreset(layers[0]!.preset, { cues: sceneCuesFromLayers(layers), canvas: CANVAS, measure, anchor: layers[0]!.anchor });
    expect(sceneBuildKey(worker.name, studio, "en")).toBe(sceneBuildKey(worker.name, worker.input, "en"));
    expect(JSON.stringify(buildCaptionScene(worker.name, studio))).toBe(JSON.stringify(buildCaptionScene(worker.name, worker.input)));
  });

  test("an explicit positionY keeps every cue where the preset puts it", () => {
    const pinned = layersFor({ positionY: 40 });
    expect(new Set(pinned.map((layer) => layer.anchor.yPct))).toEqual(new Set([40]));
    const { name, input } = sceneInputForLayers(pinned, CANVAS, measurer().measure);
    const scene = buildCaptionScene(name, input);
    const spread = [0, 2, pinned.length - 1].map((cue) => cueY(scene, cue));
    expect(spread[1]).toBeCloseTo(spread[0]!, 0);
    expect(spread[2]).toBeCloseTo(spread[0]!, 0);
  });
});

/**
 * Layout changes inside cues (decision C, `.scratch/autoframing-vs-opus/report.md`): Fill → Three at 2.5 s and Three → Fill
 * at 4.5 s, each in the middle of a cue. The cue is cut there into pieces, each painted where the scene at its start puts it,
 * and no cue's text (its tail included) stays on screen past the change at the old place.
 */
describe("Scene Style captions across a layout change inside a cue", () => {
  const THREE = { startSec: 2.5, endSec: 4.5 };
  const layers = planned({ three: THREE });
  const fillY = layers[0]!.anchor.yPct;
  const seamY = layers.find((layer) => layer.activeRange.startSec >= THREE.startSec)!.anchor.yPct;
  const placeAt = (sec: number) => (sec >= THREE.startSec && sec < THREE.endSec ? seamY : fillY);

  test("the cues the changes cross are cut there, each piece at the place of the scene at its start", () => {
    expect(seamY).not.toBe(fillY);
    for (const change of [THREE.startSec, THREE.endSec]) {
      expect(layers.some((layer) => Math.abs(layer.activeRange.endSec - change) < 1e-9)).toBe(true);
      expect(layers.some((layer) => Math.abs(layer.activeRange.startSec - change) < 1e-9)).toBe(true);
      expect(layers.every((layer) => !(layer.activeRange.startSec < change - 1e-9 && layer.activeRange.endSec > change + 1e-9))).toBe(true);
    }
    for (const layer of layers) expect(layer.anchor.yPct).toBe(placeAt(layer.activeRange.startSec));
    expect(layers.map((layer) => layer.cueIndex)).toEqual(layers.map((_, index) => index));
  });

  test("the export's scene keeps each cue on screen only at its own place", () => {
    const { name, input } = sceneInputForLayers(layers, CANVAS, measurer().measure);
    for (const cue of input.cues) {
      expect(cue.anchor?.yPct).toBe(placeAt(cue.startMs / 1000));
      const next = [THREE.startSec, THREE.endSec].map((sec) => sec * 1000).find((ms) => ms > cue.startMs + 1e-6) ?? Number.POSITIVE_INFINITY;
      expect(cue.endMs).toBeLessThanOrEqual(next + 1e-6);
    }
    const scene = buildCaptionScene(name, input);
    // The same cues all at the Fill place: the piece after the cut at 2.5 s is painted a seam's move from there, the one before it not at all.
    const flat = buildCaptionScene(name, { ...input, cues: input.cues.map((cue) => ({ ...cue, anchor: layers[0]!.anchor })) });
    const shift = ((seamY - fillY) / 100) * CANVAS.height;
    const before = layers.findIndex((layer) => Math.abs(layer.activeRange.endSec - THREE.startSec) < 1e-9);
    expect(cueY(scene, before) - cueY(flat, before)).toBeCloseTo(0, 0);
    expect(cueY(scene, before + 1) - cueY(flat, before + 1)).toBeCloseTo(shift, 0);
  });

  test("a cue that ends in a pause before the change holds no tail past it", () => {
    // Four words, then a pause from 1.95 s to 3.05 s across the change at 2.2 s.
    const words = WORDS.filter((_, index) => index < 4 || index >= 6);
    const paused = planned({ three: { startSec: 2.2, endSec: 4.5 }, words });
    const { input } = sceneInputForLayers(paused, CANVAS, measurer().measure);
    const last = input.cues.findLast((cue) => cue.startMs < 2200)!;
    expect(last.endMs).toBe(2200);
    // Without the change its tail would run on into the pause.
    const flat = sceneInputForLayers(planned({ three: null, words, presetOverrides: { positionY: 60 } }), CANVAS, measurer().measure).input;
    expect(flat.cues.findLast((cue) => cue.startMs < 2200)!.endMs).toBeGreaterThan(2200);
  });

  test("the Studio builds the scene the export builds", () => {
    const worker = sceneInputForLayers(layers, CANVAS, measurer().measure);
    const studio = sceneInputFromPreset(layers[0]!.preset, { cues: sceneCuesFromLayers(layers), canvas: CANVAS, measure: measurer().measure, anchor: layers[0]!.anchor });
    expect(JSON.stringify(buildCaptionScene(worker.name, studio))).toBe(JSON.stringify(buildCaptionScene(worker.name, worker.input)));
  });
});
