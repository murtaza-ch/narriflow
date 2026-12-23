/**
 * Coupons and promotion codes live in Stripe alone: nothing is mirrored here.
 * Creating takes its coupon ID and provider keys from the audit event ID and
 * looks up what an earlier run made, so running an action again makes nothing
 * twice, even after Stripe has forgotten the key.
 */
import type {
  AdminCoupon,
  AdminCouponsListQuery,
  AdminCreateCouponInput,
  AdminCreatePromotionCodeInput,
  AdminPromotionCode,
  AdminPromotionCodesListQuery,
} from "@narriflow/validators/admin/coupons";
import type { AdminPage } from "@narriflow/validators/admin/list";
import type Stripe from "stripe";
import { atStripe, StaffBillingError } from "../workspace-billing-staff";

const iso = (seconds: number | null | undefined) =>
  typeof seconds === "number" ? new Date(seconds * 1000).toISOString() : null;
const isMissing = (error: unknown) => (error as { code?: unknown } | null)?.code === "resource_missing";

const discountOf = (coupon: Stripe.Coupon | null) => ({
  percentOff: coupon?.percent_off ?? null,
  amountOffCents: coupon?.amount_off ?? null,
  currency: coupon?.currency ?? null,
  duration: (coupon?.duration ?? "once") as AdminCoupon["duration"],
  durationInMonths: coupon?.duration_in_months ?? null,
});

function toCoupon(coupon: Stripe.Coupon): AdminCoupon {
  return {
    id: coupon.id,
    name: coupon.name,
    ...discountOf(coupon),
    valid: coupon.valid,
    timesRedeemed: coupon.times_redeemed,
    maxRedemptions: coupon.max_redemptions,
    redeemBy: iso(coupon.redeem_by),
    createdAt: new Date(coupon.created * 1000).toISOString(),
  };
}

function toPromotionCode(code: Stripe.PromotionCode, now: Date): AdminPromotionCode {
  const coupon = typeof code.promotion.coupon === "object" ? code.promotion.coupon : null;
  const usedUp =
    (code.expires_at !== null && code.expires_at * 1000 <= now.getTime()) ||
    (code.max_redemptions !== null && code.times_redeemed >= code.max_redemptions) ||
    coupon?.valid === false;
  return {
    id: code.id,
    code: code.code,
    status: usedUp ? "expired" : code.active ? "active" : "inactive",
    couponId: coupon?.id ?? (typeof code.promotion.coupon === "string" ? code.promotion.coupon : ""),
    couponName: coupon?.name ?? null,
    ...discountOf(coupon),
    timesRedeemed: code.times_redeemed,
    maxRedemptions: code.max_redemptions,
    firstTimeOnly: code.restrictions.first_time_transaction,
    minimumAmountCents: code.restrictions.minimum_amount,
    expiresAt: iso(code.expires_at),
    createdAt: new Date(code.created * 1000).toISOString(),
  };
}

export function createAdminCoupons(stripe: () => Stripe, clock: () => Date = () => new Date()) {
  /** The chosen day's last second, which must still be ahead. */
  function lastSecondOf(day: string): number {
    const at = Date.parse(`${day}T23:59:59Z`);
    if (at <= clock().getTime()) throw new StaffBillingError("staff_billing_expiry_date");
    return Math.floor(at / 1000);
  }

  /** The coupon's promotion code that an earlier run of this action made. */
  async function codeMadeBy(couponId: string, auditEventId: string): Promise<Stripe.PromotionCode | null> {
    let cursor: string | undefined;
    for (;;) {
      const page = await atStripe(() =>
        stripe().promotionCodes.list({ coupon: couponId, limit: 100, ...(cursor ? { starting_after: cursor } : {}) }),
      );
      const made = page.data.find((code) => code.metadata?.auditEventId === auditEventId);
      if (made || !page.has_more) return made ?? null;
      cursor = page.data.at(-1)?.id;
    }
  }

  async function requireFreeCode(code: string): Promise<void> {
    const { data } = await atStripe(() => stripe().promotionCodes.list({ code, active: true, limit: 1 }));
    if (data.length) throw new StaffBillingError("staff_billing_code_taken");
  }

  const findCoupon = (id: string): Promise<Stripe.Coupon | null> =>
    atStripe(async () => {
      try {
        return await stripe().coupons.retrieve(id);
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    });

  return {
    async listCoupons(query: AdminCouponsListQuery): Promise<AdminPage<AdminCoupon>> {
      if (query.q) {
        try {
          return { items: [toCoupon(await stripe().coupons.retrieve(query.q))], nextCursor: null };
        } catch (error) {
          if (isMissing(error)) return { items: [], nextCursor: null };
          throw error;
        }
      }
      const page = await atStripe(() =>
        stripe().coupons.list({ limit: query.limit, ...(query.cursor ? { starting_after: query.cursor } : {}) }),
      );
      return { items: page.data.map(toCoupon), nextCursor: page.has_more ? (page.data.at(-1)?.id ?? null) : null };
    },

    async listCodes(query: AdminPromotionCodesListQuery): Promise<AdminPage<AdminPromotionCode>> {
      const page = await atStripe(() =>
        stripe().promotionCodes.list({
          limit: query.limit,
          expand: ["data.promotion.coupon"],
          ...(query.cursor ? { starting_after: query.cursor } : {}),
          ...(query.q ? { code: query.q } : {}),
          ...(query.active === undefined ? {} : { active: query.active }),
          ...(query.coupon ? { coupon: query.coupon } : {}),
        }),
      );
      return {
        items: page.data.map((code) => toPromotionCode(code, clock())),
        nextCursor: page.has_more ? (page.data.at(-1)?.id ?? null) : null,
      };
    },

    async createCoupon(input: AdminCreateCouponInput, auditEventId: string) {
      const couponId = `narriflow_${auditEventId}`;
      const existing = await findCoupon(couponId);
      const made = existing && input.code ? await codeMadeBy(couponId, auditEventId) : null;
      if (existing && (!input.code || made)) return { couponId, code: made?.code ?? null };
      // Checked first so a taken code leaves no coupon behind.
      if (input.code) await requireFreeCode(input.code);
      if (!existing) {
        const redeemBy = input.redeemBy ? lastSecondOf(input.redeemBy) : undefined;
        await atStripe(() =>
          stripe().coupons.create(
            {
              id: couponId,
              name: input.name,
              ...(input.discount.type === "percent"
                ? { percent_off: input.discount.percent }
                : { amount_off: input.discount.amountCents, currency: "usd" }),
              duration: input.duration,
              ...(input.durationInMonths ? { duration_in_months: input.durationInMonths } : {}),
              ...(input.maxRedemptions ? { max_redemptions: input.maxRedemptions } : {}),
              ...(redeemBy ? { redeem_by: redeemBy } : {}),
              metadata: { auditEventId },
            },
            { idempotencyKey: `narriflow_coupon_${auditEventId}` },
          ),
        );
      }
      if (!input.code) return { couponId, code: null };
      const { code } = input;
      const created = await atStripe(() =>
        stripe().promotionCodes.create(
          { promotion: { type: "coupon", coupon: couponId }, code, metadata: { auditEventId } },
          { idempotencyKey: `narriflow_coupon_code_${auditEventId}` },
        ),
      );
      return { couponId, code: created.code };
    },

    async createCode(input: AdminCreatePromotionCodeInput, auditEventId: string) {
      const made = await codeMadeBy(input.couponId, auditEventId);
      if (made) return { id: made.id, code: made.code };
      const expiresAt = input.expiresOn ? lastSecondOf(input.expiresOn) : undefined;
      if (input.code) await requireFreeCode(input.code);
      const coupon = await atStripe(() => stripe().coupons.retrieve(input.couponId));
      if (!coupon.valid) throw new StaffBillingError("staff_billing_coupon_invalid");
      const created = await atStripe(() =>
        stripe().promotionCodes.create(
          {
            promotion: { type: "coupon", coupon: coupon.id },
            ...(input.code ? { code: input.code } : {}),
            ...(input.maxRedemptions ? { max_redemptions: input.maxRedemptions } : {}),
            ...(expiresAt ? { expires_at: expiresAt } : {}),
            ...(input.firstTimeOnly ? { restrictions: { first_time_transaction: true } } : {}),
            metadata: { auditEventId },
          },
          { idempotencyKey: `narriflow_promotion_code_${auditEventId}` },
        ),
      );
      return { id: created.id, code: created.code };
    },

    async deactivateCode(id: string, auditEventId: string) {
      const current = await atStripe(() => stripe().promotionCodes.retrieve(id));
      if (current.active) {
        await atStripe(() =>
          stripe().promotionCodes.update(id, { active: false }, { idempotencyKey: `narriflow_code_off_${auditEventId}` }),
        );
      }
      return { id, code: current.code };
    },

    /** Stops new redemptions. Subscriptions that already have the discount keep it. */
    async deleteCoupon(couponId: string, auditEventId: string) {
      await atStripe(async () => {
        try {
          await stripe().coupons.del(couponId, {}, { idempotencyKey: `narriflow_coupon_delete_${auditEventId}` });
        } catch (error) {
          // Already deleted, for example by the first run of this action.
          if (!isMissing(error)) throw error;
        }
      });
      return { couponId };
    },
  };
}

export type AdminCoupons = ReturnType<typeof createAdminCoupons>;
