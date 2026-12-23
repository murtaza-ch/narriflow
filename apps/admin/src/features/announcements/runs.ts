/** When an announcement shows, in words. */
import type { AdminAnnouncementRow } from "@narriflow/validators/admin/announcements";
import { formatDay } from "../../lib/format";

type Window = Pick<AdminAnnouncementRow, "state" | "startsAt" | "endsAt" | "publishedAt" | "updatedAt">;

export function runsText({ state, startsAt, endsAt, publishedAt, updatedAt }: Window, now: Date = new Date()): string {
  const day = (value: string) => formatDay(new Date(value), now);
  const range = (from: string, to: string) => `${day(from)} to ${day(to)}`;

  if (state === "draft") {
    if (startsAt && endsAt) return range(startsAt, endsAt);
    if (startsAt) return `From ${day(startsAt)}, no end`;
    return endsAt ? `On publish to ${day(endsAt)}` : "On publish, no end";
  }

  // Without a start it began when it was published.
  const start = startsAt ?? publishedAt;
  if (state === "ended") {
    if (!publishedAt) return "Never published";
    // Ending keeps the planned window and only stamps the row.
    if (!endsAt) return `Ended ${day(updatedAt)}, no end was set`;
    if (Date.parse(endsAt) > now.getTime()) return `Ended ${day(updatedAt)}, before its end`;
    return start ? range(start, endsAt) : `Ended ${day(endsAt)}`;
  }
  if (start && endsAt) return range(start, endsAt);
  if (!start) return "No end";
  return `${state === "scheduled" ? "From" : "Since"} ${day(start)}, no end`;
}
