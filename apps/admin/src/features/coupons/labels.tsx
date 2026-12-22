import type { AdminCoupon, AdminPromotionCode } from "@narriflow/validators/admin/coupons";
import { ToneBadge } from "../../components/tone-badge";
import { formatNumber, formatUtc } from "../../lib/format";

const CODE_STATUS = {
  active: { label: "Active", tone: "success" },
  inactive: { label: "Inactive", tone: "neutral" },
  expired: { label: "Expired", tone: "warning" },
} as const;

export function CodeStatusBadge({ status }: { status: AdminPromotionCode["status"] }) {
  return <ToneBadge tone={CODE_STATUS[status].tone}>{CODE_STATUS[status].label}</ToneBadge>;
}

export function CouponStatusBadge({ coupon }: { coupon: AdminCoupon }) {
  return coupon.valid ? <ToneBadge tone="success">Valid</ToneBadge> : <ToneBadge tone="warning">Expired or used up</ToneBadge>;
}

export const redemptions = ({ timesRedeemed, maxRedemptions }: { timesRedeemed: number; maxRedemptions: number | null }) =>
  maxRedemptions === null
    ? formatNumber(timesRedeemed)
    : `${formatNumber(timesRedeemed)} of ${formatNumber(maxRedemptions)}`;

export const dateText = (value: string | null) => (value ? formatUtc(new Date(value)) : "—");

export function restrictions(code: AdminPromotionCode): string {
  const parts = [
    code.firstTimeOnly ? "First purchase only" : null,
    code.minimumAmountCents === null ? null : `Minimum $${(code.minimumAmountCents / 100).toFixed(2)}`,
  ].filter(Boolean);
  return parts.join(", ") || "—";
}
