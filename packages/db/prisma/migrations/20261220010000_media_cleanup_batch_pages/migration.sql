-- Media cleanup runs as batched maintenance pages (ADR 0010, 2026-12-20).
-- The per-key `media_cleanup` OperationDriver and its lease timers are gone.
-- Their dispatches never had attempts; open obligations are reached again by
-- the hourly cleanup wake recovery, which queues a page.
DELETE FROM "ExecutionDispatch" WHERE "subjectKind" = 'media_cleanup';

DROP INDEX "ExecutionDispatch_cleanup_base_idx";

ALTER TABLE "ExecutionDispatch" DROP CONSTRAINT "ExecutionDispatch_reference_check";
ALTER TABLE "ExecutionDispatch" ADD CONSTRAINT "ExecutionDispatch_reference_check" CHECK (
  "generation" > 0 AND "deploymentEpoch" > 0 AND "inputHash" ~ '^[a-f0-9]{64}$'
  AND "subjectId" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'
  AND "kind" IN ('import_pipeline','render_run','operation_driver','maintenance','project_progress','local_fetch','modal_execution')
  AND "subjectKind" IN ('ingest_job','workflow_run','render_group','clip_selection_window','clip_preparation','upload_session','social_publication','completion_callback','webhook_subscription','workspace_billing','autopilot_rule','zoom_notification','generation_finishing','dubbing','export_bundle','generated_media','thumbnail_frame','native_validation','outbound_probe','outbound_delivery','library_index','notification','workflow_event','workspace_event','standing_grant','pending_workspace','retention','maintenance')
  AND "deliveryAttempts" >= 0
  AND (("deliveryToken" IS NULL) = ("deliveryLeaseExpiresAt" IS NULL))
  AND NOT ("acknowledgedAt" IS NOT NULL AND "deadLetteredAt" IS NOT NULL)
  AND (("deadlineKind" IS NULL) = ("observedDeadlineAt" IS NULL))
  AND ("deadlineKind" IS NULL OR "deadlineKind" IN ('lease','operation','provider_submission','provider_result','retry'))
);
