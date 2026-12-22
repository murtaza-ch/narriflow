import { formatMoney, formatNumber } from "../../lib/format";

interface Discount {
  percentOff: number | null;
  amountOffCents: number | null;
  currency?: string | null;
  duration: string;
  durationInMonths?: number | null;
}

export const discountAmount = (discount: Discount) =>
  discount.percentOff !== null
    ? `${formatNumber(discount.percentOff)}% off`
    : `${formatMoney(discount.amountOffCents ?? 0, discount.currency ?? "usd")} off`;

export function discountDuration(discount: Discount): string {
  if (discount.duration === "repeating") {
    return discount.durationInMonths ? `${discount.durationInMonths} months` : "Several months";
  }
  return discount.duration === "forever" ? "Forever" : "Once";
}

export const describeDiscount = (discount: Discount) =>
  `${discountAmount(discount)} · ${discountDuration(discount).toLowerCase()}`;
