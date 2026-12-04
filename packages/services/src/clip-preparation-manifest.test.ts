import { describe, expect, test } from "bun:test";
import documents from "../../../apps/media/src/__fixtures__/render-golden/documents.json";
import { compositionAssetRef, layoutEvidenceFixture } from "@narriflow/composition-plan";
import type { ClipPreparationInput, ClipPreparationResult } from "@narriflow/validators/clip-preparation";
import { validateClipPreparationManifest } from "./clip-preparation";

const ids = { preparation: "02fd9a96-e78d-455f-a676-3b3909a1589a", project: "36b818df-487f-4429-ab59-53be156ab532", artifact: "1926d146-807b-4e55-8ef6-0ac87f95bea2" };
const bindingHash = "a".repeat(64);
/** The clip plays 10..20 of a 30 s source, so the preview proxy covers 6..24. */
const input = {
  preparationId: ids.preparation, projectId: ids.project, bindingHash, llmModel: "fixture", wholeSource: false,
  document: { ...documents.cases["solo-auto-vertical"].document, clipStartSec: 10, clipEndSec: 20, transcriptSlice: [] },
  sourceProbe: {
    durationSec: 30, audio: null, video: { width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 }, startTimecode: null },
    facts: { format: { name: "fixture", startTimeSec: 0, durationSec: 30, sizeBytes: 100, bitRate: null }, attachedPictureCount: 0, videos: [], audios: [] },
  },
} as unknown as ClipPreparationInput;

const manifest = (range: { startSec: number; endSec: number }): ClipPreparationResult => ({
  version: 1, preparationId: ids.preparation, bindingHash,
  preview: { artifactId: ids.artifact, startSec: 6, durationSec: 18 },
  peaks: { state: "unavailable", reason: "no_audio" },
  layout: layoutEvidenceFixture({ sourceIdentity: compositionAssetRef("source", ids.project), document: input.document, range }),
});

describe("preparation manifest evidence range", () => {
  test("evidence over exactly the preview window is accepted", () => {
    expect(validateClipPreparationManifest(input, manifest({ startSec: 6, endSec: 24 })).layout).toMatchObject({ rangeStartSec: 6, rangeEndSec: 24 });
    // Within the 1 ms tolerance of the proxy's rounded window.
    expect(() => validateClipPreparationManifest(input, manifest({ startSec: 6.0005, endSec: 23.9995 }))).not.toThrow();
  });

  test.each([
    ["narrower at the head", { startSec: 8, endSec: 24 }],
    ["narrower at the tail", { startSec: 6, endSec: 20 }],
    ["wider than the preview", { startSec: 2, endSec: 28 }],
    ["only the clip's window", { startSec: 10, endSec: 20 }],
  ])("a successful manifest whose evidence is %s is rejected", (_name, range) => {
    expect(() => validateClipPreparationManifest(input, manifest(range))).toThrow("clip_preparation_input_invalid");
  });
});
