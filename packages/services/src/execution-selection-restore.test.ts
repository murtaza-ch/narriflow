import type { ClipSelectionWindow } from "@prisma/client";
import { describe, expect, spyOn, test } from "bun:test";
import { contentPackSchema, DEFAULT_CAPTION_PRESET, studioEditsSchema, type ClipSelectionEditorResult, type ClipSelectionInput } from "@narriflow/validators";
import * as selectionInput from "./clip-selection-input";
import { buildClipSelectionPlan } from "./clip-selection-plan";
import { CLIP_DETECTION_JSON_SCHEMA, SYSTEM_PROMPT } from "./clip-selection-policy";
import { clipSelectionMembership, clipSelectionPhase, type ClipSelectionObjectReference } from "./clip-selection-window";
import * as clipSelectionWindow from "./clip-selection-window";
import * as executionObjectCleanup from "./execution-object-cleanup";
import { createSelectionRestorePreparation, planSelectionRestore, selectionRestoreRowsHash, type SelectionRestoreState } from "./execution-selection-restore";
import * as mediaCleanupAdmission from "./media-cleanup-admission";
import { uuidV5 } from "./uuid-v5";

const { clipSelectionBytesHash, clipSelectionEditorInputHash, clipSelectionWindowInputHash } = selectionInput;
const oldParent = { id: "00000000-0000-4000-8000-000000000001", projectId: "00000000-0000-4000-8000-000000000002", generation: 1, deploymentEpoch: 1, inputHash: "a".repeat(64) };
const parent = { ...oldParent, generation: 2, deploymentEpoch: 2, inputHash: "b".repeat(64) };
const page = { deploymentEpoch: 2 };
const transcript = { id: "00000000-0000-4000-8000-000000000003", generation: 1, attemptId: null, contentHash: "c".repeat(64), sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null };
const T0 = new Date("2026-10-31T00:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const RESTORE_REFUSED = "restore_selection_input_unavailable";

/** A 90-minute source: three proposer windows. */
async function capsule(editorPass: Partial<ClipSelectionInput["editorPass"]> = {}): Promise<ClipSelectionInput> {
  const utterances = Array.from({ length: 90 }, (_, index) => ({ index, speaker: 0, speakerLabel: "Speaker 1", startSec: index * 60, endSec: index * 60 + 20, text: "A complete story.",
    confidence: null, words: [{ word: "story.", startSec: index * 60, endSec: index * 60 + 20, confidence: null }] }));
  return { version: 2, parent: oldParent, transcript,
    planning: { projectTitle: "Frozen title", contentPack: contentPackSchema.parse({ outputTypes: ["short_clip"], clipCountTarget: 3, clipDurationSecTarget: 45, platformPlaybookVersion: "platform-playbook-v1" }),
      sourceDurationSec: 5400, sourceProbeDurationSec: 5400, utterances, fullText: "transcript", speakerCount: 1, sourceLanguageCode: "en", audienceDataLine: "Frozen guidance" },
    editor: { captionPreset: DEFAULT_CAPTION_PRESET, studioEdits: studioEditsSchema.parse({}), sourceDurationSec: 5400, wholeSource: false,
      cleanup: { removeSilences: false, removeFillerWords: false, quietRanges: null, languageCode: "en", aiFillers: null }, emojiPicks: null, title: null, defaultScenes: { intro: null, outro: null } },
    provider: { model: "gpt-6-luna", reasoningEffort: "medium", maxOutputTokens: 32000 }, systemPrompt: SYSTEM_PROMPT,
    responseSchemaHash: await clipSelectionBytesHash(new TextEncoder().encode(JSON.stringify(CLIP_DETECTION_JSON_SCHEMA))),
    editorPass: { provider: { model: "gpt-6.1-terra", reasoningEffort: "low" }, ...await selectionInput.clipEditorContract(), ...editorPass } };
}

const audit: ClipSelectionEditorResult["audit"] = { version: 1, promptVersion: "v3.3", editor: { model: "gpt-6.1-terra", reasoningEffort: "low" }, proposer: { model: "gpt-6-luna", tokensUsed: 303 },
  lengthPreset: "auto", minDurationSec: 25, maxDurationSec: 180, contextSec: 120, requested: 3, delivered: 1, outcome: "short_delivery",
  candidates: [{ id: 1, windowIndex: 0, rawStartSec: 1, rawEndSec: 40, startSentence: 0, endSentence: 9, title: "A story — “quoted”", category: "story", hookStrength: 80, emotionalIntensity: 70,
    storyCompleteness: 90, reasoning: "A complete story" }],
  droppedCandidates: [], verdicts: [{ candidateId: 1, point: "The point", flaw: "none", duplicateOf: 0, score: 76 }],
  clips: [{ rank: 1, editorRank: 1, candidateId: 1, startSentence: 0, endSentence: 9, payoffSentence: 8, startSec: 0.5, endSec: 40.5, title: "A story", why: "Why it works",
    hookScore: 80, completenessScore: 90, momentScore: 70, overallScore: 76, hookMatchesOpening: true, scoreInversion: false }],
  rejected: [], rejectedTotal: 0 };

/** One prior generation as `snapshot` hands it over: three completed proposers, optionally an editor, and their objects. */
async function world(options: { editor?: Partial<ClipSelectionWindow>; editorPass?: Partial<ClipSelectionInput["editorPass"]>; editorResult?: (result: ClipSelectionEditorResult) => ClipSelectionEditorResult } = {}) {
  const frozen = await capsule(options.editorPass), encoded = await selectionInput.encodeClipSelectionInput(frozen);
  const objects = new Map<string, Uint8Array>([["input", encoded.bytes]]);
  const plan = buildClipSelectionPlan(frozen.planning);
  if (plan.kind !== "selection") throw new Error("Expected a selection plan");
  const base = { projectId: oldParent.projectId, workflowRunId: oldParent.id, workflowGeneration: 1, deploymentEpoch: 1, generation: 1, transcriptId: transcript.id, transcriptGeneration: 1,
    transcriptAttemptId: null, transcriptContentHash: transcript.contentHash, sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null, selectionHash: encoded.sha256,
    windowCount: plan.windows.length, inputStorageKey: "input", inputEtag: '"i"', inputChecksumSha256: encoded.sha256, inputByteLength: BigInt(encoded.byteLength), attemptToken: null,
    executorOwner: null, leaseExpiresAt: null, retryAt: null, errorCode: null, updatedAt: T0 };
  const stored = (storageKey: string, object: { bytes: Uint8Array; sha256: string; byteLength: number }) => {
    objects.set(storageKey, object.bytes);
    return { resultStorageKey: storageKey, resultEtag: '"r"', resultHash: object.sha256, resultByteLength: BigInt(object.byteLength), completedAt: at(5_000) };
  };
  const rows: ClipSelectionWindow[] = [];
  for (const window of plan.windows) {
    const result = await selectionInput.encodeClipSelectionResult({ parentId: oldParent.id, parentGeneration: 1, selectionHash: encoded.sha256, windowIndex: window.windowIndex }, '{"clips":[]}',
      { tokensUsed: 101, providerRequestId: `req-${window.windowIndex}` });
    rows.push({ ...base, id: `00000000-0000-4000-8000-0000000000a${window.windowIndex}`, windowIndex: window.windowIndex, startSec: window.startSec, endSec: window.endSec,
      inputHash: await clipSelectionWindowInputHash({ selectionHash: encoded.sha256, windowIndex: window.windowIndex, startSec: window.startSec, endSec: window.endSec }), estimatedTokens: 32_000 + window.windowIndex,
      status: "completed", operationDeadlineAt: at(600_000), attemptCount: 2, maxAttempts: 3, providerQueuedAt: at(1_000), lastProviderStartedAt: at(2_000), createdAt: T0,
      tokensUsed: 101, providerRequestId: `req-${window.windowIndex}`, ...stored(`result-${window.windowIndex}`, result) });
  }
  const requestVersion = frozen.editorPass.requestVersion, proposerResultHashes = rows.map(row => row.resultHash!);
  if (options.editor) {
    const binding = { parentId: oldParent.id, parentGeneration: 1, selectionHash: encoded.sha256, proposerResultHashes, requestVersion };
    let editor: ClipSelectionWindow = { ...base, id: "00000000-0000-4000-8000-0000000000e0", windowIndex: rows.length, startSec: 0, endSec: 5400, inputHash: await clipSelectionEditorInputHash(binding),
      estimatedTokens: 90_000, status: "queued", operationDeadlineAt: at(900_000), attemptCount: 0, maxAttempts: 1, providerQueuedAt: at(6_000), lastProviderStartedAt: null, createdAt: at(6_000),
      tokensUsed: null, providerRequestId: null, resultStorageKey: null, resultEtag: null, resultHash: null, resultByteLength: null, completedAt: null, ...options.editor };
    if (editor.status === "completed") {
      const result: ClipSelectionEditorResult = { version: 1, ...binding, inputTokens: 900, outputTokens: 100, tokensUsed: 1000, providerRequestId: "req-editor", audit };
      editor = { ...editor, attemptCount: 1, tokensUsed: 1000, providerRequestId: "req-editor",
        ...stored("result-editor", await selectionInput.encodeClipSelectionEditorResult(options.editorResult?.(result) ?? result)), ...options.editor };
    }
    rows.push(editor);
  }
  const state: SelectionRestoreState = { old: rows, oldParent, parent, pack: frozen.planning.contentPack, transcriptHash: transcript.contentHash };
  const storage = { read: async (reference: ClipSelectionObjectReference) => { const bytes = objects.get(reference.storageKey); if (!bytes) throw new Error("missing"); return bytes; } };
  return { frozen, encoded, objects, state, storage, requestVersion };
}
type World = Awaited<ReturnType<typeof world>>;
const run = (value: World, state: SelectionRestoreState = value.state) => planSelectionRestore({ state, page, storage: value.storage });

/** Stands in for the fenced writes, then builds the rows the transition would insert. */
async function adopt(value: World) {
  const plan = await run(value);
  value.objects.set(plan.inputKey, plan.input.bytes);
  const input = { storageKey: plan.inputKey, etag: '"w"', sha256: plan.input.sha256, byteLength: plan.input.byteLength };
  const written = plan.items.map(item => {
    if (!item.bytes) return null;
    value.objects.set(item.key!, item.bytes.bytes);
    return { storageKey: item.key!, etag: '"w"', sha256: item.bytes.sha256, byteLength: item.bytes.byteLength };
  });
  return { plan, input, written, rows: plan.rows(input, written) };
}
const restoredId = (windowIndex: number) => uuidV5("b9ea2d1a-8e5b-542a-8afb-b4896937355a", JSON.stringify([2, parent.id, 2, windowIndex]));

describe("proposers only", () => {
  test("rebinds the capsule and each paid result, and carries every unfinished row's charge", async () => {
    const value = await world();
    const [completed, running, failed] = value.state.old as [ClipSelectionWindow, ClipSelectionWindow, ClipSelectionWindow];
    const empty = { tokensUsed: null, providerRequestId: null, resultStorageKey: null, resultEtag: null, resultHash: null, resultByteLength: null };
    value.state.old[1] = { ...running, ...empty, completedAt: null, status: "running", attemptToken: "t", executorOwner: "o", leaseExpiresAt: at(9_000), retryAt: at(8_000), errorCode: "openai_rate_limited" };
    value.state.old[2] = { ...failed, ...empty, status: "failed", errorCode: "openai_request_failed", completedAt: at(7_000) };
    const { plan, input, written, rows } = await adopt(value);
    expect((await selectionInput.decodeClipSelectionInput(plan.input.bytes, plan.input, parent)).planning).toEqual(value.frozen.planning);
    const common = async (old: ClipSelectionWindow) => ({ id: restoredId(old.windowIndex), projectId: old.projectId, workflowRunId: old.workflowRunId, workflowGeneration: 2, deploymentEpoch: 2, generation: 2,
      transcriptId: old.transcriptId, transcriptGeneration: 1, transcriptAttemptId: null, transcriptContentHash: old.transcriptContentHash, sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null,
      selectionHash: plan.input.sha256, windowCount: 3, windowIndex: old.windowIndex, startSec: old.startSec, endSec: old.endSec,
      inputHash: await clipSelectionWindowInputHash({ selectionHash: plan.input.sha256, windowIndex: old.windowIndex, startSec: old.startSec, endSec: old.endSec }),
      inputStorageKey: input.storageKey, inputEtag: input.etag, inputChecksumSha256: input.sha256, inputByteLength: BigInt(input.byteLength), estimatedTokens: old.estimatedTokens,
      operationDeadlineAt: at(600_000), attemptCount: 2, maxAttempts: 3, providerQueuedAt: at(1_000), lastProviderStartedAt: at(2_000), createdAt: T0 });
    expect(rows).toEqual([
      { ...await common(completed), status: "completed", providerRequestId: "req-0", retryAt: null, errorCode: null, completedAt: at(5_000),
        resultStorageKey: written[0]!.storageKey, resultEtag: '"w"', resultHash: written[0]!.sha256, resultByteLength: BigInt(written[0]!.byteLength), tokensUsed: 101 },
      { ...await common(running), status: "queued", providerRequestId: null, retryAt: at(8_000), errorCode: null, completedAt: null },
      { ...await common(failed), status: "failed", providerRequestId: null, retryAt: null, errorCode: "openai_request_failed", completedAt: at(7_000) },
    ]);
    expect(plan.items[0]!.key).toStartWith(`execution/2/clip_selection_window/${restoredId(0)}/2/server/selection_window/`);
    expect(await selectionInput.decodeClipSelectionResult(value.objects.get(written[0]!.storageKey)!, written[0]!, { parentId: parent.id, parentGeneration: 2, selectionHash: plan.input.sha256, windowIndex: 0 }))
      .toMatchObject({ tokensUsed: 101, providerRequestId: "req-0", clips: [] });
  });
});

describe("an editor-bearing generation", () => {
  test("rebinds a completed editor to the rewritten proposers without changing its audit", async () => {
    const value = await world({ editor: { status: "completed" } });
    const old = value.state.old[3]!;
    const { plan, written, rows } = await adopt(value);
    const proposerResultHashes = written.slice(0, 3).map(result => result!.sha256);
    expect(proposerResultHashes).not.toEqual(value.state.old.slice(0, 3).map(row => row.resultHash!));
    const binding = { parentId: parent.id, parentGeneration: 2, selectionHash: plan.input.sha256, proposerResultHashes, requestVersion: value.requestVersion };
    const next = value.objects.get(written[3]!.storageKey)!;
    const result = await selectionInput.decodeClipSelectionEditorResult(next, written[3]!, binding);
    expect(result).toMatchObject({ inputTokens: 900, outputTokens: 100, tokensUsed: 1000, providerRequestId: "req-editor" });
    // Both objects are canonical, so equal text is equal bytes.
    const auditText = (bytes: Uint8Array) => JSON.stringify(JSON.parse(new TextDecoder().decode(bytes)).audit);
    expect(auditText(next)).toBe(auditText(value.objects.get("result-editor")!));
    expect(rows[3]).toMatchObject({ id: restoredId(3), windowIndex: 3, windowCount: 3, startSec: 0, endSec: 5400, status: "completed", generation: 2, maxAttempts: 1, attemptCount: 1,
      inputHash: await clipSelectionEditorInputHash(binding), selectionHash: plan.input.sha256, estimatedTokens: 90_000, tokensUsed: 1000, providerRequestId: "req-editor",
      resultHash: written[3]!.sha256, completedAt: old.completedAt, createdAt: old.createdAt });
    expect(rows[3]!.inputHash).not.toBe(old.inputHash);
    expect(clipSelectionPhase(clipSelectionMembership(rows as ClipSelectionWindow[]))).toBe("edited");
  });

  test("re-queues an unfinished editor with its attempt count, so a charged row can never be sent again", async () => {
    for (const [status, attemptCount] of [["queued", 0], ["running", 0], ["running", 1]] as const) {
      const value = await world({ editor: { status, attemptCount, retryAt: status === "queued" ? at(7_000) : null, lastProviderStartedAt: attemptCount ? at(8_000) : null,
        ...(status === "running" ? { attemptToken: "t", executorOwner: "o", leaseExpiresAt: at(9_000) } : {}) } });
      const old = value.state.old[3]!;
      const { plan, written, rows } = await adopt(value);
      expect(written[3]).toBeNull();
      expect(rows[3]).toMatchObject({ status: "queued", generation: 2, attemptCount, maxAttempts: 1, retryAt: old.retryAt, operationDeadlineAt: at(900_000), estimatedTokens: 90_000,
        providerQueuedAt: at(6_000), lastProviderStartedAt: old.lastProviderStartedAt, errorCode: null, completedAt: null,
        inputHash: await clipSelectionEditorInputHash({ selectionHash: plan.input.sha256, proposerResultHashes: written.slice(0, 3).map(result => result!.sha256), requestVersion: value.requestVersion }) });
      for (const field of ["attemptToken", "executorOwner", "leaseExpiresAt", "resultHash"]) expect(rows[3]).not.toHaveProperty(field);
      expect(clipSelectionPhase(clipSelectionMembership(rows as ClipSelectionWindow[]))).toBe("editing");
    }
  });

  test("keeps a capacity-waiting editor's marker with its due time, so admission may take it earlier", async () => {
    const value = await world({ editor: { status: "queued", retryAt: at(500_000), errorCode: "selection_capacity_wait" } });
    expect((await adopt(value)).rows[3]).toMatchObject({ status: "queued", attemptCount: 0, retryAt: at(500_000), errorCode: "selection_capacity_wait", completedAt: null });
    const delayed = await world({ editor: { status: "queued", retryAt: at(500_000), errorCode: "executor_lease_expired" } });
    expect((await adopt(delayed)).rows[3]).toMatchObject({ status: "queued", retryAt: at(500_000), errorCode: null });
  });

  test("carries a failed or cancelled editor over terminal with its code", async () => {
    for (const [status, errorCode] of [["failed", "selection_editor_result_invalid"], ["cancelled", "workflow_cancelled"]] as const) {
      const value = await world({ editor: { status, errorCode, attemptCount: 1, completedAt: at(7_000) } });
      const { written, rows } = await adopt(value);
      expect(written[3]).toBeNull();
      expect(rows[3]).toMatchObject({ status, errorCode, attemptCount: 1, completedAt: at(7_000) });
    }
  });
});

describe("refusals, before anything is written", () => {
  test("an editor whose input hash does not match the old capsule and proposer results", async () => {
    for (const status of ["queued", "completed"] as const) await expect(run(await world({ editor: { status, inputHash: "9".repeat(64) } }))).rejects.toThrow(RESTORE_REFUSED);
  });

  test("an editor result bound to the proposer results in another order, or that disagrees with its row", async () => {
    const reordered = await world({ editor: { status: "completed" }, editorResult: result => ({ ...result, proposerResultHashes: [...result.proposerResultHashes].reverse() }) });
    await expect(run(reordered)).rejects.toThrow("lineage");
    for (const receipt of [{ tokensUsed: 999 }, { providerRequestId: "another" }]) await expect(run(await world({ editor: { status: "completed", ...receipt } }))).rejects.toThrow(RESTORE_REFUSED);
  });

  test("a capsule frozen under another editor prompt, template, schema or request version", async () => {
    for (const editorPass of [{ systemPrompt: "changed" }, { userTemplate: "changed" }, { responseSchemaHash: "d".repeat(64) }, { requestVersion: 1 }])
      await expect(run(await world({ editorPass }))).rejects.toThrow(RESTORE_REFUSED);
  });

  test("a plan whose proposer count or bounds differ from the rows", async () => {
    const value = await world({ editor: { status: "queued" } });
    const [first, second, , editor] = value.state.old as ClipSelectionWindow[];
    const fewer = [first!, second!, editor!].map(row => ({ ...row, windowCount: 2, windowIndex: row === editor ? 2 : row.windowIndex }));
    await expect(run(value, { ...value.state, old: fewer })).rejects.toThrow(RESTORE_REFUSED);
    await expect(run(value, { ...value.state, old: value.state.old.map(row => row === second ? { ...row, endSec: row.endSec - 1 } : row) })).rejects.toThrow(RESTORE_REFUSED);
  });

  test("a membership that does not classify, or is out of order", async () => {
    const value = await world({ editor: { status: "queued" } });
    const [first, second, third, editor] = value.state.old as [ClipSelectionWindow, ClipSelectionWindow, ClipSelectionWindow, ClipSelectionWindow];
    for (const old of [[first, second, editor], [first, second, { ...third, status: "running" }, editor], [first, second, third, editor, editor], [editor, first, second, third], [second, first, third, editor]])
      await expect(run(value, { ...value.state, old })).rejects.toThrow(RESTORE_REFUSED);
  });
});

test("the row hash covers every column adoption carries, so a change between prepare and apply is caught", async () => {
  const value = await world({ editor: { status: "queued" } });
  const before = await selectionRestoreRowsHash(value.state.old);
  expect(await selectionRestoreRowsHash(value.state.old.map(row => ({ ...row })))).toBe(before);
  for (const change of [{ retryAt: at(1) }, { errorCode: "openai_rate_limited" }, { lastProviderStartedAt: at(1) }, { providerQueuedAt: at(1) }])
    expect(await selectionRestoreRowsHash(value.state.old.map((row, index) => index === 3 ? { ...row, ...change } : row))).not.toBe(before);
});

/* The statement order of the two locked snapshots, over a fake transaction. The row locks themselves
 * are PostgreSQL's, covered by execution-object-restore.db.test.ts. */
test("both locked snapshots lock the prior window rows before reading them, and ahead of every cleanup lock", async () => {
  const value = await world({ editor: { status: "queued" } });
  const log: string[] = [], lockValues: unknown[][] = [];
  const cutoff = at(60_000);
  const target = { id: parent.id, at: T0, projectId: parent.projectId, workspaceId: "w" };
  const tx = {
    $queryRaw: async (query: TemplateStringsArray, ...values: unknown[]) => {
      const sql = query.join("?");
      if (sql.includes('FROM "ExecutionEpoch"')) return [{ epoch: 2, admissionOpen: false, changedAt: cutoff }];
      if (sql.includes('FROM "WorkflowRun" r JOIN')) return [target];
      if (sql.includes('FROM "ClipSelectionWindow"')) { expect(sql).toMatch(/ORDER BY id FOR UPDATE$/); lockValues.push(values); log.push("lock windows"); }
      return sql.includes("clock_timestamp") ? [{ now: cutoff }] : [];
    },
    workflowRun: {
      findUniqueOrThrow: async () => ({ id: parent.id, projectId: parent.projectId, stage: "moment_detection", status: "queued", generation: 2, deploymentEpoch: 2, contentPackId: "p",
        attemptId: null, leaseOwner: null, leaseExpiresAt: null, contentPack: { ...value.state.pack, draft: false },
        project: { sourceRevision: 1, purgeStartedAt: null, expiresAt: null, transcript: { ...transcript, status: "completed", sourceAudio: null } } }),
      update: async () => ({}),
    },
    transcript: { findUnique: async () => ({ ...transcript, selectionGeneration: 1, workflowAttemptId: null }) },
    executionDispatch: { findFirst: async () => ({ inputHash: oldParent.inputHash }) },
    clipSelectionWindow: {
      findMany: async () => { log.push("read windows"); return value.state.old; },
      count: async () => 0,
      createMany: async () => { log.push("insert windows"); return {}; },
      updateMany: async () => { log.push("cancel windows"); return {}; },
    },
  };
  const database = { $transaction: async (body: (client: unknown) => unknown) => { log.push("begin"); return body(tx); } };
  const storage = { ...value.storage, write: async (_key: string, bytes: Uint8Array) => ({ etag: '"w"', byteLength: bytes.byteLength, sha256: await clipSelectionBytesHash(bytes) }) };
  const restores = [
    spyOn(clipSelectionWindow, "clipSelectionLineageCurrent").mockImplementation(async () => true),
    spyOn(mediaCleanupAdmission, "admitMediaCleanupObligations").mockImplementation((async () => { log.push("cleanup lock"); }) as never),
    spyOn(executionObjectCleanup, "fenceRestoreObjectPut").mockImplementation(async () => {}),
    spyOn(executionObjectCleanup, "lockPlannedExecutionObject").mockImplementation(async () => { log.push("cleanup lock"); return "o"; }),
  ];
  try {
    const restorePage = { deploymentEpoch: 2, snapshotEpoch: 1, fenceAboveEpoch: 1, cutoff, after: null, limit: 8 };
    const prepared = await createSelectionRestorePreparation({ database: database as never, storage })({} as never, restorePage as never);
    // The unlocked read, the transaction that plans the cleanup, then one fence transaction per object.
    expect(log.slice(0, 7)).toEqual(["begin", "read windows", "begin", "lock windows", "read windows", "cleanup lock", "begin"]);
    log.length = 0;
    await prepared.apply(tx as never, restorePage as never);
    // The input and the three completed proposer results.
    expect(log).toEqual(["lock windows", "read windows", "cleanup lock", "cleanup lock", "cleanup lock", "cleanup lock", "insert windows", "cancel windows"]);
    expect(lockValues).toEqual([[parent.id, 1, 1], [parent.id, 1, 1]]);
  } finally { for (const spy of restores) spy.mockRestore(); }
});
