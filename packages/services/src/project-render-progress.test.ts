import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { ProjectService, withRenderEventProgress } from "./project.service";
import * as projectThumbnails from "./project-thumbnails";
import * as workflowService from "./workflow.service";

const PROJECT = "00000000-0000-4000-8000-000000000001";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const scope = { actorUserId: "user-test", workspaceId: "00000000-0000-4000-8000-000000000003" };
const NOW = new Date("2026-12-20T12:00:00.000Z");

type Event = { seq: number; workflowRunId: string; stage: string; progress: number };

/** A render run whose row still holds the percent from before the light wakes. */
function database(options: { run?: Record<string, unknown>; events?: Event[] } = {}) {
  const run = { id: RUN, projectId: PROJECT, stage: "clip_rendering", status: "waiting", progress: 0, errorCode: null, createdAt: NOW, updatedAt: NOW, ...options.run };
  const events: Event[] = options.events ?? [
    { seq: 4, workflowRunId: RUN, stage: "clip_rendering", progress: 30 },
    { seq: 5, workflowRunId: RUN, stage: "clip_rendering", progress: 60 },
  ];
  const project = { id: PROJECT, workspaceId: scope.workspaceId, ingestStatus: "ready", sourceType: "upload", createdAt: NOW, updatedAt: NOW };
  return {
    project: { findFirst: async () => project },
    workflowRun: { findFirst: async () => run, findMany: async () => [{ ...run, idempotencyKey: "default-renders:1" }] },
    ingestJob: { count: async () => 1, findFirst: async () => null },
    workflowEvent: {
      findFirst: async ({ where }: { where: { workflowRunId: string; stage: string; seq: { lte: number } } }) =>
        events.filter(event => event.workflowRunId === where.workflowRunId && event.stage === where.stage && event.seq <= where.seq.lte)
          .sort((left, right) => right.seq - left.seq)[0] ?? null,
    },
  };
}

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

/** A ProjectService whose reads go to `prisma`, with the Project's event cursor at `lastSeq`. */
function service(prisma: ReturnType<typeof database>, lastSeq: number) {
  spies.push(spyOn(workflowService, "getLastWorkflowSeq").mockImplementation((async () => lastSeq) as never));
  spies.push(spyOn(projectThumbnails, "readProjectThumbnails").mockImplementation((async () => new Map()) as never));
  return { requirePrisma: () => prisma, requireActor: async () => {}, resolveProjectScope: async () => ({}), hasRenderedVideo: async () => false } as unknown as ProjectService;
}

describe("a render run's percent comes from its latest event", () => {
  test("the overlay lifts a row below its latest event, and only to an event the cursor covers", async () => {
    const prisma = database();
    const run = { id: RUN, projectId: PROJECT, stage: "clip_rendering", progress: 0 };
    expect((await withRenderEventProgress(prisma as never, run, 5))?.progress).toBe(60);
    // An event past the cursor is replayed to the client; the snapshot must not run ahead of it.
    expect((await withRenderEventProgress(prisma as never, run, 4))?.progress).toBe(30);
    expect((await withRenderEventProgress(prisma as never, run, 3))?.progress).toBe(0);
    // A row already ahead of its events, or another stage, keeps its own percent.
    expect((await withRenderEventProgress(prisma as never, { ...run, progress: 100 }, 5))?.progress).toBe(100);
    expect((await withRenderEventProgress(prisma as never, { ...run, stage: "moment_detection" }, 5))?.progress).toBe(0);
    expect(await withRenderEventProgress(prisma as never, null, 5)).toBeNull();
  });

  test("the Project, ingest and run snapshots all report the event percent with their cursor", async () => {
    const prisma = database();
    const projects = service(prisma, 5);
    const project = await ProjectService.prototype.getProjectSnapshot.call(projects, scope, PROJECT);
    expect([project.activeRun?.progress, project.lastSeq]).toEqual([60, 5]);
    const ingest = await ProjectService.prototype.getIngestSnapshot.call(projects, scope, PROJECT);
    expect([ingest?.activeRun?.progress, ingest?.lastSeq]).toEqual([60, 5]);
    const run = await ProjectService.prototype.getWorkflowRun.call(projects, scope, PROJECT, RUN);
    expect([run.run?.progress, run.lastSeq]).toEqual([60, 5]);
  });

  test("a cursor behind the newest event reports the percent it covers", async () => {
    const projects = service(database(), 4);
    expect((await ProjectService.prototype.getWorkflowRun.call(projects, scope, PROJECT, RUN)).run?.progress).toBe(30);
    expect((await ProjectService.prototype.getIngestSnapshot.call(projects, scope, PROJECT))?.activeRun?.progress).toBe(30);
  });
});

describe("the snapshot cursor is a lower bound of the facts it covers", () => {
  /**
   * A database where an ingest failure (event 12) commits right after the
   * snapshot's first read, whichever read that is. A snapshot whose cursor
   * covers event 12 must show the failure.
   */
  function racingDatabase() {
    let committed = false;
    let firstReadDone = false;
    const read = <T>(value: () => T) => {
      const result = value();
      if (!firstReadDone) {
        firstReadDone = true;
        committed = true;
      }
      return result;
    };
    const base = database();
    const project = () => ({ id: PROJECT, workspaceId: scope.workspaceId, ingestStatus: committed ? "failed" : "queued", sourceType: "upload", createdAt: NOW, updatedAt: NOW });
    const prisma = {
      ...base,
      project: { findFirst: async () => read(project) },
      workflowRun: { findFirst: async () => read(() => null), findMany: async () => read(() => []) },
    };
    spies.push(spyOn(workflowService, "getLastWorkflowSeq").mockImplementation((async () => read(() => (committed ? 12 : 11))) as never));
    spies.push(spyOn(projectThumbnails, "readProjectThumbnails").mockImplementation((async () => new Map()) as never));
    return { requirePrisma: () => prisma, requireActor: async () => {}, resolveProjectScope: async () => ({}), hasRenderedVideo: async () => false } as unknown as ProjectService;
  }

  test.each(["getProjectSnapshot", "getIngestSnapshot"] as const)("%s never pairs a newer cursor with an older status", async (method) => {
    const snapshot = await ProjectService.prototype[method].call(racingDatabase(), scope, PROJECT);
    const status = snapshot?.project?.ingestStatus;
    // Either the cursor stops before the failure (and replay delivers it), or the status shows it.
    expect(snapshot?.lastSeq === 12 ? status === "failed" : snapshot?.lastSeq === 11).toBe(true);
    expect(snapshot?.lastSeq).toBe(11);
  });
});

describe("a single run's cursor is a lower bound of the run it covers", () => {
  /**
   * After the access check, the run fails (event 12) between the first read
   * and the next. Reads run concurrently: a run read samples when it starts,
   * the cursor read when it returns, so a cursor read started alongside the run
   * read would cover a failure the run read missed.
   */
  function racingRunDatabase() {
    let committed = false;
    let scheduled = false;
    const commitSoon = () => {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        committed = true;
      }, 0);
    };
    const run = () => ({ id: RUN, projectId: PROJECT, stage: "moment_detection", status: committed ? "failed" : "running", progress: 40, errorCode: committed ? "detection_failed" : null, createdAt: NOW, updatedAt: NOW });
    const prisma = {
      ...database(),
      project: { findFirst: async () => ({ id: PROJECT }) },
      workflowRun: {
        findFirst: async () => {
          commitSoon();
          return run();
        },
      },
    };
    spies.push(spyOn(workflowService, "getLastWorkflowSeq").mockImplementation((async () => {
      commitSoon();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return committed ? 12 : 11;
    }) as never));
    return { requirePrisma: () => prisma, resolveProjectScope: async () => ({}) } as unknown as ProjectService;
  }

  test("getWorkflowRun never pairs a cursor past the failure with the running run", async () => {
    const { run, lastSeq } = await ProjectService.prototype.getWorkflowRun.call(racingRunDatabase(), scope, PROJECT, RUN);
    expect(lastSeq === 12 ? run?.status === "failed" : lastSeq === 11).toBe(true);
  });
});

test("the Project snapshot names the current ingest job, so the page follows that job's events", async () => {
  const JOB = "00000000-0000-4000-8000-0000000000b1";
  const prisma = { ...database(), ingestJob: { count: async () => 2, findFirst: async () => ({ jobType: "upload", id: JOB, createdAt: NOW }) } };
  const snapshot = await ProjectService.prototype.getProjectSnapshot.call(service(prisma as never, 5), scope, PROJECT);
  expect(snapshot.ingestJob).toEqual({ id: JOB, createdAt: NOW.toISOString() });
  expect((await ProjectService.prototype.getProjectSnapshot.call(service(database(), 5), scope, PROJECT)).ingestJob).toBeNull();
});
