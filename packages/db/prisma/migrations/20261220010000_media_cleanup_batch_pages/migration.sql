-- DEPLOY PRECONDITION: apply only when no execution restore is in progress.
-- A restore slice's only cleanup wake may be a dispatch retired here. If a
-- restore is running, finish it first; once Cron resumes, the hourly sweep
-- recovers any open cleanup row. (docs/runbooks/execution-restore.md)
--
-- Media cleanup runs as batched maintenance pages (ADR 0010, 2026-12-20).
--
-- Two dispatch shapes are retired:
--   1. the per-key `media_cleanup` OperationDriver and its lease timers;
--   2. the old range drain pages, `mc1.<ms>.<id>.<ms>.<id>[.<ms>.<id>]`, which the
--      new page parser rejects. New pages are `mc1.<ms>.<tag>`, one point only,
--      so the pattern below, which needs at least two points, never matches them.
-- None of them ever had an ExecutionAttempt (the only FK, ON DELETE RESTRICT).
--
-- Page and inbox receipts store the dispatch IDs they woke in a uuid array
-- with no FK. A receipt replayed after this migration would name a missing
-- dispatch, which fails delivery and strands every ID after it, including a
-- live continuation. So the retired IDs are first removed from every receipt,
-- keeping all other IDs in their original order.
--
-- No open obligation depends on a retired dispatch: the hourly cleanup wake
-- page queues a page for any due, claimable row, and restore redispatch queues
-- pages for every open row.
CREATE TEMPORARY TABLE "_RetiredCleanupDispatch" AS
SELECT id FROM "ExecutionDispatch"
WHERE "subjectKind" = 'media_cleanup'
   OR (kind = 'maintenance' AND "subjectKind" = 'maintenance'
       AND "subjectId" ~ '^mc1\.(0|[1-9][0-9]{0,12})\.[a-f0-9]{32}\.(0|[1-9][0-9]{0,12})\.[a-f0-9]{32}(\.(0|[1-9][0-9]{0,12})\.[a-f0-9]{32})?$');

UPDATE "ExecutionInboxReceipt" AS r
SET "wakeDispatchIds" = ARRAY(
  SELECT w.id FROM unnest(r."wakeDispatchIds") WITH ORDINALITY AS w(id, ord)
  WHERE NOT EXISTS (SELECT 1 FROM "_RetiredCleanupDispatch" x WHERE x.id = w.id)
  ORDER BY w.ord)
WHERE r."wakeDispatchIds" && ARRAY(SELECT id FROM "_RetiredCleanupDispatch");

DELETE FROM "ExecutionDispatch" WHERE id IN (SELECT id FROM "_RetiredCleanupDispatch");

DROP TABLE "_RetiredCleanupDispatch";

DROP INDEX IF EXISTS "ExecutionDispatch_cleanup_base_idx";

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
