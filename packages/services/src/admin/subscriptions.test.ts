import { describe, expect, test } from "bun:test";
import {
  adminBillingAttemptsQuery,
  adminBillingWebhooksQuery,
  adminSubscriptionsListQuery,
} from "@narriflow/validators/admin/subscriptions";
import type { PrismaClient } from "@prisma/client";
import {
  estimatedMrrUsd,
  listAdminBillingAttempts,
  listAdminBillingWebhooks,
  subscriptionFilters,
} from "./subscriptions";

describe("admin subscriptions", () => {
  test("revenue is counted only while Stripe is billing", () => {
    const input = { tier: "pro", interval: "monthly", seats: 0 };

    expect(estimatedMrrUsd({ ...input, providerStatus: "active" })).toBeGreaterThan(0);
    expect(estimatedMrrUsd({ ...input, providerStatus: "trialing" })).toBe(0);
    expect(estimatedMrrUsd({ ...input, providerStatus: "canceled" })).toBe(0);
  });

  const now = new Date("2026-12-22T12:00:00.000Z");
  const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000);
  const filtersFor = (search: Record<string, string>) =>
    subscriptionFilters(adminSubscriptionsListQuery.parse(search), now).slice(1) as Where[];

  const rows = [null, day(-1), day(0), day(3), day(7), day(40)].flatMap((currentPeriodEndAt) =>
    [null, "active", "past_due", "unpaid"].flatMap((providerStatus) =>
      ["current", "attention_required"].map((health) => ({ currentPeriodEndAt, providerStatus, health })),
    ),
  );
  const matching = (search: Record<string, string>) =>
    rows.filter((row) => filtersFor(search).every((where) => matches(row, where)));

  test("ends soon means the next seven days, not the past", () => {
    expect([...new Set(matching({ endsSoon: "true" }).map((row) => row.currentPeriodEndAt))]).toEqual([day(0), day(3)]);
  });

  test.each(["endsSoon", "needsAttention"])("`%s: No` is every other row, those without a date or status too", (key) => {
    const yes = matching({ [key]: "true" });
    const no = matching({ [key]: "false" });

    expect(yes.length).toBeGreaterThan(0);
    expect(no.length + yes.length).toBe(rows.length);
    expect(no.filter((row) => yes.includes(row))).toEqual([]);
  });

  test("a renewal preset ends today; a chosen range can look ahead", () => {
    const ends = (renewing: string) => [...new Set(matching({ renewing }).map((row) => row.currentPeriodEndAt))];

    expect(ends("7d")).toEqual([day(-1), day(0)]);
    expect(subscriptionFilters(adminSubscriptionsListQuery.parse({ renewing: "24h" }), now).at(-1)).toEqual({
      currentPeriodEndAt: { gte: day(-1), lt: now },
    });
    expect(ends("2026-12-25..2026-12-29")).toEqual([day(3), day(7)]);
  });
});

describe("a workspace's billing history", () => {
  const WORKSPACE = "2f1c6a52-0c4e-4a57-9d6b-3a9e3b6d5c10";
  const ACCOUNT = "5b0e1d0c-9a57-4c2e-8b61-0f6f2c9b7a11";
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const hour = (n: number) => new Date(Date.UTC(2026, 11, 1, n));

  /** Answers each table with its rows, as many as were asked for, and keeps what was asked. */
  function fake(account: { id: string } | null | undefined, tables: Record<string, object[]> = {}) {
    const asked: Array<{ table: string; where: unknown; take: number }> = [];
    const table = (name: string) => ({
      findMany: async ({ where, take }: { where: unknown; take: number }) => {
        asked.push({ table: name, where, take });
        return (tables[name] ?? []).slice(0, take);
      },
    });
    const db = {
      workspace: { findUnique: async () => (account === undefined ? null : { billingAccount: account }) },
      workspaceCheckoutAttempt: table("checkouts"),
      workspacePlanChangeAttempt: table("planChanges"),
      webhookDeliveryLog: table("webhooks"),
    } as unknown as PrismaClient;
    return { db, asked };
  }

  const checkout = (n: number) => ({ id: uuid(n), targetTier: "pro", interval: "monthly", providerPhase: "open", createdAt: hour(n) });
  const planChange = (n: number) => ({ id: uuid(n), targetTier: "business", interval: "annual", phase: "applied", createdAt: hour(n) });
  const tables = { checkouts: [checkout(5), checkout(3), checkout(1)], planChanges: [planChange(4), planChange(2)] };

  test("checkouts and plan changes are one page, each table read for a page and one more", async () => {
    const { db, asked } = fake({ id: ACCOUNT }, tables);

    const page = await listAdminBillingAttempts(WORKSPACE, adminBillingAttemptsQuery.parse({ limit: "3" }), db);

    expect(page?.items.map((row) => [row.kind, row.id])).toEqual([
      ["checkout", uuid(5)],
      ["plan_change", uuid(4)],
      ["checkout", uuid(3)],
    ]);
    expect(page?.nextCursor).not.toBeNull();
    expect(asked.map(({ table, take }) => [table, take])).toEqual([
      ["checkouts", 4],
      ["planChanges", 4],
    ]);
  });

  test("a kind filter reads only that table", async () => {
    const { db, asked } = fake({ id: ACCOUNT }, tables);

    const page = await listAdminBillingAttempts(WORKSPACE, adminBillingAttemptsQuery.parse({ kind: "plan_change" }), db);

    expect(page).toMatchObject({ nextCursor: null, items: [{ id: uuid(4) }, { id: uuid(2) }] });
    expect(asked.map((read) => read.table)).toEqual(["planChanges"]);
  });

  test("events are read for the workspace's account alone, with the chosen statuses", async () => {
    const { db, asked } = fake({ id: ACCOUNT });

    await listAdminBillingWebhooks(WORKSPACE, adminBillingWebhooksQuery.parse({ status: "ignored" }), db);

    expect(asked[0]?.where).toEqual({
      AND: [{ workspaceBillingAccountId: ACCOUNT, status: { in: ["ignored"] } }, {}],
    });
  });

  test("a workspace that never billed has an empty history, and none that does not exist", async () => {
    const never = fake(null);
    const missing = fake(undefined);
    const query = adminBillingWebhooksQuery.parse({});

    expect(await listAdminBillingWebhooks(WORKSPACE, query, never.db)).toEqual({ items: [], nextCursor: null });
    expect(await listAdminBillingWebhooks(WORKSPACE, query, missing.db)).toBeNull();
    // An unscoped read would list every account's events.
    expect([...never.asked, ...missing.asked]).toEqual([]);
  });
});

type Row = Record<string, Date | string | null>;
type Where = Record<string, unknown>;

/** The filters' own operators, with SQL's rule that a comparison with null is never true. */
function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Where[]).some((each) => matches(row, each));
    const value = row[key] ?? null;
    if (condition === null) return value === null;
    if (value === null) return false;
    const { in: among, notIn, gte, lt } = condition as { in?: unknown[]; notIn?: unknown[]; gte?: Date; lt?: Date };
    return (
      (!among || among.includes(value)) &&
      (!notIn || !notIn.includes(value)) &&
      (!gte || value >= gte) &&
      (!lt || value < lt)
    );
  });
}
