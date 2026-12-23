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
  const known = new Set(["co_1", "co_spent"]);
  const stripe = {
    coupons: {
      create: async (params: { id: string }, request: Stripe.RequestOptions) => {
        creates.push({ name: "coupon", params, key: request.idempotencyKey });
        known.add(params.id);
        return { id: params.id };
      },
      retrieve: async (id: string) => {
        if (!known.has(id)) throw Object.assign(new Error("No such coupon"), { code: "resource_missing" });
        return { id, valid: id !== "co_spent" };
      },
      del: async () => {
        throw Object.assign(new Error("No such coupon"), { code: "resource_missing" });
      },
    },
    promotionCodes: {
      list: async ({ code, coupon, active }: { code?: string; coupon?: string; active?: boolean }) => ({
        data: codes.filter(
          (value) =>
            (!code || value.code === code) &&
            (!coupon || value.promotion.coupon.id === coupon) &&
            (active === undefined || value.active === active),
        ),
        has_more: false,
      }),
      create: async (
        params: { code?: string; promotion: { coupon: string }; metadata: Record<string, string> },
        request: Stripe.RequestOptions,
      ) => {
        creates.push({ name: "code", params, key: request.idempotencyKey });
        const code = params.code ?? "GENERATED";
        codes.push(
          stripeCode({
            id: "promo_new",
            code,
            metadata: params.metadata,
            promotion: { type: "coupon", coupon: { id: params.promotion.coupon } },
          }),
        );
        return { id: "promo_new", code };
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

    expect(await coupons.createCoupon(coupon, "audit-1")).toEqual({ couponId: "narriflow_audit-1", code: "LAUNCH" });
    expect(creates.map((entry) => entry.key)).toEqual(["narriflow_coupon_audit-1", "narriflow_coupon_code_audit-1"]);
    expect(creates[0]!.params).toMatchObject({ amount_off: 500, currency: "usd" });
  });

  test("a late rerun finds what it made instead of making a second one", async () => {
    const codes: ReturnType<typeof stripeCode>[] = [];
    const { coupons, creates } = world(codes);
    const own = { couponId: "co_1", firstTimeOnly: false, expiresOn: "2026-12-23", reason: "Partner offer" };

    const first = await coupons.createCoupon(coupon, "audit-1");
    const code = await coupons.createCode(own, "audit-2");
    // Turned off since: it is still what this action made.
    for (const made of codes) made.active = false;

    expect(await coupons.createCoupon(coupon, "audit-1")).toEqual(first);
    expect(await coupons.createCode(own, "audit-2")).toEqual(code);
    expect(creates.map((entry) => entry.name)).toEqual(["coupon", "code", "code"]);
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
