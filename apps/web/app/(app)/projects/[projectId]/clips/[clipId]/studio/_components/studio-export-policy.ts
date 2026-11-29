import { editorDocumentUsesMotion, type EditorDocument, type StudioEdits } from "@narriflow/validators";

export type StudioCompositionPlanStatus =
  | "unresolved"
  | "ready"
  | "pending"
  | "blocked"
  | "invalid";

export type StudioExportState = "idle" | "exporting" | "queued";

export function studioExportBlockReason(
  compositionPlanStatus: StudioCompositionPlanStatus,
): string | null {
  if (compositionPlanStatus === "invalid") return "Fix the invalid composition before exporting.";
  if (compositionPlanStatus === "blocked") return "Replace or remove the unavailable Scene asset or Brand font before exporting.";
  return null;
}

/**
 * Mirrors the export admission check (`assertClipExportDocumentAllowed`): a
 * document with active motion exports only on a plan with motion. Reachable
 * after a downgrade, since a locked plan never saves new motion.
 */
export function studioExportMotionLocked(
  document: Pick<EditorDocument, "studioEdits" | "sceneBlocks" | "mediaMotions">,
  canPersistMotion: boolean,
): boolean {
  return !canPersistMotion && editorDocumentUsesMotion(document as EditorDocument);
}

/**
 * Mirrors the export admission check for Motion Graphics: a document with any
 * graphic exports only on a plan with Motion Graphics. Saves are not gated, so
 * a downgraded clip keeps (and previews) its graphics until this lock.
 */
export function studioExportMotionGraphicsLocked(
  document: { studioEdits: Pick<StudioEdits, "motionGraphics"> },
  canUseMotionGraphics: boolean,
): boolean {
  return !canUseMotionGraphics && document.studioEdits.motionGraphics.length > 0;
}

/** The edits with every Motion Graphic removed: the "Remove motion graphics and export" write. */
export function studioEditsWithoutMotionGraphics(edits: StudioEdits): StudioEdits {
  return edits.motionGraphics.length === 0 ? edits : { ...edits, motionGraphics: [] };
}

/** What a refused removal tells the user; the menu stays open and nothing is exported. */
export function motionGraphicsRemovalRefusal(reason: "starting" | "read-only" | "conflict" | "closed"): string {
  switch (reason) {
    case "read-only":
      return "This tab is view-only. Take over editing here to remove the motion graphics.";
    case "conflict":
      return "This clip changed somewhere else. Resolve the save conflict, then try again.";
    case "starting":
      return "The editor is still loading. Try again in a moment.";
    case "closed":
      return "The editor is closed. Reload to keep editing.";
  }
}

/**
 * "Remove motion graphics (and export)": removes them with one undoable write, and exports only when
 * that write was accepted and nothing else blocks the export. A refused write exports nothing.
 */
export async function removeMotionGraphicsThenExport(input: {
  remove: () => { accepted: true } | { accepted: false; reason: "starting" | "read-only" | "conflict" | "closed" };
  canExport: boolean;
  exportNow: () => unknown;
}): Promise<{ outcome: "exported" | "removed" } | { outcome: "refused"; message: string }> {
  const receipt = input.remove();
  if (!receipt.accepted) return { outcome: "refused", message: motionGraphicsRemovalRefusal(receipt.reason) };
  if (!input.canExport) return { outcome: "removed" };
  await input.exportNow();
  return { outcome: "exported" };
}

export function canSubmitStudioExport(input: {
  compositionPlanStatus: StudioCompositionPlanStatus;
  exportState: StudioExportState;
  selectedVariantCount: number;
  motionLocked?: boolean;
  motionGraphicsLocked?: boolean;
}): boolean {
  return (
    !input.motionLocked &&
    !input.motionGraphicsLocked &&
    input.compositionPlanStatus !== "invalid" &&
    input.compositionPlanStatus !== "blocked" &&
    input.exportState === "idle" &&
    input.selectedVariantCount > 0
  );
}
