import { describe, expect, test } from "bun:test";
import type Stripe from "stripe";
import { createAdminCoupons } from "./coupons";

const NOW = new Date("2026-12-22T10:00:00.000Z");

const stripeCode = (patch: Record<string, unknown> = {}) => ({
  id: "promo_1",
  code: "LAUNCH",
  active: true,
  promotion: { type: "coupon", coupon: { id: "co_1", name: "Launch", percent_off: 20, duration: "once", valid: true } },
  times_redeemed: 0,
  max_redemptions: null,
  expires_at: null,
  restrictions: { first_time_transaction: false, minimum_amount: null },
  created: 1_700_000_000,
  metadata: {},
  ...patch,
});

function world(codes: ReturnType<typeof stripeCode>[] = []) {
  const creates: Array<{ name: string; params: unknown; key: string | undefined }> = [];
  const stripe = {
    coupons: {
      create: async (params: unknown, request: Stripe.RequestOptions) => {
        creates.push({ name: "coupon", params, key: request.idempotencyKey });
        return { id: "co_new" };
      },
      retrieve: async (id: string) => ({ id, valid: id !== "co_spent" }),
      del: async () => {
        throw Object.assign(new Error("No such coupon"), { code: "resource_missing" });
      },
    },
    promotionCodes: {
      list: async ({ code }: { code?: string }) => ({
        data: codes.filter((value) => !code || value.code === code),
        has_more: false,
      }),
      create: async (params: { code?: string }, request: Stripe.RequestOptions) => {
        creates.push({ name: "code", params, key: request.idempotencyKey });
        return { id: "promo_new", code: params.code ?? "GENERATED" };
      },
    },
  } as unknown as Stripe;
  return { coupons: createAdminCoupons(() => stripe, () => NOW), creates };
}

const coupon = {
  name: "Launch",
  discount: { type: "amount" as const, amountCents: 500 },
  duration: "once" as const,
  code: "LAUNCH",
  reason: "Launch week offer",
};

describe("admin coupons", () => {
  test("a taken code is refused before any coupon is made", async () => {
    const { coupons, creates } = world([stripeCode()]);

    await expect(coupons.createCoupon(coupon, "audit-1")).rejects.toMatchObject({ code: "staff_billing_code_taken" });
    expect(creates).toHaveLength(0);
  });

  test("creating takes every provider key from the audit event", async () => {
    const { coupons, creates } = world();

    expect(await coupons.createCoupon(coupon, "audit-1")).toEqual({ couponId: "co_new", code: "LAUNCH" });
    expect(creates.map((entry) => entry.key)).toEqual(["narriflow_coupon_audit-1", "narriflow_coupon_code_audit-1"]);
    expect(creates[0]!.params).toMatchObject({ amount_off: 500, currency: "usd" });
  });

  test("a spent coupon gets no new code, and an expiry date must be ahead", async () => {
    const { coupons, creates } = world();
    const code = { couponId: "co_spent", firstTimeOnly: false, reason: "Partner offer" };

    await expect(coupons.createCode(code, "audit-1")).rejects.toMatchObject({ code: "staff_billing_coupon_invalid" });
    await expect(coupons.createCode({ ...code, couponId: "co_1", expiresOn: "2026-12-21" }, "audit-2")).rejects.toMatchObject({
      code: "staff_billing_expiry_date",
    });
    expect(creates).toHaveLength(0);
  });

  test("a code past its limit reads as expired, not active", async () => {
    const { coupons } = world([stripeCode({ max_redemptions: 1, times_redeemed: 1 })]);

    const page = await coupons.listCodes({ limit: 25, sort: "createdAt:desc" });

    expect(page.items[0]).toMatchObject({ status: "expired", percentOff: 20, couponId: "co_1" });
  });

  test("deleting an already deleted coupon succeeds", async () => {
    expect(await world().coupons.deleteCoupon("co_1", "audit-1")).toEqual({ couponId: "co_1" });
  });
});
