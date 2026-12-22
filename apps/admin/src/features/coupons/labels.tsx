import { Stack, Text } from "@chakra-ui/react";
import { Meter } from "@narriflow/ui/components/meter";
import type { AdminCoupon, AdminPromotionCode } from "@narriflow/validators/admin/coupons";
import { ToneBadge } from "../../components/tone-badge";
import { formatNumber, formatUtc } from "../../lib/format";

const CODE_STATUS = { active: "Active", inactive: "Inactive", expired: "Expired" } as const;

/** An ended code or coupon is part of its life, not an exception, so these stay quiet. */
export function CodeStatusBadge({ status }: { status: AdminPromotionCode["status"] }) {
  return <ToneBadge>{CODE_STATUS[status]}</ToneBadge>;
}

export function CouponStatusBadge({ coupon }: { coupon: AdminCoupon }) {
  return <ToneBadge>{coupon.valid ? "Active" : "Expired or used up"}</ToneBadge>;
}

interface Redeemable {
  timesRedeemed: number;
  maxRedemptions: number | null;
}

export const redemptions = ({ timesRedeemed, maxRedemptions }: Redeemable) =>
  maxRedemptions === null
    ? formatNumber(timesRedeemed)
    : `${formatNumber(timesRedeemed)} of ${formatNumber(maxRedemptions)}`;

/** Times redeemed, with a meter only where there is a cap to fill. */
export function Redeemed({ record, align = "end" }: { record: Redeemable; align?: "start" | "end" }) {
  const { timesRedeemed, maxRedemptions } = record;
  if (maxRedemptions === null) return <Text as="span">{formatNumber(timesRedeemed)}</Text>;
  return (
    // Beside the figures on a phone, where the row is one line of details; under them in a column.
    <Stack
      as="span"
      display="inline-flex"
      direction={{ base: "row", md: "column" }}
      gap={{ base: "2", md: "1" }}
      align={{ base: "center", md: align === "end" ? "flex-end" : "flex-start" }}
    >
      <Text as="span">
        {formatNumber(timesRedeemed)} / {formatNumber(maxRedemptions)}
      </Text>
      <Meter w="16" value={(timesRedeemed / maxRedemptions) * 100} aria-label="Share of the redemption limit used" />
    </Stack>
  );
}

export const dateText = (value: string | null) => (value ? formatUtc(new Date(value)) : "Never");

export function restrictions(code: AdminPromotionCode): string | null {
  const parts = [
    code.firstTimeOnly ? "First purchase only" : null,
    code.minimumAmountCents === null ? null : `Minimum $${(code.minimumAmountCents / 100).toFixed(2)}`,
  ].filter(Boolean);
  return parts.join(", ") || null;
}
