import type { ExecutionSubjectKind } from "@narriflow/validators/execution";

/**
 * Whether a subject's id is the UUID of a domain row, and so safe to log. Every other subject id
 * can carry a cursor or another attempt's token: a maintenance continuation names the last row it
 * read (`mt1.h.<cutoff>.deadlines.<time>.<32 hex>`), and that row id can be an attempt token. Each
 * kind is listed so a new kind must be classified before it compiles.
 */
const ROW_SUBJECTS = {
  ingest_job: true, workflow_run: true, render_group: true, clip_selection_window: true, clip_preparation: true,
  upload_session: true, social_publication: true, generation_finishing: true, dubbing: true, export_bundle: true,
  generated_media: true, thumbnail_frame: true, workflow_event: true, workspace_event: true,
  completion_callback: false, webhook_subscription: false, workspace_billing: false, autopilot_rule: false,
  zoom_notification: false, outbound_probe: false, outbound_delivery: false, library_index: false, notification: false,
  media_cleanup: false, standing_grant: false, pending_workspace: false, retention: false, maintenance: false,
} as const satisfies Record<ExecutionSubjectKind, boolean>;

const ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DispatchLogFields {
  dispatchId: string;
  kind: string;
  subjectKind: string;
  subjectId?: string;
}

/** The only dispatch fields a log line or a failure report may carry. Never an attempt token,
 * a wake kind or a cursor. */
export function dispatchLogContext(dispatch: { dispatchId: string; kind: string; subject: { kind: string; id: string } }): DispatchLogFields {
  const safe = (ROW_SUBJECTS as Record<string, boolean>)[dispatch.subject.kind] === true && ROW_ID.test(dispatch.subject.id);
  return {
    dispatchId: dispatch.dispatchId,
    kind: dispatch.kind,
    subjectKind: dispatch.subject.kind,
    ...(safe ? { subjectId: dispatch.subject.id } : {}),
  };
}
