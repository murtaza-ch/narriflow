import { describe, expect, test } from "bun:test";
import { type EditorDocument, studioEditsSchema } from "@narriflow/validators";
import {
  canSubmitStudioExport,
  motionGraphicsRemovalRefusal,
  removeMotionGraphicsThenExport,
  removeTransitionsThenExport,
  studioEditsWithoutMotionGraphics,
  studioEditsWithoutTransitions,
  studioExportBlockReason,
  studioExportMotionGraphicsLocked,
  studioExportTransitionsLocked,
  studioExportTransitionsUse,
  transitionsRemovalLabel,
  transitionsRemovalRefusal,
  transitionsUseNoun,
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

describe("removeMotionGraphicsThenExport", () => {
  test("an accepted removal exports once, after the write", async () => {
    const calls: string[] = [];
    const result = await removeMotionGraphicsThenExport({
      remove: () => { calls.push("remove"); return { accepted: true }; },
      canExport: true,
      exportNow: async () => { calls.push("export"); },
    });
    expect(result).toEqual({ outcome: "exported" });
    expect(calls).toEqual(["remove", "export"]);
  });

  test("an accepted removal with another block removes but does not export", async () => {
    let exported = false;
    const result = await removeMotionGraphicsThenExport({ remove: () => ({ accepted: true }), canExport: false, exportNow: async () => { exported = true; } });
    expect(result).toEqual({ outcome: "removed" });
    expect(exported).toBe(false);
  });

  test("a refused removal (view-only tab, conflict) never exports and says why", async () => {
    for (const reason of ["read-only", "conflict", "starting", "closed"] as const) {
      let exported = false;
      const result = await removeMotionGraphicsThenExport({ remove: () => ({ accepted: false, reason }), canExport: true, exportNow: async () => { exported = true; } });
      expect(result.outcome).toBe("refused");
      expect(exported).toBe(false);
    }
    const viewOnly = await removeMotionGraphicsThenExport({ remove: () => ({ accepted: false, reason: "read-only" }), canExport: true, exportNow: async () => {} });
    expect(viewOnly).toEqual({ outcome: "refused", message: motionGraphicsRemovalRefusal("read-only") });
  });
});

describe("transitions and the export", () => {
  const document = (edits: Record<string, unknown>) => ({ studioEdits: studioEditsSchema.parse(edits) }) as unknown as EditorDocument;
  const seamRecord = { sourceMs: 10_000, type: "blur", durationSec: 0.5 };
  const animationBlock = { id: "3f2b8e1a-1111-4111-8111-111111111111", type: "zoom-in", startSec: 1, endSec: 2, auto: false };

  test("a seam transition, Auto transitions or an animation block lock the export on a plan without the feature", () => {
    expect(studioExportTransitionsLocked(document({ transitions: { auto: { enabled: false, type: "flash-black" }, seams: [seamRecord] } }), false)).toBe(true);
    expect(studioExportTransitionsLocked(document({ transitions: { auto: { enabled: true, type: "flash-black" }, seams: [] } }), false)).toBe(true);
    expect(studioExportTransitionsLocked(document({ animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [animationBlock] } }), false)).toBe(true);
    expect(studioExportTransitionsLocked(document({ transitions: { auto: { enabled: false, type: "flash-black" }, seams: [seamRecord] } }), true)).toBe(false);
  });

  test("an opt-out `none` record and an empty document do not lock", () => {
    expect(studioExportTransitionsLocked(document({ transitions: { auto: { enabled: false, type: "flash-black" }, seams: [{ ...seamRecord, type: "none" }] } }), false)).toBe(false);
    expect(studioExportTransitionsLocked(document({}), false)).toBe(false);
    expect(canSubmitStudioExport({ compositionPlanStatus: "ready", exportState: "idle", selectedVariantCount: 1, transitionsLocked: true })).toBe(false);
  });

  test("Remove transitions clears only what the gate needs: records that gate (dormant too), Auto and blocks", () => {
    const edits = studioEditsSchema.parse({
      transitions: { auto: { enabled: true, type: "wink" }, seams: [seamRecord, { ...seamRecord, sourceMs: 20_000, type: "none" }] },
      animations: { autoZoom: { enabled: true, style: "punch-in" }, blocks: [animationBlock] },
    });
    const removed = studioEditsWithoutTransitions(edits);
    // The opt-out gates nothing and stays; Auto zoom's switch is not an export gate and stays on.
    expect(removed.transitions).toEqual({ auto: { enabled: false, type: "wink" }, seams: [{ ...seamRecord, sourceMs: 20_000, type: "none" }] });
    expect(removed.animations).toEqual({ autoZoom: { enabled: true, style: "punch-in" }, blocks: [] });
    expect(studioExportTransitionsLocked({ studioEdits: removed } as unknown as EditorDocument, false)).toBe(false);
    const empty = studioEditsSchema.parse({});
    expect(studioEditsWithoutTransitions(empty)).toBe(empty);
  });

  test("the removal names exactly what the document uses, and the label says what else goes with animations", () => {
    const use = (edits: Record<string, unknown>) => studioExportTransitionsUse(document(edits));
    const onlyTransitions = use({ transitions: { auto: { enabled: false, type: "flash-black" }, seams: [seamRecord] } });
    const onlyAnimations = use({ animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [animationBlock] } });
    const both = use({ transitions: { auto: { enabled: true, type: "flash-black" }, seams: [] }, animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [animationBlock] } });
    expect(onlyTransitions).toEqual({ transitions: true, animations: false });
    expect(onlyAnimations).toEqual({ transitions: false, animations: true });
    expect(use({ transitions: { auto: { enabled: false, type: "flash-black" }, seams: [{ ...seamRecord, type: "none" }] } })).toEqual({ transitions: false, animations: false });
    expect(transitionsRemovalLabel(onlyTransitions, true)).toBe("Remove transitions and export");
    expect(transitionsRemovalLabel(onlyTransitions, false)).toBe("Remove transitions");
    expect(transitionsRemovalLabel(onlyAnimations, true)).toBe("Remove animations and export");
    expect(transitionsRemovalLabel(both, true)).toBe("Remove transitions and animations, then export");
    expect(transitionsRemovalLabel(both, false)).toBe("Remove transitions and animations");
    expect(transitionsUseNoun(both)).toBe("transitions and animations");
    // The write clears exactly the gate's needs, so what the label names is what goes.
    const edits = studioEditsSchema.parse({ transitions: { auto: { enabled: true, type: "flash-black" }, seams: [] }, animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [animationBlock] } });
    expect(studioExportTransitionsLocked({ studioEdits: studioEditsWithoutTransitions(edits) } as unknown as EditorDocument, false)).toBe(false);
    expect(transitionsRemovalRefusal("read-only", "transitions")).toBe("This tab is view-only. Take over editing here to remove the transitions.");
  });

  test("Remove transitions and export follows the motion graphics contract", async () => {
    const calls: string[] = [];
    expect(await removeTransitionsThenExport({ remove: () => ({ accepted: true }), canExport: true, exportNow: async () => { calls.push("export"); } })).toEqual({ outcome: "exported" });
    expect(await removeTransitionsThenExport({ remove: () => ({ accepted: true }), canExport: false, exportNow: async () => { calls.push("export"); } })).toEqual({ outcome: "removed" });
    expect(calls).toEqual(["export"]);
    const refused = await removeTransitionsThenExport({ remove: () => ({ accepted: false, reason: "read-only" }), canExport: true, exportNow: async () => { calls.push("never"); } });
    expect(refused).toEqual({ outcome: "refused", message: transitionsRemovalRefusal("read-only") });
    expect(transitionsRemovalRefusal("read-only")).toContain("transitions and animations");
    expect(calls).toEqual(["export"]);
  });
});
