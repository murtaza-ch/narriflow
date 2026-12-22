import { bindServiceTestEnvironment } from "./runtime-test-support";
import { describe, expect, test } from "bun:test";
import type { ClipSelectionWindow } from "@prisma/client";
import { buildGenerationContentPack } from "@narriflow/validators";
import { ClipEditorDocumentPersistenceError } from "./clip-editor-document-persistence";
import { buildDetectedClipRows, prepareDetectedClipSeed } from "./clip-detection-persistence";
import { CLIP_EDITOR_REQUEST_VERSION } from "./clip-editor-pass";
import { assertSelectionProof, selectionWritableClips, type ClipSelectionFinalizationProof, type PreparedClipSelectionFinalization } from "./clip-selection-finalization";
import { clipSelectionEditorInputHash } from "./clip-selection-input";
import { clipSelectionMembership } from "./clip-selection-window";
import { detectedClipLibraryPlan } from "./library-document-writers";
import {
  WorkflowFailure,
  workflowFailureFromUnknown,
  workflowHttpFailureDisposition,
} from "./workflow-run-lifecycle";

describe("Workflow Failure disposition", () => {
  test("classifies permanent and transient HTTP responses at the provider boundary", bindServiceTestEnvironment(() => {
    expect(workflowHttpFailureDisposition(400)).toBe("permanent");
    expect(workflowHttpFailureDisposition(401)).toBe("permanent");
    expect(workflowHttpFailureDisposition(429)).toBe("retryable");
    expect(workflowHttpFailureDisposition(503)).toBe("retryable");
  }));

  test("preserves a disposition already assigned by the failure source", bindServiceTestEnvironment(() => {
    const source = new WorkflowFailure(
      "invalid_provider_request",
      "permanent",
      "Provider rejected the request",
    );
    expect(workflowFailureFromUnknown(source)).toBe(source);
  }));

  test("reads typed retryability from bounded domain details", bindServiceTestEnvironment(() => {
    expect(
      workflowFailureFromUnknown(
        new ClipEditorDocumentPersistenceError(
          "editor_document_empty_timeline",
          "The document has no timeline",
        ),
      ).disposition,
    ).toBe("permanent");
    expect(
      workflowFailureFromUnknown(
        new ClipEditorDocumentPersistenceError(
          "retryable_contention",
          "Try again",
        ),
      ).disposition,
    ).toBe("retryable");
  }));
});

/* ------------------------------ selection finalization ------------------------------ */

const SELECTION = "5".repeat(64);
const inputObject = { storageKey: "input", etag: '"i"', sha256: SELECTION, byteLength: 10 };
const resultObject = (index: number) => ({ storageKey: `result-${index}`, etag: `"r${index}"`, sha256: String(index + 1).repeat(64), byteLength: 20 + index });
function selectionRow(windowIndex: number, over: Partial<ClipSelectionWindow> = {}) {
  const result = resultObject(windowIndex);
  return { id: `window-${windowIndex}`, windowIndex, windowCount: 2, status: "completed", generation: 1, selectionHash: SELECTION,
    inputStorageKey: inputObject.storageKey, inputEtag: inputObject.etag, inputChecksumSha256: inputObject.sha256, inputByteLength: BigInt(inputObject.byteLength),
    resultStorageKey: result.storageKey, resultEtag: result.etag, resultHash: result.sha256, resultByteLength: BigInt(result.byteLength), tokensUsed: 100 + windowIndex,
    providerRequestId: `request-${windowIndex}`, inputHash: "0".repeat(64), ...over } as ClipSelectionWindow;
}
const receipt = (index: number) => ({ id: `window-${index}`, generation: 1, result: resultObject(index), tokensUsed: 100 + index, providerRequestId: `request-${index}` });
/** The editor in slot `windowIndex` reads proposer `windowIndex - 2`'s result. */
const editorInputHash = (windowIndex: number) =>
  clipSelectionEditorInputHash({ selectionHash: SELECTION, windowIndex, proposerResultHash: resultObject(windowIndex - 2).sha256, requestVersion: CLIP_EDITOR_REQUEST_VERSION });
const proposerRows = [selectionRow(0), selectionRow(1)];
const editorRow = selectionRow(2, { inputHash: await editorInputHash(2) });
const secondEditorRow = selectionRow(3, { inputHash: await editorInputHash(3) });
const editorReceipt = async (windowIndex: number) => ({ ...receipt(windowIndex), windowIndex, inputHash: await editorInputHash(windowIndex) });
const proposerProof: ClipSelectionFinalizationProof = { selectionHash: SELECTION, input: inputObject, windowCount: 2, windows: [0, 1].map(index => ({ ...receipt(index), windowIndex: index })) };
const editorProof: ClipSelectionFinalizationProof = { ...proposerProof, editors: [await editorReceipt(2)] };
const editorsProof: ClipSelectionFinalizationProof = { ...proposerProof, editors: [await editorReceipt(2), await editorReceipt(3)] };
const seedRows = (brandProfileSnapshot: unknown, mode: "clips" | "caption_only" = "clips") => {
  const seed = prepareDetectedClipSeed({ brandSnapshot: null, brandProfileSnapshot, sourceDurationSeconds: 60 } as never, buildGenerationContentPack({}), { pauseRanges: null, audioEvents: null, languageCode: "en" });
  return buildDetectedClipRows({ projectId: "project", workflowRunId: "run", seed, utterances: [], llmMeta: { provider: "openai", model: mode, totalTokensUsed: 1 }, clips: [{
    startSec: 10, endSec: 30, title: "t", hookText: "h", payoffText: null, reasoning: "r", category: "story", platformFit: ["tiktok"], hookStrengthScore: 50, emotionalIntensityScore: 50,
    storyCompletenessScore: 50, pacingScore: 50, durationOptimalityScore: 50, viralityScore: 50, tiktokScore: 50, youtubeScore: 50, instagramScore: 50, transcriptSlice: [] }] });
};
const counts = { passes: 1, editors: 1, failedProposers: 0, oversizedPools: 0, uncoveredWindows: [], screened: 0, candidates: 4, delivered: 1, rejected: 0, noValidCuts: 0, merged: 1,
  mergeRejected: { same_payoff_line: 0, near_duplicate: 0, below_score_floor: 0, over_safety_cap: 0 }, editorInputTokens: 10, editorOutputTokens: 5 };
const captionPack = { ...buildGenerationContentPack({}), mode: "caption_only" as const };
const edited = (clips = seedRows(null)): PreparedClipSelectionFinalization["outcome"] => ({ kind: "edited", contentPack: buildGenerationContentPack({}), clips, counts, spares: [], belowFloor: false, uncheckedWindows: 0, emptyLengths: [] });
const prove = (rows: ClipSelectionWindow[], proof: ClipSelectionFinalizationProof, outcome: PreparedClipSelectionFinalization["outcome"]) =>
  assertSelectionProof(clipSelectionMembership(rows), { proof, outcome });
const conflict = "selection_finalization_proof_conflict";

describe("the selection finalization proof", () => {
  test("proves an edited outcome over the editor receipts, with and without clips", async () => {
    expect(await prove([...proposerRows, editorRow], editorProof, edited())).toBe("proved");
    expect(await prove([...proposerRows, editorRow, secondEditorRow], editorsProof, edited())).toBe("proved");
    // Proposer 0 had no usable candidate: only slot 3 exists.
    expect(await prove([...proposerRows, secondEditorRow], { ...proposerProof, editors: [await editorReceipt(3)] }, edited())).toBe("proved");
    expect(await prove([...proposerRows, editorRow], editorProof, edited([]))).toBe("proved");
    expect(await prove(proposerRows, proposerProof, { kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] })).toBe("proved");
    expect(await prove(proposerRows, proposerProof, { kind: "caption_only", contentPack: captionPack, clips: seedRows(null, "caption_only") })).toBe("proved");
    expect(await prove([...proposerRows, editorRow], editorProof, { kind: "failure", code: "selection_result_invalid" })).toBe("proved");
  });

  test("evidence from the other phase asks for another pass instead of failing", async () => {
    expect(await prove([...proposerRows, editorRow], proposerProof, { kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] })).toBe("phase_advanced");
    expect(await prove(proposerRows, editorProof, edited())).toBe("phase_advanced");
  });

  test("refuses reordered or changed proposer results and a changed input object", async () => {
    const [first, second] = proposerProof.windows;
    const reordered = { ...editorProof, windows: [{ ...first!, result: second!.result }, { ...second!, result: first!.result }] };
    await expect(prove([...proposerRows, editorRow], reordered, edited())).rejects.toThrow(conflict);
    await expect(prove(proposerRows, { ...proposerProof, windows: [first!] }, { kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] })).rejects.toThrow(conflict);
    await expect(prove(proposerRows, { ...proposerProof, input: { ...inputObject, etag: '"other"' } }, { kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] })).rejects.toThrow(conflict);
  });

  test("refuses an editor receipt, slot or input hash that differs from the locked row", async () => {
    const [first] = editorProof.editors!;
    for (const change of [{ tokensUsed: 1 }, { inputHash: "9".repeat(64) }, { windowIndex: 3 }])
      await expect(prove([...proposerRows, editorRow], { ...editorProof, editors: [{ ...first!, ...change }] }, edited())).rejects.toThrow(conflict);
    // The row and the proof agree with each other, but not with the locked proposer results.
    const stale = selectionRow(2, { inputHash: "9".repeat(64) });
    await expect(prove([...proposerRows, stale], { ...editorProof, editors: [{ ...first!, inputHash: "9".repeat(64) }] }, edited())).rejects.toThrow(conflict);
    // A proof that misses a row, or names one twice.
    await expect(prove([...proposerRows, editorRow, secondEditorRow], editorProof, edited())).rejects.toThrow(conflict);
    await expect(prove([...proposerRows, editorRow, secondEditorRow], { ...editorsProof, editors: [first!, first!] }, edited())).rejects.toThrow(conflict);
  });

  test("edited evidence binds the completed editors only: a failed editor lost its window and has no receipt", async () => {
    const failed = (windowIndex: number) => selectionRow(windowIndex, { status: "failed", inputHash: editorRow.windowIndex === windowIndex ? editorRow.inputHash : secondEditorRow.inputHash,
      resultStorageKey: null, resultEtag: null, resultHash: null, resultByteLength: null, tokensUsed: null, providerRequestId: null, errorCode: "executor_lease_expired" });
    expect(await prove([...proposerRows, editorRow, failed(3)], editorProof, edited())).toBe("proved");
    expect(await prove([...proposerRows, failed(2), secondEditorRow], { ...proposerProof, editors: [await editorReceipt(3)] }, edited())).toBe("proved");
    // Naming the failed row, or leaving out the completed one, is a defect.
    await expect(prove([...proposerRows, editorRow, failed(3)], editorsProof, edited())).rejects.toThrow(conflict);
    await expect(prove([...proposerRows, editorRow, failed(3)], { ...proposerProof, editors: [] }, edited())).rejects.toThrow(conflict);
    // Edited evidence needs at least one completed editor, and every editor ended.
    await expect(prove([...proposerRows, failed(2), failed(3)], { ...proposerProof, editors: [] }, edited())).rejects.toThrow(conflict);
    for (const status of ["queued", "running"] as const) {
      const live = selectionRow(3, { status, inputHash: secondEditorRow.inputHash, resultStorageKey: null, resultEtag: null, resultHash: null, resultByteLength: null, tokensUsed: null });
      await expect(prove([...proposerRows, editorRow, live], editorProof, edited())).rejects.toThrow(conflict);
    }
  });

  test("clips need their own kind of evidence", async () => {
    await expect(prove(proposerRows, proposerProof, { kind: "caption_only", contentPack: buildGenerationContentPack({}), clips: seedRows(null) })).rejects.toThrow(conflict);
    await expect(prove([...proposerRows, editorRow], editorProof, { kind: "caption_only", contentPack: captionPack, clips: seedRows(null) })).rejects.toThrow(conflict);
    await expect(prove([...proposerRows, editorRow], editorProof, { kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] })).rejects.toThrow(conflict);
    await expect(prove(proposerRows, proposerProof, edited())).rejects.toThrow(conflict);
  });

  test("only caption-only and a non-empty edited outcome have clips to write, and those keep their library plan", () => {
    const captioned = seedRows(null, "caption_only");
    expect(selectionWritableClips({ kind: "caption_only", contentPack: captionPack, clips: captioned })).toBe(captioned);
    const music = seedRows({ version: 1, profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db", profileRevision: 3, name: "Kit", identity: {}, voice: {}, approvalRule: "none", style: null,
      audio: { music: [{ assetId: "b1000000-0000-4000-8000-000000000001", title: "Kit track", durationSec: 120 }], sfx: [] } });
    expect(selectionWritableClips(edited(music))).toBe(music);
    expect(detectedClipLibraryPlan(selectionWritableClips(edited(music))!)).not.toBeNull();
    for (const outcome of [edited([]), { kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] }, { kind: "failure", code: "selection_result_invalid" }] as const) expect(selectionWritableClips(outcome)).toBeNull();
  });
});
