import { type Change, describeChange, formatMoney, formatNumber } from "../../lib/format";

const cents = (usd: number) => Math.round(usd * 100);

export const formatUsd = (usd: number) => formatMoney(cents(usd));

/** One formatter for a column of money: every amount shows cents once any of them has some. */
export function usdColumn(values: readonly number[]): (usd: number) => string {
  const exact = values.some((usd) => cents(usd) % 100 !== 0);
  return (usd) => formatMoney(cents(usd), "usd", { exact });
}

/** A change in cost reads as bad only once it is a rise of 1% or more. */
export function costChange(current: number, previous: number): Change & { good: "up" | "down" } {
  const slight = current > previous && current - previous < Math.abs(previous) * 0.01;
  return { ...describeChange(current, previous), good: slight ? "up" : "down" };
}

export const formatPercent = (share: number | null) => (share === null ? "—" : `${(share * 100).toFixed(1)}%`);

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const compactNumber = (value: number) => compact.format(value);
/** An axis label. Cents under a thousand are written in full: "$0.80", not "$0.8". */
export const compactUsd = (value: number) =>
  value < 1000 && !Number.isInteger(value) ? `$${value.toFixed(2)}` : `$${compact.format(value)}`;

/** `count` with its noun, such as `1 workspace`. */
export const counted = (count: number, one: string, many = `${one}s`) => `${formatNumber(count)} ${count === 1 ? one : many}`;
