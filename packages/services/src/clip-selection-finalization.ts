import type { ClipSelectionSummary, ContentPack } from "@narriflow/validators";
import type { DetectedClipArtifactInput } from "./workflow-run-lifecycle";
import type { GenerationCleanupSettlement } from "./generation-speech-cleanup";
import { CLIP_EDITOR_REQUEST_VERSION, type ClipEditorMergeRejectReason } from "./clip-editor-pass";
import { clipSelectionEditorInputHash } from "./clip-selection-input";
import { editorProposerIndex, type ClipSelectionMembership, type ClipSelectionObjectReference } from "./clip-selection-window";
import type { ClipSelectionWindow } from "@prisma/client";

/** One completed window row's result, as finalization binds it. */
export interface ClipSelectionResultReceipt {
  id: string;
  generation: number;
  result: ClipSelectionObjectReference;
  tokensUsed: number;
  providerRequestId: string | null;
}
export type ClipSelectionProposerReceipt = ClipSelectionResultReceipt & { windowIndex: number };
export type ClipSelectionEditorReceipt = ClipSelectionResultReceipt & { windowIndex: number; inputHash: string };
export interface ClipSelectionFinalizationProof {
  selectionHash: string;
  input: ClipSelectionObjectReference;
  /** The rows' proposer count, the plan's passes × windows; editor slots start here. */
  windowCount: number;
  /** The completed proposer rows, in slot (`windowIndex`) order. A failed proposer lost only its own row and has no
   * receipt, so a receipt's place in this list is not its slot. */
  windows: ClipSelectionProposerReceipt[];
  /** Present exactly when the evidence was built after every editor row ended: each completed one, in
   * `windowIndex` order. A failed editor lost only its own window and has no receipt. */
  editors?: ClipSelectionEditorReceipt[];
}
/** What the editor rows and the merge did, logged once per committed run. */
export interface ClipSelectionEditorCounts {
  /** Completed editor rows, whose picks were merged. */
  editors: number;
  /** Selection passes the run planned. */
  passes: number;
  /** Proposer rows that failed: their passes lost that plan window. */
  failedProposers: number;
  /** Completed proposer pools over `CLIP_EDITOR_MAX_CANDIDATES`, which got no editor. */
  oversizedPools: number;
  /** Plan windows no completed editor row covered, in order: every pass lost them. */
  uncoveredWindows: number[];
  /** Cuts E's delivery screen removed. */
  screened: number;
  candidates: number;
  /** Clips the rows accepted, before the merge. */
  delivered: number;
  rejected: number;
  /** Rows that returned no valid cut. */
  noValidCuts: number;
  /** Clips the merge kept: the delivered ones, the spares, and weak ones the Clip Limit then dropped. */
  merged: number;
  mergeRejected: Record<ClipEditorMergeRejectReason, number>;
  editorInputTokens: number;
  editorOutputTokens: number;
}
/** What a run could not look at, and the chosen lengths it delivered nothing for. */
export type SelectionGaps = Pick<ClipSelectionSummary, "uncheckedWindows" | "emptyLengths">;
/** Constructed from verified private objects outside the authority transaction. */
export interface PreparedClipSelectionFinalization {
  proof: ClipSelectionFinalizationProof;
  outcome: { kind: "caption_only"; clips: DetectedClipArtifactInput[]; contentPack: ContentPack }
    | { kind: "empty_pool" } & SelectionGaps
    | { kind: "edited"; clips: DetectedClipArtifactInput[]; contentPack: ContentPack; counts: ClipSelectionEditorCounts; belowFloor: boolean;
      /** The merged clips past the Clip Limit, in rank order, prepared like `clips`. They become `SpareMoment` rows. */
      spares: DetectedClipArtifactInput[];
      /** AI speech cleanup results of delivered clips, settled with the clips; each falls back to its Rule-based row. */
      speechCleanup?: GenerationCleanupSettlement<DetectedClipArtifactInput>[] } & SelectionGaps
    | { kind: "failure"; code: "selection_input_invalid" | "selection_result_invalid" | "selection_request_too_large" };
}
export type ClipSelectionFinalizationResult = { kind: "completed" | "failed" | "cancelled" | "superseded" | "not_prepared" | "phase_advanced"; dispatchIds: string[] }
  | { kind: "wait"; dueAt: Date; dispatchIds: string[] };

/** The clips a commit may write. The library plan and the write gate both read this. */
export function selectionWritableClips(outcome: PreparedClipSelectionFinalization["outcome"]): DetectedClipArtifactInput[] | null {
  if (outcome.kind === "caption_only") return outcome.clips;
  return outcome.kind === "edited" && outcome.clips.length ? outcome.clips : null;
}

/** What the run's summary says once its Clip rows exist. Null when the run failed for another reason than finding no clips. */
export function selectionSummaryOf(outcome: PreparedClipSelectionFinalization["outcome"], deliveredClipIds: string[]): ClipSelectionSummary | null {
  if (outcome.kind === "failure") return null;
  const edited = outcome.kind === "edited" ? outcome : null;
  const { uncheckedWindows, emptyLengths }: SelectionGaps = outcome.kind === "caption_only" ? { uncheckedWindows: 0, emptyLengths: [] } : outcome;
  return { deliveredClipIds, clipsDelivered: deliveredClipIds.length, spareMoments: edited?.spares.length ?? 0, belowFloor: edited?.belowFloor ?? false, uncheckedWindows, emptyLengths };
}

function receiptMatches(row: ClipSelectionWindow, receipt: ClipSelectionResultReceipt): boolean {
  return receipt.id === row.id && receipt.generation === row.generation && receipt.result.storageKey === row.resultStorageKey && receipt.result.etag === row.resultEtag &&
    receipt.result.sha256 === row.resultHash && BigInt(receipt.result.byteLength) === row.resultByteLength && receipt.tokensUsed === row.tokensUsed && receipt.providerRequestId === row.providerRequestId;
}
function inputMatches(row: ClipSelectionWindow, input: ClipSelectionObjectReference): boolean {
  return row.inputStorageKey === input.storageKey && row.inputEtag === input.etag && row.inputChecksumSha256 === input.sha256 && row.inputByteLength === BigInt(input.byteLength);
}

/** The proof names exactly the completed ones of these proposer rows, in order, over the same frozen input, and their
 * proposer count. */
export function clipSelectionProposerProofMatches(proposers: readonly ClipSelectionWindow[], proof: ClipSelectionFinalizationProof): boolean {
  const completed = proposers.filter(row => row.status === "completed");
  return proposers.every(row => row.windowCount === proof.windowCount && row.selectionHash === proof.selectionHash && inputMatches(row, proof.input)) &&
    proof.windows.length === completed.length && completed.every((row, index) => {
      const receipt = proof.windows[index]!;
      return receipt.windowIndex === row.windowIndex && receiptMatches(row, receipt);
    });
}

/** The evidence was built before the editor rows existed, or for editor rows that are gone. */
export function selectionProofPredatesRows(membership: ClipSelectionMembership, proof: ClipSelectionFinalizationProof): boolean {
  return Boolean(proof.editors) !== (membership.editors.length > 0);
}

/**
 * Evidence against the locked rows of a run that has not failed (`clipSelectionPhase`). `phase_advanced`
 * means the evidence was built for another phase: it is never applied and is never an error. A
 * receipt or outcome that disagrees within one phase is a defect and throws.
 */
export async function assertSelectionProof(membership: ClipSelectionMembership, prepared: PreparedClipSelectionFinalization): Promise<"proved" | "phase_advanced"> {
  const { proposers, editors } = membership, { proof, outcome } = prepared;
  if (selectionProofPredatesRows(membership, proof)) return "phase_advanced";
  const conflict = () => new Error("selection_finalization_proof_conflict");
  if (!clipSelectionProposerProofMatches(proposers, proof)) throw conflict();
  const completed = editors.filter(editor => editor.status === "completed");
  if (proof.editors) {
    // The set is created in one transaction and ended rows never change, so a live row or a different set is a defect.
    if (editors.some(editor => editor.status !== "completed" && editor.status !== "failed") || proof.editors.length !== completed.length) throw conflict();
    for (const [index, editor] of completed.entries()) {
      const receipt = proof.editors[index]!, proposer = proposers.find(row => row.windowIndex === editorProposerIndex(editor));
      if (!proposer || proposer.status !== "completed" || !receiptMatches(editor, receipt) || receipt.windowIndex !== editor.windowIndex || !inputMatches(editor, proof.input) || receipt.inputHash !== editor.inputHash ||
        editor.inputHash !== await clipSelectionEditorInputHash({ selectionHash: proof.selectionHash, windowIndex: editor.windowIndex, proposerResultHash: proposer.resultHash!,
          requestVersion: CLIP_EDITOR_REQUEST_VERSION })) throw conflict();
    }
  }
  // Clips of a `clip` mode pack can only be committed over editor receipts.
  if (outcome.kind === "caption_only" && (editors.length || outcome.contentPack.mode !== "caption_only")) throw conflict();
  if (outcome.kind === "empty_pool" && editors.length) throw conflict();
  if (outcome.kind === "edited" && !completed.length) throw conflict();
  return "proved";
}
