import { formatMoney, formatNumber } from "../../lib/format";

export const formatUsd = (usd: number) => formatMoney(Math.round(usd * 100));

export const formatPercent = (share: number | null) => (share === null ? "—" : `${(share * 100).toFixed(1)}%`);

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const compactNumber = (value: number) => compact.format(value);
export const compactUsd = (value: number) => `$${compact.format(value)}`;

const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** `2026-12-22` as `Dec 22`. */
export const formatDay = (date: string) => DAY.format(new Date(`${date}T00:00:00.000Z`));

/** `count` with its noun, such as `1 workspace`. */
export const counted = (count: number, one: string, many = `${one}s`) => `${formatNumber(count)} ${count === 1 ? one : many}`;
