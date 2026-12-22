/** What the coupon dialogs hold, and the request each draft stands for. */
import {
  adminCreateCouponInput,
  adminCreatePromotionCodeInput,
} from "@narriflow/validators/admin/coupons";
import { parseDollars } from "../../components/billing/form";

export interface CouponDraft {
  name: string;
  kind: "percent" | "amount";
  /** A percentage, or dollars. */
  value: string;
  duration: "once" | "repeating" | "forever";
  months: string;
  maxRedemptions: string;
  redeemBy: string;
  code: string;
}

export const EMPTY_COUPON: CouponDraft = {
  name: "",
  kind: "percent",
  value: "",
  duration: "once",
  months: "",
  maxRedemptions: "",
  redeemBy: "",
  code: "",
};

export interface PromotionCodeDraft {
  couponId: string;
  code: string;
  firstTimeOnly: boolean;
  maxRedemptions: string;
  expiresOn: string;
}

export const emptyPromotionCode = (couponId = ""): PromotionCodeDraft => ({
  couponId,
  code: "",
  firstTimeOnly: false,
  maxRedemptions: "",
  expiresOn: "",
});

/** The reason is checked by the dialog, so any valid one will do here. */
const PLACEHOLDER_REASON = "checked by the dialog";

/** Empty is left out. Anything that is not a whole number fails validation. */
function optionalCount(value: string): number | undefined {
  const text = value.trim();
  if (!text) return undefined;
  return /^\d{1,7}$/.test(text) ? Number(text) : Number.NaN;
}

function discountOf({ kind, value }: CouponDraft) {
  if (kind === "amount") return { type: "amount" as const, amountCents: parseDollars(value) ?? Number.NaN };
  const percent = /^\d{1,3}(\.\d{1,2})?$/.test(value.trim()) ? Number(value) : Number.NaN;
  return { type: "percent" as const, percent };
}

/** Null until the draft is complete and valid. */
export function couponBody(draft: CouponDraft) {
  const body = {
    name: draft.name,
    discount: discountOf(draft),
    duration: draft.duration,
    durationInMonths: draft.duration === "repeating" ? optionalCount(draft.months) : undefined,
    maxRedemptions: optionalCount(draft.maxRedemptions),
    redeemBy: draft.redeemBy || undefined,
    code: draft.code.trim() || undefined,
  };
  return adminCreateCouponInput.safeParse({ ...body, reason: PLACEHOLDER_REASON }).success ? body : null;
}

export function promotionCodeBody(draft: PromotionCodeDraft) {
  const body = {
    couponId: draft.couponId,
    code: draft.code.trim() || undefined,
    firstTimeOnly: draft.firstTimeOnly,
    maxRedemptions: optionalCount(draft.maxRedemptions),
    expiresOn: draft.expiresOn || undefined,
  };
  return adminCreatePromotionCodeInput.safeParse({ ...body, reason: PLACEHOLDER_REASON }).success ? body : null;
}
