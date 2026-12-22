/** What an audit event's status means to a reader, for the audit pages and timelines. */
import type { AdminActionStatus } from "@narriflow/validators/admin/audit";
import type { Tone } from "../components/tone-badge";

export type Outcome = Exclude<AdminActionStatus, "started"> | "running" | "unknown";

/** The server retries an action left `started` this long; until then it may still be running. */
const RUNNING_MS = 60_000;

export function outcomeOf(event: { status: AdminActionStatus; startedAt: string }, now: number): Outcome {
  if (event.status !== "started") return event.status;
  return now - Date.parse(event.startedAt) < RUNNING_MS ? "running" : "unknown";
}

export const OUTCOMES: Record<Outcome, { label: string; tone: Tone }> = {
  succeeded: { label: "Succeeded", tone: "success" },
  refused: { label: "Refused", tone: "warning" },
  failed: { label: "Failed", tone: "danger" },
  running: { label: "In progress", tone: "info" },
  unknown: { label: "Outcome unknown", tone: "warning" },
};

/** An audit event in a timeline: success goes unsaid. */
export function auditTimeline(event: {
  status: AdminActionStatus;
  startedAt: string;
  staffEmail: string | null;
  reason: string | null;
}): { tone: Tone; children: string } {
  const outcome = outcomeOf(event, Date.now());
  const { label, tone } = OUTCOMES[outcome];
  return {
    tone,
    children: [outcome === "succeeded" ? null : label, event.staffEmail, event.reason].filter(Boolean).join(" · "),
  };
}
