import { describe, expect, test } from "bun:test";
import { adminSubscriptionsListQuery } from "@narriflow/validators/admin/subscriptions";
import { estimatedMrrUsd, subscriptionFilters } from "./subscriptions";

describe("admin subscriptions", () => {
  test("revenue is counted only while Stripe is billing", () => {
    const input = { tier: "pro", interval: "monthly", seats: 0 };

    expect(estimatedMrrUsd({ ...input, providerStatus: "active" })).toBeGreaterThan(0);
    expect(estimatedMrrUsd({ ...input, providerStatus: "trialing" })).toBe(0);
    expect(estimatedMrrUsd({ ...input, providerStatus: "canceled" })).toBe(0);
  });

  test("ends soon means the next seven days, not the past", () => {
    const now = new Date("2026-12-22T00:00:00.000Z");
    const filters = subscriptionFilters(adminSubscriptionsListQuery.parse({ endsSoon: "true" }), now);

    expect(filters).toContainEqual({
      currentPeriodEndAt: { gte: now, lt: new Date("2026-12-29T00:00:00.000Z") },
    });
  });
});
