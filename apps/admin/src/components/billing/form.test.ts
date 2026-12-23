import { describe, expect, it } from "bun:test";
import { type BillingTarget, freePlanDateBounds, isDateWithin, parseDollars, subscriptionActions } from "./form";

const paid: BillingTarget = {
  workspaceId: "w",
  workspaceName: "Acme",
  subscriptionId: "sub_1",
  providerStatus: "active",
  cancelAtPeriodEnd: false,
  complimentary: false,
  endsAt: null,
};

describe("billing actions offered", () => {
  it("offers paid subscription changes and never a free plan beside a live one", () => {
    expect(subscriptionActions(paid)).toEqual(["change_plan", "apply_coupon", "cancel_at_period_end", "cancel_now"]);
  });

  it("offers undo instead of cancel or a plan change once cancellation is scheduled", () => {
    expect(subscriptionActions({ ...paid, cancelAtPeriodEnd: true })).toEqual(["apply_coupon", "resume", "cancel_now"]);
  });

  it("only moves or ends a free plan", () => {
    const free = { ...paid, providerStatus: "trialing", complimentary: true, cancelAtPeriodEnd: true };
    expect(subscriptionActions(free)).toEqual(["change_free_end", "end_free"]);
  });

  it("offers a free plan once nothing can bill", () => {
    for (const target of [
      { ...paid, subscriptionId: null, providerStatus: null },
      { ...paid, providerStatus: "canceled" },
    ]) {
      expect(subscriptionActions(target)).toEqual(["start_free"]);
    }
  });
});

describe("refund amount", () => {
  it("reads dollars as exact cents", () => {
    expect(parseDollars("19")).toBe(1900);
    expect(parseDollars(" 19.9 ")).toBe(1990);
    expect(parseDollars("0.29")).toBe(29);
  });

  it("refuses anything that is not a positive amount", () => {
    for (const value of ["", "0", "0.00", "-1", "1.005", "1,000", "1e3", "$5"]) expect(parseDollars(value)).toBeNull();
  });
});

describe("free plan end date", () => {
  it("runs from tomorrow to within two years", () => {
    const bounds = freePlanDateBounds(new Date("2026-12-22T23:00:00.000Z"));
    expect(bounds.min).toBe("2026-12-23");
    expect(isDateWithin("2026-12-22", bounds)).toBe(false);
    expect(isDateWithin(bounds.max, bounds)).toBe(true);
    expect(isDateWithin("2029-01-01", bounds)).toBe(false);
    expect(isDateWithin("", bounds)).toBe(false);
  });
});
