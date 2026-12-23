/**
 * One Workspace's settled credits per UTC day. The definition is `creditsUsed`
 * of the platform's daily series (`metrics.ts`), so the two charts agree.
 */

import type { AdminCreditDays } from "@narriflow/validators/admin/credits";
import { database } from "./database";
import { sqlBounds } from "../platform-metrics";
import { settledDebits, utcDays } from "./metrics";

export interface CreditDayRow {
  day: string;
  seconds: number;
}

/** Every day appears, with zeros where the query returned no row. */
export function buildCreditDays(dates: readonly string[], rows: readonly CreditDayRow[]): AdminCreditDays {
  const seconds = new Map(rows.map((row) => [row.day, row.seconds]));
  return { days: dates.map((date) => ({ date, used: Math.floor((seconds.get(date) ?? 0) / 60) })) };
}

export async function readAdminCreditDays(
  workspaceId: string,
  days: number,
  now: Date = new Date(),
): Promise<AdminCreditDays> {
  const prisma = database();
  const dates = utcDays(now, days);
  const from = new Date(`${dates[0]}T00:00:00.000Z`);
  const rows = await prisma.$queryRaw<CreditDayRow[]>`
    SELECT to_char("settledAt", 'YYYY-MM-DD') AS day, COALESCE(SUM(seconds), 0)::double precision AS seconds
    FROM (${settledDebits(sqlBounds({ from, to: now }), workspaceId)}) debit
    GROUP BY 1`;
  return buildCreditDays(dates, rows);
}
