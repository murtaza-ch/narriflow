import { Prisma } from "@prisma/client";
import { afterEach, expect, spyOn, test } from "bun:test";
import * as clipSelectionWindow from "./clip-selection-window";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";

const RUN = "00000000-0000-4000-8000-000000000001", PROJECT = "00000000-0000-4000-8000-000000000002";
const reference = { kind: "operation_driver", subject: { kind: "workflow_run", id: RUN }, dispatchId: "dispatch-1" } as never;

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of restores.splice(0)) spy.mockRestore(); });

function fixture(options: { status?: string; rows?: number; superseded?: boolean } = {}) {
  const run = { id: RUN, generation: 2, deploymentEpoch: 3, status: options.status ?? "queued" };
  const writes: unknown[] = [], counted: unknown[] = [], events: unknown[] = [], finished: unknown[] = [];
  const tx = {
    $queryRaw: async () => [], $executeRaw: async () => 0,
    clipSelectionWindow: { count: async ({ where }: { where: unknown }) => { counted.push(where); return options.rows ?? 0; }, findMany: async () => [] },
    workflowRun: { update: async ({ data }: { data: { status: string } }) => { writes.push(data); run.status = data.status; return {}; } },
  };
  restores.push(spyOn(clipSelectionWindow, "lockClipSelectionParent").mockImplementation((async () => options.superseded ? null
    : { run: { ...run }, project: { id: PROJECT, workspaceId: "w" }, transcript: {}, now: new Date() }) as never));
  const lifecycle = new WorkflowRunLifecycle({ prisma: {} as never });
  restores.push(spyOn(lifecycle as never, "transaction" as never).mockImplementation(((operation: (client: unknown) => unknown) => operation(tx)) as never));
  restores.push(spyOn(lifecycle as never, "appendEvent" as never).mockImplementation((async (_tx: unknown, event: unknown) => { events.push(event); return { id: "event" }; }) as never));
  restores.push(spyOn(lifecycle as never, "emitFinishedOperations" as never).mockImplementation((async (_tx: unknown, input: unknown) => { finished.push(input); }) as never));
  return { lifecycle, writes, counted, events, finished };
}

test("a refused run ends as failed with its reason, one terminal event and no summary, and a replay reads that answer", async () => {
  const value = fixture();
  expect(await value.lifecycle.refuseClipSelection(reference, "clip_length_exceeds_source")).toEqual({ kind: "failed", dispatchIds: [] });
  expect(value.counted).toEqual([{ workflowRunId: RUN, workflowGeneration: 2, deploymentEpoch: 3 }]);
  expect(value.writes).toEqual([{ status: "failed", progress: 100, errorCode: "clip_length_exceeds_source", selectionSummary: Prisma.DbNull, nextAttemptAt: null, nextPollAt: null }]);
  expect(value.events).toEqual([{ projectId: PROJECT, workflowRunId: RUN, attemptId: RUN, stage: "moment_detection", status: "failed", progress: 100, errorCode: "clip_length_exceeds_source", transition: "terminal:failed" }]);
  expect(value.finished).toEqual([{ workflowRunId: RUN, projectId: PROJECT, stage: "moment_detection" }]);

  // The run ended with no window row: both ways back in read the terminal status and write nothing.
  expect(await value.lifecycle.refuseClipSelection(reference, "clip_length_exceeds_source")).toEqual({ kind: "failed", dispatchIds: [] });
  expect(await value.lifecycle.finalizeClipSelection(reference, null)).toEqual({ kind: "failed", dispatchIds: [] });
  expect([value.writes, value.events, value.finished].map(list => list.length)).toEqual([1, 1, 1]);
});

test("window rows decide a run that has them, and a superseded reference writes nothing", async () => {
  for (const [options, kind] of [[{ rows: 5 }, "phase_advanced"], [{ superseded: true }, "superseded"], [{ status: "cancelled" }, "cancelled"]] as const) {
    const value = fixture(options);
    expect(await value.lifecycle.refuseClipSelection(reference, "source_has_no_speech")).toEqual({ kind, dispatchIds: [] } as never);
    expect([value.writes, value.events, value.finished]).toEqual([[], [], []]);
    for (const spy of restores.splice(0)) spy.mockRestore();
  }
});

test("a run with no rows that has not ended is still not prepared", async () => {
  expect(await fixture().lifecycle.finalizeClipSelection(reference, null)).toEqual({ kind: "not_prepared", dispatchIds: [] });
});
