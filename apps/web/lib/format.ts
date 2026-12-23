/**
 * Shared display formatters for dates, durations, and timecodes.
 *
 * Every formatter pins the `en-US` locale with explicit options so server
 * and client render byte-identical strings (no hydration mismatches from
 * the user's OS locale). Pure functions — safe to unit test in isolation.
 */

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const DATE_TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function toDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value);
}

function clampSeconds(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) return 0;
  return Math.floor(seconds);
}

/**
 * Formats a date as `Jul 7, 2026`.
 *
 * @param value - A `Date`, ISO string, or epoch milliseconds.
 * @returns The formatted date, or an empty string for invalid input.
 */
export function formatDate(value: Date | string | number): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "";
  return DATE_FORMAT.format(date);
}

/**
 * Formats a date with a 24-hour time as `Jul 7, 2026, 14:32`.
 *
 * @param value - A `Date`, ISO string, or epoch milliseconds.
 * @returns The formatted date-time, or an empty string for invalid input.
 */
export function formatDateTime(value: Date | string | number): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "";
  return DATE_TIME_FORMAT.format(date);
}

/** Formats a workspace-local calendar date for native date inputs. */
export function formatDateInputInTimeZone(
  value: Date | string | number,
  timeZone: string,
  dayOffset = 0,
): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "";
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date).map((part) => [part.type, part.value]));
    const shifted = new Date(Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day) + dayOffset,
    ));
    return [
      shifted.getUTCFullYear(),
      String(shifted.getUTCMonth() + 1).padStart(2, "0"),
      String(shifted.getUTCDate()).padStart(2, "0"),
    ].join("-");
  } catch {
    return "";
  }
}

/**
 * Formats a duration compactly: `0:42`, `12:05`, `1:02:33`.
 *
 * Hours appear only when the duration reaches one hour; minutes are not
 * zero-padded unless an hours segment precedes them.
 *
 * @param seconds - Duration in seconds. Negative or non-finite input clamps to 0.
 */
export function formatDuration(seconds: number): string {
  const total = clampSeconds(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${ss}`;
  return `${m}:${ss}`;
}

/**
 * Formats a fixed-width `HH:MM:SS` timecode: `00:00:42`.
 *
 * Always three zero-padded segments — pair with `textStyle="data"` (mono,
 * tabular numerals) so columns of timecodes align.
 *
 * @param seconds - Time offset in seconds. Negative or non-finite input clamps to 0.
 */
export function formatTimecode(seconds: number): string {
  const total = clampSeconds(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((part) => String(part).padStart(2, "0")).join(":");
}

/** Formats an upload/download rate with a stable binary unit. */
export function formatTransferRate(bytesPerSecond: number): string {
  const safeRate = Number.isFinite(bytesPerSecond)
    ? Math.max(0, bytesPerSecond)
    : 0;
  const mebibytes = safeRate / (1024 * 1024);
  if (mebibytes >= 1) return `${mebibytes.toFixed(1)} MiB/s`;
  return `${Math.round(safeRate / 1024)} KiB/s`;
}

/** Formats a file size as `340 KB`, `12.4 MB` or `2.4 GB`; null when there is no size to show. */
export function formatFileSize(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

const UTC_DATE_TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/** Formats an instant as `Nov 4, 2026, 2:32 PM UTC`; one fixed zone keeps server and client renders identical. */
export function formatUtcDateTime(iso: string): string {
  return `${UTC_DATE_TIME_FORMAT.format(new Date(iso))} UTC`;
}

const CLOCK_FORMAT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const DAY_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/** Formats a coming instant in the viewer's own time as `today, 3:40 PM`, `tomorrow, 3:40 PM` or `Dec 25, 3:40 PM`. Browser only. */
export function formatComingTime(value: Date | string | number, now: number): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date(now);
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const day =
    date.toDateString() === today.toDateString() ? "today" : date.toDateString() === tomorrow.toDateString() ? "tomorrow" : DAY_FORMAT.format(date);
  return `${day}, ${CLOCK_FORMAT.format(date)}`;
}
