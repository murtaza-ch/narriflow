import { type ProgressRevokedControl, type WorkflowStageUpdatedEvent, type WorkspaceNotice, progressSocketFrameSchema } from "@narriflow/validators/api/progress";

export type ProgressMessage =
  | { kind: "event"; event: WorkflowStageUpdatedEvent }
  | { kind: "revoked"; control: ProgressRevokedControl }
  | { kind: "reset"; cursor: number }
  /** Workspace channel: the socket is live; read a fresh snapshot of the lists. */
  | { kind: "snapshot" }
  /** Workspace channel: the latest state of one Project, keyed by its seq. */
  | { kind: "patch"; event: WorkflowStageUpdatedEvent }
  /** Workspace channel: a job outside the Project log changed; re-read its reads. */
  | { kind: "notice"; notice: WorkspaceNotice };

/** The transport rejects malformed frames before they can advance its cursor. */
export function decodeProgressMessage(input: unknown): ProgressMessage | null {
  const frame = progressSocketFrameSchema.parse(input);
  return frame.type === "event" ? { kind: "event", event: frame.event }
    : frame.type === "revoked" ? { kind: "revoked", control: frame.control }
    : frame.type === "reset" ? { kind: "reset", cursor: frame.cursor }
    : frame.type === "snapshot" ? { kind: "snapshot" }
    : frame.type === "patch" ? { kind: "patch", event: frame.event }
    : frame.type === "notice" ? { kind: "notice", notice: { kind: frame.kind, id: frame.id } } : null;
}

/** Terminal statuses end a stage's run: they refresh everything the run produced. */
export function isTerminalProgress(event: Pick<WorkflowStageUpdatedEvent, "status">): boolean {
  return event.status === "completed" || event.status === "partial" || event.status === "failed";
}

/** One terminal outcome of one run or ingest job; the key to refresh it once. */
export function terminalProgressIdentity(
  event: Pick<WorkflowStageUpdatedEvent, "workflowRunId" | "ingestJobId" | "seq">,
): string {
  return `${event.ingestJobId ?? event.workflowRunId}:${event.seq}`;
}
