import {appendProjectNotificationIntent} from "./notification-execution";
import { appendProgressEventDispatch } from "./progress-outbox";
import { Prisma } from "@prisma/client";
import {
  boundedProgressChanges,
  type ProgressChange,
  type RenderTerminalNotificationPayload,
  type WorkflowStage,
  type WorkflowStageUpdatedEvent,
  type WorkflowStatus,
} from "@narriflow/validators";

type Tx = Prisma.TransactionClient;

/** What a Workflow Event carries beyond the run's own transition. */
export interface WorkflowEventInput {
  projectId: string;
  workflowRunId: string;
  attemptId: string;
  stage: WorkflowStage;
  status: WorkflowStatus;
  progress: number;
  errorCode: string | null;
  transition: string;
  /** The caller inserted this run in the same transaction, so it has no earlier event to find. */
  newRun?: true;
  followUpWorkflowRunId?: string;
  /** The items this transition changed, for viewers (bounded on append). Built
   * from rows the caller already holds: no statement is added for it. */
  changes?: readonly ProgressChange[];
  generationRenders?: NonNullable<WorkflowStageUpdatedEvent["generationRenders"]>;
  generationRenderResults?: NonNullable<WorkflowStageUpdatedEvent["generationRenderResults"]>;
  generationExport?: NonNullable<WorkflowStageUpdatedEvent["generationExport"]>;
  generationExportResult?: NonNullable<WorkflowStageUpdatedEvent["generationExportResult"]>;
  notification?: RenderTerminalNotificationPayload;
}

/**
 * Appends one Workflow Event, once per `workflowRunId:attemptId:transition`.
 * The Project's event counter orders it, so the caller's transaction holds the
 * Project row from here to commit. Every event is owed to live progress (the
 * socket needs contiguous sequence numbers), so there is nothing to opt out of.
 */
export async function appendWorkflowEvent(tx: Tx, input: WorkflowEventInput) {
  const emittedAt = new Date();
  const dedupeKey = `${input.workflowRunId}:${input.attemptId}:${input.transition}`;
  const existing = input.newRun ? null : await tx.workflowEvent.findUnique({
    where: { dedupeKey },
    select: { id: true },
  });
  if(input.notification)await appendProjectNotificationIntent(tx,{projectId:input.projectId,sourceId:input.workflowRunId,outcome:input.notification.kind==="clip_render.failed"?"generation_failed":"clips_ready",clipCount:input.notification.succeeded});
  if (existing) return;
  const projects = await tx.$queryRaw<Array<{ workflowEventSeq: number }>>`
    UPDATE "Project"
    SET "workflowEventSeq" = GREATEST(
      "workflowEventSeq",
      COALESCE(
        (
          SELECT MAX("seq")
          FROM "WorkflowEvent"
          WHERE "projectId" = ${input.projectId}::uuid
        ),
        0
      )
    ) + 1
    WHERE "id" = ${input.projectId}::uuid
    RETURNING "workflowEventSeq"
  `;
  const project = projects[0];
  if (!project) throw new Error("Workflow event project unavailable");
  // Render progress never goes backwards, whatever the status. The parent's
  // progress wake writes no WorkflowRun row, so a child or cancellation event can
  // carry an older stored percent. A run gets one work-set generation for its life
  // (`admitRenderGroupsWithinTransaction`), and a fresh work set is a fresh run,
  // so the run is the scope. Child events carry group tokens, not the work-set
  // generation, so the attempt cannot be. The Project row above orders every
  // event, so this read sees each earlier one.
  let progress = input.progress;
  if (input.stage === "clip_rendering" && !input.newRun) {
    const latest = await tx.workflowEvent.findFirst({ where: { projectId: input.projectId, workflowRunId: input.workflowRunId, stage: "clip_rendering" },
      orderBy: { seq: "desc" }, select: { progress: true } });
    if (latest && latest.progress > progress) progress = latest.progress;
  }
  // A render cache can be reset by Studio or deleted by a later generation.
  // Preserve its first settled results in the same durable workflow event.
  let generationRenderResults = input.generationRenderResults;
  if (input.stage === "clip_rendering" && ["completed", "partial", "failed"].includes(input.status)) {
    const renders = await tx.clipRender.findMany({ where: { workflowRunId: input.workflowRunId, exportVariantId: null },
      select: { id: true, status: true, errorCode: true } });
    generationRenderResults = renders.flatMap((render) => render.status === "completed" || render.status === "failed"
      ? [{ renderId: render.id, status: render.status as "completed" | "failed", errorCode: render.errorCode }] : []);
  }
  const changes = boundedProgressChanges(input.changes ?? []);
  const payload = {
    event: "workflow.stage.updated" as const,
    projectId: input.projectId,
    workflowRunId: input.workflowRunId,
    seq: project.workflowEventSeq,
    stage: input.stage,
    status: input.status,
    progress,
    errorCode: input.errorCode,
    emittedAt: emittedAt.toISOString(),
    ...(input.followUpWorkflowRunId ? { followUpWorkflowRunId: input.followUpWorkflowRunId } : {}),
    ...(changes ? { changes } : {}),
    ...(input.generationRenders ? { generationRenders: input.generationRenders } : {}),
    ...(generationRenderResults ? { generationRenderResults } : {}),
    ...(input.generationExport ? { generationExport: input.generationExport } : {}),
    ...(input.generationExportResult ? { generationExportResult: input.generationExportResult } : {}),
    ...(input.notification ? { notification: input.notification } : {}),
  } satisfies WorkflowStageUpdatedEvent;

  const created = await tx.workflowEvent.create({
    data: {
      projectId: input.projectId,
      workflowRunId: input.workflowRunId,
      seq: payload.seq,
      stage: input.stage,
      status: input.status,
      progress,
      errorCode: input.errorCode,
      emittedAt,
      dedupeKey,
      eventType: payload.event,
      payload: payload as unknown as Prisma.InputJsonValue,
      progressRequired: true,
      notificationRequired: Boolean(input.notification),
      notificationDeliveredAt: input.notification ? emittedAt : null,
    },
  });
  await appendProgressEventDispatch(tx, created);
}
