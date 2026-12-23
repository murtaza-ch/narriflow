import type { AdminActionOutcome, AdminActionRequest } from "@narriflow/services/admin/admin-action";
import type { AdminActions } from "@narriflow/services/admin/admin-action-runtime";
import type { AdminSubscriptions } from "@narriflow/services/admin/subscriptions";
import type { StaffBilling } from "@narriflow/services/workspace-billing-staff";
import {
  adminApplyCouponInput,
  adminBillingAttemptsQuery,
  adminBillingReasonInput,
  adminBillingTransitionsQuery,
  adminBillingWebhooksQuery,
  adminFreePlanEndDateInput,
  adminPaymentsQuery,
  adminPlanConfirmInput,
  adminPlanQuoteInput,
  adminRefundInput,
  adminStartFreePlanInput,
  adminSubscriptionInput,
  adminSubscriptionsListQuery,
} from "@narriflow/validators/admin/subscriptions";
import type { Context } from "hono";
import { adminActionRequest, getStaff } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import type { ApiEnv } from "../../http/env";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";

const read = { kind: "staff", permission: "platform.read" } as const;
const staff = <const Permission extends "subscription.manage" | "plan.comp" | "payment.refund", const Audit extends string>(
  permission: Permission,
  audit: Audit,
) => ({ kind: "staff", permission, stepUp: true, audit }) as const;

export const subscriptionsAdmission = {
  "GET /admin/subscriptions": read,
  "GET /admin/subscriptions/summary": read,
  "GET /admin/subscriptions/:workspaceId": read,
  "GET /admin/subscriptions/:workspaceId/live": read,
  "GET /admin/subscriptions/:workspaceId/payments": read,
  "GET /admin/subscriptions/:workspaceId/transitions": read,
  "GET /admin/subscriptions/:workspaceId/attempts": read,
  "GET /admin/subscriptions/:workspaceId/webhooks": read,
  "POST /admin/subscriptions/:workspaceId/reconcile": {
    kind: "staff",
    permission: "billing.reconcile",
    audit: "subscription.reconcile",
  },
  "POST /admin/subscriptions/:workspaceId/cancel": staff("subscription.manage", "subscription.cancel_at_period_end"),
  "POST /admin/subscriptions/:workspaceId/resume": staff("subscription.manage", "subscription.resume"),
  "POST /admin/subscriptions/:workspaceId/cancel-now": staff("subscription.manage", "subscription.cancel_now"),
  "POST /admin/subscriptions/:workspaceId/coupons": staff("subscription.manage", "subscription.apply_coupon"),
  // Prices a change and charges nothing, so no recent sign-in is asked for.
  "POST /admin/subscriptions/:workspaceId/plan-quote": {
    kind: "staff",
    permission: "subscription.manage",
    audit: "subscription.quote_plan_change",
  },
  "POST /admin/subscriptions/:workspaceId/plan": staff("subscription.manage", "subscription.change_plan"),
  "POST /admin/subscriptions/:workspaceId/free-plan": staff("plan.comp", "subscription.start_free_plan"),
  "POST /admin/subscriptions/:workspaceId/free-plan/end-date": staff("plan.comp", "subscription.change_free_plan_end"),
  "POST /admin/subscriptions/:workspaceId/free-plan/end": staff("plan.comp", "subscription.end_free_plan"),
  "POST /admin/subscriptions/:workspaceId/refunds": staff("payment.refund", "payment.refund"),
} as const satisfies AdmissionTable;

/** Services the subscriptions routes call. `subscriptions-runtime.ts` supplies the production instances. */
export interface SubscriptionsRouteDeps {
  subscriptions: AdminSubscriptions;
  /** Built per call: it needs the Stripe configuration. */
  billing(): StaffBilling;
  actions: AdminActions;
}

export function createSubscriptionsRoutes({ subscriptions, billing, actions }: SubscriptionsRouteDeps) {
  /** One audited Stripe command. The audit target is what staff acted on. */
  function perform<Result extends object>(
    c: Context<ApiEnv>,
    fields: Pick<AdminActionRequest, "target" | "input" | "reason">,
    run: (auditEventId: string) => Promise<AdminActionOutcome<Result>>,
  ) {
    return actions.provider(adminActionRequest(c, fields), run);
  }
  const workspaceTarget = (workspaceId: string) => ({ type: "workspace" as const, id: workspaceId, workspaceId });
  const subscriptionTarget = (workspaceId: string, subscriptionId: string) => ({
    type: "subscription" as const,
    id: subscriptionId,
    workspaceId,
  });

  return createRouteApp(subscriptionsAdmission)
    .get("/admin/subscriptions", validate("query", adminSubscriptionsListQuery), async (c) =>
      c.json(await subscriptions.list(c.req.valid("query"))),
    )
    .get("/admin/subscriptions/summary", async (c) => c.json(await subscriptions.summary()))
    .get("/admin/subscriptions/:workspaceId", uuidParams("workspaceId"), async (c) =>
      c.json(found(await subscriptions.billing(c.req.valid("param").workspaceId))),
    )
    .get("/admin/subscriptions/:workspaceId/live", uuidParams("workspaceId"), async (c) =>
      c.json(await billing().readSubscription(c.req.valid("param").workspaceId)),
    )
    .get(
      "/admin/subscriptions/:workspaceId/payments",
      uuidParams("workspaceId"),
      validate("query", adminPaymentsQuery),
      async (c) => c.json(await billing().listPayments(c.req.valid("param").workspaceId, c.req.valid("query"))),
    )
    .get(
      "/admin/subscriptions/:workspaceId/transitions",
      uuidParams("workspaceId"),
      validate("query", adminBillingTransitionsQuery),
      async (c) =>
        c.json(found(await subscriptions.transitions(c.req.valid("param").workspaceId, c.req.valid("query")))),
    )
    .get(
      "/admin/subscriptions/:workspaceId/attempts",
      uuidParams("workspaceId"),
      validate("query", adminBillingAttemptsQuery),
      async (c) => c.json(found(await subscriptions.attempts(c.req.valid("param").workspaceId, c.req.valid("query")))),
    )
    .get(
      "/admin/subscriptions/:workspaceId/webhooks",
      uuidParams("workspaceId"),
      validate("query", adminBillingWebhooksQuery),
      async (c) => c.json(found(await subscriptions.webhooks(c.req.valid("param").workspaceId, c.req.valid("query")))),
    )
    .post(
      "/admin/subscriptions/:workspaceId/reconcile",
      uuidParams("workspaceId"),
      validate("json", adminBillingReasonInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason } = c.req.valid("json");
        return c.json(
          await perform(c, { target: workspaceTarget(workspaceId), input: {}, reason }, async () => ({
            result: await billing().reconcile(workspaceId),
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/cancel",
      uuidParams("workspaceId"),
      validate("json", adminSubscriptionInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason, ...input } = c.req.valid("json");
        return c.json(
          await perform(c, { target: subscriptionTarget(workspaceId, input.subscriptionId), input, reason }, async (auditEventId) => ({
            result: await billing().cancelAtPeriodEnd({ workspaceId, ...input, auditEventId }),
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/resume",
      uuidParams("workspaceId"),
      validate("json", adminSubscriptionInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason, ...input } = c.req.valid("json");
        return c.json(
          await perform(c, { target: subscriptionTarget(workspaceId, input.subscriptionId), input, reason }, async (auditEventId) => ({
            result: await billing().resume({ workspaceId, ...input, auditEventId }),
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/cancel-now",
      uuidParams("workspaceId"),
      validate("json", adminSubscriptionInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason, ...input } = c.req.valid("json");
        return c.json(
          await perform(c, { target: subscriptionTarget(workspaceId, input.subscriptionId), input, reason }, async (auditEventId) => ({
            result: await billing().cancelNow({ workspaceId, ...input, auditEventId }),
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/coupons",
      uuidParams("workspaceId"),
      validate("json", adminApplyCouponInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason, ...input } = c.req.valid("json");
        return c.json(
          await perform(c, { target: subscriptionTarget(workspaceId, input.subscriptionId), input, reason }, async (auditEventId) => ({
            result: await billing().applyCoupon({ workspaceId, ...input, auditEventId }),
            changes: { couponId: input.couponId },
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/plan-quote",
      uuidParams("workspaceId"),
      validate("json", adminPlanQuoteInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const input = c.req.valid("json");
        const { userId } = getStaff(c);
        return c.json(
          await perform(c, { target: workspaceTarget(workspaceId), input }, async (auditEventId) => ({
            result: await billing().quotePlanChange({ workspaceId, actorUserId: userId, auditEventId, ...input }),
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/plan",
      uuidParams("workspaceId"),
      validate("json", adminPlanConfirmInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason, ...input } = c.req.valid("json");
        const { userId } = getStaff(c);
        return c.json(
          await perform(c, { target: workspaceTarget(workspaceId), input, reason }, async () => ({
            result: await billing().confirmPlanChange({ workspaceId, actorUserId: userId, quoteId: input.quoteId }),
            changes: { quoteId: input.quoteId },
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/free-plan",
      uuidParams("workspaceId"),
      validate("json", adminStartFreePlanInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason, ...input } = c.req.valid("json");
        const { userId } = getStaff(c);
        return c.json(
          await perform(c, { target: workspaceTarget(workspaceId), input, reason }, async (auditEventId) => ({
            result: await billing().startFreePlan({ workspaceId, actorUserId: userId, ...input, auditEventId }),
            changes: { tier: input.tier, endsOn: input.endsOn },
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/free-plan/end-date",
      uuidParams("workspaceId"),
      validate("json", adminFreePlanEndDateInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason, ...input } = c.req.valid("json");
        return c.json(
          await perform(c, { target: subscriptionTarget(workspaceId, input.subscriptionId), input, reason }, async (auditEventId) => ({
            result: await billing().changeFreePlanEnd({ workspaceId, ...input, auditEventId }),
            changes: { endsOn: input.endsOn },
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/free-plan/end",
      uuidParams("workspaceId"),
      validate("json", adminSubscriptionInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason, ...input } = c.req.valid("json");
        return c.json(
          await perform(c, { target: subscriptionTarget(workspaceId, input.subscriptionId), input, reason }, async (auditEventId) => ({
            result: await billing().endFreePlan({ workspaceId, ...input, auditEventId }),
          })),
        );
      },
    )
    .post(
      "/admin/subscriptions/:workspaceId/refunds",
      uuidParams("workspaceId"),
      validate("json", adminRefundInput),
      async (c) => {
        const { workspaceId } = c.req.valid("param");
        const { reason, ...input } = c.req.valid("json");
        return c.json(
          await perform(
            c,
            { target: { type: "payment", id: input.chargeId, workspaceId }, input, reason },
            async (auditEventId) => {
              const result = await billing().refund({ workspaceId, ...input, auditEventId });
              return { result, changes: { refundId: result.refundId, amountCents: result.amountCents } };
            },
          ),
        );
      },
    );
}

export type SubscriptionsRoutes = ReturnType<typeof createSubscriptionsRoutes>;
