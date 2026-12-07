import { describe, expect, test } from "bun:test";
import {
  captionPresetSchema,
  editorDocumentSchema,
  studioEditsSchema,
} from "@narriflow/validators";
import { motionRenderAnalyticsMetadata } from "./clip.service";

describe("motion render analytics", () => {
  test("records only bounded motion classifications and counts", () => {
    const document = editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 3,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({}),
      brollUrl: null,
      deletedRanges: [],
      sceneBlocks: [{
        schemaVersion: 1,
        id: "50000000-0000-4000-8000-000000000001",
        anchorSec: 1,
        durationSec: 1,
        content: { kind: "color", color: "#112233" },
        motion: { entrance: "pan-left", exit: "ken-burns-out", durationSec: 0.8 },
        templateSnapshot: null,
      }],
    });

    expect(motionRenderAnalyticsMetadata(document, {
      applyScope: "selected",
      renderOutcome: "failed",
    })).toEqual({
      motionFamily: ["scene:ken-burns-out", "scene:pan-left"],
      durationBucket: "long",
      targetCount: 1,
      applyScope: "selected",
      fallbackCode: ["none"],
      renderOutcome: "failed",
    });
  });
});
