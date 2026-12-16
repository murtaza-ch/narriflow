import type { ClipSelectionWindow } from "@prisma/client";
import { describe, expect, test } from "bun:test";
import { CLIP_EDITOR_REQUEST_VERSION } from "./clip-editor-pass";
import { assertSelectionProof, clipSelectionProposerProofMatches, selectionProofPredatesRows, selectionSummaryOf, type ClipSelectionFinalizationProof, type PreparedClipSelectionFinalization } from "./clip-selection-finalization";
import { clipSelectionEditorInputHash } from "./clip-selection-input";
import { clipSelectionMembership } from "./clip-selection-window";

const input = { storageKey: "input", etag: '"i"', sha256: "a".repeat(64), byteLength: 10 };
const resultHash = (slot: number) => slot.toString(16).padStart(64, "0");

/** A window row as finalization reads it; a completed row carries its result. */
async function row(windowIndex: number, windowCount: number, status = "completed"): Promise<ClipSelectionWindow> {
  const completed = status === "completed", editor = windowIndex >= windowCount;
  return { id: `w-${windowIndex}`, generation: 1, windowIndex, windowCount, status, selectionHash: "s".repeat(64), inputStorageKey: input.storageKey, inputEtag: input.etag,
    inputChecksumSha256: input.sha256, inputByteLength: BigInt(input.byteLength),
    inputHash: editor ? await clipSelectionEditorInputHash({ selectionHash: "s".repeat(64), windowIndex, proposerResultHash: resultHash(windowIndex - windowCount), requestVersion: CLIP_EDITOR_REQUEST_VERSION })
      : "b".repeat(64),
    resultStorageKey: completed ? `result-${windowIndex}` : null, resultEtag: completed ? '"r"' : null, resultHash: completed ? resultHash(windowIndex) : null,
    resultByteLength: completed ? 2n : null, tokensUsed: completed ? 10 : null, providerRequestId: completed ? `req-${windowIndex}` : null } as unknown as ClipSelectionWindow;
}
const receipt = (row: ClipSelectionWindow) => ({ id: row.id, generation: row.generation, windowIndex: row.windowIndex, tokensUsed: row.tokensUsed!, providerRequestId: row.providerRequestId,
  result: { storageKey: row.resultStorageKey!, etag: row.resultEtag!, sha256: row.resultHash!, byteLength: Number(row.resultByteLength) } });
const proofOver = (proposers: ClipSelectionWindow[], windowCount = proposers[0]!.windowCount): ClipSelectionFinalizationProof =>
  ({ selectionHash: "s".repeat(64), input, windowCount, windows: proposers.filter(item => item.status === "completed").map(receipt) });

/** Five proposer rows, as one plan window's five passes; pass 1 failed. */
const passes = async () => [await row(0, 5), await row(1, 5, "failed"), await row(2, 5), await row(3, 5), await row(4, 5)];

describe("the proposer proof", () => {
  test("binds only the completed proposers, in slot order; a failed proposer is no part of the match", async () => {
    const proposers = await passes(), proof = proofOver(proposers);
    expect(proof.windows.map(item => item.windowIndex)).toEqual([0, 2, 3, 4]);
    expect(clipSelectionProposerProofMatches(proposers, proof)).toBe(true);
    // A receipt for the failed row, a missing completed one, or one out of order does not match.
    expect(clipSelectionProposerProofMatches(proposers, { ...proof, windows: [...proof.windows.slice(0, 1), receipt({ ...proposers[1]!, resultStorageKey: "x", resultEtag: '"x"',
      resultHash: "c".repeat(64), resultByteLength: 2n, tokensUsed: 1 }), ...proof.windows.slice(1)] })).toBe(false);
    expect(clipSelectionProposerProofMatches(proposers, { ...proof, windows: proof.windows.slice(1) })).toBe(false);
    expect(clipSelectionProposerProofMatches(proposers, { ...proof, windows: [proof.windows[1]!, proof.windows[0]!, ...proof.windows.slice(2)] })).toBe(false);
    // A proposer that completed after the proof was read is a different set.
    expect(clipSelectionProposerProofMatches([proposers[0]!, await row(1, 5), ...proposers.slice(2)], proof)).toBe(false);
  });

  test("binds the rows' proposer count", async () => {
    const proposers = await passes();
    for (const windowCount of [1, 4, 6, 10]) expect(clipSelectionProposerProofMatches(proposers, proofOver(proposers, windowCount))).toBe(false);
  });
});

describe("the editor proof", () => {
  const edited = (proof: ClipSelectionFinalizationProof, editors: ClipSelectionWindow[]): PreparedClipSelectionFinalization =>
    ({ proof: { ...proof, editors: editors.filter(item => item.status === "completed").map(item => ({ ...receipt(item), inputHash: item.inputHash })) },
      outcome: { kind: "edited", clips: [], contentPack: { mode: "clips" } as never, counts: {} as never, spares: [], belowFloor: false, uncheckedWindows: 0, emptyLengths: [] } });

  test("finds each editor's proposer by slot across a failed proposer's gap", async () => {
    const proposers = await passes(), editors = [await row(5, 5), await row(7, 5), await row(9, 5, "failed")];
    const membership = clipSelectionMembership([...proposers, ...editors]);
    expect(await assertSelectionProof(membership, edited(proofOver(proposers), editors))).toBe("proved");
    // An editor bound to another proposer's result is a conflict.
    const wrong = { ...editors[1]!, inputHash: editors[0]!.inputHash };
    await expect(assertSelectionProof(clipSelectionMembership([...proposers, editors[0]!, wrong]), edited(proofOver(proposers), [editors[0]!, wrong])))
      .rejects.toThrow("selection_finalization_proof_conflict");
  });

  test("evidence that predates the editor rows, or outlived them, is a phase change, as before", async () => {
    const proposers = await passes(), editors = [await row(5, 5)], proof = proofOver(proposers);
    const withEditors = clipSelectionMembership([...proposers, ...editors]), without = clipSelectionMembership(proposers);
    expect(selectionProofPredatesRows(withEditors, proof)).toBe(true);
    expect(selectionProofPredatesRows(without, { ...proof, editors: [] })).toBe(true);
    expect(selectionProofPredatesRows(withEditors, { ...proof, editors: [] })).toBe(false);
    expect(selectionProofPredatesRows(without, proof)).toBe(false);
    expect(await assertSelectionProof(withEditors, { proof, outcome: { kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] } })).toBe("phase_advanced");
  });
});

test("a run's summary counts what it delivered and what it could not check; another failure has none", () => {
  const spare = {} as never, base = { contentPack: {} as never, counts: {} as never }, empty = { range: "10_to_15m", reason: "no_cut" } as const;
  expect(selectionSummaryOf({ kind: "edited", ...base, clips: [spare], spares: [spare, spare], belowFloor: false, uncheckedWindows: 1, emptyLengths: [empty] }, ["clip-1"]))
    .toEqual({ deliveredClipIds: ["clip-1"], clipsDelivered: 1, spareMoments: 2, belowFloor: false, uncheckedWindows: 1, emptyLengths: [empty] });
  expect(selectionSummaryOf({ kind: "empty_pool", uncheckedWindows: 3, emptyLengths: [] }, [])).toEqual({ deliveredClipIds: [], clipsDelivered: 0, spareMoments: 0, belowFloor: false, uncheckedWindows: 3, emptyLengths: [] });
  expect(selectionSummaryOf({ kind: "caption_only", contentPack: {} as never, clips: [spare] }, ["clip-1"])).toMatchObject({ clipsDelivered: 1, uncheckedWindows: 0, emptyLengths: [] });
  expect(selectionSummaryOf({ kind: "failure", code: "selection_result_invalid" }, [])).toBeNull();
});
