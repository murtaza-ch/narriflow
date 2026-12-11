import type { ClipSelectionAudit, ContentPack } from "@narriflow/validators";
import type { DetectedClipArtifactInput } from "./workflow-run-lifecycle";
import { CLIP_EDITOR_REQUEST_VERSION } from "./clip-editor-pass";
import { clipSelectionEditorInputHash } from "./clip-selection-input";
import { isEditorSlot, type ClipSelectionMembership, type ClipSelectionObjectReference } from "./clip-selection-window";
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
export interface ClipSelectionFinalizationProof {
  selectionHash: string;
  input: ClipSelectionObjectReference;
  /** The proposer rows, in `windowIndex` order. */
  windows: ClipSelectionProposerReceipt[];
  /** Present exactly when the evidence was built from a completed editor row. */
  editor?: ClipSelectionResultReceipt & { inputHash: string };
}
export interface ClipSelectionEditorCounts {
  requested: number;
  delivered: number;
  candidates: number;
  rejected: number;
  outcome: ClipSelectionAudit["outcome"];
  editorInputTokens: number;
  editorOutputTokens: number;
}
/** Constructed from verified private objects outside the authority transaction. */
export interface PreparedClipSelectionFinalization {
  proof: ClipSelectionFinalizationProof;
  outcome: { kind: "caption_only"; clips: DetectedClipArtifactInput[]; contentPack: ContentPack }
    | { kind: "empty_pool" }
    | { kind: "edited"; clips: DetectedClipArtifactInput[]; contentPack: ContentPack; counts: ClipSelectionEditorCounts }
    | { kind: "failure"; code: "no_clips_detected" | "selection_input_invalid" | "selection_result_invalid" | "selection_request_too_large" };
}
export type ClipSelectionFinalizationResult = { kind: "completed" | "failed" | "cancelled" | "superseded" | "not_prepared" | "phase_advanced"; dispatchIds: string[] }
  | { kind: "wait"; dueAt: Date; dispatchIds: string[] };

/** The clips a commit may write. The library plan and the write gate both read this. */
export function selectionWritableClips(outcome: PreparedClipSelectionFinalization["outcome"]): DetectedClipArtifactInput[] | null {
  if (outcome.kind === "caption_only") return outcome.clips;
  return outcome.kind === "edited" && outcome.clips.length ? outcome.clips : null;
}

function receiptMatches(row: ClipSelectionWindow, receipt: ClipSelectionResultReceipt): boolean {
  return receipt.id === row.id && receipt.generation === row.generation && receipt.result.storageKey === row.resultStorageKey && receipt.result.etag === row.resultEtag &&
    receipt.result.sha256 === row.resultHash && BigInt(receipt.result.byteLength) === row.resultByteLength && receipt.tokensUsed === row.tokensUsed && receipt.providerRequestId === row.providerRequestId;
}
function inputMatches(row: ClipSelectionWindow, input: ClipSelectionObjectReference): boolean {
  return row.inputStorageKey === input.storageKey && row.inputEtag === input.etag && row.inputChecksumSha256 === input.sha256 && row.inputByteLength === BigInt(input.byteLength);
}

/** The proof names exactly these proposer rows, in order, over the same frozen input. */
export function clipSelectionProposerProofMatches(proposers: readonly ClipSelectionWindow[], proof: ClipSelectionFinalizationProof): boolean {
  return proof.windows.length === proposers.length && proposers.every((row, index) => {
    const receipt = proof.windows[index]!;
    return row.selectionHash === proof.selectionHash && inputMatches(row, proof.input) && receipt.windowIndex === row.windowIndex && receiptMatches(row, receipt);
  });
}

/** The evidence was built before the editor row existed, or for an editor row that is gone. */
export function selectionProofPredatesRows(membership: ClipSelectionMembership, proof: ClipSelectionFinalizationProof): boolean {
  return Boolean(proof.editor) !== Boolean(membership.editor);
}

/**
 * Evidence against the locked rows of a run that has no failed or cancelled row. `phase_advanced`
 * means the evidence was built for another phase: it is never applied and is never an error. A
 * receipt or outcome that disagrees within one phase is a defect and throws.
 */
export async function assertSelectionProof(membership: ClipSelectionMembership, prepared: PreparedClipSelectionFinalization): Promise<"proved" | "phase_advanced"> {
  const { proposers, editor } = membership, { proof, outcome } = prepared;
  if (selectionProofPredatesRows(membership, proof)) return "phase_advanced";
  const conflict = () => new Error("selection_finalization_proof_conflict");
  if (!clipSelectionProposerProofMatches(proposers, proof)) throw conflict();
  if (editor && proof.editor) {
    if (!receiptMatches(editor, proof.editor) || !isEditorSlot(editor) || !inputMatches(editor, proof.input) || proof.editor.inputHash !== editor.inputHash ||
      editor.inputHash !== await clipSelectionEditorInputHash({ selectionHash: proof.selectionHash, proposerResultHashes: proposers.map(row => row.resultHash!), requestVersion: CLIP_EDITOR_REQUEST_VERSION })) throw conflict();
  }
  // Clips of a `clip` mode pack can only be committed over an editor receipt.
  if (outcome.kind === "caption_only" && (editor || outcome.contentPack.mode !== "caption_only")) throw conflict();
  if (outcome.kind === "empty_pool" && editor) throw conflict();
  if (outcome.kind === "edited" && !editor) throw conflict();
  return "proved";
}
