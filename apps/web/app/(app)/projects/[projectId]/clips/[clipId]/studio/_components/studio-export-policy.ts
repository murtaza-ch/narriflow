import { type EditorDocument, editorDocumentUsesTransitions, type StudioEdits } from "@narriflow/validators";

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

/**
 * Mirrors the export admission check for transitions: a document with a Seam transition, Auto transitions or an
 * Animation Block exports only on a plan with Transitions. Saves can remove them on any plan, so a downgraded clip
 * keeps and previews them until this lock.
 */
export function studioExportTransitionsLocked(document: EditorDocument, canUseTransitions: boolean): boolean {
  return !canUseTransitions && editorDocumentUsesTransitions(document);
}

/** What a document uses that `editor.transitions` gates at export (`editorDocumentUsesTransitions`), told apart. */
export interface TransitionsUse {
  /** Auto transitions on, or a stored seam record that is not an opt-out, dormant ones included. */
  readonly transitions: boolean;
  readonly animations: boolean;
}

export function studioExportTransitionsUse(document: EditorDocument): TransitionsUse {
  const { transitions, animations } = document.studioEdits;
  return {
    transitions: transitions.auto.enabled || transitions.seams.some((seam) => seam.type !== "none"),
    animations: animations.blocks.length > 0,
  };
}

/** What the lock notice and the removal name: exactly what the document uses. */
export function transitionsUseNoun(use: TransitionsUse): string {
  if (use.transitions && use.animations) return "transitions and animations";
  return use.animations ? "animations" : "transitions";
}

/** The removal's label: the short one when only transitions are present, and what else goes when animations are. */
export function transitionsRemovalLabel(use: TransitionsUse, thenExport: boolean): string {
  const noun = transitionsUseNoun(use);
  if (!thenExport) return `Remove ${noun}`;
  return use.transitions && use.animations ? `Remove ${noun}, then export` : `Remove ${noun} and export`;
}

/**
 * The edits with only what the export gate needs gone: Auto transitions off, every non-opt-out seam record (dormant
 * ones too) and every Animation Block. `none` records gate nothing and keep the user's opt-outs. Auto zoom goes off
 * with its blocks, so its switch never shows on over an empty lane (as clip-from-selection does). The "Remove
 * transitions and export" write.
 */
export function studioEditsWithoutTransitions(edits: StudioEdits): StudioEdits {
  const { transitions, animations } = edits;
  const seams = transitions.seams.filter((seam) => seam.type === "none");
  if (!transitions.auto.enabled && seams.length === transitions.seams.length && animations.blocks.length === 0 && !animations.autoZoom.enabled) return edits;
  return {
    ...edits,
    transitions: { auto: { ...transitions.auto, enabled: false }, seams },
    animations: { autoZoom: { ...animations.autoZoom, enabled: false }, blocks: [] },
  };
}

type RemovalRefusalReason = "starting" | "read-only" | "conflict" | "closed";

/** What a refused removal tells the user; the menu stays open and nothing is exported. */
function removalRefusal(reason: RemovalRefusalReason, what: string): string {
  switch (reason) {
    case "read-only":
      return `This tab is view-only. Take over editing here to remove the ${what}.`;
    case "conflict":
      return "This clip changed somewhere else. Resolve the save conflict, then try again.";
    case "starting":
      return "The editor is still loading. Try again in a moment.";
    case "closed":
      return "The editor is closed. Reload to keep editing.";
  }
}

export const motionGraphicsRemovalRefusal = (reason: RemovalRefusalReason): string => removalRefusal(reason, "motion graphics");
export const transitionsRemovalRefusal = (reason: RemovalRefusalReason, what = "transitions and animations"): string => removalRefusal(reason, what);

async function removeThenExport(
  input: {
    remove: () => { accepted: true } | { accepted: false; reason: RemovalRefusalReason };
    canExport: boolean;
    exportNow: () => unknown;
  },
  refusal: (reason: RemovalRefusalReason) => string,
): Promise<{ outcome: "exported" | "removed" } | { outcome: "refused"; message: string }> {
  const receipt = input.remove();
  if (!receipt.accepted) return { outcome: "refused", message: refusal(receipt.reason) };
  if (!input.canExport) return { outcome: "removed" };
  await input.exportNow();
  return { outcome: "exported" };
}

/**
 * "Remove motion graphics (and export)": removes them with one undoable write, and exports only when
 * that write was accepted and nothing else blocks the export. A refused write exports nothing.
 */
export function removeMotionGraphicsThenExport(input: Parameters<typeof removeThenExport>[0]) {
  return removeThenExport(input, motionGraphicsRemovalRefusal);
}

/** "Remove transitions (and export)": the same contract as the motion graphics removal. `what` names what goes. */
export function removeTransitionsThenExport(input: Parameters<typeof removeThenExport>[0], what?: string) {
  return removeThenExport(input, (reason) => transitionsRemovalRefusal(reason, what));
}

export function canSubmitStudioExport(input: {
  compositionPlanStatus: StudioCompositionPlanStatus;
  exportState: StudioExportState;
  selectedVariantCount: number;
  motionGraphicsLocked?: boolean;
  transitionsLocked?: boolean;
}): boolean {
  return (
    !input.motionGraphicsLocked &&
    !input.transitionsLocked &&
    input.compositionPlanStatus !== "invalid" &&
    input.compositionPlanStatus !== "blocked" &&
    input.exportState === "idle" &&
    input.selectedVariantCount > 0
  );
}
