import { describe, expect, test } from "bun:test";
import { adminCreditGrantsQuery } from "@narriflow/validators/admin/credits";
import type { Prisma, PrismaClient } from "@prisma/client";
import { type AdminActionRequest, type AdminActionStore, type AdminAuditRecord, createAdminActions } from "./admin-action";
import { createAdminCredits } from "./credits";

const NOW = new Date("2026-10-15T12:00:00.000Z");
const WORKSPACE = "workspace";
const PROJECT = "project";

function auditStore(tx: Prisma.TransactionClient): AdminActionStore<Prisma.TransactionClient> {
  const rows = new Map<string, AdminAuditRecord & { key: string }>();
  return {
    async start(row) {
      const held = [...rows.values()].find((candidate) => candidate.key === row.idempotencyKey);
      if (held) return { created: false, record: held };
      const record = {
        id: `audit-${rows.size + 1}`,
        key: row.idempotencyKey,
        inputHash: row.inputHash,
        status: "started" as const,
        startedAt: row.startedAt,
        result: null,
        errorCode: null,
      };
      rows.set(record.id, record);
      return { created: true, record };
    },
    claim: async () => false,
    async finish(id, _claimedAt, finish) {
      Object.assign(rows.get(id)!, finish);
      return true;
    },
    transaction: (run) => run(tx),
  };
}

function world(input: { tier?: string; status?: string } = {}) {
  const grants = new Map<string, { id: string; workspaceId: string; credits: number; periodStart: Date; revokedAt: Date | null }>();
  const overrides = new Map<string, { value: bigint; expiresAt: Date | null; updatedAt: Date }>();
  const reservation = { projectId: PROJECT, workspaceId: WORKSPACE, state: "settled", periodStart: NOW, settledSeconds: 45 * 60 };
  const refunds: unknown[] = [];
  let needsResolved = 0;
  let saves = 0;
  const db = {
    $queryRaw: async () => [{ locked: true }],
    workspace: { findUnique: async () => ({ pricingTier: input.tier ?? "free", status: input.status ?? "active" }) },
    workspaceCreditGrant: {
      create: async ({ data }: { data: { workspaceId: string; credits: number; periodStart: Date } }) => {
        const grant = { ...data, id: `grant-${grants.size + 1}`, revokedAt: null };
        grants.set(grant.id, grant);
        return grant;
      },
      findFirst: async ({ where }: { where: { id: string; workspaceId: string } }) => {
        const grant = grants.get(where.id);
        return grant?.workspaceId === where.workspaceId ? grant : null;
      },
      update: async ({ where, data }: { where: { id: string }; data: object }) => Object.assign(grants.get(where.id)!, data),
    },
    workspaceLimitOverride: {
      findUnique: async ({ where }: { where: { workspaceId_limitKey: { limitKey: string } } }) =>
        overrides.get(where.workspaceId_limitKey.limitKey) ?? null,
      upsert: async ({ create }: { create: { limitKey: string; value: bigint; expiresAt: Date | null } }) => {
        overrides.set(create.limitKey, { ...create, updatedAt: new Date(NOW.getTime() + ++saves) });
        return create;
      },
      delete: async ({ where }: { where: { workspaceId_limitKey: { limitKey: string } } }) => {
        overrides.delete(where.workspaceId_limitKey.limitKey);
      },
    },
    processingUsageReservation: {
      findUnique: async ({ where }: { where: { projectId: string } }) => (where.projectId === PROJECT ? reservation : null),
      findUniqueOrThrow: async () => reservation,
      update: async ({ data }: { data: object }) => {
        refunds.push(data);
        return Object.assign(reservation, data);
      },
    },
    sourceRefundNeed: {
      updateMany: async () => {
        needsResolved += 1;
        return { count: 1 };
      },
    },
  };
  const credits = createAdminCredits({
    actions: createAdminActions(auditStore(db as unknown as Prisma.TransactionClient), () => NOW),
    database: () => db as unknown as PrismaClient,
    now: () => NOW,
  });
  return { credits, grants, overrides, refunds, needsResolved: () => needsResolved };
}

let keys = 0;
function request(action: string, idempotencyKey = `key-${++keys}`): AdminActionRequest {
  return {
    staff: { userId: "staff", email: "staff@example.com", role: "admin" },
    action,
    target: { type: "workspace", id: WORKSPACE, workspaceId: WORKSPACE },
    input: {},
    reason: "Support ticket 4411",
    idempotencyKey,
    requestId: "request",
  };
}

const grant = { credits: 100, reason: "Support ticket 4411" };
const override = (value: number, expiresAt: string | null = null, reviewedAt: string | null = null) => ({
  value,
  expiresAt,
  reason: "Support ticket 4411",
  reviewedAt,
});

describe("admin credits", () => {
  test("a grant lands in the current UTC month, and a retry adds nothing", async () => {
    const env = world();
    const first = await env.credits.grant(WORKSPACE, grant, request("credits.grant", "same"));
    const again = await env.credits.grant(WORKSPACE, grant, request("credits.grant", "same"));

    expect(again).toEqual(first);
    expect([...env.grants.values()]).toMatchObject([{ credits: 100, periodStart: new Date("2026-10-01T00:00:00.000Z") }]);
  });

  test("a grant is revoked once, and only in its own workspace", async () => {
    const env = world();
    const { grantId } = await env.credits.grant(WORKSPACE, grant, request("credits.grant"));

    await expect(env.credits.revoke("other", grantId, request("credits.revoke"))).rejects.toMatchObject({ code: "not_found" });
    await env.credits.revoke(WORKSPACE, grantId, request("credits.revoke"));
    await expect(env.credits.revoke(WORKSPACE, grantId, request("credits.revoke"))).rejects.toMatchObject({
      code: "credit_grant_revoked",
    });
  });

  test("a closed workspace gets no new credits or limits", async () => {
    const env = world({ status: "closed" });

    await expect(env.credits.grant(WORKSPACE, grant, request("credits.grant"))).rejects.toMatchObject({ code: "workspace_closed" });
    await expect(
      env.credits.setOverride(WORKSPACE, "monthlyCredits", override(500), request("limits.set")),
    ).rejects.toMatchObject({ code: "workspace_closed" });
    expect(env.grants.size).toBe(0);
    expect(env.overrides.size).toBe(0);
  });

  test("an override must raise a limit the plan has, until a time still ahead", async () => {
    const env = world();
    const set = (key: "monthlyCredits" | "socialDestinations", value: number, expiresAt: string | null = null) =>
      env.credits.setOverride(WORKSPACE, key, override(value, expiresAt), request("limits.set"));

    await expect(set("socialDestinations", 5)).rejects.toMatchObject({ code: "limit_not_in_plan" });
    await expect(set("monthlyCredits", 60)).rejects.toMatchObject({ code: "limit_override_not_higher" });
    await expect(set("monthlyCredits", 1_000_001)).rejects.toMatchObject({ code: "limit_override_too_high" });
    await expect(set("monthlyCredits", 61, NOW.toISOString())).rejects.toMatchObject({ code: "limit_override_expired" });
    expect(env.overrides.size).toBe(0);

    await set("monthlyCredits", 61);
    expect(env.overrides.get("monthlyCredits")?.value).toBe(61n);
    const seen = env.overrides.get("monthlyCredits")!.updatedAt.toISOString();
    await env.credits.removeOverride(WORKSPACE, "monthlyCredits", seen, request("limits.remove"));
    await expect(env.credits.removeOverride(WORKSPACE, "monthlyCredits", seen, request("limits.remove"))).rejects.toMatchObject({
      code: "not_found",
    });
  });

  test("an override that changed after staff saw it is neither replaced nor removed", async () => {
    const env = world();
    const set = (value: number, reviewedAt: string | null) =>
      env.credits.setOverride(WORKSPACE, "monthlyCredits", override(value, null, reviewedAt), request("limits.set"));
    await set(500, null);
    const seen = env.overrides.get("monthlyCredits")!.updatedAt.toISOString();
    await set(1_000, seen);

    const changed = { code: "limit_override_changed" };
    await expect(set(600, null)).rejects.toMatchObject(changed);
    await expect(set(600, seen)).rejects.toMatchObject(changed);
    await expect(env.credits.removeOverride(WORKSPACE, "monthlyCredits", seen, request("limits.remove"))).rejects.toMatchObject(changed);
    expect(env.overrides.get("monthlyCredits")?.value).toBe(1_000n);
  });

  test("a replayed refund answers the first result and refunds once", async () => {
    const env = world();
    const refund = (workspaceId: string, key: string) =>
      env.credits.refund(workspaceId, PROJECT, "Broken transcript, ticket 42", request("usage.refund", key));

    await expect(refund("other", "a")).rejects.toMatchObject({ code: "processing_usage_not_found" });
    expect(await refund(WORKSPACE, "b")).toEqual({ projectId: PROJECT, credits: 45 });
    expect(await refund(WORKSPACE, "b")).toEqual({ projectId: PROJECT, credits: 45 });
    await expect(refund(WORKSPACE, "c")).rejects.toMatchObject({ code: "processing_usage_not_refundable" });
    expect(env.refunds).toHaveLength(1);
    expect(env.needsResolved()).toBe(1);
  });
});

describe("credit grant pages", () => {
  test("newest first, narrowed to revoked, and none for a missing workspace", async () => {
    const reads: unknown[] = [];
    let found: object | null = { id: WORKSPACE };
    const row = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", periodStart: NOW, credits: 100, reason: "Ticket", createdAt: NOW, revokedAt: null, auditEventId: "audit" };
    const credits = createAdminCredits({
      actions: {} as never,
      database: () =>
        ({
          workspace: { findUnique: async () => found },
          workspaceCreditGrant: {
            findMany: async (args: unknown) => {
              reads.push(args);
              return [row];
            },
          },
        }) as unknown as PrismaClient,
    });
    const query = adminCreditGrantsQuery.parse({ revoked: "false" });

    expect(await credits.grants(WORKSPACE, query)).toEqual({
      items: [{ ...row, periodStart: NOW.toISOString(), createdAt: NOW.toISOString() }],
      nextCursor: null,
    });
    expect(reads).toMatchObject([
      { where: { AND: [{ workspaceId: WORKSPACE }, { revokedAt: null }, {}] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 26 },
    ]);
    found = null;
    expect(await credits.grants(WORKSPACE, query)).toBeNull();
  });
});
