import { describe, expect, test } from "bun:test";
import { formatDateTime } from "./format";
import {
  billingStatusPresentation,
  billingViewChangesEntitlements,
  canStartBillingCheckout,
  cancelConsequences,
  shouldFocusBillingStatus,
  shouldShowSeatSyncStatus,
  upgradeBillingMode,
} from "./billing-view-model";

const base = {
  workspaceId: "018f5f6a-4c31-7c75-9a4f-8f74f977bc10",
  plan: "pro" as const,
  interval: "monthly" as const,
  status: "active" as const,
  workspaceAccessStatus: "active" as const,
  health: "current" as const,
  renewalOrEndAt: "2026-09-28T10:00:00.000Z",
  cancelAtPeriodEnd: false,
  planChange: null,
  graceDeadlineAt: null,
  lastSuccessfulSyncAt: "2026-08-28T10:00:00.000Z",
  desiredAdditionalSeats: 0,
  synchronizedAdditionalSeats: 0,
  actions: ["open_portal" as const],
};

describe("billing status presentation", () => {
  test("offers Checkout only when it is the single primary recovery path", () => {
    const free = { ...base, plan: "free" as const, actions: ["start_checkout" as const] };
    expect(
      canStartBillingCheckout({
        view: free,
        canManageBilling: true,
        isConfigured: true,
      }),
    ).toBe(true);
    expect(
      canStartBillingCheckout({
        view: { ...free, health: "retrying", actions: ["retry"] },
        canManageBilling: true,
        isConfigured: true,
      }),
    ).toBe(false);
    expect(
      canStartBillingCheckout({
        view: { ...free, health: "activating", actions: [] },
        canManageBilling: true,
        isConfigured: true,
      }),
    ).toBe(false);
    expect(
      canStartBillingCheckout({
        view: {
          ...free,
          workspaceAccessStatus: "restricted",
          actions: ["open_portal"],
        },
        canManageBilling: true,
        isConfigured: true,
      }),
    ).toBe(false);
  });

  test("uses durable health and access facts for recovery copy", () => {
    expect(
      billingStatusPresentation({ ...base, health: "activating" }),
    ).toMatchObject({
      headline: "Activating your plan",
      body: expect.stringContaining("leave this page"),
      live: "polite",
    });
    expect(
      billingStatusPresentation({ ...base, health: "retrying" }),
    ).toMatchObject({
      headline: "Billing sync delayed",
      body: expect.stringContaining("verified access is unchanged"),
    });
    expect(
      billingStatusPresentation({
        ...base,
        health: "payment_action_required",
        status: "payment_past_due",
        graceDeadlineAt: "2026-09-04T10:00:00.000Z",
      }),
    ).toMatchObject({
      headline: "Payment action required",
      body: "We couldn't charge your card. Update your payment method by Sep 4, 2026 UTC to keep your Pro plan. After that your workspace moves to Free and your projects expire on Oct 2, 2026 UTC.",
      dateLabel: "Recovery deadline",
      primaryAction: "open_portal",
    });
    // Reconciliation keeps this health after the grace ended and the Workspace moved to Free.
    expect(
      billingStatusPresentation({
        ...base,
        health: "payment_action_required",
        status: "payment_past_due",
        plan: "free",
        graceDeadlineAt: "2026-09-04T10:00:00.000Z",
      }),
    ).toMatchObject({
      headline: "Payment action required",
      body: "We couldn't charge your card, so your workspace moved to Free on Sep 4, 2026 UTC. Projects from your paid plan expire on Oct 2, 2026 UTC. Subscribe again before then to keep them.",
      dateLabel: "Projects expire",
      dateValue: formatDateTime("2026-10-02T10:00:00.000Z"),
    });
    expect(
      billingStatusPresentation({ ...base, cancelAtPeriodEnd: true }),
    ).toMatchObject({
      headline: "Cancellation scheduled",
      body: expect.stringContaining(
        "Your plan ends on Sep 28, 2026 UTC. Projects from this plan stay until Oct 26, 2026 UTC.",
      ),
    });
    expect(
      billingStatusPresentation({
        ...base,
        workspaceAccessStatus: "restricted",
        plan: "free",
      }),
    ).toMatchObject({
      headline: "Workspace access is restricted",
      body: "This plan doesn't include team members. Remove them or upgrade to Business to keep working. You can still view and download everything.",
    });
    expect(
      billingStatusPresentation({ ...base, health: "attention_required" }),
    ).toMatchObject({
      headline: "Billing needs attention",
      body: expect.not.stringContaining("conflict"),
    });
  });

  test("a free plan ends on a date, and offers nothing to reverse or repair", () => {
    const free = { ...base, status: "trial" as const, cancelAtPeriodEnd: true, complimentary: true, actions: [] };
    const presentation = billingStatusPresentation(free);
    expect(presentation).toMatchObject({
      headline: "Free Pro plan from Narriflow",
      dateLabel: "Access ends",
      primaryAction: null,
    });
    expect(presentation.body).toContain("ends on Sep 28, 2026 UTC and does not renew");
    expect(presentation.body).not.toContain("billing portal");
    expect(
      shouldShowSeatSyncStatus({ ...free, plan: "business", desiredAdditionalSeats: 1 }, "owner"),
    ).toBe(false);
  });

  test("limits paid-seat synchronization copy to Business owners", () => {
    const delayed = {
      ...base,
      plan: "business" as const,
      desiredAdditionalSeats: 2,
      synchronizedAdditionalSeats: 1,
    };
    expect(shouldShowSeatSyncStatus(delayed, "owner")).toBe(true);
    expect(
      shouldShowSeatSyncStatus({ ...delayed, plan: "pro" }, "owner"),
    ).toBe(false);
    expect(shouldShowSeatSyncStatus(delayed, "admin")).toBe(false);
  });

  test("moves focus only for activation completion or a new restriction", () => {
    expect(
      shouldFocusBillingStatus(
        { health: "activating", workspaceAccessStatus: "active" },
        { health: "current", workspaceAccessStatus: "active" },
      ),
    ).toBe(true);
    expect(
      shouldFocusBillingStatus(
        { health: "current", workspaceAccessStatus: "active" },
        { health: "current", workspaceAccessStatus: "restricted" },
      ),
    ).toBe(true);
    expect(
      shouldFocusBillingStatus(
        { health: "retrying", workspaceAccessStatus: "active" },
        { health: "retrying", workspaceAccessStatus: "active" },
      ),
    ).toBe(false);
  });
});

describe("upgradeBillingMode", () => {
  test("a first subscription chooses an interval for Checkout", () => {
    expect(upgradeBillingMode({ ...base, plan: "free", actions: ["start_checkout"] })).toBe("checkout");
  });

  test("a current paid subscription reviews a plan change in billing", () => {
    expect(upgradeBillingMode(base)).toBe("change_plan");
  });

  test("portal access for repair or recovery goes to the billing page", () => {
    expect(upgradeBillingMode({ ...base, plan: "free", workspaceAccessStatus: "restricted" })).toBe("billing");
    expect(upgradeBillingMode({ ...base, health: "attention_required", actions: ["open_portal", "contact_support"] })).toBe("billing");
    expect(upgradeBillingMode({ ...base, plan: "free" })).toBe("billing");
    expect(upgradeBillingMode({ ...base, health: "activating", actions: [] })).toBe("billing");
  });
});

describe("billingViewChangesEntitlements", () => {
  test("is false for the first view and for a view that only finished settling", () => {
    expect(billingViewChangesEntitlements(undefined, base)).toBe(false);
    expect(
      billingViewChangesEntitlements(
        { ...base, health: "activating" },
        { ...base, health: "current", lastSuccessfulSyncAt: "2026-08-29T10:00:00.000Z" },
      ),
    ).toBe(false);
  });

  test("is true when the verified plan, access, status or seats move", () => {
    expect(billingViewChangesEntitlements(base, { ...base, plan: "business" })).toBe(true);
    expect(billingViewChangesEntitlements(base, { ...base, interval: "annual" })).toBe(true);
    expect(billingViewChangesEntitlements(base, { ...base, workspaceAccessStatus: "restricted" })).toBe(true);
    expect(billingViewChangesEntitlements(base, { ...base, status: "payment_failed" })).toBe(true);
    expect(billingViewChangesEntitlements(base, { ...base, synchronizedAdditionalSeats: 2 })).toBe(true);
  });
});

describe("cancel consequences", () => {
  test("names the end date and the project deadline for a healthy paid plan", () => {
    expect(cancelConsequences(base)).toBe(
      "Your Pro plan stays active until Sep 28, 2026 UTC. After that your workspace moves to Free. Projects from this plan stay until Oct 26, 2026 UTC, then expire. Your brand kits and connected accounts are kept. Your Asset library becomes read-only. Your files are kept and clips that already use them keep working. The Free plan can't edit or apply brand kits, so they stay locked, and features it doesn't include stop working, until you subscribe again. Posts scheduled after Sep 28, 2026 UTC won't be sent. Subscribe again before Oct 26, 2026 UTC to keep these projects.",
    );
  });

  test("a plan without the Asset Library keeps its files and gets no read-only line; nothing promises every clip exports", () => {
    const creator = cancelConsequences({ ...base, plan: "creator" })!;
    expect(creator).toContain("Your brand kits, Asset library files and connected accounts are kept.");
    expect(creator).not.toContain("read-only");
    for (const note of [creator, cancelConsequences(base)!, cancelConsequences({ ...base, plan: "business" })!]) {
      expect(note).not.toMatch(/still export/i);
      // The Free plan's lost features (Scenes among them) follow the library line, so they qualify it.
      expect(note.indexOf("features it doesn't include stop working")).toBeGreaterThan(note.indexOf("are kept"));
    }
  });

  test("says nothing when the plan is Free, already ending, in trial or unhealthy", () => {
    for (const view of [
      { ...base, plan: "free" as const },
      { ...base, cancelAtPeriodEnd: true },
      { ...base, status: "trial" as const },
      { ...base, health: "retrying" as const },
      { ...base, renewalOrEndAt: null },
    ]) expect(cancelConsequences(view)).toBeNull();
  });
});
