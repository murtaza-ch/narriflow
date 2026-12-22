import { formatRelative, formatUtc } from "../lib/format";

/** "3 days ago", with the exact UTC time on hover. */
export function RelativeTime({ value }: { value: string | Date | null | undefined }) {
  if (!value) return <span>—</span>;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return <span>—</span>;
  return (
    <time dateTime={date.toISOString()} title={formatUtc(date)} style={{ whiteSpace: "nowrap" }}>
      {formatRelative(date)}
    </time>
  );
}
