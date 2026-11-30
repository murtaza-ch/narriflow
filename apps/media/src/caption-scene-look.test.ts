import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPTION_FONTS_DIRECTORY } from "@narriflow/caption-fonts";
import { type CaptionScene, type Piece, type TextPiece, applySceneLook, buildSceneProgram, captionSceneDemo, sceneInputFromPreset } from "@narriflow/caption-scene";
import { type CompositionCaptionVisualLayer, planClipComposition } from "@narriflow/composition-plan";
import { captionPresetSchema, editorDocumentSchema, getCaptionPresetById, studioEditsSchema } from "@narriflow/validators";
import { brandFontRenderer } from "./brand-font-parser";
import { type RenderBrandFonts, brandFontKey, prepareCaptionFontsDirectory } from "./brand-font-resolution";
import { SceneMeasurer, renderCaptionScene, sceneEvents } from "./caption-scene-ass";

/**
 * A Scene Look in the worker (ADR 0026): the preset's look fields reach the program through `sceneInputFromPreset`, and the
 * uploaded text face the render resolved (`fontAsset`) is what the scene measures and names.
 */

const CANVAS = { width: 540, height: 960 };
const WORDS = ["stop", "memorizing", "syntax", "the", "real", "skill", "is", "taste"];
const reference = { kind: "brand_font" as const, id: "10000000-0000-4000-8000-0000000000b2", fingerprint: "c".repeat(64) };
const GEIST = join(import.meta.dir, "../../web/assets/fonts/geist/Geist-Regular.ttf");

function sceneLayers(preset: ReturnType<typeof captionPresetSchema.parse>): CompositionCaptionVisualLayer[] {
  const spans = WORDS.map((word, index) => ({ word, startSec: 0.2 + index * 0.4, endSec: 0.55 + index * 0.4, confidence: 1 }));
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 4,
    captionPreset: preset,
    transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker", startSec: 0.2, endSec: 3.5, text: WORDS.join(" "), confidence: 1, words: spans }],
    studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }),
    brollUrl: null,
    deletedRanges: [],
    sceneBlocks: [],
  });
  const result = planClipComposition({
    document,
    source: { identity: "caption-scene-look", kind: "video", width: 1280, height: 720 },
    evidence: { automaticLayout: { state: "missing" } },
    assets: { backgroundImage: { state: "missing" } },
    capabilities: { automaticSpeakerLayout: true, automaticSpeakerEngineVersion: "shot-layout-v1" },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: CANVAS.width, height: CANVAS.height }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan.targets[0]!.visualLayers.filter((layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption");
}

const render = (preset: ReturnType<typeof captionPresetSchema.parse>, fonts?: RenderBrandFonts) =>
  renderCaptionScene({ layers: sceneLayers(preset), canvas: CANVAS, report: { notices: new Map(), omitted: new Map() }, forcedOmissions: new Set(), fps: 30, ...(fonts ? { fonts } : {}) });

describe("a Scene Look in the worker", () => {
  const signal = getCaptionPresetById("signal")!.preset;
  const fonts: RenderBrandFonts = new Map([[brandFontKey(reference), { ...brandFontRenderer(readFileSync(GEIST)), path: GEIST }]]);
  const look = captionPresetSchema.parse({
    ...signal,
    wordsPerCue: 4,
    fontAsset: reference,
    sceneFontName: "Anton",
    sceneOutlineWidth: 6,
    outlineColor: "#112233",
    sceneShadow: "hard",
    shadowColor: "#330000",
    sceneHidden: ["brackets", "counter", "cursor", "exit-line", "rgb-split", "scan", "slices"],
  });

  test("draws the mapped face with the resolved upload, an outline copy, the user's shadow piece and no hidden pieces", () => {
    const { scene, events } = render(look, fonts);
    const words = scene.pieces.filter((piece): piece is TextPiece => piece.kind === "text" && !piece.copy && piece.element === undefined && !piece.shade);
    const support = words.filter((piece) => piece.face !== "Chakra Petch");
    expect(support.length).toBeGreaterThan(0);
    for (const piece of support) expect(piece).toMatchObject({ face: "Anton", upload: { id: reference.id, fingerprint: reference.fingerprint } });
    expect(scene.pieces.some((piece) => piece.element !== undefined)).toBe(false);
    const copies = scene.pieces.filter((piece) => piece.id.endsWith(":look-outline")) as TextPiece[];
    expect(copies.length).toBe(words.length);
    for (const copy of copies) expect(copy).toMatchObject({ fillAlpha: 0, stroke: { colour: "#112233" } });
    // The user's shadow is a piece per word (`:look-shade`), never a `shadows` entry: libass would put that under the outline copy.
    const shades = new Map(scene.pieces.filter((piece) => piece.shade).map((piece) => [piece.id, piece as TextPiece]));
    for (const piece of words) {
      expect(piece.shadows).toBeUndefined();
      expect(shades.get(`${piece.id}:look-shade`)).toMatchObject({ fill: "#330000", shade: true });
      expect(shades.get(`${piece.id}:look-shade`)!.shadows).toBeUndefined();
    }
    // The script names the upload for the mapped text face and writes each shadow as a fill event at its word's layer.
    const ass = events.map((event) => event.text).join("\n");
    expect(ass).toContain("Geist");
    expect(events.some((event) => event.layer % 10 === 5 && event.text.includes("&H000033&"))).toBe(true);
  });

  test("without the upload resolved, the mapped face is drawn from the catalog", () => {
    const { events, scene } = render(look);
    expect(events.map((event) => event.text).join("\n")).not.toContain("Geist");
    expect(scene.pieces.some((piece) => piece.kind === "text" && piece.face === "Anton")).toBe(true);
  });

  test("an upload named like a vendored caption face is drawn as that face, and its file stays out of the fonts directory", async () => {
    const geist = brandFontRenderer(readFileSync(GEIST));
    const named: RenderBrandFonts = new Map([[brandFontKey(reference), { ...geist, face: { ...geist.face, assName: "Anton Regular" }, path: GEIST }]]);
    const preset = captionPresetSchema.parse({ ...signal, wordsPerCue: 4, fontAsset: reference });
    const { scene, events } = render(preset, named);
    const texts = scene.pieces.filter((piece): piece is TextPiece => piece.kind === "text");
    expect(texts.some((piece) => piece.upload !== undefined)).toBe(false);
    expect(texts.some((piece) => piece.face === "Anton")).toBe(true);
    expect(events.map((event) => event.text).join("\n")).not.toContain("Geist");
    expect(await prepareCaptionFontsDirectory("/nonexistent", named, reference, true)).toBe(CAPTION_FONTS_DIRECTORY);
  });

  test("the catalogue preset renders exactly as without the look fields", () => {
    const plain = render(captionPresetSchema.parse({ ...signal, wordsPerCue: 4 }));
    const reset = render(captionPresetSchema.parse({ ...signal, wordsPerCue: 4, presetId: "signal" }));
    expect(reset.events).toEqual(plain.events);
  });
});

/**
 * Paint-order parity of a look with an outline and a shadow (ADR 0026): the Studio paints pieces by z, then in array order, each
 * piece's `shadows` first; libass sorts events by layer (z × 10 + sub-layer, `shadows` at sub-layer 0), then in read order. Over
 * the text pieces of a looked scene the two orders must be the same, so a word's shadow and its outline copy land in the same place
 * in both: that is why the look's shadow is a piece and not a `shadows` entry.
 */
describe("a look's outline and shadow paint in the same order in the Studio and the export", () => {
  const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), "en");
  /** Each text piece's paint layers as (piece, layer) pairs, in the Studio's order and in the ASS script's. */
  function orders(scene: CaptionScene): { studio: string[]; ass: string[] } {
    const text = scene.pieces.map((piece, index) => ({ piece, index })).filter((entry): entry is { piece: TextPiece & Piece; index: number } => entry.piece.kind === "text");
    const studio = [...text]
      .sort((a, b) => a.piece.z - b.piece.z || a.index - b.index)
      .flatMap(({ piece }) => [...(piece.shadows ?? []).map((_, at) => `${piece.id}#shadow${at}`), `${piece.id}#fill`]);
    const layered = text.flatMap(({ piece, index }) =>
      sceneEvents({ pieces: [piece] }, measurer, { canvas: CANVAS, fps: 30 }).map((event) => ({ index, layer: event.layer, label: `${piece.id}#${event.layer % 10 < 5 ? `shadow${event.layer % 10}` : "fill"}` })),
    );
    const ass = layered.map((entry, read) => ({ ...entry, read })).sort((a, b) => a.layer - b.layer || a.read - b.read).map((entry) => entry.label);
    // A piece split into several events (motion spans) paints its layers in the same place: keep each label's first event.
    return { studio, ass: ass.filter((label, at) => ass.indexOf(label) === at) };
  }

  for (const name of ["signal", "bulletin", "trail"] as const) {
    test(name, () => {
      const preset = { ...getCaptionPresetById(name)!.preset, sceneOutlineWidth: 6, sceneShadow: "hard" as const };
      const input = sceneInputFromPreset(preset, { cues: captionSceneDemo(name).cues.slice(0, 2), canvas: CANVAS, measure: measurer.measure, fps: 30 });
      const program = buildSceneProgram(name, input);
      const looked = applySceneLook(program, input.look);
      expect(looked.pieces.some((piece) => piece.id.endsWith(":look-outline"))).toBe(true);
      expect(looked.pieces.some((piece) => piece.id.endsWith(":look-shade"))).toBe(true);
      const { studio, ass } = orders(looked);
      expect(ass).toEqual(studio);
    }, 30_000);
  }
});
