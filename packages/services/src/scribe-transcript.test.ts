import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createScribeFinalizer,
  scribeRawStorageKey,
  type ScribeFinalizerDependencies,
} from "./scribe-transcript";
import { RAW_TRANSCRIPT_WRITE_TIMEOUT_MS } from "./media-cleanup-contract";
import type {
  CompleteTranscriptInput,
  ProviderAttemptLookup,
  ProviderSettlementResult,
  WorkflowFailure,
} from "./workflow-run-lifecycle";

const key = { workflowRunId: "run-1", attemptId: "attempt-1", deploymentEpoch: 1, sourceRevision: 1,
  sourceAudioId: "d5ab39a2-80e7-45d1-8da8-5bc90097075e" };
const providerIds = { requestId: "req_1", transcriptionId: "tx_1" };
const attempt = { workflowRunId: "run-1", attemptId: "attempt-1", projectId: "project-1", stage: "transcription" } as never;
const waiting: ProviderAttemptLookup = {
  kind: "waiting", attempt, providerJobId: "tx_1", providerRequestId: "req_1", submissionDeadlineAt: null,
};
const payload = JSON.parse(readFileSync(join(import.meta.dir, "test-fixtures/scribe/en-diarized.json"), "utf8"));

function harness(options: {
  lookup?: ProviderAttemptLookup;
  allowEmpty?: boolean;
  duration?: number | null;
  settle?: ProviderSettlementResult;
  storeError?: Error;
} = {}) {
  const calls: string[] = [];
  const stored: { key: string; value: unknown; metadata: Record<string, string>; signal: AbortSignal }[] = [];
  const completed: CompleteTranscriptInput[] = [];
  const failed: { failure: WorkflowFailure; ids: unknown }[] = [];
  const lookups: unknown[] = [];
  const deps: ScribeFinalizerDependencies = {
    lifecycle: {
      async lookupProviderAttempt(_key, ids) {
        calls.push("lookup");
        lookups.push(ids);
        return options.lookup ?? waiting;
      },
      async completeProviderTranscript(_key, input) {
        calls.push("complete");
        completed.push(input);
        return options.settle ?? { kind: "applied" };
      },
      async failProviderAttempt(_key, failure, ids) {
        calls.push("fail");
        failed.push({ failure, ids });
        return options.settle ?? { kind: "applied" };
      },
    },
    async allowsEmptyTranscript() { return options.allowEmpty ?? false; },
    async sourceDurationSeconds() { return options.duration === undefined ? 188.4 : options.duration; },
    async storeRawJson(input) {
      calls.push("store");
      if (options.storeError) throw options.storeError;
      stored.push(input);
    },
  };
  return { finalize: createScribeFinalizer(deps), calls, stored, completed, failed, lookups };
}

describe("scribeRawStorageKey", () => {
  test("binds exact source lineage, provider identity and raw payload bytes", async () => {
    // SHA-256 literals independently calculated with Python hashlib over compact JSON.
    expect(await scribeRawStorageKey("project-1", key, providerIds, { text: "hello" })).toBe(
      "projects/project-1/transcripts/1/1/run-1-attempt-1/3f00bb5588c22c53680b69a6dc2c7886ff9bdb1651f0a8ee7897341883f11766-cbbbdcd27692344de5dbab3abcaba413fb0f45307267de7081401576df1cb176.json",
    );
  });
});

describe("finalizeScribeTranscript", () => {
  test("a stale concurrent payload cannot replace the winner's raw evidence object", async () => {
    const winner = harness(), stale = harness({ settle: { kind: "stale", reason: "attempt_superseded" } });
    await Promise.all([
      winner.finalize({ key, payload: { ...payload, deliveryMarker: "winner" }, providerIds }),
      stale.finalize({ key, payload: { ...payload, deliveryMarker: "stale" }, providerIds }),
    ]);
    expect(winner.stored[0]!.key).not.toBe(stale.stored[0]!.key);
    expect(winner.completed[0]!.rawStorageKey).toBe(winner.stored[0]!.key);
  });
  test("stores the raw result, normalizes it and completes the waiting attempt", async () => {
    const h = harness();
    const result = await h.finalize({ key, payload, providerIds });

    expect(result).toEqual({ kind: "applied" });
    expect(h.calls).toEqual(["lookup", "store", "complete"]);
    expect(h.lookups).toEqual([providerIds]);
    expect(h.stored).toEqual([{
      key: expect.stringMatching(/^projects\/project-1\/transcripts\/1\/1\/run-1-attempt-1\/[a-f0-9]{64}-[a-f0-9]{64}\.json$/),
      value: payload,
      signal: expect.any(AbortSignal),
      metadata: {
        project_id: "project-1", workflow_run_id: "run-1", attempt_id: "attempt-1", deployment_epoch: "1", source_revision: "1", source_audio_id: key.sourceAudioId,
        provider: "elevenlabs", provider_job_id: "tx_1", provider_request_id: "req_1",
      },
    }]);
    expect(h.completed).toHaveLength(1);
    expect(h.completed[0]).toMatchObject({
      provider: "elevenlabs",
      providerModel: null, // the accepted submission recorded the model
      providerJobId: "tx_1",
      providerRequestId: "req_1",
      languageCode: "en",
      durationSeconds: 188,
      rawStorageKey: h.stored[0]!.key,
      // Measured: the fixture's Scribe result carries no audio events.
      audioEvents: [],
    });
    expect(h.completed[0]!.speakerCount).toBeGreaterThan(1);
    expect((h.completed[0]!.utterances as unknown[]).length).toBeGreaterThan(0);
  });

  test("the time to store the raw result starts before the attempt is checked", async () => {
    const order: string[] = [], timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => { order.push(`timeout ${ms}`); return new AbortController().signal; });
    try {
      const h = harness();
      const lookup = h.calls.push.bind(h.calls);
      h.calls.push = (...names) => { order.push(...names); return lookup(...names); };
      await h.finalize({ key, payload, providerIds });
      expect(order).toEqual([`timeout ${RAW_TRANSCRIPT_WRITE_TIMEOUT_MS}`, "lookup", "store", "complete"]);
      expect(h.stored[0]!.signal).toBe(timeout.mock.results[0]!.value as AbortSignal);
    } finally { timeout.mockRestore(); }
  });

  test("a webhook without a nested transcription id keeps the accepted one", async () => {
    // The documented success webhook has data.request_id but no transcription.transcription_id.
    const { transcription_id: _omitted, ...documentedShape } = payload;
    const h = harness();
    await h.finalize({ key, payload: documentedShape, providerIds: { requestId: "req_1", transcriptionId: null } });
    expect(h.completed[0]).toMatchObject({ providerJobId: "tx_1", providerRequestId: "req_1" });
    expect(h.stored[0]!.metadata).toMatchObject({ provider_job_id: "tx_1", provider_request_id: "req_1" });
  });

  test("a GET recovery without a request id keeps the accepted one", async () => {
    const h = harness();
    await h.finalize({ key, payload, providerIds: { transcriptionId: "tx_1" } });
    expect(h.completed[0]).toMatchObject({ providerJobId: "tx_1", providerRequestId: "req_1" });
  });

  test("falls back to the payload's transcription id when neither the caller nor the attempt has one", async () => {
    const h = harness({ lookup: { ...waiting, providerJobId: null, providerRequestId: null } as ProviderAttemptLookup });
    await h.finalize({ key, payload, providerIds: {} });
    expect(h.completed[0]).toMatchObject({ providerJobId: payload.transcription_id, providerRequestId: null });
  });

  const noops: [string, ProviderAttemptLookup][] = [
    ["a stale attempt", { kind: "stale", reason: "attempt_superseded" }],
    ["a provider id mismatch", { kind: "stale", reason: "provider_job_mismatch" }],
    ["a missing run", { kind: "stale", reason: "run_missing" }],
    ["a run that is not waiting", { kind: "stale", reason: "not_waiting" }],
    ["a duplicate delivery", { kind: "duplicate" }],
    ["a terminal run", { kind: "terminal", status: "completed" }],
    ["a cancelled run", { kind: "terminal", status: "failed" }],
  ];
  for (const [name, lookup] of noops) {
    test(`${name} is acknowledged without storing or writing`, async () => {
      const h = harness({ lookup });
      expect(await h.finalize({ key, payload, providerIds })).toEqual(lookup);
      expect(h.calls).toEqual(["lookup"]);
    });
  }

  test("returns what the lifecycle settles, even when the attempt went stale after the lookup", async () => {
    const h = harness({ settle: { kind: "stale", reason: "attempt_superseded" } });
    expect(await h.finalize({ key, payload, providerIds })).toEqual({ kind: "stale", reason: "attempt_superseded" });
    expect(h.calls).toEqual(["lookup", "store", "complete"]);
  });

  test("an unusable result fails the attempt permanently and keeps the raw evidence", async () => {
    const h = harness();
    const bad = { ...payload, words: [{ text: "Hi", start: 2, end: 1, type: "word", speaker_id: "speaker_0" }] };
    expect(await h.finalize({ key, payload: bad, providerIds })).toEqual({ kind: "applied" });
    expect(h.calls).toEqual(["lookup", "store", "fail"]);
    expect(h.completed).toEqual([]);
    expect(h.failed).toHaveLength(1);
    expect(h.failed[0]!.failure).toMatchObject({ code: "elevenlabs_result_invalid", disposition: "permanent" });
    expect(h.failed[0]!.ids).toEqual(providerIds);
  });

  test("a result with no speech fails unless the generation is caption-only", async () => {
    const silent = { ...payload, words: [] };
    const refused = harness();
    await refused.finalize({ key, payload: silent, providerIds });
    expect(refused.calls).toEqual(["lookup", "store", "fail"]);

    const allowed = harness({ allowEmpty: true, duration: 7.6 });
    await allowed.finalize({ key, payload: silent, providerIds });
    expect(allowed.calls).toEqual(["lookup", "store", "complete"]);
    expect(allowed.completed[0]).toMatchObject({ text: "", utterances: [], speakerCount: 0, durationSeconds: 8 });
  });

  test("an unknown probed duration falls back to the last word", async () => {
    const h = harness({ duration: null });
    await h.finalize({ key, payload, providerIds });
    const last = payload.words.filter((w: { type: string }) => w.type === "word").at(-1);
    expect(h.completed[0]!.durationSeconds).toBe(Math.round(last.end));
  });

  test("a storage failure is thrown for a retry and never completes the transcript", async () => {
    const h = harness({ storeError: new Error("r2 unavailable") });
    await expect(h.finalize({ key, payload, providerIds })).rejects.toThrow("r2 unavailable");
    expect(h.calls).toEqual(["lookup", "store"]);
  });
});
