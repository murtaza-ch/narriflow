import type { PrismaClient } from "@prisma/client";
import type { WorkspaceNotice } from "@narriflow/validators/api/progress";
import type { WorkspaceEventType } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { progressDeliveryPort } from "./progress-delivery";

/**
 * Workspace notices tell open pages that a job outside the Project event log
 * changed, so they re-read it instead of polling. They are hints: PostgreSQL
 * stays the authority, nothing retries a lost notice, and a browser that
 * missed one catches up on its next snapshot (every reconnect). Send them only
 * after the change commits, and never inside a transaction.
 */
export async function sendWorkspaceNotices(workspaceId: string, notices: readonly WorkspaceNotice[]): Promise<void> {
  const port = progressDeliveryPort();
  if (!port || notices.length === 0) return;
  const unique = [...new Map(notices.map((notice) => [`${notice.kind}:${notice.id}`, notice])).values()];
  try {
    await port.notify(workspaceId, unique);
  } catch {
    console.warn(JSON.stringify({ level: "warn", message: "workspace_notice_failed", workspaceId, kinds: [...new Set(unique.map((notice) => notice.kind))] }));
  }
}

/** The notices a page of Workspace Events owes: a proposed or settled Social Post, and an ended finishing run. */
export function workspaceEventNotices(events: ReadonlyArray<{ type: string; subject: unknown }>): WorkspaceNotice[] {
  const notices: WorkspaceNotice[] = [];
  for (const event of events) {
    const projectId = (event.subject as { projectId?: unknown } | null)?.projectId;
    if (typeof projectId !== "string") continue;
    const type = event.type as WorkspaceEventType;
    if (type === "social_post.proposed" || type === "social_post.finished") notices.push({ kind: "publishing", id: projectId });
    else if (type === "finishing.finished") notices.push({ kind: "finishing", id: projectId });
  }
  return notices;
}

/**
 * Generated image jobs and webhook test deliveries append a wake with every
 * state change they commit (`generated_ready`, `notification_terminal`, ...).
 * A lease wake (`*_acquired`) changes nothing a page shows. Delivering any
 * other such wake sends the job's notice; it costs one indexed read of the job.
 */
export async function noticeJobWake(database: PrismaClient, record: { reference: ExecutionDispatchReference; wakeKind: string | null; deadlineKind: string | null }): Promise<void> {
  const { subject } = record.reference;
  const wake = record.wakeKind;
  if (!wake || record.deadlineKind || wake.endsWith("_acquired")) return;
  try {
    if (subject.kind === "generated_media" && wake.startsWith("generated_")) {
      const job = await database.generatedMediaJob.findUnique({ where: { id: subject.id }, select: { workspaceId: true, projectId: true } });
      if (job) await sendWorkspaceNotices(job.workspaceId, [{ kind: "generated_media", id: job.projectId }]);
    } else if (subject.kind === "outbound_delivery" && wake.startsWith("notification_")) {
      const delivery = await database.outboundDelivery.findUnique({ where: { id: subject.id }, select: { workspaceId: true, targetKind: true } });
      if (delivery?.targetKind === "webhook_test") await sendWorkspaceNotices(delivery.workspaceId, [{ kind: "webhook_test", id: subject.id }]);
    }
  } catch {
    // A hint: the job's own wake still runs.
    console.warn(JSON.stringify({ level: "warn", message: "workspace_notice_failed", subjectKind: subject.kind }));
  }
}
