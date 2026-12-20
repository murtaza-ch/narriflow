import { describe, expect, test } from "bun:test";
import {
  projectSnapshotSelect,
  toProjectSnapshot,
  toWorkflowRunSnapshot,
  workflowRunSnapshotSelect,
} from "./project-snapshot";
import { ProjectService } from "./project.service";

const scope = { actorUserId: "user-1", workspaceId: "workspace-1" };
const PROJECT = "50000000-0000-4000-8000-000000000001";
const RUN = "60000000-0000-4000-8000-000000000001";

/** A whole Project row, large JSON columns included. */
const projectRow = {
  id: PROJECT, workspaceId: scope.workspaceId, createdByUserId: scope.actorUserId, folderId: null, title: "Episode 12",
  sourceMediaUrl: "https://youtu.be/abc", sourceType: "youtube", sourceProvider: "youtube", sourceInput: "https://youtu.be/abc",
  sourceStorageKey: "sources/p.mp4", sourceMimeType: "video/mp4", sourceSizeBytes: 1_000n, sourceDurationSeconds: 61,
  sourceProbe: null, languageCode: "en", brandProfileId: null, brandTemplateId: null, ingestStatus: "ready",
  ingestErrorCode: null, ingestCompletedAt: new Date("2026-12-01T00:00:00.000Z"), notifyOnComplete: false,
  retentionPolicyKey: null, expiresAt: null, createdAt: new Date("2026-12-01T00:00:00.000Z"),
  brandSnapshot: { large: "x".repeat(10_000) }, brandProfileSnapshot: { large: true }, censorTerms: ["a"],
};
/** A whole WorkflowRun row. */
const runRow = {
  id: RUN, projectId: PROJECT, stage: "clip_rendering", status: "running", progress: 40, errorCode: null,
  createdAt: new Date("2026-12-01T00:01:00.000Z"), updatedAt: new Date("2026-12-01T00:02:00.000Z"),
  selectionSummary: { large: "x".repeat(10_000) }, leaseExpiresAt: null,
};

/**
 * What Prisma returns for `select`: only the selected columns. Reading any other
 * column throws, so a serializer that needs a column the select left out fails here.
 */
function selected<T extends Record<string, unknown>>(select: Record<string, unknown> | undefined, row: T): T {
  if (!select) throw new Error("Read without a select: it returns the whole row");
  return new Proxy(row, {
    get(target, key, receiver) {
      if (typeof key === "string" && !(key in select) && key in target) throw new Error(`Column ${key} was not selected`);
      return Reflect.get(target, key, receiver);
    },
  });
}

const ingestJobRow = { id: "00000000-0000-4000-8000-0000000000a1", jobType: "youtube_import", createdAt: new Date("2026-12-20T10:00:00.000Z") };

function fakeService() {
  const reads: string[] = [];
  const prisma = {
    project: { findFirst: async (args: { select?: Record<string, unknown> }) => { reads.push("project"); return selected(args.select, projectRow); } },
    workflowRun: { findFirst: async (args: { select?: Record<string, unknown> }) => { reads.push("workflowRun"); return selected(args.select, runRow); } },
    ingestJob: { count: async () => 1, findFirst: async (args: { select?: Record<string, unknown> }) => selected(args.select, ingestJobRow) },
    // No render event past the row: the run keeps its own percent.
    workflowEvent: { findFirst: async () => null },
  };
  const service = {
    requirePrisma: () => prisma,
    requireActor: async () => ({ workspaceId: scope.workspaceId }),
    resolveProjectScope: async () => ({ workspaceId: scope.workspaceId }),
    hasRenderedVideo: async () => false,
  } as unknown as ProjectService;
  return { service, reads };
}

const expectedProject = toProjectSnapshot(projectRow as never);
const expectedRun = toWorkflowRunSnapshot(runRow as never);

describe("narrow Project page reads", () => {
  test("the Project snapshot reads only selected columns and still serializes every field", async () => {
    const { service, reads } = fakeService();
    const snapshot = await ProjectService.prototype.getProjectSnapshot.call(service, scope, PROJECT);
    expect(reads).toEqual(["project", "workflowRun", "workflowRun"]);
    expect(snapshot.project).toEqual({ ...expectedProject, thumbnail: null });
    expect(snapshot.activeRun).toEqual(expectedRun);
    expect(snapshot.progress).toMatchObject({ status: "processing", active: true });
  });

  test("the ingest snapshot reads only selected columns and still serializes every field", async () => {
    const { service } = fakeService();
    const snapshot = await ProjectService.prototype.getIngestSnapshot.call(service, scope, PROJECT);
    expect(snapshot?.project).toEqual(expectedProject);
    expect(snapshot?.activeRun).toEqual(expectedRun);
  });

  test("one Workflow Run reads only selected columns", async () => {
    const { service } = fakeService();
    const snapshot = await ProjectService.prototype.getWorkflowRun.call(service, scope, PROJECT, RUN);
    expect(snapshot.run).toEqual(expectedRun);
  });

  test("a column missing from a select fails the serializer", () => {
    for (const [select, row, serialize] of [
      [projectSnapshotSelect, projectRow, toProjectSnapshot],
      [workflowRunSnapshotSelect, runRow, toWorkflowRunSnapshot],
    ] as const) {
      for (const column of Object.keys(select)) {
        const { [column]: _dropped, ...narrower } = select as Record<string, true>;
        expect(() => (serialize as (row: unknown) => unknown)(selected(narrower, row))).toThrow(`Column ${column} was not selected`);
      }
    }
  });
});
