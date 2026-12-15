import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import * as mediaCleanup from "./media-cleanup";
import * as libraryIndex from "./library-index";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";

const PROJECT = "00000000-0000-4000-8000-000000000001", RUN = "00000000-0000-4000-8000-000000000002", ATTEMPT = "00000000-0000-4000-8000-000000000003";

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); setSystemTime(); });

/** Completes a transcript whose row names `previous`, and returns what was admitted for cleanup. */
async function complete(previous: string | null, next: string | null) {
  const admitted: unknown[] = [], stored: unknown[] = [];
  const tx = {
    $queryRaw: async () => [],
    workflowRun: {
      findFirst: async () => ({ id: RUN, idempotencyKey: "auto", deploymentEpoch: 1, contentPackId: null }),
      upsert: async () => ({ id: "child", attemptId: null }), updateMany: async () => ({ count: 1 }),
      findUnique: async () => null, findUniqueOrThrow: async () => ({ id: "child" }),
    },
    transcript: {
      findUnique: async () => ({ workflowAttemptId: ATTEMPT, providerJobId: null, providerModel: "scribe_v2", rawStorageKey: previous }),
      upsert: async ({ update }: { update: { rawStorageKey: string | null } }) => { stored.push(update.rawStorageKey); return { id: "transcript" }; },
    },
    project: { updateMany: async () => ({ count: 1 }) },
  };
  spies.push(spyOn(mediaCleanup, "admitMediaCleanupObligations").mockImplementation((async (_tx: unknown, rows: unknown[]) => { admitted.push(...rows); return rows.length; }) as never));
  spies.push(spyOn(libraryIndex, "queueLibraryIndex").mockImplementation((async () => {}) as never));
  const lifecycle = new WorkflowRunLifecycle({ prisma: {} as never });
  for (const [method, answer] of [["appendEvent", { id: "event" }], ["emitFinishedOperations", undefined], ["dispatchRunWithinTransaction", { reference: { dispatchId: "child-dispatch" } }]] as const)
    spies.push(spyOn(lifecycle as never, method as never).mockImplementation((async () => answer) as never));
  await (lifecycle as unknown as { completeTranscriptWithin(...args: unknown[]): Promise<string> }).completeTranscriptWithin(tx,
    { workflowRunId: RUN, projectId: PROJECT, stage: "stt", attemptId: ATTEMPT, attemptCount: 1 },
    { provider: "elevenlabs", providerModel: "scribe_v2", providerJobId: null, languageCode: "en", languageConfidence: 1, text: "", utterances: [], speakerCount: 0, durationSeconds: 10, rawStorageKey: next }, {});
  expect(stored).toEqual([next]);
  return admitted;
}

test("transcribing again schedules the replaced raw result for deletion, which nothing names any more", async () => {
  setSystemTime(new Date("2026-12-15T10:00:00.000Z"));
  // A delivery that started before the first one settled may still be storing the old key.
  const cleanup = { origin: "transcript_replacement", cleanupClass: "transcript_raw", projectId: PROJECT, objectKey: "projects/p/transcripts/old.json",
    notBefore: new Date("2026-12-15T11:01:00.000Z") };
  expect(await complete("projects/p/transcripts/old.json", "projects/p/transcripts/new.json")).toEqual([cleanup]);
  // Supplied captions have no raw result of their own.
  expect(await complete("projects/p/transcripts/old.json", null)).toEqual([cleanup]);
});

test("a first result, or the same one again, schedules nothing", async () => {
  expect(await complete(null, "projects/p/transcripts/new.json")).toEqual([]);
  expect(await complete("projects/p/transcripts/new.json", "projects/p/transcripts/new.json")).toEqual([]);
});
