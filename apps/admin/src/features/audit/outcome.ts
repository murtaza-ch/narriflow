import type { AdminActionStatus } from "@narriflow/validators/admin/audit";

export type Outcome = Exclude<AdminActionStatus, "started"> | "running" | "unknown";

/** The server retries an action left `started` this long; until then it may still be running. */
const RUNNING_MS = 60_000;

export function outcomeOf(event: { status: AdminActionStatus; startedAt: string }, now: number): Outcome {
  if (event.status !== "started") return event.status;
  return now - Date.parse(event.startedAt) < RUNNING_MS ? "running" : "unknown";
}
