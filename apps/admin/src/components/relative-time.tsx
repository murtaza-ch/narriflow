import { formatInstant, formatWhen } from "../lib/format";

/**
 * A timestamp as a list reads it: relative within a day, a date beyond it, the
 * full instant on hover. `withTime` keeps the hour; `absolute` is for records of
 * what happened, where "3 hours ago" is not enough.
 */
export function RelativeTime({
  value,
  withTime = false,
  absolute = false,
}: {
  value: string | Date | null | undefined;
  withTime?: boolean;
  absolute?: boolean;
}) {
  if (!value) return <span>—</span>;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <span>—</span>;
  return (
    <time dateTime={date.toISOString()} title={formatInstant(date)} style={{ whiteSpace: "nowrap" }}>
      {formatWhen(date, { withTime, absolute })}
    </time>
  );
}
