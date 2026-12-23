/** Jobs of one kind per hour or UTC day, for the chart above its list. */

import type { AdminJobHistory, AdminJobHistoryRange, AdminJobKind } from "@narriflow/validators/admin/jobs";
import { Prisma } from "@prisma/client";
import { database } from "./database";
import { FAILED_STATUSES } from "./job-rules";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const RANGES: Readonly<Record<AdminJobHistoryRange, { step: number; count: number }>> = {
  "24h": { step: HOUR_MS, count: 24 },
  "7d": { step: DAY_MS, count: 7 },
  "30d": { step: DAY_MS, count: 30 },
};

const TABLES: Readonly<Record<AdminJobKind, string>> = {
  imports: "IngestJob",
  runs: "WorkflowRun",
  renders: "RenderGroup",
  exports: "ClipExport",
  posts: "SocialPost",
};

/** Partial results count as completed, as they do in the success rates. */
const COMPLETED_STATUSES: Readonly<Record<AdminJobKind, readonly string[]>> = {
  imports: ["completed"],
  runs: ["completed", "partial"],
  renders: ["completed", "partial"],
  exports: ["ready", "partial_ready"],
  posts: ["posted", "inbox_delivered"],
};

export interface JobHistoryRow {
  /** `YYYY-MM-DD` in UTC, followed by `THH` for hourly buckets. */
  bucket: string;
  status: string;
  count: number;
}

/** UTC has no daylight saving, so every hour and day has the same length. */
function bucketStarts(range: AdminJobHistoryRange, now: Date): Date[] {
  const { step, count } = RANGES[range];
  const last = Math.floor(now.getTime() / step) * step;
  return Array.from({ length: count }, (_, index) => new Date(last - (count - 1 - index) * step));
}

/** Every bucket appears, with zeros where the query returned no row. */
export function buildJobHistory(
  kind: AdminJobKind,
  range: AdminJobHistoryRange,
  now: Date,
  rows: readonly JobHistoryRow[],
): AdminJobHistory {
  const keyLength = RANGES[range].step === HOUR_MS ? "YYYY-MM-DDTHH".length : "YYYY-MM-DD".length;
  const buckets = bucketStarts(range, now).map((start) => ({
    at: start.toISOString(),
    completed: 0,
    failed: 0,
    other: 0,
  }));
  const byKey = new Map(buckets.map((bucket) => [bucket.at.slice(0, keyLength), bucket]));
  for (const row of rows) {
    const bucket = byKey.get(row.bucket);
    if (!bucket) continue;
    const group = FAILED_STATUSES[kind].includes(row.status)
      ? "failed"
      : COMPLETED_STATUSES[kind].includes(row.status)
        ? "completed"
        : "other";
    bucket[group] += row.count;
  }
  return { kind, range, buckets };
}

export async function readAdminJobHistory(
  kind: AdminJobKind,
  range: AdminJobHistoryRange,
  now: Date = new Date(),
): Promise<AdminJobHistory> {
  const prisma = database();
  const from = bucketStarts(range, now)[0];
  const format = Prisma.raw(RANGES[range].step === HOUR_MS ? `'YYYY-MM-DD"T"HH24'` : `'YYYY-MM-DD'`);
  // Editor Packages are not video exports, as in the list below the chart.
  const videos = kind === "exports" ? Prisma.sql`AND "kind" = 'video'` : Prisma.empty;
  const rows = await prisma.$queryRaw<JobHistoryRow[]>`
    SELECT to_char("updatedAt", ${format}) AS bucket, status::text AS status, COUNT(*)::int AS count
    FROM ${Prisma.raw(`"${TABLES[kind]}"`)} WHERE "updatedAt" >= (${from}::timestamp) ${videos} GROUP BY 1, 2`;
  return buildJobHistory(kind, range, now, rows);
}
