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
    expect(ends("2026-12-25..2026-12-29")).toEqual([day(3), day(7)]);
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
