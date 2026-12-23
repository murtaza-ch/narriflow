import { describe, expect, test } from "bun:test";
import type { StaffAccount } from "@narriflow/auth";
import {
  type AdminActionStore,
  type AdminAuditRecord,
  createAdminActions,
  type NewAdminAuditRow,
} from "@narriflow/services/admin/admin-action";
import type { AdminCoupons } from "@narriflow/services/admin/coupons";
import type { AdminSubscriptions } from "@narriflow/services/admin/subscriptions";
import type { StaffBilling } from "@narriflow/services/workspace-billing-staff";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import { createRequestPolicyRuntime } from "../../http/request-policy-runtime";
import { createInventoryApp, inertConfig } from "../../test-app";
import { createCouponsRoutes } from "./coupons";
import { createSubscriptionsRoutes } from "./subscriptions";

const WORKSPACE = "2f1c6a52-0c4e-4a57-9d6b-3a9e3b6d5c10";

function auditStore(rows: Array<AdminAuditRecord & NewAdminAuditRow>): AdminActionStore<null> {
  return {
    async start(row) {
      const held = rows.find((candidate) => candidate.idempotencyKey === row.idempotencyKey);
      if (held) return { created: false, record: held };
      const record = { ...row, id: `audit-${rows.length + 1}`, status: "started" as const, result: null, errorCode: null };
      rows.push(record);
      return { created: true, record };
    },
    claim: async () => false,
    async finish(id, _claimedAt, finish) {
      Object.assign(rows.find((candidate) => candidate.id === id)!, finish);
      return true;
    },
    transaction: (run) => run(null),
  };
}

function account(role: StaffRole): StaffAccount {
  return {
    id: `user-${role}`,
    primaryEmail: `${role}@example.com`,
    firstName: "Sam",
    lastName: null,
    imageUrl: null,
    deletedAt: null,
    suspendedAt: null,
    staffMember: { role, disabledAt: null },
  };
}

/** A token is `role`, or `role-stale` for a sign-in too old to step up. */
function build() {
  const rows: Array<AdminAuditRecord & NewAdminAuditRow> = [];
  const refunds: unknown[] = [];
  const config = inertConfig();
  const actions = createAdminActions(auditStore(rows));
  // No Workspace has any history here.
  const none = async () => null;
  const subscriptions = { transitions: none, attempts: none, webhooks: none } as unknown as AdminSubscriptions;
  const billing = {
    refund: async (input: unknown) => {
      refunds.push(input);
      return { refundId: "re_1", amountCents: 500, currency: "usd", status: "succeeded" };
    },
    reconcile: async () => ({ synced: true, reason: null, plan: "pro", health: "current" }),
  } as unknown as StaffBilling;
  const runtime = createRequestPolicyRuntime({
    authenticate: async (request) => {
      const token = request.headers.get("authorization")!.replace("Bearer ", "");
      return {
        status: "authenticated",
        identity: {
          clerkUserId: token.replace("-stale", ""),
          sessionId: "s",
          act: false,
          azp: config.adminOrigin,
          fva: [token.endsWith("-stale") ? 30 : 0, -1],
        },
      };
    },
    loadAppUser: async () => {
      throw new Error("nobody here needs provisioning");
    },
    resolveScopedWorkspace: async () => null,
    staffAllowlist: new Set(),
    adminOrigin: config.adminOrigin,
    staffDirectory: { readAccount: async (id) => account(id as StaffRole) },
    policy: {
      resolveProject: async () => ({ kind: "missing" }),
      rateLimit: async () => ({ allowed: true, availability: "available" }),
      now: Date.now,
    },
  });
  const app = createInventoryApp({
    policyRuntime: runtime,
    admin: [
      createSubscriptionsRoutes({ subscriptions, billing: () => billing, actions }),
      createCouponsRoutes({ coupons: {} as AdminCoupons, actions }),
    ],
  });
  const post = (path: string, token: string, body: object) =>
    app.request(`/api/admin${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "idempotency-key": "key-1", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const get = (path: string) => app.request(`/api/admin${path}`, { headers: { authorization: "Bearer viewer" } });
  return { get, post, rows, refunds };
}

const refused = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error];
const refund = { chargeId: "ch_1", amountCents: 500, refundedCents: 0, reason: "Charged twice by mistake" };
const reason = { reason: "Customer asked for it" };

describe("staff billing routes", () => {
  test.each([
    ["viewer", `/subscriptions/${WORKSPACE}/reconcile`, reason],
    ["support", `/subscriptions/${WORKSPACE}/refunds`, refund],
    ["support", `/subscriptions/${WORKSPACE}/cancel-now`, { subscriptionId: "sub_1", ...reason }],
    ["support", `/subscriptions/${WORKSPACE}/free-plan`, { tier: "pro", endsOn: "2027-02-01", ...reason }],
    ["support", "/coupons/co_1/delete", reason],
  ] as const)("%s may not %s", async (token, path, body) => {
    const { post, rows } = build();

    expect(await refused(await post(path, token, body))).toEqual([403, "capability_denied"]);
    expect(rows).toEqual([]);
  });

  test.each(["transitions", "attempts", "webhooks"])("the %s of a workspace that does not exist are not found", async (history) => {
    const { get } = build();

    expect((await get(`/subscriptions/${WORKSPACE}/${history}`)).status).toBe(404);
  });

  test("a payments cursor that is not a Stripe payment ID is refused", async () => {
    const { get } = build();

    expect((await get(`/subscriptions/${WORKSPACE}/payments?cursor=cus_1`)).status).toBe(400);
  });

  test("support may reconcile without signing in again", async () => {
    const { post } = build();

    expect((await post(`/subscriptions/${WORKSPACE}/reconcile`, "support-stale", reason)).status).toBe(200);
  });

  test("a refund needs a recent sign-in", async () => {
    const { post, refunds } = build();

    expect(await refused(await post(`/subscriptions/${WORKSPACE}/refunds`, "admin-stale", refund))).toEqual([
      403,
      "reverification_required",
    ]);
    expect(refunds).toEqual([]);
  });

  test("a refund is made once per key, under its audit event", async () => {
    const { post, refunds, rows } = build();

    await post(`/subscriptions/${WORKSPACE}/refunds`, "admin", refund);
    const replay = await post(`/subscriptions/${WORKSPACE}/refunds`, "admin", refund);

    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(refunds).toEqual([{ workspaceId: WORKSPACE, chargeId: "ch_1", amountCents: 500, refundedCents: 0, auditEventId: "audit-1" }]);
    expect(rows).toEqual([expect.objectContaining({ action: "payment.refund", status: "succeeded", reason: refund.reason })]);
  });
});
