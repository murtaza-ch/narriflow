import { afterEach, expect, spyOn, test } from "bun:test";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import * as progressOutbox from "./progress-outbox";
import * as workspaceEvent from "./workspace-event";
import { scribeConcurrencyUnits, createTranscriptionAdmission } from "./transcription-admission";

test("Scribe weights exact measured duration at each provider boundary and caps at four units", () => {
  for (const [seconds, units] of [[0.01, 1], [480, 1], [480.01, 2], [960, 2], [960.01, 3], [1440, 3], [1440.01, 4], [10800, 4]]) {
    expect(scribeConcurrencyUnits(seconds!)).toBe(units!);
  }
  for (const invalid of [0, -1, NaN, Infinity]) expect(() => scribeConcurrencyUnits(invalid)).toThrow();
});

test("provider admission requires an explicit verified positive concurrency cap", () => {
  for (const maxUnits of [undefined, 0, NaN, Infinity, 1.5]) {
    expect(() => createTranscriptionAdmission({ database: {} as never, workflow: {} as never, maxUnits: maxUnits as number })).toThrow();
  }
});

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

/** Admits a queued run that must transcribe a Project which has no Source Audio. */
async function admitWithoutAudio(ingestStatus: string) {
  const reference: ExecutionDispatchReference = { dispatchId: crypto.randomUUID(), deploymentEpoch: 1, kind: "operation_driver", subject: { kind: "workflow_run", id: crypto.randomUUID() }, generation: 1, inputHash: "a".repeat(64) };
  const run = { id: reference.subject.id, projectId: crypto.randomUUID(), stage: "stt", status: "queued", attemptId: null, leaseOwner: null, nextAttemptAt: null, deploymentEpoch: 1, generation: 1 };
  const failed: unknown[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes('"ExecutionEpoch"')) return [{ epoch: 1 }];
      if (sql.includes('"ExecutionDispatch"')) return [{ id: reference.dispatchId, kind: reference.kind, subjectKind: reference.subject.kind, subjectId: run.id, generation: 1, deploymentEpoch: 1, inputHash: reference.inputHash, wakeKind: null, deadlineKind: null }];
      return [{ now: new Date() }];
    },
    workflowRun: { findUnique: async () => run, findUniqueOrThrow: async () => run },
    transcript: { findUnique: async () => ({ sourceAudio: null }) },
    project: { findUniqueOrThrow: async () => ({ ingestStatus }) },
  };
  spies.push(spyOn(progressOutbox, "flushProjectProgressDrains").mockImplementation((async () => []) as never), spyOn(workspaceEvent, "flushWorkspaceEvents").mockImplementation((async () => {}) as never));
  const workflow = {
    lockExecution: async () => ({ kind: "current", ref: {} }),
    completeTranscriptionPlanWithinTransaction: async () => ({ kind: "speech_to_text", languageCode: null }),
    failUnacquiredWithinTransaction: async (_tx: unknown, ended: { id: string }, _attempt: string, errorCode: string) => { failed.push({ id: ended.id, errorCode }); },
  };
  const result = await createTranscriptionAdmission({ database: { $transaction: (work: (value: unknown) => unknown) => work(tx) } as never, workflow: workflow as never, maxUnits: 4 }).admit(reference, { owner: crypto.randomUUID() });
  return { result, failed, runId: run.id };
}

test("a run waits for Source Audio only while the import can still bring it", async () => {
  expect(await admitWithoutAudio("processing")).toMatchObject({ result: { kind: "audio_pending" }, failed: [] });
  const ready = await admitWithoutAudio("ready");
  expect(ready.result).toEqual({ kind: "terminal", disposition: { disposition: "failed", failureCode: "source_audio_unavailable" }, dispatchIds: [] });
  expect(ready.failed).toEqual([{ id: ready.runId, errorCode: "source_audio_unavailable" }]);
});
