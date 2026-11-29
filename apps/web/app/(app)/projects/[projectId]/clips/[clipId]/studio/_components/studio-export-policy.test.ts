import { describe, expect, test } from "bun:test";
import { studioEditsSchema } from "@narriflow/validators";
import {
  canSubmitStudioExport,
  studioEditsWithoutMotionGraphics,
  studioExportBlockReason,
  studioExportMotionGraphicsLocked,
} from "./studio-export-policy";

describe("Studio export policy", () => {
  test("blocks an invalid Clip Composition Plan", () => {
    expect(
      canSubmitStudioExport({
        compositionPlanStatus: "invalid",
        exportState: "idle",
        selectedVariantCount: 1,
      }),
    ).toBe(false);
    expect(studioExportBlockReason("invalid")).toBe(
      "Fix the invalid composition before exporting.",
    );
  });

  test("allows ready, pending, and not-yet-resolved plans", () => {
    for (const compositionPlanStatus of [
      "unresolved",
      "ready",
      "pending",
    ] as const) {
      expect(
        canSubmitStudioExport({
          compositionPlanStatus,
          exportState: "idle",
          selectedVariantCount: 1,
        }),
      ).toBe(true);
    }
  });

	test("blocks unavailable frozen Scene assets and Brand fonts", () => {
		expect(canSubmitStudioExport({ compositionPlanStatus: "blocked", exportState: "idle", selectedVariantCount: 1 })).toBe(false);
		expect(studioExportBlockReason("blocked")).toContain("unavailable Scene asset or Brand font");
	});

  test("still blocks empty selections and in-flight exports", () => {
    expect(
      canSubmitStudioExport({
        compositionPlanStatus: "ready",
        exportState: "idle",
        selectedVariantCount: 0,
      }),
    ).toBe(false);
    expect(
      canSubmitStudioExport({
        compositionPlanStatus: "ready",
        exportState: "exporting",
        selectedVariantCount: 1,
      }),
    ).toBe(false);
  });

  test("Motion Graphics lock the export only on a plan without them", () => {
    const studioEdits = studioEditsSchema.parse({
      motionGraphics: [{ id: "g1", templateId: "big-number-classic", startSec: 1, endSec: 4 }],
    });
    expect(studioExportMotionGraphicsLocked({ studioEdits }, false)).toBe(true);
    expect(studioExportMotionGraphicsLocked({ studioEdits }, true)).toBe(false);
    expect(studioExportMotionGraphicsLocked({ studioEdits: studioEditsSchema.parse({}) }, false)).toBe(false);
    expect(
      canSubmitStudioExport({ compositionPlanStatus: "ready", exportState: "idle", selectedVariantCount: 1, motionGraphicsLocked: true }),
    ).toBe(false);
  });

  test("Remove motion graphics clears only the graphics, so the export unlocks", () => {
    const studioEdits = studioEditsSchema.parse({
      motionGraphics: [{ id: "g1", templateId: "big-number-classic", startSec: 1, endSec: 4 }],
      transition: { type: "fade", durationSec: 0.4 },
    });
    const removed = studioEditsWithoutMotionGraphics(studioEdits);
    expect(removed).toEqual({ ...studioEdits, motionGraphics: [] });
    expect(studioExportMotionGraphicsLocked({ studioEdits: removed }, false)).toBe(false);
    const empty = studioEditsSchema.parse({});
    expect(studioEditsWithoutMotionGraphics(empty)).toBe(empty);
  });
});
