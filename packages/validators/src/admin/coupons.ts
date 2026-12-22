import { z } from "zod";
import { adminReasonSchema } from "./audit";
import { adminBoolean, adminListQuery, adminPage } from "./list";

const stripeId = z.string().trim().min(1).max(100);

/** Stripe pages newest first and cannot sort otherwise. `q` is an exact coupon id. */
export const adminCouponsListQuery = adminListQuery({ sorts: ["createdAt"], defaultSort: "createdAt:desc" });
export type AdminCouponsListQuery = z.output<typeof adminCouponsListQuery>;

/** `q` is an exact code. */
export const adminPromotionCodesListQuery = adminListQuery({
  filters: { active: adminBoolean(), coupon: stripeId },
  sorts: ["createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminPromotionCodesListQuery = z.output<typeof adminPromotionCodesListQuery>;

const timestamp = z.string().nullable();
const discount = {
  percentOff: z.number().nullable(),
  amountOffCents: z.number().int().nullable(),
  currency: z.string().nullable(),
  duration: z.enum(["once", "repeating", "forever"]),
  durationInMonths: z.number().int().nullable(),
};

export const adminCouponSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  ...discount,
  /** False once expired or fully redeemed. */
  valid: z.boolean(),
  timesRedeemed: z.number().int(),
  maxRedemptions: z.number().int().nullable(),
  redeemBy: timestamp,
  createdAt: z.string(),
});
export type AdminCoupon = z.infer<typeof adminCouponSchema>;
export const adminCouponsPageSchema = adminPage(adminCouponSchema);

export const adminPromotionCodeSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: z.enum(["active", "inactive", "expired"]),
  couponId: z.string(),
  couponName: z.string().nullable(),
  ...discount,
  timesRedeemed: z.number().int(),
  maxRedemptions: z.number().int().nullable(),
  firstTimeOnly: z.boolean(),
  minimumAmountCents: z.number().int().nullable(),
  expiresAt: timestamp,
  createdAt: z.string(),
});
export type AdminPromotionCode = z.infer<typeof adminPromotionCodeSchema>;
export const adminPromotionCodesPageSchema = adminPage(adminPromotionCodeSchema);

const code = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{3,40}$/, "Use 3 to 40 letters, numbers or dashes.");
const maxRedemptions = z.number().int().positive().max(1_000_000);
/** The chosen day, ending at 23:59:59 UTC. */
const lastDay = z.iso.date();

export const adminCreateCouponInput = z
  .strictObject({
    name: z.string().trim().min(1, "Name the coupon.").max(40, "Keep the name to 40 characters."),
    discount: z.discriminatedUnion("type", [
      z.strictObject({ type: z.literal("percent"), percent: z.number().positive().max(100) }),
      z.strictObject({ type: z.literal("amount"), amountCents: z.number().int().positive().max(10_000_000) }),
    ]),
    duration: z.enum(["once", "repeating", "forever"]),
    durationInMonths: z.number().int().min(1).max(36).optional(),
    maxRedemptions: maxRedemptions.optional(),
    redeemBy: lastDay.optional(),
    /** Also creates a promotion code customers can type at Checkout. */
    code: code.optional(),
    reason: adminReasonSchema,
  })
  .refine((value) => (value.duration === "repeating") === (value.durationInMonths !== undefined), {
    message: "Set the number of months for a repeating coupon only.",
    path: ["durationInMonths"],
  });
export type AdminCreateCouponInput = z.infer<typeof adminCreateCouponInput>;

export const adminCreatePromotionCodeInput = z.strictObject({
  couponId: stripeId,
  /** Stripe picks one when this is left out. */
  code: code.optional(),
  firstTimeOnly: z.boolean(),
  maxRedemptions: maxRedemptions.optional(),
  expiresOn: lastDay.optional(),
  reason: adminReasonSchema,
});
export type AdminCreatePromotionCodeInput = z.infer<typeof adminCreatePromotionCodeInput>;

export const adminCouponReasonInput = z.strictObject({ reason: adminReasonSchema });

export const adminCouponCreatedSchema = z.object({ couponId: z.string(), code: z.string().nullable() });
export const adminPromotionCodeChangeSchema = z.object({ id: z.string(), code: z.string() });
export const adminCouponDeletedSchema = z.object({ couponId: z.string() });
