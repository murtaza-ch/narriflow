import { describe, expect, test } from "bun:test";
import { captionPresetSchema, type ClipAspectRatio, editorDocumentSchema, LAYOUT_KINDS, type LayoutKind, studioEditsSchema, TITLE_POSITIONS } from "@narriflow/validators";
import { type CompositionTextVisualLayer, planClipComposition } from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";

/**
 * A title still at its default Top place hangs from Gameplay's cam/game seam by its top edge (ADR 0027, "Captions
 * follow the layout") when Gameplay scenes cover more than half of its range, decided once for its whole range. Every
 * other layer, layout and ratio keeps the stored place. Painters draw `value` as given, so preview and export agree.
 */

const SOURCE = { identity: "source:title-seam", kind: "video" as const, width: 1920, height: 1080 };
const FACECAM = { x: 0.75, y: 0.7, w: 0.2, h: 0.25 };
const CAM = [{ cx: 0.85, cy: 0.82, h: 0.12 }];
const ONE = [{ cx: 0.5 }];
const TARGETS: Record<ClipAspectRatio, { width: number; height: number }> = {
  "9:16": { width: 1080, height: 1920 },
  "16:9": { width: 1920, height: 1080 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

type Scene = { startSec: number; endSec: number; subjects: readonly { cx: number; cy?: number; h?: number }[]; facecam?: boolean };
type Layer = { role?: "title" | "body"; startSec?: number; endSec?: number; positionY?: number };

const gameplay = (startSec: number, endSec: number): Scene => ({ startSec, endSec, subjects: CAM, facecam: true });
const fill = (startSec: number, endSec: number): Scene => ({ startSec, endSec, subjects: ONE });

function textLayers(
  scenes: readonly Scene[] | null,
  layers: readonly Layer[],
  options: { readonly aspect?: ClipAspectRatio; readonly pin?: LayoutKind; readonly audio?: boolean } = {},
): CompositionTextVisualLayer[] {
  const aspect = options.aspect ?? "9:16";
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 5,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({
      textLayers: layers.map((layer, index) => ({ id: `t${index}`, role: "title", text: "A title", startSec: 0, endSec: 5, ...layer })),
      ...(options.pin ? { layout: { scenes: [{ id: "pin", aspectRatio: aspect, startSec: 0, endSec: 5, layout: options.pin }] } } : {}),
    }),
    brollUrl: null,
    deletedRanges: [],
  });
  const source = options.audio ? { identity: SOURCE.identity, kind: "audio" as const, width: 0, height: 0 } : SOURCE;
  const result = planClipComposition({
    document,
    captionLanguage: "en",
    source,
    evidence: {
      layout: scenes
        ? layoutEvidenceFixture({ sourceIdentity: SOURCE.identity, document, scenes, facecam: FACECAM, contentMotion: "moving" })
        : null,
    },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "target", aspectRatio: aspect, ...TARGETS[aspect] }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan.targets[0]!.visualLayers.filter((layer): layer is CompositionTextVisualLayer => layer.kind === "text");
}

/** Each layer's drawn `positionY`, its anchor, and whether it hangs from that place by its top edge. */
const places = (layers: readonly CompositionTextVisualLayer[]) => layers.map((layer) => [layer.value.positionY, layer.anchor.yPct, layer.value.positionYEdge]);

describe("a default title over a Gameplay opening", () => {
  test("hangs from the cam/game seam by its top edge, 30% of a 1080 × 1920 frame", () => {
    expect(TITLE_POSITIONS.top).toBe(12);
    expect(places(textLayers([gameplay(0, 5)], [{}]))).toEqual([[30, 30, "top"]]);
  });

  test("a title starting at 3 s inside a Gameplay scene hangs from the seam", () => {
    expect(places(textLayers([fill(0, 2), gameplay(2, 5)], [{ startSec: 3 }]))).toEqual([[30, 30, "top"]]);
  });
});

describe("a majority of the title's own range decides, once", () => {
  test("Fill to 2 s, then Gameplay: Gameplay covers 3 of 5 s, one layer hanging from the seam", () => {
    expect(places(textLayers([fill(0, 2), gameplay(2, 5)], [{}]))).toEqual([[30, 30, "top"]]);
  });

  test("Gameplay to 2 s, then Fill: Gameplay covers 2 of 5 s, one layer at 12", () => {
    expect(places(textLayers([gameplay(0, 2), fill(2, 5)], [{}]))).toEqual([[12, 12, undefined]]);
  });

  test("a 0.5 s Fill opening before Gameplay does not keep it at Top", () => {
    expect(places(textLayers([fill(0, 0.5), gameplay(0.5, 5)], [{}]))).toEqual([[30, 30, "top"]]);
  });

  test("a 1 s Gameplay opening before Fill does not hang it", () => {
    expect(places(textLayers([gameplay(0, 1), fill(1, 5)], [{}]))).toEqual([[12, 12, undefined]]);
  });

  test("the title's range decides, not the clip's: a 0–2 s title over Gameplay to 1.5 s hangs", () => {
    expect(places(textLayers([gameplay(0, 1.5), fill(1.5, 5)], [{ endSec: 2 }]))).toEqual([[30, 30, "top"]]);
  });

  test("Gameplay split around Fill, 3.2 of 5 s: still one layer hanging from the seam", () => {
    expect(places(textLayers([gameplay(0, 1.2), fill(1.2, 3), gameplay(3, 5)], [{}]))).toEqual([[30, 30, "top"]]);
  });
});

describe("left where it is stored", () => {
  test("a title the user moved, even slightly", () => {
    expect(places(textLayers([gameplay(0, 5)], [{ positionY: 12.5 }, { positionY: 40 }]))).toEqual([
      [12.5, 12.5, undefined],
      [40, 40, undefined],
    ]);
  });

  test("a body layer at 12", () => {
    expect(places(textLayers([gameplay(0, 5)], [{ role: "body" }]))).toEqual([[12, 12, undefined]]);
  });

  test("every other 9:16 layout", () => {
    for (const kind of LAYOUT_KINDS.filter((kind) => kind !== "gameplay")) {
      expect(places(textLayers([gameplay(0, 5)], [{}], { pin: kind }))).toEqual([[12, 12, undefined]]);
    }
  });

  test("no layout evidence, and a source with no layout", () => {
    expect(places(textLayers(null, [{}]))).toEqual([[12, 12, undefined]]);
    expect(places(textLayers([gameplay(0, 5)], [{}], { audio: true }))).toEqual([[12, 12, undefined]]);
  });

  test("other ratios", () => {
    for (const aspect of ["16:9", "1:1", "4:5"] as const) {
      expect(places(textLayers([gameplay(0, 5)], [{}], { aspect }))).toEqual([[12, 12, undefined]]);
    }
  });
});
