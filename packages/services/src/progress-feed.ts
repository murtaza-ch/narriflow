import type { PrismaClient, WorkflowEvent } from "@prisma/client";
import { PROGRESS_REPLAY_LIMIT, type ProgressChange, type ProgressScope, progressChangesSchema, type WorkflowStageUpdatedEvent, type WorkspaceNotice, workflowStageUpdatedEventSchema } from "@narriflow/validators/api/progress";
import { accessibleProjectWhere } from "./project-access";

/** The items a stored event names. A payload that no longer parses names the Project, so a viewer re-reads it rather than missing a change. */
function changesOf(payload: WorkflowEvent["payload"]): ProgressChange[] | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !("changes" in payload)) return undefined;
  const parsed = progressChangesSchema.safeParse(payload.changes);
  return parsed.success ? parsed.data : [{ kind: "project" }];
}

/** Progress transport carries no captions, artifacts or frozen work-set
 * payload: the columns, and the bounded list of items the event changed. */
export function progressEvent(row: Pick<WorkflowEvent, "projectId" | "workflowRunId" | "ingestJobId" | "seq" | "stage" | "status" | "progress" | "errorCode" | "emittedAt" | "payload">): WorkflowStageUpdatedEvent {
  const changes = changesOf(row.payload);
  return workflowStageUpdatedEventSchema.parse({ event: "workflow.stage.updated", projectId: row.projectId,
    workflowRunId: row.workflowRunId, ...(row.ingestJobId ? { ingestJobId: row.ingestJobId } : {}),
    seq: row.seq, stage: row.stage, status: row.status, progress: row.progress, errorCode: row.errorCode, emittedAt: row.emittedAt.toISOString(),
    ...(changes ? { changes } : {}) });
}

export interface ProgressReplay {
  events: WorkflowStageUpdatedEvent[];
  highWater: number;
  reset: boolean;
}

/** Called once after the DO has subscribed and begun buffering. The Project
 * counter and event append commit atomically; newer events merge in the DO. */
export async function readProgressReplay(prisma: PrismaClient, scope: { projectId: string; workspaceId: string }, cursor: number): Promise<ProgressReplay | null> {
  const project = await prisma.project.findFirst({ where: { id: scope.projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() }, select: { workflowEventSeq: true } });
  if (!project) return null;
  const highWater = project.workflowEventSeq;
  const rows = await prisma.workflowEvent.findMany({
    where: { projectId: scope.projectId, seq: { gt: cursor, lte: highWater } }, orderBy: { seq: "asc" }, take: PROGRESS_REPLAY_LIMIT + 1,
  });
  let expected = cursor;
  const reset = cursor > highWater || rows.length > PROGRESS_REPLAY_LIMIT || rows.some((row) => row.seq !== ++expected) || expected !== highWater;
  return { events: reset ? [] : rows.map(progressEvent), highWater, reset };
}

/** `projectId: null` revokes the Workspace channel. */
export interface ProgressRevocation { projectId: string | null; workspaceId: string; actorUserId?: string; authorizedBefore: number; error: "workspace_membership_required" | "workspace_restricted" | "project_inaccessible" }

/** Structural HTTP binding contract. Browser RPC types never load Workers globals. */
export interface ProgressConnection {
  fetch(request: Request): Promise<Response>;
  replay(nonce: string, replay: ProgressReplay): Promise<void>;
  abortReplay(nonce: string): Promise<void>;
  /** Workspace channel: the socket is live and the browser reads its snapshot. */
  open(nonce: string): Promise<void>;
  revoke(input: ProgressRevocation): Promise<void>;
  /** Workspace channel: every open socket re-reads its snapshot. */
  resync(workspaceId: string): Promise<void>;
  publish(scope: ProgressScope, event: WorkflowStageUpdatedEvent): Promise<void>;
  /** Workspace channel: jobs outside the Project log changed. */
  notify(workspaceId: string, notices: readonly WorkspaceNotice[]): Promise<void>;
}
