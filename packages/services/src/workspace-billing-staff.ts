/**
 * What platform staff may do to a Workspace's billing. The admin admission has
 * already checked who is asking; this module checks what is being changed. Every
 * command changes Stripe and then reads it back through the ordinary reconcile,
 * so no plan is ever written by hand. Provider keys come from the audit event
 * ID, and each command first looks for the outcome of an earlier run.
 */
import { randomUUID } from "node:crypto";
import type Stripe from "stripe";
import type { BillingInterval, PaidPricingTier } from "@narriflow/validators";
import type {
  AdminLiveSubscription,
  AdminPayments,
  AdminPaymentsQuery,
  AdminPlanChangeResult,
  AdminPlanQuote,
  AdminReconcileResult,
  AdminRefundResult,
  AdminSubscriptionChange,
} from "@narriflow/validators/admin/subscriptions";
import { ExpectedDomainFailureError, type ExpectedDomainFailureCatalog, isExpectedDomainFailure } from "./expected-domain-failure";
import {
  CHECKOUT_PREPARATION_WINDOW_MS,
  ENDED_SUBSCRIPTION_STATUSES,
  WorkspaceBillingError,
  type BillingCatalog,
  type createWorkspaceBillingModule,
  type WorkspaceBillingProvider,
  type WorkspaceBillingStore,
  type WorkspaceCheckoutAttempt,
} from "./workspace-billing.service";
import { createBillingClaim } from "./workspace-plan-change";
import { discountParams, ownsSchedule, preservePhase, releaseSchedule } from "./workspace-plan-change-stripe";

const staffBillingFailures = {
  staff_billing_busy: "conflict",
  staff_billing_checkout_open: "conflict",
  staff_billing_code_taken: "conflict",
  staff_billing_coupon_invalid: "unprocessable",
  staff_billing_end_date: "invalid",
  staff_billing_expiry_date: "invalid",
  staff_billing_free_plan: "conflict",
  staff_billing_no_customer: "conflict",
  staff_billing_not_free_plan: "conflict",
  staff_billing_not_refundable: "conflict",
  staff_billing_owner_deleted: "conflict",
  staff_billing_payment_changed: "conflict",
  staff_billing_payment_missing: "missing",
  staff_billing_refund_amount: "unprocessable",
  staff_billing_refused: "unprocessable",
  staff_billing_schedule_conflict: "conflict",
  staff_billing_subscribed: "conflict",
  staff_billing_subscription_ended: "conflict",
  staff_billing_subscription_mismatch: "conflict",
  staff_billing_workspace_unavailable: "conflict",
} as const satisfies ExpectedDomainFailureCatalog<string>;

type StaffBillingErrorCode = keyof typeof staffBillingFailures;

const messages: Record<StaffBillingErrorCode, string> = {
  staff_billing_busy: "This took too long to do safely. Try again",
  staff_billing_checkout_open: "A Checkout is open for this workspace. Try again when it ends",
  staff_billing_code_taken: "That code is already active. Choose another",
  staff_billing_coupon_invalid: "That coupon is expired, fully redeemed or not in US dollars",
  staff_billing_end_date: "Choose an end date from tomorrow to two years ahead",
  staff_billing_expiry_date: "Choose a date after today",
  staff_billing_free_plan: "This is a free plan. Change its end date or end it instead",
  staff_billing_no_customer: "This workspace has no billing customer",
  staff_billing_not_free_plan: "This subscription is not a free plan",
  staff_billing_not_refundable: "This payment cannot be refunded",
  staff_billing_owner_deleted: "The owner deleted their account, so this cancellation stays",
  staff_billing_payment_changed: "This payment was refunded since you loaded it. Reload and try again",
  staff_billing_payment_missing: "That payment is not this workspace's",
  staff_billing_refund_amount: "The amount is more than what can still be refunded",
  staff_billing_refused: "Stripe refused the request",
  staff_billing_schedule_conflict: "This subscription has a schedule Narriflow did not create. Change it in Stripe",
  staff_billing_subscribed: "This workspace already has a subscription. Give it a coupon instead",
  staff_billing_subscription_ended: "This subscription has already ended",
  staff_billing_subscription_mismatch: "That subscription is not this workspace's. Reload and try again",
  staff_billing_workspace_unavailable: "This cannot be done for a closed or suspended workspace",
};

export class StaffBillingError extends ExpectedDomainFailureError<StaffBillingErrorCode> {
  constructor(code: StaffBillingErrorCode, message: string = messages[code]) {
    super({ code, kind: staffBillingFailures[code], message, rerunnable: code === "staff_billing_busy" });
    this.name = "StaffBillingError";
  }
}

const FREE_PLAN_MAX_DAYS = 730;

const objectId = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : (value?.id ?? null);
const isoOrNull = (seconds: number | null | undefined) =>
  typeof seconds === "number" ? new Date(seconds * 1000).toISOString() : null;
const hasEnded = (subscription: Stripe.Subscription) => ENDED_SUBSCRIPTION_STATUSES.has(subscription.status);
const isFreePlan = (subscription: Stripe.Subscription) =>
  subscription.metadata.complimentary === "true" && subscription.status === "trialing";
const periodEnd = (subscription: Stripe.Subscription) =>
  Math.min(...subscription.items.data.map((item) => item.current_period_end));
const cancelsAtPeriodEnd = (subscription: Stripe.Subscription) =>
  subscription.cancel_at_period_end ||
  (typeof subscription.cancel_at === "number" && subscription.cancel_at <= periodEnd(subscription));
const discountsOf = (subscription: Stripe.Subscription) =>
  subscription.discounts.filter((discount): discount is Stripe.Discount => typeof discount !== "string");
const activeSchedule = (subscription: Stripe.Subscription) => {
  const schedule = subscription.schedule;
  if (typeof schedule === "string") throw new StaffBillingError("staff_billing_schedule_conflict");
  return schedule && (schedule.status === "active" || schedule.status === "not_started") ? schedule : null;
};

/** A refusal by Stripe is the answer to this action. Outages and timeouts are not. */
export async function atStripe<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const type = (error as { type?: unknown } | null)?.type;
    if (type === "StripeInvalidRequestError" || type === "StripeCardError" || type === "StripeIdempotencyError") {
      throw new StaffBillingError("staff_billing_refused", `Stripe refused the request: ${(error as Error).message.slice(0, 200)}`);
    }
    throw error;
  }
}

type Billing = Pick<
  ReturnType<typeof createWorkspaceBillingModule>,
  | "reconcileCurrentState"
  | "previewPlanChangeAsStaff"
  | "confirmPlanChangeAsStaff"
  | "readBillableSubscriptions"
  | "resolveCheckoutCustomer"
>;

export function createStaffBilling(dependencies: {
  stripe: Stripe;
  billing: Billing;
  catalog: BillingCatalog;
  store: WorkspaceBillingStore;
  provider: Pick<WorkspaceBillingProvider, "retrieveCheckoutSession">;
  clock: { now(): Date };
  wait?(ms: number): Promise<void>;
}) {
  const { stripe, billing, catalog, store, provider, clock } = dependencies;
  const withClaim = createBillingClaim(dependencies);

  async function requireProjection(workspaceId: string) {
    const projection = await store.readProjection(workspaceId);
    if (!projection) throw new WorkspaceBillingError("workspace_not_found");
    return projection;
  }

  /** The subscription staff saw, read now and proven to be this Workspace's. */
  async function requireSubscription(workspaceId: string, subscriptionId: string) {
    const projection = await requireProjection(workspaceId);
    if (!projection.providerCustomerId) throw new StaffBillingError("staff_billing_no_customer");
    const subscription = await atStripe(() =>
      stripe.subscriptions.retrieve(subscriptionId, { expand: ["schedule", "discounts"] }),
    );
    if (objectId(subscription.customer) !== projection.providerCustomerId || subscription.metadata.workspaceId !== workspaceId) {
      throw new StaffBillingError("staff_billing_subscription_mismatch");
    }
    return { projection, subscription };
  }

  /** False when Stripe changed but the Workspace has not been updated from it yet. */
  async function sync(workspaceId: string): Promise<boolean> {
    try {
      return (await billing.reconcileCurrentState(workspaceId)).kind === "reconciled";
    } catch {
      // The provider change stands; the queued reconcile and webhooks apply it.
      console.warn(JSON.stringify({ level: "warn", message: "admin_billing_sync_failed", workspaceId }));
      return false;
    }
  }

  /** One provider change under the account lease, then the ordinary reconcile. */
  async function change(
    workspaceId: string,
    run: (renew: () => Promise<void>) => Promise<string>,
  ): Promise<AdminSubscriptionChange> {
    const subscriptionId = await withClaim(workspaceId, true, async (renew) => {
      // An interrupted plan change would be resumed over this one.
      if (await store.readConfirmingPlanChangeQuote(workspaceId)) throw new WorkspaceBillingError("plan_change_busy");
      return run(renew);
    });
    return { subscriptionId, synced: await sync(workspaceId) };
  }

  /** A scheduled change would undo a cancellation, so Narriflow's own schedule goes first. */
  async function releaseOwnSchedule(subscription: Stripe.Subscription, workspaceId: string) {
    const schedule = activeSchedule(subscription);
    if (!schedule) return;
    if (!ownsSchedule(schedule, workspaceId)) throw new StaffBillingError("staff_billing_schedule_conflict");
    await atStripe(() => releaseSchedule(stripe, schedule.id));
  }

  const listSubscriptions = async (customerId: string, expand?: string[]) =>
    (await atStripe(() => stripe.subscriptions.list({ customer: customerId, status: "all", limit: 20, ...(expand ? { expand } : {}) }))).data;

  function freePlanEnd(endsOn: string): number {
    const endsAt = Date.parse(`${endsOn}T23:59:59Z`);
    const now = clock.now();
    if (endsOn <= now.toISOString().slice(0, 10) || endsAt - now.getTime() > FREE_PLAN_MAX_DAYS * 86_400_000) {
      throw new StaffBillingError("staff_billing_end_date");
    }
    return Math.floor(endsAt / 1000);
  }

  /** Starts the client key of every Checkout slot this action takes. */
  const ownSlotKey = (auditEventId: string) => `complimentary-${auditEventId}-`;

  /**
   * Refuses a subscription that is not the free plan asked for, and cancels it so it cannot
   * charge. One whose end staff have since moved was made as asked.
   */
  async function requireAsRequested(subscription: Stripe.Subscription, endsAt: number) {
    const { status, trial_end: trialEnd, cancel_at: cancelAt, metadata } = subscription;
    if (status === "trialing" && cancelAt === trialEnd && (trialEnd === endsAt || metadata.endChangedBy)) return;
    if (hasEnded(subscription)) throw new StaffBillingError("staff_billing_subscription_ended");
    await stripe.subscriptions.cancel(subscription.id);
    throw new StaffBillingError("staff_billing_refused", "Stripe did not create the free plan as requested, so it was cancelled");
  }

  /** The Billing Account's one Checkout slot, so no Checkout can finish beside the free plan. */
  async function takeCheckoutSlot(input: {
    workspaceId: string;
    actorUserId: string;
    tier: PaidPricingTier;
    priceId: string;
    auditEventId: string;
  }): Promise<WorkspaceCheckoutAttempt> {
    const { workspaceId } = input;
    const ownKey = ownSlotKey(input.auditEventId);
    for (let pass = 0; pass < 3; pass += 1) {
      const prepared = await store.prepareCheckoutAttempt({
        workspaceId,
        actorUserId: input.actorUserId,
        clientIdempotencyKey: `${ownKey}${randomUUID()}`,
        targetTier: input.tier,
        interval: "monthly",
        catalogVersion: `complimentary:${input.tier}:${input.priceId}`,
        returnDestination: "admin:free-plan",
        now: clock.now(),
      });
      if (prepared.kind === "created") return prepared.attempt;
      const holder = prepared.attempt;
      if (!holder.providerSessionId) {
        // An earlier run of this action kept the slot because its outcome was unknown.
        const kept = holder.clientIdempotencyKey.startsWith(ownKey);
        if (!kept && clock.now().getTime() - holder.createdAt.getTime() < CHECKOUT_PREPARATION_WINDOW_MS) break;
        await store.releaseCheckoutSlot({ attemptId: holder.id, expectedSessionId: null, now: clock.now() });
        continue;
      }
      const session = await provider.retrieveCheckoutSession!(holder.providerSessionId);
      if (session.status === "expired" || session.paymentStatus === "failed") {
        await store.recordCheckoutState({
          workspaceId,
          sessionId: session.sessionId,
          providerAttemptId: session.attemptId,
          status: session.status,
          paymentStatus: session.paymentStatus,
          source: "reconciliation",
          wakeReconciliation: false,
          now: clock.now(),
        });
        continue;
      }
      // A finished Checkout frees the slot only once its subscription has verifiably ended.
      const current = await requireProjection(workspaceId);
      if (session.status !== "complete" || current.health === "activating" || !current.providerCustomerId) break;
      if ((await billing.readBillableSubscriptions(workspaceId, current.providerCustomerId)).length) {
        throw new StaffBillingError("staff_billing_subscribed");
      }
      await store.releaseCheckoutSlot({ attemptId: holder.id, expectedSessionId: holder.providerSessionId, now: clock.now() });
    }
    throw new StaffBillingError("staff_billing_checkout_open");
  }

  return {
    async reconcile(workspaceId: string): Promise<AdminReconcileResult> {
      const result = await billing.reconcileCurrentState(workspaceId);
      return {
        synced: result.kind === "reconciled",
        reason: result.kind === "unresolved" ? result.reason : null,
        plan: result.view.plan,
        health: result.view.health,
      };
    },

    async cancelAtPeriodEnd(input: { workspaceId: string; subscriptionId: string; auditEventId: string }) {
      return change(input.workspaceId, async (renew) => {
        const { subscription } = await requireSubscription(input.workspaceId, input.subscriptionId);
        if (hasEnded(subscription)) throw new StaffBillingError("staff_billing_subscription_ended");
        if (isFreePlan(subscription)) throw new StaffBillingError("staff_billing_free_plan");
        if (cancelsAtPeriodEnd(subscription)) return subscription.id;
        await renew();
        await releaseOwnSchedule(subscription, input.workspaceId);
        await atStripe(() =>
          stripe.subscriptions.update(subscription.id, { cancel_at_period_end: true }, { idempotencyKey: `narriflow_admin_cancel_${input.auditEventId}` }),
        );
        return subscription.id;
      });
    },

    async resume(input: { workspaceId: string; subscriptionId: string; auditEventId: string }) {
      return change(input.workspaceId, async (renew) => {
        const { projection, subscription } = await requireSubscription(input.workspaceId, input.subscriptionId);
        if (hasEnded(subscription)) throw new StaffBillingError("staff_billing_subscription_ended");
        if (isFreePlan(subscription)) throw new StaffBillingError("staff_billing_free_plan");
        if (projection.cancelAtPeriodEndRequested) throw new StaffBillingError("staff_billing_owner_deleted");
        if (projection.status === "closed") throw new StaffBillingError("staff_billing_workspace_unavailable");
        const byDate = !subscription.cancel_at_period_end && typeof subscription.cancel_at === "number";
        if (!subscription.cancel_at_period_end && !byDate) return subscription.id;
        await renew();
        await atStripe(() =>
          stripe.subscriptions.update(
            subscription.id,
            byDate ? { cancel_at: "" } : { cancel_at_period_end: false },
            { idempotencyKey: `narriflow_admin_resume_${input.auditEventId}` },
          ),
        );
        return subscription.id;
      });
    },

    async cancelNow(input: { workspaceId: string; subscriptionId: string; auditEventId: string }) {
      return change(input.workspaceId, async (renew) => {
        const { subscription } = await requireSubscription(input.workspaceId, input.subscriptionId);
        if (hasEnded(subscription)) return subscription.id;
        if (isFreePlan(subscription)) throw new StaffBillingError("staff_billing_free_plan");
        await renew();
        await releaseOwnSchedule(subscription, input.workspaceId);
        await atStripe(() =>
          stripe.subscriptions.cancel(subscription.id, { prorate: false, invoice_now: false }, { idempotencyKey: `narriflow_admin_cancel_now_${input.auditEventId}` }),
        );
        return subscription.id;
      });
    },

    /** Adds a coupon beside the discounts the subscription already has. */
    async applyCoupon(input: { workspaceId: string; subscriptionId: string; couponId: string; auditEventId: string }) {
      return change(input.workspaceId, async (renew) => {
        const { subscription } = await requireSubscription(input.workspaceId, input.subscriptionId);
        if (hasEnded(subscription)) throw new StaffBillingError("staff_billing_subscription_ended");
        if (isFreePlan(subscription)) throw new StaffBillingError("staff_billing_free_plan");
        const hasCoupon = (value: Stripe.Subscription) =>
          discountsOf(value).some((discount) => objectId(discount.source.coupon) === input.couponId);
        if (hasCoupon(subscription)) return subscription.id;
        const coupon = await atStripe(() => stripe.coupons.retrieve(input.couponId));
        if (!coupon.valid || (coupon.amount_off !== null && coupon.currency !== "usd")) {
          throw new StaffBillingError("staff_billing_coupon_invalid");
        }
        const kept = discountsOf(subscription).map((discount) => ({ discount: discount.id }));
        const key = { idempotencyKey: `narriflow_admin_coupon_${input.auditEventId}` };
        const schedule = activeSchedule(subscription);
        await renew();
        if (schedule) {
          // Each later phase carries its own discounts and would drop this one.
          if (!ownsSchedule(schedule, input.workspaceId)) throw new StaffBillingError("staff_billing_schedule_conflict");
          const currentStart = schedule.current_phase?.start_date ?? 0;
          const phases = schedule.phases
            .filter((phase) => phase.start_date >= currentStart)
            .map((phase, index) => ({
              ...preservePhase(phase),
              discounts: [
                ...(index === 0 ? kept : phase.discounts?.length ? discountParams(phase.discounts) : []),
                { coupon: input.couponId },
              ],
            }));
          await atStripe(() => stripe.subscriptionSchedules.update(schedule.id, { phases, proration_behavior: "none" }, key));
        } else {
          await atStripe(() =>
            stripe.subscriptions.update(subscription.id, { discounts: [...kept, { coupon: input.couponId }], proration_behavior: "none" }, key),
          );
        }
        const after = await atStripe(() => stripe.subscriptions.retrieve(subscription.id, { expand: ["discounts"] }));
        if (!hasCoupon(after)) throw new Error("Stripe did not add the coupon to the subscription");
        return subscription.id;
      });
    },

    async quotePlanChange(input: {
      workspaceId: string;
      actorUserId: string;
      auditEventId: string;
      tier: PaidPricingTier;
      interval: BillingInterval;
    }): Promise<AdminPlanQuote> {
      const { quote } = await billing.previewPlanChangeAsStaff({
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        clientIdempotencyKey: input.auditEventId,
        targetTier: input.tier,
        interval: input.interval,
      });
      return quote;
    },

    async confirmPlanChange(input: { workspaceId: string; actorUserId: string; quoteId: string }): Promise<AdminPlanChangeResult> {
      const { paymentUrl: _ownerOnly, ...result } = await billing.confirmPlanChangeAsStaff(input);
      return { ...result, synced: await sync(input.workspaceId) };
    },

    /** A trial on the paid price that is cancelled at its own end, so it can never charge. */
    async startFreePlan(input: {
      workspaceId: string;
      actorUserId: string;
      tier: PaidPricingTier;
      endsOn: string;
      auditEventId: string;
    }): Promise<AdminSubscriptionChange> {
      const { workspaceId, tier, auditEventId } = input;
      const endsAt = freePlanEnd(input.endsOn);
      const price = catalog.basePrices.find((candidate) => candidate.tier === tier && candidate.interval === "monthly");
      if (!price) throw new WorkspaceBillingError("price_not_configured");
      return change(workspaceId, async (renew) => {
        const projection = await requireProjection(workspaceId);
        if (projection.providerCustomerId) {
          const made = (await listSubscriptions(projection.providerCustomerId)).find(
            (subscription) => subscription.metadata.auditEventId === auditEventId,
          );
          if (made) {
            const releaseOwnSlot = () =>
              store.releaseCheckoutSlotOfKey({ workspaceId, clientKeyPrefix: ownSlotKey(auditEventId) });
            try {
              await requireAsRequested(made, endsAt);
            } catch (error) {
              if (isExpectedDomainFailure(error)) await releaseOwnSlot();
              throw error;
            }
            await releaseOwnSlot();
            return made.id;
          }
        }
        if (projection.status === "closed" || projection.status === "suspended") {
          throw new StaffBillingError("staff_billing_workspace_unavailable");
        }
        const attempt = await takeCheckoutSlot({ workspaceId, actorUserId: input.actorUserId, tier, priceId: price.priceId, auditEventId });
        const releaseSlot = () => store.releaseCheckoutSlot({ attemptId: attempt.id, expectedSessionId: null, now: clock.now() });
        const create = async () => {
          const customerId =
            (await requireProjection(workspaceId)).providerCustomerId ??
            (await billing.resolveCheckoutCustomer({ workspaceId, actorUserId: projection.ownerUserId, attempt }));
          if ((await billing.readBillableSubscriptions(workspaceId, customerId)).length) {
            throw new StaffBillingError("staff_billing_subscribed");
          }
          const metadata = { workspaceId, complimentary: "true" };
          await atStripe(() => stripe.customers.update(customerId, { metadata }));
          await renew();
          // Past the preparation window another request may take the slot.
          if (clock.now().getTime() - attempt.createdAt.getTime() >= CHECKOUT_PREPARATION_WINDOW_MS / 2) {
            throw new StaffBillingError("staff_billing_busy");
          }
          const subscription = await atStripe(() =>
            stripe.subscriptions.create(
              {
                customer: customerId,
                items: [{ price: price.priceId, quantity: 1 }],
                trial_end: endsAt,
                // A saved card would otherwise start billing when the trial ends.
                cancel_at: endsAt,
                trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
                proration_behavior: "none",
                metadata: { ...metadata, auditEventId },
              },
              { idempotencyKey: `narriflow_comp_create_${auditEventId}` },
            ),
          );
          await requireAsRequested(subscription, endsAt);
          return subscription.id;
        };
        let subscriptionId: string;
        try {
          subscriptionId = await create();
        } catch (error) {
          // After an unknown outcome the subscription may exist, so the slot stays with
          // this action until it runs again or the preparation window ends.
          if (isExpectedDomainFailure(error)) await releaseSlot();
          throw error;
        }
        await releaseSlot();
        return subscriptionId;
      });
    },

    async changeFreePlanEnd(input: { workspaceId: string; subscriptionId: string; endsOn: string; auditEventId: string }) {
      const endsAt = freePlanEnd(input.endsOn);
      return change(input.workspaceId, async (renew) => {
        const { projection, subscription } = await requireSubscription(input.workspaceId, input.subscriptionId);
        if (!isFreePlan(subscription)) throw new StaffBillingError("staff_billing_not_free_plan");
        if (projection.status === "closed") throw new StaffBillingError("staff_billing_workspace_unavailable");
        if (subscription.trial_end === endsAt && subscription.cancel_at === endsAt) return subscription.id;
        await renew();
        const updated = await atStripe(() =>
          stripe.subscriptions.update(
            subscription.id,
            // The marker tells a rerun of the start action that this end is staff's own.
            { trial_end: endsAt, cancel_at: endsAt, proration_behavior: "none", metadata: { endChangedBy: input.auditEventId } },
            { idempotencyKey: `narriflow_comp_end_date_${input.auditEventId}` },
          ),
        );
        if (updated.trial_end !== endsAt || updated.cancel_at !== endsAt) throw new Error("Stripe did not move the free plan's end date");
        return subscription.id;
      });
    },

    async endFreePlan(input: { workspaceId: string; subscriptionId: string; auditEventId: string }) {
      return change(input.workspaceId, async (renew) => {
        const { subscription } = await requireSubscription(input.workspaceId, input.subscriptionId);
        if (subscription.metadata.complimentary === "true" && hasEnded(subscription)) return subscription.id;
        if (!isFreePlan(subscription)) throw new StaffBillingError("staff_billing_not_free_plan");
        await renew();
        await atStripe(() =>
          stripe.subscriptions.cancel(subscription.id, { prorate: false, invoice_now: false }, { idempotencyKey: `narriflow_comp_cancel_${input.auditEventId}` }),
        );
        return subscription.id;
      });
    },

    async readSubscription(workspaceId: string): Promise<AdminLiveSubscription> {
      const { providerCustomerId } = await requireProjection(workspaceId);
      if (!providerCustomerId) return { subscription: null };
      const owned = (await listSubscriptions(providerCustomerId, ["data.schedule", "data.discounts.source.coupon"])).filter(
        (subscription) => subscription.metadata.workspaceId === workspaceId,
      );
      const subscription = owned.find((candidate) => !hasEnded(candidate)) ?? owned[0];
      if (!subscription) return { subscription: null };
      const schedule = typeof subscription.schedule === "object" ? subscription.schedule : null;
      return {
        subscription: {
          id: subscription.id,
          status: subscription.status,
          cancelAt: isoOrNull(subscription.cancel_at),
          cancelAtPeriodEnd: subscription.cancel_at_period_end || typeof subscription.cancel_at === "number",
          trialEndAt: isoOrNull(subscription.trial_end),
          complimentary: isFreePlan(subscription),
          scheduledChange: Boolean(
            schedule && schedule.status === "active" && schedule.phases.some((phase) => phase.start_date >= (schedule.current_phase?.end_date ?? Number.POSITIVE_INFINITY)),
          ),
          discounts: discountsOf(subscription).map((discount) => {
            const coupon = typeof discount.source.coupon === "object" ? discount.source.coupon : null;
            return {
              couponId: objectId(discount.source.coupon) ?? "",
              name: coupon?.name ?? null,
              percentOff: coupon?.percent_off ?? null,
              amountOffCents: coupon?.amount_off ?? null,
              duration: coupon?.duration ?? "once",
              endsAt: isoOrNull(discount.end),
            };
          }),
        },
      };
    },

    /**
     * One page, newest first, read live and mapped field by field: no card,
     * receipt or client secret leaves here. Stripe filters by customer, so a
     * cursor from elsewhere reads nobody else's payments.
     */
    async listPayments(workspaceId: string, { cursor, limit }: AdminPaymentsQuery): Promise<AdminPayments> {
      const { providerCustomerId } = await requireProjection(workspaceId);
      if (!providerCustomerId) return { items: [], nextCursor: null };
      const page = await atStripe(() =>
        stripe.charges.list({
          customer: providerCustomerId,
          limit,
          ...(cursor ? { starting_after: cursor } : {}),
          expand: ["data.refunds"],
        }),
      );
      return {
        nextCursor: page.has_more ? (page.data.at(-1)?.id ?? null) : null,
        items: page.data.map((charge) => ({
          id: charge.id,
          createdAt: new Date(charge.created * 1000).toISOString(),
          amountCents: charge.amount,
          currency: charge.currency,
          refundedCents: charge.amount_refunded,
          refundableCents: refundableCents(charge),
          status: charge.status,
          disputed: charge.disputed,
          refunds: (charge.refunds?.data ?? []).map((refund) => ({
            id: refund.id,
            amountCents: refund.amount,
            status: refund.status,
            createdAt: new Date(refund.created * 1000).toISOString(),
          })),
        })),
      };
    },

    /** A refund returns money and leaves the plan as it is. */
    async refund(input: {
      workspaceId: string;
      chargeId: string;
      amountCents: number;
      /** Already refunded, as the staff member saw it. */
      refundedCents: number;
      auditEventId: string;
    }): Promise<AdminRefundResult> {
      const { providerCustomerId } = await requireProjection(input.workspaceId);
      if (!providerCustomerId) throw new StaffBillingError("staff_billing_payment_missing");
      const answer = (refund: Stripe.Refund) => ({
        refundId: refund.id,
        amountCents: refund.amount,
        currency: refund.currency,
        status: refund.status,
      });
      // One refund at a time, so two staff cannot both act on the same amount.
      return withClaim(input.workspaceId, false, async (renew) => {
        const charge = await atStripe(() => stripe.charges.retrieve(input.chargeId));
        if (objectId(charge.customer) !== providerCustomerId) throw new StaffBillingError("staff_billing_payment_missing");
        // Before the amount checks: an earlier run's refund has already changed them.
        const made = (await atStripe(() => stripe.refunds.list({ charge: charge.id, limit: 100 }))).data.find(
          (refund) => refund.metadata?.auditEventId === input.auditEventId,
        );
        if (made) return answer(made);
        if (charge.amount_refunded !== input.refundedCents) throw new StaffBillingError("staff_billing_payment_changed");
        const refundable = refundableCents(charge);
        if (refundable === 0) throw new StaffBillingError("staff_billing_not_refundable");
        if (input.amountCents > refundable) throw new StaffBillingError("staff_billing_refund_amount");
        await renew();
        return answer(
          await atStripe(() =>
            stripe.refunds.create(
              { charge: charge.id, amount: input.amountCents, metadata: { workspaceId: input.workspaceId, auditEventId: input.auditEventId } },
              { idempotencyKey: `narriflow_admin_refund_${input.auditEventId}` },
            ),
          ),
        );
      });
    },
  };
}

function refundableCents(charge: Stripe.Charge): number {
  if (charge.status !== "succeeded" || !charge.captured || charge.disputed) return 0;
  return Math.max(0, charge.amount_captured - charge.amount_refunded);
}

export type StaffBilling = ReturnType<typeof createStaffBilling>;
