import { describe, expect, test } from "bun:test";
import type Stripe from "stripe";
import { createWorkspaceBillingStripeContractHarness } from "./billing.service";
import { createInMemoryWorkspaceBillingStore } from "./workspace-billing.memory-store-test-support";
import {
  createBillingCatalog,
  createWorkspaceBillingModule,
  type WorkspaceBillingProvider,
} from "./workspace-billing.service";
import { createStaffBilling } from "./workspace-billing-staff";

const WORKSPACE = "workspace-1";
const CUSTOMER = "cus_1";
const NOW = new Date("2026-12-22T10:00:00.000Z");
const PERIOD_END = Math.floor(Date.parse("2027-01-22T10:00:00.000Z") / 1000);

const catalog = createBillingCatalog({
  basePrices: (["creator", "pro", "business"] as const).flatMap((tier) =>
    (["monthly", "annual"] as const).map((interval) => ({ priceId: `price_${tier}_${interval}`, tier, interval })),
  ),
  seatPrices: (["monthly", "annual"] as const).map((interval) => ({ priceId: `price_seat_${interval}`, interval })),
  worker: { leaseMs: 60_000, providerDeadlineMs: 10_000, providerCallBudget: 4 },
});

interface FakeSubscription {
  id: string;
  customer: string;
  status: string;
  metadata: Record<string, string>;
  cancel_at: number | null;
  cancel_at_period_end: boolean;
  trial_end: number | null;
  schedule: null;
  discounts: Array<{ id: string; source: { coupon: string }; end: number | null }>;
  items: { data: Array<{ id: string; price: { id: string }; quantity: number; current_period_end: number }> };
}

function paidSubscription(patch: Partial<FakeSubscription> = {}): FakeSubscription {
  return {
    id: "sub_paid",
    customer: CUSTOMER,
    status: "active",
    metadata: { workspaceId: WORKSPACE },
    cancel_at: null,
    cancel_at_period_end: false,
    trial_end: null,
    schedule: null,
    discounts: [],
    items: { data: [{ id: "si_1", price: { id: "price_pro_monthly" }, quantity: 1, current_period_end: PERIOD_END }] },
    ...patch,
  };
}

/** Just enough of Stripe for staff commands, with the same data behind the reconcile. */
function world(options: { subscriptions?: FakeSubscription[]; customerId?: string | null } = {}) {
  const subscriptions = new Map((options.subscriptions ?? []).map((value) => [value.id, value]));
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const refunds: Array<{ id: string; charge: string; amount: number; currency: string; status: string; metadata: Record<string, string> }> = [];
  const charges = new Map(
    [
      { id: "ch_mine", customer: CUSTOMER },
      { id: "ch_other", customer: "cus_other" },
    ].map((charge) => [
      charge.id,
      { ...charge, status: "succeeded", captured: true, disputed: false, amount_captured: 2_900, amount_refunded: 0 },
    ]),
  );
  const call = <T>(name: string, args: unknown[], value: T) => {
    calls.push({ name, args });
    return Promise.resolve(value);
  };
  const find = (id: string) => subscriptions.get(id) as FakeSubscription;

  const stripe = {
    subscriptions: {
      retrieve: (id: string) => call("subscriptions.retrieve", [id], find(id)),
      list: ({ customer }: { customer: string }) =>
        call("subscriptions.list", [customer], {
          data: [...subscriptions.values()].filter((value) => value.customer === customer),
        }),
      create: (params: Record<string, never>, request: unknown) => {
        const input = params as unknown as { customer: string; trial_end: number; cancel_at: number; metadata: Record<string, string> };
        const created = paidSubscription({
          id: `sub_free_${subscriptions.size + 1}`,
          customer: input.customer,
          status: "trialing",
          metadata: input.metadata,
          cancel_at: input.cancel_at,
          trial_end: input.trial_end,
          items: { data: [{ id: "si_free", price: { id: "price_pro_monthly" }, quantity: 1, current_period_end: input.trial_end }] },
        });
        subscriptions.set(created.id, created);
        return call("subscriptions.create", [params, request], created);
      },
      update: (id: string, params: Record<string, unknown>, request: unknown) => {
        const value = find(id);
        if (params.metadata) value.metadata = { ...value.metadata, ...(params.metadata as Record<string, string>) };
        if (params.cancel_at_period_end !== undefined) value.cancel_at_period_end = params.cancel_at_period_end as boolean;
        if (params.cancel_at !== undefined) value.cancel_at = params.cancel_at === "" ? null : (params.cancel_at as number);
        if (params.trial_end !== undefined) value.trial_end = params.trial_end as number;
        if (params.discounts) {
          value.discounts = (params.discounts as Array<{ discount?: string; coupon?: string }>).map((entry, index) => {
            const kept = value.discounts.find((discount) => discount.id === entry.discount);
            return kept ?? { id: `di_new_${index}`, source: { coupon: entry.coupon as string }, end: null };
          });
        }
        return call("subscriptions.update", [id, params, request], value);
      },
      cancel: (id: string) => {
        find(id).status = "canceled";
        return call("subscriptions.cancel", [id], find(id));
      },
    },
    customers: { update: (id: string, params: unknown) => call("customers.update", [id, params], {}) },
    coupons: { retrieve: (id: string) => call("coupons.retrieve", [id], { id, valid: true, amount_off: null }) },
    charges: {
      retrieve: (id: string) => call("charges.retrieve", [id], charges.get(id)),
      // The one charge a page holds, with more behind it.
      list: (params: { customer: string }) =>
        call("charges.list", [params], {
          data: [...charges.values()]
            .filter((charge) => charge.customer === params.customer)
            .map((charge) => ({ ...charge, created: 0, amount: 2_900, currency: "usd" })),
          has_more: true,
        }),
    },
    refunds: {
      list: ({ charge }: { charge: string }) =>
        call("refunds.list", [charge], { data: refunds.filter((refund) => refund.charge === charge) }),
      create: (params: { charge: string; amount: number; metadata: Record<string, string> }, request: unknown) => {
        const refund = { id: `re_${refunds.length + 1}`, currency: "usd", status: "succeeded", ...params };
        refunds.push(refund);
        (charges.get(params.charge) as { amount_refunded: number }).amount_refunded += params.amount;
        return call("refunds.create", [params, request], refund);
      },
    },
  } as unknown as Stripe;

  const store = createInMemoryWorkspaceBillingStore([
    {
      workspaceId: WORKSPACE,
      personal: true,
      hasNonOwnerMembers: false,
      pricingTier: "free",
      status: "active",
      providerCustomerId: options.customerId === undefined ? CUSTOMER : options.customerId,
      ownerUserId: "owner-1",
    },
  ]);
  const at = (seconds: number | null) => (seconds === null ? null : new Date(seconds * 1000));
  const provider: WorkspaceBillingProvider = {
    verifyDelivery: (eventId) => ({
      eventId,
      eventType: "customer.subscription.updated",
      providerCreatedAt: NOW,
      liveMode: false,
      apiVersion: null,
      customerId: CUSTOMER,
      subscriptionId: "sub_paid",
      checkoutSessionId: null,
      workspaceHint: WORKSPACE,
    }),
    retrieveCurrentState: async (customerId) => ({
      customerId,
      ownership: { kind: "verified", workspaceId: WORKSPACE },
      subscriptions: [...subscriptions.values()]
        .filter((value) => value.customer === customerId)
        .map((value) => ({
          id: value.id,
          status: value.status,
          items: value.items.data.map((item) => ({ id: item.id, priceId: item.price.id, quantity: item.quantity })),
          createdAt: NOW,
          effectiveAt: NOW,
          currentPeriodEnd: at(value.items.data[0]!.current_period_end),
          trialEnd: at(value.trial_end),
          cancelAtPeriodEnd: value.cancel_at_period_end || value.cancel_at !== null,
          cancelAt: at(value.cancel_at),
          complimentary: value.metadata.complimentary === "true" && value.status === "trialing",
        })),
    }),
    findCustomersByWorkspace: async () => [],
    createCustomer: async () => ({ customerId: CUSTOMER }),
    createCheckoutSession: async () => {
      throw new Error("not used");
    },
    retrieveCheckoutSession: async () => {
      throw new Error("not used");
    },
    createPortalSession: async () => ({ url: "https://billing.stripe.test/portal" }),
    endFreePlanAtTrialEnd: createWorkspaceBillingStripeContractHarness().providerWith({ stripe, catalog })
      .endFreePlanAtTrialEnd,
  };
  const clock = { now: () => NOW };
  const billing = createWorkspaceBillingModule({
    catalog,
    store,
    provider,
    clock,
    diagnostics: { record: () => undefined },
    wait: async () => undefined,
  });
  const staff = createStaffBilling({ stripe, billing, catalog, store, provider, clock, wait: async () => undefined });
  const made = (name: string) => calls.filter((entry) => entry.name === name);
  return { staff, billing, store, stripe, provider, made, subscriptions };
}

const freePlan = (auditEventId: string, endsOn = "2027-02-01") => ({
  workspaceId: WORKSPACE,
  actorUserId: "staff-1",
  tier: "pro" as const,
  endsOn,
  auditEventId,
});

/** What the owner's Checkout would find in the Billing Account's one slot. */
const checkout = (store: ReturnType<typeof world>["store"]) =>
  store.prepareCheckoutAttempt({
    workspaceId: WORKSPACE,
    actorUserId: "owner-1",
    clientIdempotencyKey: "owner-checkout",
    targetTier: "pro",
    interval: "monthly",
    catalogVersion: "pro:monthly:price_pro_monthly",
    returnDestination: "/billing",
    now: NOW,
  });

describe("free plan", () => {
  test("is a trial that cancels at its own end, and grants the plan through reconciliation", async () => {
    const { staff, store, made } = world({ customerId: null });

    const result = await staff.startFreePlan(freePlan("audit-1"));

    expect(result.synced).toBe(true);
    const [params, request] = made("subscriptions.create")[0]!.args as [Record<string, unknown>, { idempotencyKey: string }];
    const endsAt = Date.parse("2027-02-01T23:59:59Z") / 1000;
    expect(params).toMatchObject({
      customer: CUSTOMER,
      trial_end: endsAt,
      cancel_at: endsAt,
      trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
      metadata: { workspaceId: WORKSPACE, complimentary: "true", auditEventId: "audit-1" },
    });
    expect(request.idempotencyKey).toBe("narriflow_comp_create_audit-1");
    expect((await store.readProjection(WORKSPACE))?.pricingTier).toBe("pro");
  });

  test("is not made twice by a rerun, and refuses a second subscription", async () => {
    const { staff, made } = world({ customerId: null });
    const first = await staff.startFreePlan(freePlan("audit-1"));

    expect((await staff.startFreePlan(freePlan("audit-1"))).subscriptionId).toBe(first.subscriptionId);
    await expect(staff.startFreePlan(freePlan("audit-2"))).rejects.toMatchObject({ code: "staff_billing_subscribed" });
    expect(made("subscriptions.create")).toHaveLength(1);
  });

  test("an unknown outcome keeps the Checkout slot, and the same action finishes with one subscription", async () => {
    for (const reachedStripe of [true, false]) {
      const { staff, store, stripe, subscriptions } = world({ customerId: null });
      const create = stripe.subscriptions.create.bind(stripe.subscriptions) as (...args: unknown[]) => Promise<unknown>;
      let lost = true;
      stripe.subscriptions.create = (async (...args: unknown[]) => {
        if (!lost) return create(...args);
        lost = false;
        if (reachedStripe) await create(...args);
        throw new Error("socket hang up");
      }) as unknown as typeof stripe.subscriptions.create;

      await expect(staff.startFreePlan(freePlan("audit-1"))).rejects.toThrow("socket hang up");
      expect((await checkout(store)).kind).toBe("held");

      await staff.startFreePlan(freePlan("audit-1"));
      expect(subscriptions.size).toBe(1);
      expect((await checkout(store)).kind).toBe("created");
    }
  });

  test("a rerun cancels a plan it finds that is not the one asked for", async () => {
    const { staff, subscriptions, made } = world({ customerId: null });
    const { subscriptionId } = await staff.startFreePlan(freePlan("audit-1"));
    subscriptions.get(subscriptionId)!.cancel_at = null;

    await expect(staff.startFreePlan(freePlan("audit-1"))).rejects.toMatchObject({ code: "staff_billing_refused" });
    expect(subscriptions.get(subscriptionId)!.status).toBe("canceled");
    await expect(staff.startFreePlan(freePlan("audit-1"))).rejects.toMatchObject({
      code: "staff_billing_subscription_ended",
    });
    expect(made("subscriptions.cancel")).toHaveLength(1);
  });

  test("a rerun keeps a plan whose end staff have moved since", async () => {
    const { staff, made } = world({ customerId: null });
    const { subscriptionId } = await staff.startFreePlan(freePlan("audit-1"));
    await staff.changeFreePlanEnd({ workspaceId: WORKSPACE, subscriptionId, endsOn: "2027-03-01", auditEventId: "audit-2" });

    expect((await staff.startFreePlan(freePlan("audit-1"))).subscriptionId).toBe(subscriptionId);
    expect(made("subscriptions.cancel")).toHaveLength(0);
  });

  test("a refusal by Stripe frees the Checkout slot", async () => {
    const { staff, store, stripe } = world({ customerId: null });
    stripe.subscriptions.create = (async () => {
      throw Object.assign(new Error("No such price"), { type: "StripeInvalidRequestError" });
    }) as unknown as typeof stripe.subscriptions.create;

    await expect(staff.startFreePlan(freePlan("audit-1"))).rejects.toMatchObject({ code: "staff_billing_refused" });
    expect((await checkout(store)).kind).toBe("created");
  });

  test("refuses a paying customer and an end date that has passed", async () => {
    const { staff, made } = world({ subscriptions: [paidSubscription()] });

    await expect(staff.startFreePlan(freePlan("audit-1"))).rejects.toMatchObject({ code: "staff_billing_subscribed" });
    await expect(staff.startFreePlan(freePlan("audit-2", "2026-12-22"))).rejects.toMatchObject({
      code: "staff_billing_end_date",
    });
    expect(made("subscriptions.create")).toHaveLength(0);
  });

  test("cannot be turned into a paid one by the customer or by the paid-plan commands", async () => {
    const { staff, billing } = world({ customerId: null });
    const { subscriptionId } = await staff.startFreePlan(freePlan("audit-1"));
    const target = { workspaceId: WORKSPACE, subscriptionId, auditEventId: "audit-3" };

    await expect(staff.resume(target)).rejects.toMatchObject({ code: "staff_billing_free_plan" });
    await expect(staff.cancelAtPeriodEnd(target)).rejects.toMatchObject({ code: "staff_billing_free_plan" });
    await expect(staff.cancelNow(target)).rejects.toMatchObject({ code: "staff_billing_free_plan" });
    await expect(billing.openPortal({ workspaceId: WORKSPACE, actorUserId: "owner-1", returnUrl: "https://app.test" }))
      .rejects.toMatchObject({ code: "billing_complimentary" });
  });

  test("gets its end back when an earlier portal session removes it, every time", async () => {
    const { staff, billing, subscriptions, made } = world({ customerId: null });
    const { subscriptionId } = await staff.startFreePlan(freePlan("audit-1"));
    const subscription = subscriptions.get(subscriptionId)!;

    await billing.reconcileCurrentState(WORKSPACE);
    expect(made("subscriptions.update")).toHaveLength(0);

    for (const removed of [null, subscription.trial_end! + 86_400]) {
      subscription.cancel_at = removed;
      await billing.reconcileCurrentState(WORKSPACE);
      expect(subscription.cancel_at).toBe(subscription.trial_end);
    }
    const keys = made("subscriptions.update").map((entry) => (entry.args[2] as { idempotencyKey: string }).idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(key).toContain(`${subscriptionId}-${subscription.trial_end}`);
  });

  test.each([
    ["writes nothing over an extension that set both ends", true, 0],
    ["writes the new end when the extension left the cancellation off", false, 1],
  ])("an end repair %s", async (_name, extensionSetsCancel, updates) => {
    const { staff, billing, provider, subscriptions, made } = world({ customerId: null });
    const { subscriptionId } = await staff.startFreePlan(freePlan("audit-1"));
    const subscription = subscriptions.get(subscriptionId)!;
    const extended = subscription.trial_end! + 30 * 86_400;
    subscription.cancel_at = null;
    const read = provider.retrieveCurrentState;
    provider.retrieveCurrentState = async (...args) => {
      const stale = await read(...args);
      subscription.trial_end = extended;
      if (extensionSetsCancel) subscription.cancel_at = extended;
      return stale;
    };
    await billing.reconcileCurrentState(WORKSPACE);

    expect(subscription.trial_end).toBe(extended);
    expect(subscription.cancel_at).toBe(extended);
    expect(made("subscriptions.update")).toHaveLength(updates);
  });

  test("ends early, and a rerun finds it already ended", async () => {
    const { staff, store, made } = world({ customerId: null });
    const { subscriptionId } = await staff.startFreePlan(freePlan("audit-1"));
    const target = { workspaceId: WORKSPACE, subscriptionId, auditEventId: "audit-4" };

    await staff.endFreePlan(target);
    await staff.endFreePlan(target);

    expect(made("subscriptions.cancel")).toHaveLength(1);
    expect((await store.readProjection(WORKSPACE))?.pricingTier).toBe("free");
  });
});

describe("paid subscription commands", () => {
  const target = { workspaceId: WORKSPACE, subscriptionId: "sub_paid", auditEventId: "audit-1" };

  test("schedules a cancellation and takes it back", async () => {
    const { staff, subscriptions } = world({ subscriptions: [paidSubscription()] });

    await staff.cancelAtPeriodEnd(target);
    expect(subscriptions.get("sub_paid")?.cancel_at_period_end).toBe(true);

    await staff.resume({ ...target, auditEventId: "audit-2" });
    expect(subscriptions.get("sub_paid")?.cancel_at_period_end).toBe(false);
  });

  test("refuses a subscription that belongs to another workspace", async () => {
    const { staff, made } = world({
      subscriptions: [paidSubscription({ metadata: { workspaceId: "workspace-2" } })],
    });

    await expect(staff.cancelNow(target)).rejects.toMatchObject({ code: "staff_billing_subscription_mismatch" });
    expect(made("subscriptions.cancel")).toHaveLength(0);
  });

  test("adds a coupon beside the discounts already there, once", async () => {
    const { staff, subscriptions, made } = world({
      subscriptions: [paidSubscription({ discounts: [{ id: "di_old", source: { coupon: "old" }, end: null }] })],
    });

    await staff.applyCoupon({ ...target, couponId: "launch" });
    await staff.applyCoupon({ ...target, couponId: "launch" });

    expect(subscriptions.get("sub_paid")?.discounts.map((discount) => discount.source.coupon)).toEqual(["old", "launch"]);
    expect(made("subscriptions.update")).toHaveLength(1);
  });
});

describe("the account claim", () => {
  const target = { workspaceId: WORKSPACE, subscriptionId: "sub_paid", auditEventId: "audit-1" };

  test("still refuses a second command after a webhook queues a reconcile mid-command", async () => {
    const { staff, billing, stripe, made } = world({ subscriptions: [paidSubscription()] });
    const update = stripe.subscriptions.update.bind(stripe.subscriptions);
    const second: Array<Promise<unknown>> = [];
    let reconciled: unknown;
    stripe.subscriptions.update = (async (...args: Parameters<typeof update>) => {
      // Between the command's renew and its Stripe change.
      await billing.acceptStripeDelivery("evt_1", "signature");
      reconciled = await billing.reconcileCurrentState(WORKSPACE);
      second.push(staff.cancelNow({ ...target, auditEventId: "audit-2" }).catch((error: unknown) => error));
      await second[0];
      return update(...args);
    }) as typeof stripe.subscriptions.update;

    await staff.cancelAtPeriodEnd(target);

    expect(reconciled).toMatchObject({ kind: "unresolved", reason: "reconciliation_in_progress" });
    expect(await second[0]).toMatchObject({ code: "plan_change_busy" });
    expect(made("subscriptions.cancel")).toHaveLength(0);
    // Released, the account reconciles again at once.
    expect(await billing.reconcileCurrentState(WORKSPACE)).toMatchObject({ kind: "reconciled" });
  });
});

describe("payments", () => {
  test("are read a page at a time, the next one after the last payment's ID", async () => {
    const { staff, made } = world();

    const page = await staff.listPayments(WORKSPACE, { limit: 25, cursor: "ch_before" });

    expect(page).toMatchObject({ nextCursor: "ch_mine", items: [{ id: "ch_mine" }] });
    expect(made("charges.list")[0]?.args[0]).toMatchObject({ customer: CUSTOMER, limit: 25, starting_after: "ch_before" });
  });
});

describe("refund", () => {
  const refund = (amountCents: number, auditEventId: string, { chargeId = "ch_mine", refundedCents = 0 } = {}) => ({
    workspaceId: WORKSPACE,
    chargeId,
    amountCents,
    refundedCents,
    auditEventId,
  });

  test("never refunds another customer's payment", async () => {
    const { staff, made } = world();

    await expect(staff.refund(refund(100, "audit-1", { chargeId: "ch_other" }))).rejects.toMatchObject({
      code: "staff_billing_payment_missing",
    });
    expect(made("refunds.create")).toHaveLength(0);
  });

  test("is capped at what is left, with a key from the audit event", async () => {
    const { staff, made } = world();

    await staff.refund(refund(2_000, "audit-1"));
    await expect(staff.refund(refund(901, "audit-2", { refundedCents: 2_000 }))).rejects.toMatchObject({
      code: "staff_billing_refund_amount",
    });
    await staff.refund(refund(900, "audit-3", { refundedCents: 2_000 }));
    await expect(staff.refund(refund(1, "audit-4", { refundedCents: 2_900 }))).rejects.toMatchObject({
      code: "staff_billing_not_refundable",
    });

    expect(made("refunds.create").map((entry) => (entry.args[1] as { idempotencyKey: string }).idempotencyKey)).toEqual([
      "narriflow_admin_refund_audit-1",
      "narriflow_admin_refund_audit-3",
    ]);
  });

  test("refuses when the payment was refunded after the screen was loaded", async () => {
    const { staff, made } = world();

    const both = await Promise.all(
      ["audit-1", "audit-2"].map((id) => staff.refund(refund(1_000, id)).then(() => "refunded", (error) => error.code)),
    );

    expect(both.filter((outcome) => outcome === "refunded")).toHaveLength(1);
    await expect(staff.refund(refund(1_000, "audit-3"))).rejects.toMatchObject({ code: "staff_billing_payment_changed" });
    expect(made("refunds.create")).toHaveLength(1);
  });

  test("returns the first refund to a rerun, even when nothing is left", async () => {
    const { staff, made } = world();
    const first = await staff.refund(refund(2_900, "audit-1"));

    expect(await staff.refund(refund(2_900, "audit-1"))).toEqual(first);
    expect(made("refunds.create")).toHaveLength(1);
  });
});
