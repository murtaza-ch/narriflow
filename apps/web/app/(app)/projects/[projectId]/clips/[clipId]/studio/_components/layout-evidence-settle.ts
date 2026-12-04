import type { WorkflowStageUpdatedEvent } from "@narriflow/validators";

/**
 * A render or export of the Project settled (completed, partial or failed): the clip's layout evidence may have
 * been written or completed, since an export that covers more footage than the first render adds the missing
 * scenes. Events carry no clip, so every settled render of the Project counts; the read is one cheap column.
 */
export function settlesLayoutEvidence(event: Pick<WorkflowStageUpdatedEvent, "stage" | "status">): boolean {
  return event.stage === "clip_rendering" && (event.status === "completed" || event.status === "partial" || event.status === "failed");
}
