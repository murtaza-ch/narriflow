import { afterEach, expect, spyOn, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { ExecutionAdmissionError } from "./execution-admission";
import * as executionDispatch from "./execution-dispatch";
import { IngestJobLifecycle, type IngestJobLifecycleDependencies } from "./ingest-job-lifecycle";
import * as operationFinished from "./operation-finished";
import * as progressOutbox from "./progress-outbox";
import * as workspaceEvent from "./workspace-event";

const PROJECT = "00000000-0000-4000-8000-000000000001", PACK = "00000000-0000-4000-8000-000000000002";
const FIRST_JOB = "00000000-0000-4000-8000-000000000003", RETRY_JOB = "00000000-0000-4000-8000-000000000004";
const OLD_RUN = "00000000-0000-4000-8000-000000000005", NEW_RUN = "00000000-0000-4000-8000-000000000006";
const now = new Date("2026-12-15T00:00:00.000Z");

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

type HandoffFilter = { some?: { id: { not: string } }; none?: { id: { not: string } } };

/** One project's handoff over in-memory rows. `runs` are the pack's speech-to-text runs, each with the jobs that handed off to it. */
function handoff(input: { jobId: string; audioSec: number | null; probeSec: number | null; captionedVideo?: boolean; draft?: boolean; runs?: Array<{ id: string; jobs: string[] }>; failure?: Error; facts?: Record<string, Date>; packAt?: Date }) {
  const reference = { dispatchId: "00000000-0000-4000-8000-000000000007", deploymentEpoch: 1, kind: "import_pipeline", subject: { kind: "ingest_job", id: input.jobId }, generation: 1, inputHash: "a".repeat(64) } as unknown as ExecutionDispatchReference;
  const ready = input.probeSec !== null;
  const job = { id: input.jobId, projectId: PROJECT, deploymentEpoch: 1, generation: 1, sourceRevision: 1, status: ready ? "completed" : "running", generationHandoffAt: null as Date | null,
    generationHandoffRetryAt: null as Date | null, generationRunId: null as string | null, project: { workspaceId: "workspace" }, ...input.facts };
  const project: Record<string, unknown> = { id: PROJECT, workspaceId: "workspace", createdByUserId: null, sourceRevision: 1, ingestStatus: ready ? "ready" : "normalizing", sourceProbe: ready ? { durationSec: input.probeSec, video: null, audio: null } : null, languageCode: null };
  const runs = input.runs ?? [];
  const tx = {
    $queryRaw: async () => [{ epoch: 1 }],
    ingestJob: { findUnique: async () => job, findUniqueOrThrow: async () => job, updateMany: async ({ data }: { data: object }) => { Object.assign(job, data); return { count: 1 }; } },
    project: { findFirst: async () => project, update: async ({ data }: { data: object }) => Object.assign(project, data) },
    executionAttempt: { updateMany: async () => ({ count: 0 }) },
    sourceAudio: { findUnique: async () => input.audioSec === null ? null : { id: "audio", durationSeconds: input.audioSec } },
    contentPack: {
      findFirst: async () => ({ id: PACK, projectId: PROJECT, draft: input.draft ?? false, mode: input.captionedVideo ? "caption_only" : "clips", captionedVideo: input.captionedVideo ? {} : null, processingStartSec: null, processingEndSec: null, finishing: null, updatedAt: input.packAt ?? null }),
      findUnique: async () => null,
    },
    workflowRun: {
      findFirst: async ({ where }: { where: { ingestHandoffs: HandoffFilter } }) => runs.find(({ jobs }) => {
        const { some, none } = where.ingestHandoffs;
        return some ? jobs.some(id => id !== some.id.not) : !jobs.some(id => id !== none!.id.not);
      }) ?? null,
      findUnique: async () => null,
    },
    transcript: { upsert: async () => ({}) },
  } as unknown as Prisma.TransactionClient;
  spies.push(spyOn(executionDispatch, "readExecutionDispatch").mockImplementation((async () => ({ reference })) as never));
  const admitted: string[] = [], dispatched: string[] = [], released: string[] = [];
  let settled = 0, fitted = 0;
  const lifecycle = new IngestJobLifecycle({
    now: () => now,
    prisma: { $transaction: (work: (client: unknown) => Promise<unknown>) => work(tx) },
    usage: { release: async (_tx: unknown, { reason }: { reason: string }) => { released.push(reason); }, fitToSource: async () => { fitted++; }, settle: async () => { settled++; return { outcome: "settled", charged: false, settledSeconds: 1 }; } },
    workflow: {
      dispatchRunWithinTransaction: async (_tx: unknown, id: string) => { dispatched.push(id); return { reference: { dispatchId: `driver-${id}`, deploymentEpoch: 1 } }; },
      admitWithHandoff: async ({ idempotencyKey }: { idempotencyKey: string }, body: (client: unknown, run: { id: string; created: boolean }) => Promise<string[]>) => {
        if (input.failure) throw input.failure;
        admitted.push(idempotencyKey);
        return { id: NEW_RUN, created: true, handoff: await body(tx, { id: NEW_RUN, created: true }) };
      },
    },
  } as unknown as IngestJobLifecycleDependencies);
  for (const [target, method] of [[lifecycle, "event"], [operationFinished, "emitIntakeFinished"], [workspaceEvent, "flushWorkspaceEvents"], [progressOutbox, "flushProjectProgressDrains"]] as const)
    spies.push(spyOn(target as never, method as never).mockImplementation((async () => []) as never));
  return { job, project, released, admitted, dispatched, settled: () => settled, fitted: () => fitted, drive: () => lifecycle.handoffGeneration(reference), run: () => lifecycle.handoffGenerationWithinTransaction(tx, reference) };
}

test("a retried intake starts its own generation, since its failed predecessor's was cancelled", async () => {
  const retry = handoff({ jobId: RETRY_JOB, audioSec: 60, probeSec: null, runs: [{ id: OLD_RUN, jobs: [FIRST_JOB] }] });
  expect(await retry.run()).toMatchObject({ kind: "admitted", workflowRunId: NEW_RUN });
  expect(retry.admitted).toEqual([`auto:${PROJECT}:${PACK}:${RETRY_JOB}`]);
  expect([retry.dispatched, retry.job.generationRunId]).toEqual([[NEW_RUN], NEW_RUN]);
});

test("a first intake starts the pack's generation, or joins the one the browser already started", async () => {
  const first = handoff({ jobId: FIRST_JOB, audioSec: 60, probeSec: null });
  expect((await first.run()).kind).toBe("admitted");
  expect(first.admitted).toEqual([`auto:${PROJECT}:${PACK}`]);

  const joined = handoff({ jobId: FIRST_JOB, audioSec: 60, probeSec: 60, runs: [{ id: OLD_RUN, jobs: [] }] });
  expect(await joined.run()).toMatchObject({ kind: "acknowledged", workflowRunId: OLD_RUN });
  expect([joined.admitted, joined.job.generationRunId]).toEqual([[], OLD_RUN]);
});

test("a captioned video is held to the video's length, never its longer audio's", async () => {
  // Until the video is accepted nothing is refused, charged or started. Its acceptance hands off again.
  const early = handoff({ jobId: FIRST_JOB, audioSec: 180.5, probeSec: null, captionedVideo: true });
  expect(await early.run()).toEqual({ kind: "not_ready", dispatchIds: [] });
  expect([early.settled(), early.admitted, early.job.generationHandoffAt]).toEqual([0, [], null]);

  const accepted = handoff({ jobId: FIRST_JOB, audioSec: 180.5, probeSec: 180.489, captionedVideo: true });
  expect((await accepted.run()).kind).toBe("admitted");
  // A length that fits does not wait.
  const fits = handoff({ jobId: FIRST_JOB, audioSec: 60, probeSec: null, captionedVideo: true });
  expect((await fits.run()).kind).toBe("admitted");
});

test("an intake whose settings are still a draft starts nothing, and its hold is set to the measured source", async () => {
  const waiting = handoff({ jobId: FIRST_JOB, audioSec: null, probeSec: 703, draft: true });
  expect(await waiting.run()).toEqual({ kind: "waiting_for_pack", dispatchIds: [] });
  expect([waiting.fitted(), waiting.settled(), waiting.admitted]).toEqual([1, 0, []]);
  const saved = handoff({ jobId: FIRST_JOB, audioSec: null, probeSec: 703 });
  await saved.run();
  expect([saved.fitted(), saved.settled()]).toEqual([0, 1]);
});

test("a hand-off that keeps failing gives up 45 minutes after it could first have started", async () => {
  spies.push(spyOn(console, "warn").mockImplementation(() => {}));
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  const attempt = (facts: Record<string, Date>, packAt = ago(500), failure: Error = new Error("outage")) =>
    handoff({ jobId: FIRST_JOB, audioSec: null, probeSec: 60, failure, facts: { startedAt: ago(500), generationHandoffRetryAt: ago(1), ...facts }, packAt });

  const given = attempt({ completedAt: ago(45) });
  expect(await given.drive()).toEqual({ kind: "refused", dispatchIds: [] });
  expect(given.job).toMatchObject({ status: "failed", generationHandoffAt: now, generationHandoffRetryAt: null });
  expect(given.project).toMatchObject({ ingestStatus: "failed", ingestErrorCode: "ingest_handoff_unavailable" });
  expect(given.released).toEqual(["ingest_handoff_unavailable"]);

  // Still young, settings saved a minute ago, or processing closed for maintenance: it is tried again.
  const first = handoff({ jobId: FIRST_JOB, audioSec: null, probeSec: 60, failure: new Error("outage"), facts: { completedAt: ago(500) } });
  for (const waiting of [attempt({ completedAt: ago(44) }), attempt({ completedAt: ago(500) }, ago(1)), attempt({ completedAt: ago(500) }, ago(500), new ExecutionAdmissionError()), first]) {
    expect(await waiting.drive()).toEqual({ kind: "deferred", retryAt: new Date(now.getTime() + 60_000), dispatchIds: [] });
    expect([waiting.project.ingestStatus, waiting.released]).toEqual(["ready", []]);
  }
});
