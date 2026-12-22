import { afterEach, expect, spyOn, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { bulkScheduleDeterministicUuid } from "./bulk-social-scheduling";
import { settleScheduleOperationWithinTransaction } from "./bulk-social-scheduling-runtime";
import { campaignOperationService } from "./campaign-operation.service";
import { recoverExportBundleWakesPage } from "./export-bundle-recovery";
import * as requirePrismaModule from "./require-prisma";
import { workspaceService } from "./workspace.service";

const CUTOFF = new Date("2026-12-23T10:00:00.000Z"), MINUTE = 60_000;
const ago = (minutes: number) => new Date(CUTOFF.getTime() - minutes * MINUTE);
const id = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-000000000001`;
const [OPERATION, PROJECT, WORKSPACE, RUN, ACTOR] = ["1", "2", "3", "4", "5"].map(id) as [string, string, string, string, string];
type Row = Record<string, unknown>;

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

/** The parts of Prisma's `where` that the page uses. */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === "OR") return (expected as Row[]).some((branch) => matches(row, branch));
    if (expected && typeof expected === "object" && !(expected instanceof Date)) {
      const { in: list, lte } = expected as { in?: unknown[]; lte?: Date };
      return list ? list.includes(row[key]) : row[key] instanceof Date && (row[key] as Date) <= lte!;
    }
    return row[key] === expected;
  });
}

/** One operation and its items, then one hourly page over it. */
async function recover(action: string, items: Row[], state: { operation?: Row; receipt?: Row; posts?: Row[]; clips?: Row[] } = {}) {
  spies.push(spyOn(console, "warn").mockImplementation(() => {}));
  const operation: Row = { id: OPERATION, workspaceId: WORKSPACE, projectId: PROJECT, actorUserId: ACTOR, action, idempotencyKey: "key", requestFingerprint: "f", status: "running",
    workflowRunId: null, claimToken: "dead", leaseExpiresAt: ago(50), requestedCount: items.length, createdAt: ago(60), completedAt: null, ...state.operation };
  const rows = items.map((item, index): Row => ({ id: `item-${index}`, operationId: OPERATION, clipId: `clip-${index}`, requestedClipId: `clip-${index}`, expectedEditorRevision: 3, exportId: null, reviewApprovalOverrideId: null,
    status: "pending", errorCode: null, result: null, claimToken: null, leaseExpiresAt: null, settledAt: null, createdAt: ago(60), ...item }));
  const events: Row[] = [];
  const updateMany = (table: Row[]) => async ({ where, data }: { where: Row; data: Row }) => {
    const found = table.filter((row) => matches(row, where));
    for (const row of found) Object.assign(row, data);
    return { count: found.length };
  };
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes('"ExecutionEpoch"')) return [{ epoch: 1, admissionOpen: true }];
      return sql.includes("LIMIT") ? [{ id: OPERATION, at: operation.createdAt, workspaceId: WORKSPACE, projectId: PROJECT, workflowRunId: null }] : [];
    },
    campaignOperation: {
      updateMany: updateMany([operation]),
      update: async ({ data }: { data: Row }) => ({ ...Object.assign(operation, data), items: rows }),
      findUniqueOrThrow: async () => ({ ...operation, items: rows }),
    },
    campaignOperationItem: {
      updateMany: updateMany(rows),
      groupBy: async () => [...new Set(rows.map((row) => row.status))].map((status) => ({ status, _count: { _all: rows.filter((row) => row.status === status).length } })),
    },
    operationReceipt: { findUnique: async ({ where }: { where: { workspaceId_actorUserId_command_clientIdempotencyKey: Row } }) =>
      state.receipt && matches({ workspaceId: WORKSPACE, actorUserId: ACTOR, command: "render_clips", clientIdempotencyKey: "key" }, where.workspaceId_actorUserId_command_clientIdempotencyKey) ? state.receipt : null },
    socialPost: {
      findMany: async ({ where }: { where: Row }) => (state.posts ?? []).filter((post) => matches(post, where)),
      findUnique: async ({ where }: { where: Row }) => (state.posts ?? []).find((post) => matches(post, where)) ?? null,
    },
    clip: { findMany: async () => state.clips ?? [] },
    projectAnalyticsEvent: { createMany: async ({ data }: { data: Row[] }) => { events.push(...data); } },
  };
  const page = await recoverExportBundleWakesPage(tx as unknown as Prisma.TransactionClient, { deploymentEpoch: 1, cutoff: CUTOFF, after: null, limit: 32 });
  expect(page).toEqual({ processed: 1, next: null, dispatchIds: [] });
  return { operation, items: rows.map(({ status, errorCode }) => [status, errorCode]), rows, events, tx };
}
const ineligible = { status: "ineligible", errorCode: "campaign_clip_not_found" };

test("a selected render or a bundle that was never admitted ends as failed, and its items can be retried", async () => {
  const render = await recover("render_selected", [{}, ineligible]);
  expect(render.operation).toMatchObject({ status: "failed", workflowRunId: null, failedCount: 1, ineligibleCount: 1, succeededCount: 0, completedAt: CUTOFF, claimToken: null, leaseExpiresAt: null });
  expect(render.items).toEqual([["failed", "campaign_render_admission_failed"], ["ineligible", "campaign_clip_not_found"]]);
  const bundle = await recover("export_bundle", [{}, { status: "stale", errorCode: "campaign_clip_stale", settledAt: ago(60) }]);
  expect(bundle.operation).toMatchObject({ status: "failed", failedCount: 1, staleCount: 1 });
  expect(bundle.items[0]).toEqual(["failed", "export_bundle_admission_failed"]);
});

test("a selected render whose renders were admitted before the crash is not called failed", async () => {
  const response = { workflowRunId: RUN, clipCount: 1 };
  const { operation, items, rows } = await recover("render_selected", [{}, ineligible], { receipt: { resourceType: "workflow_run", resourceId: RUN, result: { selection: [], response } } });
  expect(operation).toMatchObject({ status: "partial", workflowRunId: RUN, succeededCount: 1, ineligibleCount: 1, failedCount: 0 });
  expect(items[0]).toEqual(["succeeded", null]);
  expect(rows[0]!.result).toEqual(response);
});

test("a bulk schedule counts the posts it had already created", async () => {
  const result = (requestKey: string) => ({ requestKey, clipId: "clip", accountId: "account", platform: "youtube", scheduledFor: null, retryable: false, socialPostId: null });
  const key = (requestKey: string) => bulkScheduleDeterministicUuid(`${WORKSPACE}:${PROJECT}:${requestKey}`);
  const { operation, items, rows, events } = await recover("schedule_selected", [
    { status: "succeeded", result: { ...result("a"), socialPostId: "post-a" }, settledAt: ago(59) },
    { status: "processing", claimToken: "dead", leaseExpiresAt: ago(49), result: result("b") },
    { result: result("c") },
  ], { operation: { claimToken: null, leaseExpiresAt: null }, posts: [{ id: "post-b", workspaceId: WORKSPACE, clientIdempotencyKey: key("b"), reviewApprovalOverrideId: null, frozenState: { clipExportId: "export-b" } }] });
  expect(items).toEqual([["succeeded", null], ["succeeded", null], ["failed", "campaign_schedule_item_failed"]]);
  expect(rows[1]).toMatchObject({ exportId: "export-b", claimToken: null, result: { requestKey: "b", socialPostId: "post-b" } });
  expect(operation).toMatchObject({ status: "partial", succeededCount: 2, failedCount: 1, ineligibleCount: 0 });
  expect(events.map((event) => event.type)).toEqual(["campaign_schedule_completed", "campaign_operation_completed"]);
});

test("a style keeps what it applied, and a clip whose revision moved is stale", async () => {
  const { operation, items } = await recover("apply_style", [{ status: "succeeded", settledAt: ago(58) }, { status: "processing", claimToken: "dead", leaseExpiresAt: ago(48) }, {}],
    { operation: { claimToken: null, leaseExpiresAt: null }, clips: [{ id: "clip-1", editorRevision: 4 }, { id: "clip-2", editorRevision: 3 }] });
  expect(items).toEqual([["succeeded", null], ["stale", "campaign_clip_stale"], ["failed", "campaign_style_apply_failed"]]);
  expect(operation).toMatchObject({ status: "partial", succeededCount: 1, staleCount: 1, failedCount: 1 });
});

test("an operation a request may still own, or that ended meanwhile, is left alone", async () => {
  for (const [action, item, operation] of [
    ["render_selected", {}, { leaseExpiresAt: ago(-5) }],
    ["render_selected", {}, { leaseExpiresAt: ago(5) }],
    ["render_selected", {}, { status: "completed", workflowRunId: RUN }],
    ["export_bundle", {}, { workflowRunId: RUN }],
    ["schedule_selected", { status: "processing", claimToken: "live", leaseExpiresAt: ago(-5) }, { claimToken: null, leaseExpiresAt: null }],
    ["apply_style", { status: "succeeded", settledAt: ago(1) }, { claimToken: null, leaseExpiresAt: null }],
  ] as const) {
    const left = await recover(action, [item, {}], { operation });
    expect({ action, status: left.operation.status, open: left.items[1] }).toEqual({ action, status: "status" in operation ? operation.status : "running", open: ["pending", null] });
  }
});

test("the same request sent again after its operation ended says so, and renders nothing", async () => {
  const stored: Row = { id: OPERATION, actorUserId: ACTOR, status: "failed", requestedCount: 1, items: [{ requestedClipId: "clip", status: "failed", result: null }] };
  let created = false;
  const prisma = { project: { findFirst: async () => ({ id: PROJECT }) }, clip: { findMany: async () => [] },
    campaignOperation: { findUnique: async () => created ? stored : null, create: async ({ data }: { data: Row }) => { created = true; stored.requestFingerprint = data.requestFingerprint; throw new Error("crash"); } } };
  spies.push(spyOn(requirePrismaModule, "requirePrisma").mockReturnValue(prisma as never), spyOn(workspaceService, "requireActor").mockResolvedValue({ actorUserId: ACTOR } as never));
  const send = () => campaignOperationService.renderSelected({ actorUserId: ACTOR, workspaceId: WORKSPACE, projectId: PROJECT, pricingTier: "business", idempotencyKey: "key", clipIds: ["clip"], resolution: "1080p",
    execute: async () => { throw new Error("rendered"); } });
  await expect(send()).rejects.toThrow("crash");
  await expect(send()).rejects.toMatchObject({ code: "campaign_operation_not_retryable" });
});

test("a resend that settles after the recovery keeps the recovered result and reports nothing again", async () => {
  const { operation, events, tx } = await recover("schedule_selected", [{ result: { requestKey: "a", clipId: "clip", accountId: "account", platform: "youtube", scheduledFor: null, retryable: false, socialPostId: null } }]);
  const [status, reported] = [operation.status, events.length];
  expect(reported).toBeGreaterThan(0);
  const late = await settleScheduleOperationWithinTransaction(tx as unknown as Prisma.TransactionClient, OPERATION, new Date(CUTOFF.getTime() + 60_000));
  expect(late.status).toBe(status as typeof late.status);
  expect(operation.completedAt).toEqual(CUTOFF);
  expect(events).toHaveLength(reported);
});
