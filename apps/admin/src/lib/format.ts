const LOCALE = "en-US";

const numberFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });

export function formatNumber(value: number): string {
  return numberFormat.format(value);
}

/**
 * Money arrives in the currency's smallest unit, as Stripe and the database
 * keep it. The number of decimals comes from the currency: yen has none.
 */
export function formatMoney(amountMinor: number, currency = "usd"): string {
  const format = new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
  });
  const decimals = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(amountMinor / 10 ** decimals);
}

export interface Change {
  direction: "up" | "down" | "flat";
  label: string;
}

/** The change against the previous period. No baseline means no percentage. */
export function describeChange(current: number, previous: number): Change {
  if (current === previous) return { direction: "flat", label: "No change" };
  const direction = current > previous ? "up" : "down";
  if (previous === 0) return { direction, label: "From zero" };
  const percent = ((current - previous) / Math.abs(previous)) * 100;
  const rounded = Math.abs(percent) < 10 ? percent.toFixed(1) : percent.toFixed(0);
  return { direction, label: `${percent > 0 ? "+" : ""}${rounded}%` };
}

/** The change of a rate between 0 and 1, in percentage points. */
export function describePointChange(current: number, previous: number): Change {
  const points = ((current - previous) * 100).toFixed(1);
  if (Number(points) === 0) return { direction: "flat", label: "No change" };
  return Number(points) > 0
    ? { direction: "up", label: `+${points} pt` }
    : { direction: "down", label: `${points} pt` };
}

const DATE_TIME = new Intl.DateTimeFormat(LOCALE, {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export function formatUtc(date: Date): string {
  return `${DATE_TIME.format(date)} UTC`;
}

const relativeFormat = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

export function formatRelative(date: Date, now: Date = new Date()): string {
  const seconds = Math.round((date.getTime() - now.getTime()) / 1000);
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) {
      return relativeFormat.format(Math.trunc(seconds / size), unit);
    }
  }
  return "just now";
}
