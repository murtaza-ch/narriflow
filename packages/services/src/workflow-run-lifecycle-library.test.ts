import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Prisma } from "@prisma/client";
import {
  DEFAULT_CAPTION_PRESET,
  buildGenerationContentPack,
  editorDocumentSchema,
  type EditorDocument,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { buildDetectedClipRows, prepareDetectedClipSeed, type DetectedClip } from "./clip-detection-persistence";
import { decodeClipEditorDocumentFromStorage, encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";
import { CLIP_EDITOR_REQUEST_VERSION } from "./clip-editor-pass";
import { clipSelectionEditorInputHash } from "./clip-selection-input";
import * as clipSelectionWindow from "./clip-selection-window";
import { detectedClipLibraryPlan } from "./library-document-writers";
import * as progressOutbox from "./progress-outbox";
import { decodeSpareMoment } from "./spare-moment";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";

const RUN = "00000000-0000-4000-8000-0000000000d1";
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const WORKSPACE = "00000000-0000-4000-8000-0000000000a1";
const ID = {
  overlayAsset: "a1000000-0000-4000-8000-000000000001",
  music: "b1000000-0000-4000-8000-000000000001",
  overlay: "d1000000-0000-4000-8000-000000000001",
} as const;
const fingerprint = "e".repeat(64);

const warnings: string[] = [];
const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
  warnings.length = 0;
});
function captureWarnings() {
  restores.push(spyOn(console, "warn").mockImplementation(((line: string) => { warnings.push(line); }) as never));
}

type SpareRow = { projectId: string; workflowRunId: string; rank: number; clip: Prisma.JsonValue };
type Live = { visual?: string[]; audio?: string[]; curated?: string[] };
/** Statement order of a fake transaction: the library lock and the guard's reads, the locks around them and the writes. */
function fakeTx(options: { live?: Live; snapshots?: unknown[]; failedVariants?: string[] } = {}) {
  const log: string[] = [];
  class StopAtReset extends Error {}
  const tx = {
    $queryRaw: async (first: TemplateStringsArray | Prisma.Sql) => {
      const sql = Array.isArray(first) ? (first as unknown as string[]).join("?") : (first as Prisma.Sql).text;
      if (sql.includes("pg_advisory_xact_lock_shared")) { log.push("library lock shared"); return [{ locked: false }]; }
      if (sql.includes('FROM "VisualAsset"')) { log.push("visual rows FOR SHARE"); return (options.live?.visual ?? []).map((id) => ({ id })); }
      if (sql.includes('"userId" IS NOT NULL')) { log.push("user audio rows FOR SHARE"); return (options.live?.audio ?? []).map((id) => ({ id })); }
      if (sql.includes('"userId" IS NULL')) { log.push("curated audio check"); return (options.live?.curated ?? []).map((id) => ({ id })); }
      if (sql.includes('"ExecutionEpoch"')) { log.push("epoch share"); return [{ epoch: 1, admissionOpen: true }]; }
      if (sql.includes("pg_advisory_xact_lock")) { log.push("project lock"); return [{ locked: false }]; }
      log.push(`other ${sql}`);
      return [];
    },
    workflowRun: { findUnique: async () => { log.push("read run workspace"); return { project: { workspaceId: WORKSPACE, workspace: { personalOwnerUserId: null } } }; } },
    clipExport: { findFirst: async () => { log.push("history check"); return null; } },
    clipDub: { findMany: async () => { log.push("unfinished dubs read"); return []; } },
    clip: {
      findMany: async () => { log.push("retired media read"); return []; },
      deleteMany: async () => { log.push("clip deleteMany"); return { count: 0 }; },
      createMany: async ({ data }: { data: unknown[] }) => { log.push("clip createMany"); created.push(...data); return { count: data.length }; },
    },
    spareMoment: {
      deleteMany: async () => { log.push("spare deleteMany"); spares.splice(0); return { count: 0 }; },
      createMany: async ({ data }: { data: SpareRow[] }) => { log.push("spare createMany"); spares.push(...data); return { count: data.length }; },
    },
    clipExportVariant: { findMany: async () => { log.push("failed variants read"); return (options.failedVariants ?? ["variant-1"]).map((id) => ({ id })); } },
    clipRender: {
      findMany: async () => (options.snapshots ?? []).map((clipSnapshot) => ({ clipSnapshot })),
      updateMany: async () => { log.push("render reset"); throw new StopAtReset("reached the reset"); },
    },
    project: { findUnique: async () => ({ workspaceId: WORKSPACE, sourceDurationSeconds: 300, sourceProbe: null, workspace: { personalOwnerUserId: null } }) },
  };
  const created: unknown[] = [];
  // The set an earlier run installed.
  const spares: SpareRow[] = [{ projectId: PROJECT, workflowRunId: "earlier", rank: 0, clip: {} }];
  const prisma = { $transaction: async (run: (client: unknown) => Promise<unknown>) => run(tx) };
  return { tx, log, created, spares, StopAtReset, lifecycle: new WorkflowRunLifecycle({ prisma: prisma as never }) };
}

/* --------------------------------- generation --------------------------------- */

const slice: TranscriptUtterance[] = [{
  index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 10, endSec: 30, text: "So we go", confidence: null,
  words: [{ word: "So", startSec: 10, endSec: 11, confidence: null }, { word: "we", startSec: 11, endSec: 12, confidence: null }, { word: "go", startSec: 12, endSec: 30, confidence: null }],
}];
const detected: DetectedClip = {
  startSec: 10, endSec: 30, title: "private title", hookText: "h", payoffText: null, reasoning: "r", category: "story", platformFit: ["tiktok"],
  hookStrengthScore: 50, emotionalIntensityScore: 50, storyCompletenessScore: 50, pacingScore: 50, durationOptimalityScore: 50,
  viralityScore: 50, tiktokScore: 50, youtubeScore: 50, instagramScore: 50, transcriptSlice: slice,
};
const kit = {
  version: 1, profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db", profileRevision: 3, name: "Kit", identity: {}, voice: {}, approvalRule: "none", style: null,
  audio: { music: [{ assetId: ID.music, title: "Kit track", durationSec: 120 }], sfx: [] },
};
function rows(clips = 3) {
  const seed = prepareDetectedClipSeed({ brandSnapshot: null, brandProfileSnapshot: kit, sourceDurationSeconds: 60 }, buildGenerationContentPack({}),
    { pauseRanges: null, audioEvents: null, languageCode: "en" });
  return buildDetectedClipRows({ projectId: PROJECT, workflowRunId: RUN, clips: Array.from({ length: clips }, () => detected), seed, utterances: slice,
    llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 } });
}
const replace = (lifecycle: WorkflowRunLifecycle, tx: unknown, prepared: ReturnType<typeof rows>, library: unknown, spares: ReturnType<typeof rows> = []) =>
  (lifecycle as unknown as { replaceDetectedClipsWithinTransaction(...args: unknown[]): Promise<number> })
    .replaceDetectedClipsWithinTransaction(tx, { projectId: PROJECT, workflowRunId: RUN }, prepared, spares, library);
const libraryOf = (prepared: ReturnType<typeof rows>) => ({
  scope: { workspaceId: WORKSPACE, owner: { userId: null, workspaceId: WORKSPACE } }, plan: detectedClipLibraryPlan(prepared)!,
});

describe("generation commit", () => {
  test("a kit whose music was deleted: clips are created without it, before any clip is deleted, and the count is returned", async () => {
    captureWarnings();
    const prepared = rows(3);
    const { tx, log, created, lifecycle } = fakeTx({ live: {} });
    const dropped = await replace(lifecycle, tx, prepared, libraryOf(prepared));
    // The library lock is already held by the outer position, so only the live-row reads run, first.
    expect(log).toEqual(["user audio rows FOR SHARE", "curated audio check", "history check", "retired media read", "unfinished dubs read", "clip deleteMany", "clip createMany", "spare deleteMany"]);
    expect(created).toHaveLength(3);
    for (const row of created as Array<Record<string, unknown>>) {
      expect(decodeClipEditorDocumentFromStorage(row, { durationSec: null, wholeSource: false }).studioEdits.music.blocks).toEqual([]);
    }
    // The count goes back to the caller; the log line is written after commit (see "generation log" below).
    expect(dropped).toBe(3);
    expect(warnings.some((line) => line.includes("generation_library_media_dropped"))).toBe(false);
  });

  test("a kit whose files are all live: the rows are inserted unchanged and nothing is logged", async () => {
    captureWarnings();
    const prepared = rows(2);
    const { tx, created, lifecycle } = fakeTx({ live: { curated: [ID.music] } });
    expect(await replace(lifecycle, tx, prepared, libraryOf(prepared))).toBe(0);
    expect(created).toHaveLength(2);
    expect(created.map((row) => ({ ...(row as object), brollCues: undefined }))).toEqual(prepared.map((row) => ({ ...row, projectId: PROJECT, workflowRunId: RUN, brollCues: undefined })));
    expect(warnings.some((line) => line.includes("generation_library_media_dropped"))).toBe(false);
  });

  test("rows that name no library file cause no guard statement", async () => {
    const seed = prepareDetectedClipSeed({ brandSnapshot: null, brandProfileSnapshot: null, sourceDurationSeconds: 60 }, buildGenerationContentPack({}), { pauseRanges: null, audioEvents: null, languageCode: "en" });
    const plain = buildDetectedClipRows({ projectId: PROJECT, workflowRunId: RUN, clips: [detected], seed, utterances: slice, llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 } });
    expect(detectedClipLibraryPlan(plain)).toBeNull();
    const { tx, log, lifecycle } = fakeTx();
    await replace(lifecycle, tx, plain, null);
    expect(log).toEqual(["history check", "retired media read", "unfinished dubs read", "clip deleteMany", "clip createMany", "spare deleteMany"]);
  });

  test("finalization takes the library lock before the transaction's first lock, only when the rows name a library file", async () => {
    const reference = { kind: "operation_driver", subject: { kind: "workflow_run", id: RUN }, dispatchId: "dispatch-1" } as never;
    const named = fakeTx();
    // An unreadable reference supersedes at lockClipSelectionParent's first line, so the log is the outer position alone.
    const outcome = await named.lifecycle.finalizeClipSelection(reference, { proof: {}, outcome: { kind: "edited", contentPack: {}, clips: rows(1), spares: [], belowFloor: false, uncheckedWindows: 0, emptyLengths: [] } } as never);
    expect(outcome).toMatchObject({ kind: "superseded" });
    expect(named.log).toEqual(["read run workspace", "library lock shared"]);
    const seed = prepareDetectedClipSeed({ brandSnapshot: null, brandProfileSnapshot: null, sourceDurationSeconds: 60 }, buildGenerationContentPack({}), { pauseRanges: null, audioEvents: null, languageCode: "en" });
    const plain = buildDetectedClipRows({ projectId: PROJECT, workflowRunId: RUN, clips: [detected], seed, utterances: slice, llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 } });
    const unnamed = fakeTx();
    await unnamed.lifecycle.finalizeClipSelection(reference, { proof: {}, outcome: { kind: "edited", contentPack: {}, clips: plain, spares: [], belowFloor: false, uncheckedWindows: 0, emptyLengths: [] } } as never);
    expect(unnamed.log).toEqual([]);
    const waiting = fakeTx();
    await waiting.lifecycle.finalizeClipSelection(reference, null);
    expect(waiting.log).toEqual([]);
  });
});

/* The log is a commit fact: drive finalizeClipSelection to its end with the parent lock and the render handoff stubbed. */

const finalizeReference = { kind: "operation_driver", subject: { kind: "workflow_run", id: RUN }, dispatchId: "dispatch-1" } as never;
const windowRow = {
  id: "w-1", windowIndex: 0, windowCount: 1, selectionHash: "sel", transcriptId: "t-1", transcriptGeneration: 1, transcriptAttemptId: "a-1", sourceRevision: 1,
  sourceAudioId: null, sourceAudioBindingHash: null, transcriptContentHash: "tc", status: "completed", generation: 1, deploymentEpoch: 1,
  inputStorageKey: "in", inputEtag: "e", inputChecksumSha256: "s", inputByteLength: 1n, resultStorageKey: "out", resultEtag: "e2", resultHash: "h2", resultByteLength: 2n,
  tokensUsed: 1, providerRequestId: "p",
};
const editorInputHash = await clipSelectionEditorInputHash({ selectionHash: "sel", windowIndex: 1, proposerResultHash: "h2", requestVersion: CLIP_EDITOR_REQUEST_VERSION });
const editorRow = { ...windowRow, id: "w-2", windowIndex: 1, inputHash: editorInputHash };
const receipt = (id: string) => ({ id, generation: 1, tokensUsed: 1, providerRequestId: "p", result: { storageKey: "out", etag: "e2", sha256: "h2", byteLength: 2 } });
const proof = {
  selectionHash: "sel", input: { storageKey: "in", etag: "e", sha256: "s", byteLength: 1 }, windowCount: 1,
  windows: [{ ...receipt("w-1"), windowIndex: 0 }], editors: [{ ...receipt("w-2"), windowIndex: 1, inputHash: editorInputHash }],
};
const counts = { editors: 1, passes: 5, failedProposers: 1, oversizedPools: 0, uncoveredWindows: [2], screened: 1, candidates: 4, delivered: 2, rejected: 1, noValidCuts: 0, merged: 2,
  mergeRejected: { same_payoff_line: 0, near_duplicate: 1, below_score_floor: 2, over_safety_cap: 0 }, editorInputTokens: 10, editorOutputTokens: 5 };
const CLIP_IDS = ["00000000-0000-4000-8000-0000000000c1", "00000000-0000-4000-8000-0000000000c2"];
function finalizeFixture(options: { history?: boolean; failFirstAttempts?: number; windows?: unknown[]; proof?: unknown; outcome?: Record<string, unknown>; clipIds?: string[] } = {}) {
  const base = fakeTx({ live: {} });
  const tx = Object.assign(base.tx, {
    clipExport: { findFirst: async () => (options.history ? { id: "export-1" } : null) },
    clipSelectionWindow: { findMany: async () => options.windows ?? [windowRow, editorRow] },
    workspace: { findUniqueOrThrow: async () => ({ pricingTier: "pro" }) },
    workflowRun: {
      findUnique: async () => ({ project: { workspaceId: WORKSPACE, workspace: { personalOwnerUserId: null } } }),
      update: async () => ({}),
    },
  });
  // The retired clips are read with their renders, and there are none; the run's own rows are read by id alone.
  tx.clip.findMany = (async ({ select }: { select: object }) => "renders" in select ? [] : (options.clipIds ?? CLIP_IDS).map((id) => ({ id }))) as never;
  restores.push(spyOn(clipSelectionWindow, "lockClipSelectionParent").mockImplementation((async () => ({
    run: { id: RUN, generation: 1, deploymentEpoch: 1, status: "waiting" }, project: { id: PROJECT, workspaceId: WORKSPACE }, now: new Date(),
    transcript: { id: "t-1", selectionGeneration: 1, workflowAttemptId: "a-1", sourceRevision: 1, sourceAudioId: null, sourceAudio: null },
  })) as never));
  restores.push(spyOn(clipSelectionWindow, "clipSelectionLineageCurrent").mockImplementation(() => true));
  const lifecycle = base.lifecycle as unknown as Record<string, unknown>;
  for (const name of ["admitAutoRenderWorkWithinTransaction", "appendEvent", "emitFinishedOperations"]) {
    restores.push(spyOn(lifecycle as never, name as never).mockImplementation((async () => ({ id: "render-1" })) as never));
  }
  restores.push(spyOn(lifecycle as never, "dispatchRunWithinTransaction" as never).mockImplementation((async () => ({ reference: { dispatchId: "d-2" } })) as never));
  // The retry wrapper: a retryable failure after the body reruns the whole attempt, as the real wrapper does.
  let attempts = 0;
  restores.push(spyOn(lifecycle as never, "transaction" as never).mockImplementation((async (operation: (client: unknown) => Promise<unknown>) => {
    for (;;) {
      attempts += 1;
      const result = await operation(tx);
      if (attempts <= (options.failFirstAttempts ?? 0)) continue;
      return result;
    }
  }) as never));
  const prepared = rows(2);
  const input = { proof: options.proof ?? proof, outcome: { kind: "edited", contentPack: { mode: "clips", defaultAspectRatio: "9:16" }, clips: prepared, counts,
    spares: rows(3), belowFloor: false, uncheckedWindows: 1, emptyLengths: [], ...options.outcome } };
  return { ...base, finalize: () => base.lifecycle.finalizeClipSelection(finalizeReference, input as never), attempts: () => attempts };
}
const lines = (message: string) => warnings.map((line) => JSON.parse(line)).filter((line) => line.message === message);
const dropLines = () => lines("generation_library_media_dropped");
const editedLines = () => lines("clip_selection_edited");

describe("generation log is written after commit", () => {
  test("a history conflict refuses the commit and logs nothing", async () => {
    captureWarnings();
    const fixture = finalizeFixture({ history: true });
    await expect(fixture.finalize()).rejects.toThrow("detected_clip_replacement_history_conflict");
    expect(fixture.created).toHaveLength(0);
    expect(fixture.spares).toMatchObject([{ workflowRunId: "earlier" }]);
    expect(dropLines()).toEqual([]);
    expect(editedLines()).toEqual([]);
  });

  test("a retryable failure then a successful retry logs exactly one line, with the committed attempt's count", async () => {
    captureWarnings();
    const fixture = finalizeFixture({ failFirstAttempts: 1 });
    expect(await fixture.finalize()).toMatchObject({ kind: "completed" });
    expect(fixture.attempts()).toBe(2);
    expect(dropLines()).toEqual([{ level: "info", message: "generation_library_media_dropped", count: 2, projectId: PROJECT }]);
    const { mergeRejected: _, ...flat } = counts;
    expect(editedLines()).toEqual([{ level: "info", message: "clip_selection_edited", workflowRunId: RUN, ...flat, clipsDelivered: 2, spareMoments: 3, belowFloor: false, uncheckedWindows: 1, emptyLengths: [], failedEditors: 0,
      mergeSamePayoffLine: 0, mergeNearDuplicate: 1, mergeBelowScoreFloor: 2, mergeOverSafetyCap: 0 }]);
  });

  test("a clean commit with every file live logs nothing", async () => {
    captureWarnings();
    const fixture = finalizeFixture();
    // Live curated music: the same rows, no drop.
    const live = fixture as unknown as { tx: { $queryRaw: (...a: unknown[]) => Promise<unknown> } };
    const original = live.tx.$queryRaw;
    live.tx.$queryRaw = async (first: unknown, ...rest: unknown[]) => {
      const sql = Array.isArray(first) ? (first as string[]).join("?") : (first as { text: string }).text;
      if (sql.includes('"userId" IS NULL')) return [{ id: ID.music }];
      return original(first, ...rest);
    };
    expect(await fixture.finalize()).toMatchObject({ kind: "completed" });
    expect(dropLines()).toEqual([]);
  });
});

describe("AI speech cleanup at finalization", () => {
  /** Clip 0 as AI cleanup would deliver it: the prepared row with "we" cut. */
  function withAiCut(row: ReturnType<typeof rows>[number]) {
    const source = { durationSec: null, wholeSource: false };
    const document = decodeClipEditorDocumentFromStorage(row, source);
    return { ...row, ...encodeClipEditorDocumentForStorage({ ...document, deletedRanges: [{ startSec: 11, endSec: 12 }] }, source) };
  }
  const settlement = (ruleClip: unknown) => ({ clipIndex: 0, hold: { analysisId: "00000000-0000-4000-8000-0000000000e1", attemptToken: "00000000-0000-4000-8000-0000000000e2", debitSeconds: 60 },
    result: { status: "ok", items: [{ id: "ai:1-1", kind: "hesitation", fromWordId: 1, toWordId: 1, startSec: 1, endSec: 1.2, text: "um" }] }, modelVersion: "m", ruleClip });
  const deleted = (row: unknown) => decodeClipEditorDocumentFromStorage(row as object, { durationSec: null, wholeSource: false }).deletedRanges;

  test("a late hold's clip is written from its Rule-based row, stripped of the deleted kit music, never from the AI row", async () => {
    captureWarnings();
    const [ruleClip, other] = rows(2);
    const fixture = finalizeFixture({ outcome: { clips: [withAiCut(ruleClip!), other], speechCleanup: [settlement(ruleClip)] } });
    // The hold expired before finalization: it settles nothing.
    Object.assign(fixture.tx, { speechCleanupAnalysis: { findMany: async () => [], updateMany: async () => ({ count: 0 }) } });
    expect(await fixture.finalize()).toMatchObject({ kind: "completed" });
    expect(fixture.created).toHaveLength(2);
    expect(deleted(fixture.created[0])).toEqual([]);
    for (const row of fixture.created as Array<Record<string, unknown>>) {
      expect(decodeClipEditorDocumentFromStorage(row, { durationSec: null, wholeSource: false }).studioEdits.music.blocks).toEqual([]);
    }
  });

  test("a hold another attempt took over defers this attempt: nothing is settled or written", async () => {
    const [ruleClip, other] = rows(2);
    const fixture = finalizeFixture({ outcome: { clips: [withAiCut(ruleClip!), other], speechCleanup: [settlement(ruleClip)] } });
    const later = new Date(Date.now() + 60_000), settles: unknown[] = [];
    Object.assign(fixture.tx, { speechCleanupAnalysis: {
      findMany: async () => [{ id: "00000000-0000-4000-8000-0000000000e1", state: "reserved", attemptToken: "00000000-0000-4000-8000-0000000000e3", expiresAt: later }],
      updateMany: async (input: unknown) => { settles.push(input); return { count: 0 }; } } });
    expect(await fixture.finalize()).toEqual({ kind: "wait", dueAt: later, dispatchIds: [] });
    expect([settles, fixture.created]).toEqual([[], []]);
  });
});

describe("evidence read before the editor row existed", () => {
  // Interleaving 8: the editor was inserted, and already ended, before the proposer-only parent got the lock.
  for (const status of ["failed", "cancelled"]) {
    test(`writes nothing when the editor has ${status}`, async () => {
      const fixture = finalizeFixture();
      const writes: string[] = [];
      Object.assign(fixture.tx, { clipSelectionWindow: { findMany: async () => [windowRow, { ...editorRow, status, errorCode: "selection_editor_result_invalid" }] } });
      (fixture.tx.workflowRun as Record<string, unknown>).update = async () => { writes.push("run update"); return {}; };
      const lifecycle = fixture.lifecycle as unknown as Record<string, unknown>;
      for (const name of ["appendEvent", "emitFinishedOperations"]) restores.push(spyOn(lifecycle as never, name as never).mockImplementation((async () => { writes.push(name); }) as never));
      restores.push(
        spyOn(clipSelectionWindow, "cancelClipSelectionWindowsWithinTransaction").mockImplementation(async () => { writes.push("cancel windows"); return []; }),
        spyOn(progressOutbox, "queueProjectProgressCatchup").mockImplementation(() => { writes.push("catch-up"); }),
      );
      const { editors: _, ...proposerProof } = proof;
      for (const outcome of [{ kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] }, { kind: "failure", code: "selection_request_too_large" }]) {
        expect(await fixture.lifecycle.finalizeClipSelection(finalizeReference, { proof: proposerProof, outcome } as never)).toEqual({ kind: "phase_advanced", dispatchIds: [] });
      }
      expect(writes).toEqual([]);
      // The next pass carries no evidence and settles the failed child.
      expect(await fixture.lifecycle.finalizeClipSelection(finalizeReference, null)).toMatchObject({ kind: "failed" });
      expect(writes).toEqual(["catch-up", "cancel windows", "run update", "appendEvent", "emitFinishedOperations"]);
    });
  }
});

/* Two proposer windows; the editor over window 0 completed and the one over window 1 failed after its attempts. */
const twoWindowRows = [{ ...windowRow, windowCount: 2 }, { ...windowRow, id: "w-1b", windowIndex: 1, windowCount: 2 }];
const slotHash = (windowIndex: number) => clipSelectionEditorInputHash({ selectionHash: "sel", windowIndex, proposerResultHash: "h2", requestVersion: CLIP_EDITOR_REQUEST_VERSION });
const doneEditor = { ...windowRow, id: "w-e2", windowIndex: 2, windowCount: 2, inputHash: await slotHash(2) };
const failedEditor = (windowIndex: number) => ({ ...windowRow, id: `w-e${windowIndex}`, windowIndex, windowCount: 2, inputHash: "0".repeat(64), status: "failed",
  errorCode: "executor_lease_expired", resultStorageKey: null, resultEtag: null, resultHash: null, resultByteLength: null, tokensUsed: null, providerRequestId: null });
const partialProof = { ...proof, windowCount: 2, windows: [{ ...receipt("w-1"), windowIndex: 0 }, { ...receipt("w-1b"), windowIndex: 1 }],
  editors: [{ ...receipt("w-e2"), windowIndex: 2, inputHash: doneEditor.inputHash }] };

describe("an editor window that failed after its attempts", () => {
  function observe(fixture: ReturnType<typeof finalizeFixture>) {
    const runWrites: Array<Record<string, unknown>> = [], cancels: string[] = [];
    (fixture.tx.workflowRun as Record<string, unknown>).update = async ({ data }: { data: Record<string, unknown> }) => { runWrites.push(data); return {}; };
    restores.push(spyOn(clipSelectionWindow, "cancelClipSelectionWindowsWithinTransaction").mockImplementation(async (_tx, input) => { cancels.push(input.errorCode); return []; }));
    return { runWrites, cancels };
  }

  test("does not fail the run: the completed windows' clips commit and the log counts the failed window", async () => {
    captureWarnings();
    const fixture = finalizeFixture({ windows: [...twoWindowRows, doneEditor, failedEditor(3)], proof: partialProof });
    const { runWrites, cancels } = observe(fixture);
    expect(await fixture.finalize()).toMatchObject({ kind: "completed" });
    expect(runWrites).toMatchObject([{ status: "completed", errorCode: null }]);
    expect(cancels).toEqual([]);
    expect(fixture.created).toHaveLength(2);
    expect(editedLines()).toMatchObject([{ editors: 1, failedEditors: 1 }]);
  });

  test("fails the run when every editor failed, with the first failed window's code", async () => {
    captureWarnings();
    const fixture = finalizeFixture({ windows: [...twoWindowRows, failedEditor(2), failedEditor(3)] });
    const { runWrites, cancels } = observe(fixture);
    expect(await fixture.lifecycle.finalizeClipSelection(finalizeReference, null)).toMatchObject({ kind: "failed" });
    expect(runWrites).toMatchObject([{ status: "failed", errorCode: "executor_lease_expired" }]);
    expect(cancels).toEqual(["executor_lease_expired"]);
    expect(fixture.created).toHaveLength(0);
    expect(editedLines()).toEqual([]);
  });

  test("waits while another editor is still running, and a cancelled editor still fails the run", async () => {
    const running = finalizeFixture({ windows: [...twoWindowRows, failedEditor(2), { ...doneEditor, id: "w-e3", windowIndex: 3, status: "running", leaseExpiresAt: new Date(Date.now() + 60_000) }] });
    const live = observe(running);
    expect(await running.lifecycle.finalizeClipSelection(finalizeReference, null)).toMatchObject({ kind: "wait" });
    expect(live.runWrites).toMatchObject([{ progress: 35 }]);
    expect(live.cancels).toEqual([]);
    for (const spy of restores.splice(0)) spy.mockRestore();

    const cancelled = finalizeFixture({ windows: [...twoWindowRows, doneEditor, { ...failedEditor(3), status: "cancelled", errorCode: "workflow_cancelled" }] });
    const ended = observe(cancelled);
    expect(await cancelled.lifecycle.finalizeClipSelection(finalizeReference, null)).toMatchObject({ kind: "failed" });
    expect(ended.runWrites).toMatchObject([{ status: "failed", errorCode: "workflow_cancelled" }]);
  });
});

/* A failed proposer loses only its own row; a failed run reports the row that decided it. */
const failedProposer = (windowIndex: number, errorCode: string) => ({ ...windowRow, id: `w-p${windowIndex}`, windowIndex, windowCount: 2, status: "failed", errorCode,
  resultStorageKey: null, resultEtag: null, resultHash: null, resultByteLength: null, tokensUsed: null, providerRequestId: null });

describe("a proposer that failed after its attempts", () => {
  function observe(fixture: ReturnType<typeof finalizeFixture>) {
    const runWrites: Array<Record<string, unknown>> = [];
    (fixture.tx.workflowRun as Record<string, unknown>).update = async ({ data }: { data: Record<string, unknown> }) => { runWrites.push(data); return {}; };
    restores.push(spyOn(clipSelectionWindow, "cancelClipSelectionWindowsWithinTransaction").mockImplementation(async () => []));
    return runWrites;
  }

  test("does not fail the run: the other proposer's editor commits, and the log carries the pass counts", async () => {
    captureWarnings();
    const fixture = finalizeFixture({ windows: [twoWindowRows[0], failedProposer(1, "operation_deadline_exceeded"), doneEditor],
      proof: { ...partialProof, windows: [{ ...receipt("w-1"), windowIndex: 0 }] } });
    const runWrites = observe(fixture);
    expect(await fixture.finalize()).toMatchObject({ kind: "completed" });
    expect(runWrites).toMatchObject([{ status: "completed", errorCode: null }]);
    expect(editedLines()).toMatchObject([{ editors: 1, passes: 5, failedProposers: 1, oversizedPools: 0, uncoveredWindows: [2], screened: 1, failedEditors: 0 }]);
  });

  test("progress counts every ended proposer, failed ones included", async () => {
    const fixture = finalizeFixture({ windows: [failedProposer(0, "operation_deadline_exceeded"), { ...twoWindowRows[1], status: "running", leaseExpiresAt: new Date(Date.now() + 60_000) }] });
    const runWrites = observe(fixture);
    expect(await fixture.lifecycle.finalizeClipSelection(finalizeReference, null)).toMatchObject({ kind: "wait" });
    expect(runWrites).toMatchObject([{ progress: 18 }]);
  });

  test("a failed run takes the deciding row's code: the editors' when a proposer completed, the first proposer's when none did", async () => {
    // Proposer 0 failed first by slot, but proposer 1 completed, so its editor's failure decided the run.
    const editorsFailed = finalizeFixture({ windows: [failedProposer(0, "operation_deadline_exceeded"), twoWindowRows[1], failedEditor(3)] });
    const editorWrites = observe(editorsFailed);
    expect(await editorsFailed.lifecycle.finalizeClipSelection(finalizeReference, null)).toMatchObject({ kind: "failed" });
    expect(editorWrites).toMatchObject([{ status: "failed", errorCode: "executor_lease_expired" }]);
    for (const spy of restores.splice(0)) spy.mockRestore();

    const proposersFailed = finalizeFixture({ windows: [failedProposer(0, "selection_attempts_exhausted"), failedProposer(1, "operation_deadline_exceeded")] });
    const writes = observe(proposersFailed);
    expect(await proposersFailed.lifecycle.finalizeClipSelection(finalizeReference, null)).toMatchObject({ kind: "failed" });
    expect(writes).toMatchObject([{ status: "failed", errorCode: "selection_attempts_exhausted" }]);
  });
});

/* The summary is a commit fact too: one write, with the run's own row. */
describe("the run's selection summary", () => {
  async function runWrite(options: Parameters<typeof finalizeFixture>[0], evidence = true) {
    captureWarnings();
    const fixture = finalizeFixture(options), runWrites: Array<Record<string, unknown>> = [];
    (fixture.tx.workflowRun as Record<string, unknown>).update = async ({ data }: { data: Record<string, unknown> }) => { runWrites.push(data); return {}; };
    restores.push(spyOn(clipSelectionWindow, "cancelClipSelectionWindowsWithinTransaction").mockImplementation(async () => []));
    const result = await (evidence ? fixture.finalize() : fixture.lifecycle.finalizeClipSelection(finalizeReference, null));
    for (const spy of restores.splice(0)) spy.mockRestore();
    expect(runWrites).toHaveLength(1);
    return { result: result.kind, created: fixture.created.length, run: runWrites[0]!, spares: fixture.spares };
  }
  const { editors: _, ...proposerProof } = proof;

  test("a delivering run names its delivered clips in rank order, and counts the spares it installed", async () => {
    expect(await runWrite({ outcome: { belowFloor: false } })).toMatchObject({ result: "completed", created: 2,
      run: { status: "completed", selectionSummary: { deliveredClipIds: CLIP_IDS, clipsDelivered: 2, spareMoments: 3, belowFloor: false, uncheckedWindows: 1, emptyLengths: [] } } });
    expect(await runWrite({ clipIds: CLIP_IDS.slice(0, 1), outcome: { clips: rows(1), spares: [], belowFloor: true, uncheckedWindows: 0, emptyLengths: [] } })).toMatchObject({ created: 1,
      run: { selectionSummary: { deliveredClipIds: CLIP_IDS.slice(0, 1), clipsDelivered: 1, spareMoments: 0, belowFloor: true, uncheckedWindows: 0, emptyLengths: [] } } });
  });

  test("a captions-only run names its one clip", async () => {
    const written = await runWrite({ windows: [windowRow], proof: proposerProof, clipIds: CLIP_IDS.slice(0, 1),
      outcome: { kind: "caption_only", clips: rows(1), contentPack: { mode: "caption_only", defaultAspectRatio: "9:16" } } });
    expect(written).toMatchObject({ result: "completed", run: { selectionSummary: { deliveredClipIds: CLIP_IDS.slice(0, 1), clipsDelivered: 1, spareMoments: 0, belowFloor: false, uncheckedWindows: 0, emptyLengths: [] } } });
  });

  test("a run that found no clips says how much of the source it could not check", async () => {
    const none = { deliveredClipIds: [], clipsDelivered: 0, spareMoments: 0, belowFloor: false };
    expect(await runWrite({ windows: [windowRow], proof: proposerProof, outcome: { kind: "empty_pool", uncheckedWindows: 2, emptyLengths: [] } }))
      .toMatchObject({ result: "failed", created: 0, run: { errorCode: "no_clips_detected", selectionSummary: { ...none, uncheckedWindows: 2, emptyLengths: [] } } });
    expect(await runWrite({ outcome: { clips: [], spares: [], uncheckedWindows: 0, emptyLengths: [] } }))
      .toMatchObject({ result: "failed", created: 0, run: { errorCode: "no_clips_detected", selectionSummary: { ...none, uncheckedWindows: 0, emptyLengths: [] } } });
  });

  test("a run that failed for another reason has none", async () => {
    expect((await runWrite({ outcome: { kind: "failure", code: "selection_result_invalid" } })).run).toMatchObject({ errorCode: "selection_result_invalid", selectionSummary: Prisma.DbNull });
    expect((await runWrite({ windows: [...twoWindowRows, failedEditor(2), failedEditor(3)] }, false)).run).toMatchObject({ errorCode: "executor_lease_expired", selectionSummary: Prisma.DbNull });
  });
});

describe("the installed spare moments", () => {
  async function installed(options: Parameters<typeof finalizeFixture>[0], evidence = true) {
    captureWarnings();
    const fixture = finalizeFixture(options);
    restores.push(spyOn(clipSelectionWindow, "cancelClipSelectionWindowsWithinTransaction").mockImplementation(async () => []));
    await (evidence ? fixture.finalize() : fixture.lifecycle.finalizeClipSelection(finalizeReference, null));
    for (const spy of restores.splice(0)) spy.mockRestore();
    return fixture.spares;
  }
  const { editors: _, ...proposerProof } = proof;
  const earlier = [{ workflowRunId: "earlier" }];

  test("replace the earlier set with the run's own, in rank order, as rows that make the same clips", async () => {
    const spares = rows(3).map((row, index) => ({ ...row, title: `spare ${index}` }));
    const written = await installed({ outcome: { spares } });
    expect(written.map(({ projectId, workflowRunId, rank }) => ({ projectId, workflowRunId, rank }))).toEqual([0, 1, 2].map((rank) => ({ projectId: PROJECT, workflowRunId: RUN, rank })));
    for (const [index, row] of written.entries()) {
      // What a database round trip leaves: plain JSON.
      const { projectId: _project, workflowRunId: _run, index: _index, ...clip } = spares[index]!;
      expect(decodeSpareMoment(JSON.parse(JSON.stringify(row.clip)))).toEqual(clip as never);
    }
  });

  test("are cleared by a run with none and by a captions-only run", async () => {
    expect(await installed({ outcome: { spares: [] } })).toEqual([]);
    expect(await installed({ windows: [windowRow], proof: proposerProof, outcome: { kind: "caption_only", clips: rows(1), contentPack: { mode: "caption_only", defaultAspectRatio: "9:16" } } })).toEqual([]);
  });

  test("stay when a run fails, finds no clips or is cancelled", async () => {
    expect(await installed({ outcome: { kind: "failure", code: "selection_result_invalid" } })).toMatchObject(earlier);
    expect(await installed({ outcome: { clips: [], spares: [], uncheckedWindows: 0, emptyLengths: [] } })).toMatchObject(earlier);
    expect(await installed({ windows: [...twoWindowRows, doneEditor, { ...failedEditor(3), status: "cancelled", errorCode: "workflow_cancelled" }] }, false)).toMatchObject(earlier);
  });
});

/* ---------------------------------- retry ---------------------------------- */

function snapshotOf(document: EditorDocument) {
  return encodeClipEditorDocumentForStorage(document, { durationSec: 300, wholeSource: false });
}
function documentNaming(...overlayAssets: string[]) {
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: 10, clipEndSec: 30, captionPreset: DEFAULT_CAPTION_PRESET, transcriptSlice: [], brollUrl: null, deletedRanges: [],
    studioEdits: { mediaOverlays: overlayAssets.map((assetId, index) => ({
      id: `d1000000-0000-4000-8000-00000000010${index}`, asset: { kind: "visual_asset", id: assetId, fingerprint }, startSec: 1, endSec: 3 })) },
  });
}
const retryInput = { projectId: PROJECT, exportId: "export-1", expectedRetryCount: 0, variantIds: ["variant-1"] };

describe("export retry is a reference writer", () => {
  test("a failed snapshot whose overlay file was deleted is refused after the lock order, before the pending reset", async () => {
    const { lifecycle, log } = fakeTx({ snapshots: [snapshotOf(documentNaming(ID.overlayAsset))], live: {} });
    await expect(lifecycle.retryFailedClipExport(retryInput)).rejects.toMatchObject({
      code: "asset_library_asset_deleted",
      message: "A file this clip uses was deleted from your library. Remove it in the editor, then export again.",
    });
    expect(log).toEqual(["library lock shared", "epoch share", "project lock", "failed variants read", "visual rows FOR SHARE"]);
    expect(log).not.toContain("render reset");
  });

  test("with every file live the retry goes on to reset the render", async () => {
    const fixture = fakeTx({ snapshots: [snapshotOf(documentNaming(ID.overlayAsset))], live: { visual: [ID.overlayAsset] } });
    await expect(fixture.lifecycle.retryFailedClipExport(retryInput)).rejects.toBeInstanceOf(fixture.StopAtReset);
    expect(fixture.log).toEqual(["library lock shared", "epoch share", "project lock", "failed variants read", "visual rows FOR SHARE", "render reset"]);
  });

  test("a snapshot that names no library file takes no library lock and checks nothing", async () => {
    const fixture = fakeTx({ snapshots: [snapshotOf(documentNaming())] });
    await expect(fixture.lifecycle.retryFailedClipExport(retryInput)).rejects.toBeInstanceOf(fixture.StopAtReset);
    expect(fixture.log).toEqual(["epoch share", "project lock", "failed variants read", "render reset"]);
  });

  test("a retry with no failed variant to reset (a replay) takes no library lock", async () => {
    const fixture = fakeTx({ snapshots: [snapshotOf(documentNaming(ID.overlayAsset))] });
    expect((fixture.tx.clipRender as { findMany: unknown }).findMany).toBeDefined();
    await fixture.lifecycle.retryFailedClipExport({ ...retryInput, variantIds: [] }).catch(() => undefined);
    expect(fixture.log).not.toContain("library lock shared");
  });
});
