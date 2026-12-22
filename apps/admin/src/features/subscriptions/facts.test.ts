import { describe, expect, test } from "bun:test";
import { renewalNeedsCheck, renewalText, subscriptionState } from "./facts";

const healthy = { providerStatus: "active", health: "current", cancelAtPeriodEnd: false, complimentary: false };

describe("subscription state", () => {
  test("an ordinary subscription is quiet", () => {
    expect(subscriptionState(healthy)).toEqual({ tone: "neutral", label: "Active" });
  });

  test("a problem Narriflow recorded outranks Stripe's status", () => {
    expect(subscriptionState({ ...healthy, health: "attention_required" })?.label).toBe("Needs attention");
    expect(subscriptionState({ ...healthy, providerStatus: "past_due", health: "retrying" })?.label).toBe("Past due");
    expect(subscriptionState({ ...healthy, health: "payment_action_required" })?.label).toBe("Payment action required");
  });

  test("a scheduled cancellation shows while the subscription runs, not after", () => {
    expect(subscriptionState({ ...healthy, cancelAtPeriodEnd: true })?.label).toBe("Cancels");
    expect(subscriptionState({ ...healthy, providerStatus: "canceled", cancelAtPeriodEnd: true })?.label).toBe("Canceled");
  });
});

describe("renewal check", () => {
  const now = new Date("2026-12-23T00:00:00.000Z");
  const passed = { providerStatus: "active", endsAt: "2026-12-20T00:00:00.000Z", lastVerifiedAt: "2026-12-19T00:00:00.000Z" };

  test("a passed date with no newer read needs a look", () => {
    expect(renewalNeedsCheck(passed, now)).toBe(true);
    expect(renewalNeedsCheck({ ...passed, lastVerifiedAt: null }, now)).toBe(true);
  });

  test("a read since the date, a future date or an ended subscription does not", () => {
    expect(renewalNeedsCheck({ ...passed, lastVerifiedAt: "2026-12-21T00:00:00.000Z" }, now)).toBe(false);
    expect(renewalNeedsCheck({ ...passed, endsAt: "2026-12-30T00:00:00.000Z" }, now)).toBe(false);
    expect(renewalNeedsCheck({ ...passed, providerStatus: "canceled" }, now)).toBe(false);
  });
});

describe("renewal sentence", () => {
  const now = new Date("2026-12-23T00:00:00.000Z");
  const next = { providerStatus: "active", cancelAtPeriodEnd: false, complimentary: false, endsAt: "2027-01-07T00:00:00.000Z" };

  test("says whether the subscription goes on", () => {
    expect(renewalText(next, "Jan 7", now)).toBe("Renews Jan 7");
    expect(renewalText({ ...next, cancelAtPeriodEnd: true }, "Jan 7", now)).toBe("Cancels Jan 7");
    expect(renewalText({ ...next, providerStatus: "trialing", complimentary: true }, "Jan 7", now)).toBe("Free plan until Jan 7, then ends");
    expect(renewalText({ ...next, providerStatus: "canceled" }, "Dec 1", now)).toBe("Ended Dec 1");
  });

  test("never promises a renewal on a date that has passed", () => {
    expect(renewalText({ ...next, endsAt: "2026-12-20T00:00:00.000Z" }, "Dec 20", now)).toBe("Period ended Dec 20");
  });
});
