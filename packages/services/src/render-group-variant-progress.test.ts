import { describe, expect, test } from "bun:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { renderGroupExportIdentity } from "./render-group-contract";
import { RenderGroupLifecycle } from "./render-group-lifecycle";
import { bindServiceTestEnvironment } from "./runtime-test-support";

const NOW = new Date("2026-12-06T12:00:00.000Z");
const PROJECT = "00000000-0000-4000-8000-000000000001";
const CLIP = "00000000-0000-4000-8000-000000000003";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const GEN = "00000000-0000-4000-8000-0000000000a2";
const GROUP = "00000000-0000-4000-8000-0000000000a3";
const TOKEN = "00000000-0000-4000-8000-0000000000a4";
const RENDER = "00000000-0000-4000-8000-0000000000a5";
const EXPORT = "00000000-0000-4000-8000-0000000000b1";
const EXPORT_VARIANT = "00000000-0000-4000-8000-0000000000b2";
const attempt = { workflowRunId: RUN, workSetGeneration: GEN, groupId: GROUP, token: TOKEN, owner: "owner-1" };

const STOP = new Error("stop_after_event");
type Write = { model: string; method: string; args: { data?: Record<string, unknown> } };

/** A locked render group with one rendering member: an export variant or an automatic render. */
function transaction(kind: "export" | "automatic") {
  const writes: Write[] = [];
  const exportId = kind === "export" ? EXPORT : null;
  const exportIdentity = renderGroupExportIdentity({ clipId: CLIP, exportId, editorRevision: 3, resolution: "1080p", watermark: false });
  const rows: Record<string, Record<string, (args: never) => unknown>> = {
    workflowRun: { findUnique: () => ({ id: RUN, projectId: PROJECT, stage: "clip_rendering", status: "waiting", progress: 40, renderWorkSetGeneration: GEN }) },
    renderGroup: {
      findUnique: () => ({ id: GROUP, workflowRunId: RUN, workSetGeneration: GEN, clipId: CLIP, exportIdentity, status: "running", attemptToken: TOKEN, leaseOwner: "owner-1",
        leaseExpiresAt: new Date(NOW.getTime() + 60_000), operationDeadlineAt: null, chargedAttemptCount: 1 }),
      findMany: () => [{ id: GROUP, clipId: CLIP, exportIdentity }],
    },
    renderGroupMember: { findMany: () => [{ groupId: GROUP, clipRenderId: RENDER, invalidatedAt: null }] },
    renderGroupExecution: { findUniqueOrThrow: () => ({ token: TOKEN, startedAt: NOW, finishedAt: null, charged: true }) },
    // The event row is recorded; its outbox dispatch is not under test.
    workflowEvent: { create: () => { throw STOP; } },
    clipRender: {
      findMany: () => [{ id: RENDER, clipId: CLIP, workflowRunId: RUN, aspectRatio: "ratio_1_1", resolution: "1080p", editorRevision: null, clip: { editorRevision: 3 },
        exportVariantId: kind === "export" ? EXPORT_VARIANT : null, exportVariant: kind === "export" ? { exportId: EXPORT, watermark: false } : null,
        status: "rendering", failureDisposition: null, errorCode: null }],
    },
  };
  const defaults: Record<string, (args: never) => unknown> = {
    findUnique: () => null, findFirst: () => null, findMany: () => [], count: () => 0,
    create: (args: { data: unknown }) => args.data, update: (args: { data: unknown }) => args.data, updateMany: () => ({ count: 1 }),
  };
  const tx = new Proxy({}, {
    get(_target, model: string) {
      if (model === "then") return undefined;
      if (model === "$queryRaw") return async () => [{ now: NOW, workflowEventSeq: 7 }];
      return new Proxy({}, {
        get(_inner, method: string) {
          return async (args: never) => {
            if (["create", "update", "updateMany"].includes(method)) writes.push({ model, method, args });
            const handler = rows[model]?.[method] ?? defaults[method];
            if (!handler) throw new Error(`unexpected ${model}.${method}`);
            return handler(args);
          };
        },
      });
    },
  });
  return { tx: tx as Prisma.TransactionClient, writes };
}

const lifecycle = () => new RenderGroupLifecycle({ prisma: {} as PrismaClient });
/** Runs a command; a written event ends it at `STOP`, a silent one returns its result. */
const settle = (run: Promise<boolean>) => run.then((result) => expect(result).toBe(true), (error) => expect(error).toBe(STOP));
const events = (writes: Write[]) => writes.filter((write) => write.model === "workflowEvent" && write.method === "create")
  .map((write) => write.args.data as { dedupeKey: string; progressRequired: boolean; payload: Record<string, unknown> });

describe("a finished render variant is owed to live progress", () => {
  test("an export variant's completion writes a progress event, outside the generation's render results", bindServiceTestEnvironment(async () => {
    const { tx, writes } = transaction("export");
    await settle(lifecycle().completeClipRenderVariantWithinTransaction(tx, attempt, RENDER, { storageKey: "exports/out.mp4", sizeBytes: 10, durationSec: 4 }));
    const [event] = events(writes);
    expect(event).toMatchObject({ dedupeKey: `${RUN}:${TOKEN}:child_completed:${RENDER}`, progressRequired: true });
    expect(event?.payload).toMatchObject({ projectId: PROJECT, stage: "clip_rendering", status: "waiting", progress: 40 });
    expect(event?.payload).not.toHaveProperty("generationRenderResults");
    // A viewer re-reads that export alone.
    expect(event?.payload.changes).toEqual([{ kind: "export", id: EXPORT, clipId: CLIP, status: "completed" }]);
  }));

  test("an export variant's permanent failure writes a progress event, outside the generation's render results", bindServiceTestEnvironment(async () => {
    const { tx, writes } = transaction("export");
    await settle(lifecycle().failClipRenderVariantWithinTransaction(tx, attempt, RENDER, "render_failed", "permanent"));
    const [event] = events(writes);
    expect(event).toMatchObject({ dedupeKey: `${RUN}:${TOKEN}:child_failed:${RENDER}`, progressRequired: true });
    expect(event?.payload).not.toHaveProperty("generationRenderResults");
    expect(event?.payload.changes).toEqual([{ kind: "export", id: EXPORT, clipId: CLIP, status: "failed" }]);
  }));

  test("a retryable failure stays silent for exports and automatic renders alike", bindServiceTestEnvironment(async () => {
    for (const kind of ["export", "automatic"] as const) {
      const { tx, writes } = transaction(kind);
      await settle(lifecycle().failClipRenderVariantWithinTransaction(tx, attempt, RENDER, "render_failed", "retryable"));
      expect(events(writes)).toEqual([]);
    }
  }));

  test("an automatic render keeps its generation render result", bindServiceTestEnvironment(async () => {
    const completed = transaction("automatic");
    await settle(lifecycle().completeClipRenderVariantWithinTransaction(completed.tx, attempt, RENDER, { storageKey: "renders/out.mp4", sizeBytes: 10, durationSec: 4 }));
    expect(events(completed.writes)[0]?.payload.generationRenderResults).toEqual([{ renderId: RENDER, status: "completed", errorCode: null }]);
    // The clip's own render, by format, with the finish time just stored: a viewer writes both, so its next read of the Project agrees.
    const stored = completed.writes.find((write) => write.model === "clipRender" && write.method === "update")?.args.data as { completedAt: Date };
    expect(events(completed.writes)[0]?.payload.changes).toEqual([{ kind: "render", id: RENDER, clipId: CLIP, aspectRatio: "1:1", status: "completed", completedAt: stored.completedAt.toISOString() }]);
    const failed = transaction("automatic");
    await settle(lifecycle().failClipRenderVariantWithinTransaction(failed.tx, attempt, RENDER, "render_failed", "permanent"));
    expect(events(failed.writes)[0]?.payload.generationRenderResults).toEqual([{ renderId: RENDER, status: "failed", errorCode: "render_failed" }]);
    // A failure's reason is not in the frame: a viewer re-reads it.
    expect(events(failed.writes)[0]?.payload.changes).toEqual([{ kind: "render", id: RENDER, clipId: CLIP, aspectRatio: "1:1", status: "failed", completedAt: null }]);
  }));
});
