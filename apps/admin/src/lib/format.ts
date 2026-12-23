const LOCALE = "en-US";

const numberFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });

export function formatNumber(value: number): string {
  return numberFormat.format(value);
}

/**
 * Money arrives in the currency's smallest unit, as Stripe and the database
 * keep it. The number of decimals comes from the currency: yen has none.
 * A round amount drops its cents unless it is an `exact` billing record.
 */
export function formatMoney(amountMinor: number, currency = "usd", { exact = false }: { exact?: boolean } = {}): string {
  const format = new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
  });
  const decimals = format.resolvedOptions().maximumFractionDigits ?? 2;
  const value = amountMinor / 10 ** decimals;
  if (exact || !Number.isInteger(value)) return format.format(value);
  return new Intl.NumberFormat(LOCALE, {
    style: "currency",
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(value);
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
  if (Number(rounded) === 0) return { direction: "flat", label: "No change" };
  return { direction, label: `${percent > 0 ? "+" : ""}${rounded}%` };
}

/** The change of a rate between 0 and 1, in percentage points. */
export function describePointChange(current: number, previous: number): Change {
  const points = ((current - previous) * 100).toFixed(1);
  if (Number(points) === 0) return { direction: "flat", label: "No change" };
  return Number(points) > 0
    ? { direction: "up", label: `+${points} pts` }
    : { direction: "down", label: `${points} pts` };
}

const utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, { timeZone: "UTC", ...options });
const DAY = utc({ month: "short", day: "numeric" });
const DAY_YEAR = utc({ month: "short", day: "numeric", year: "numeric" });
const TIME = utc({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const TIME_SECONDS = utc({ hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

const isThisYear = (date: Date, now: Date) => date.getUTCFullYear() === now.getUTCFullYear();

/** "Dec 22", with the year when it is not this one. UTC, as every date here. */
export function formatDay(date: Date, now: Date = new Date()): string {
  return (isThisYear(date, now) ? DAY : DAY_YEAR).format(date);
}

/** "Dec 22, 14:05 UTC": audit, jobs and anything where the hour matters. */
export function formatUtc(date: Date, now: Date = new Date()): string {
  return `${formatDay(date, now)}, ${TIME.format(date)} UTC`;
}

/** The full instant, to the second: the tooltip behind every shorter form. */
export function formatInstant(date: Date): string {
  return `${DAY_YEAR.format(date)}, ${TIME_SECONDS.format(date)} UTC`;
}

/**
 * How a timestamp reads in a list: relative within a day either way, a date
 * beyond it. `absolute` is for records of what happened, `withTime` adds the hour.
 */
export function formatWhen(
  date: Date,
  { now = new Date(), absolute = false, withTime = false }: { now?: Date; absolute?: boolean; withTime?: boolean } = {},
): string {
  if (!absolute && Math.abs(date.getTime() - now.getTime()) < 86_400_000) return formatRelative(date, now);
  return withTime ? formatUtc(date, now) : formatDay(date, now);
}

/** How long something has been going on: "79 min", "26 h", "3 d". */
export function formatAge(since: Date, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - since.getTime()) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 120) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / 1440)} d`;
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

/** A UTC time as the text of a `datetime-local` field. */
export function toUtcField(iso: string | null): string {
  return iso?.slice(0, 16) ?? "";
}

/** A `datetime-local` field read as UTC, which its label says. Null when it is no time, as a six-digit year is. */
export function fromUtcField(text: string): string | null {
  const at = new Date(`${text}Z`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}
