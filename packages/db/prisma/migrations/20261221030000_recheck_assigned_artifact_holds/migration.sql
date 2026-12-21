-- Data only. Assigned execution artifacts parked by the old holds are asked again now.
--
-- Render Group and Clip Preparation outputs used to be held for their Project's whole life, so every re-render and
-- every re-preparation left its old files parked as `object_retained` with a 30-day revisit. The holds now keep an
-- output only while something can still use it (media-cleanup-holds.ts). Making the parked rows due lets the next
-- cleanup page ask the new holds: a row that is still held parks again, a superseded one is deleted.
--
-- Only open, unclaimed rows the hold port parked are touched; a claimed row keeps its page's claim. Rows already due
-- are left as they are, so running this twice changes nothing more.
--
-- The Worker that carries the new holds lists this migration in its readiness manifest, so this runs just before that
-- Worker deploys. A cleanup page the old Worker runs in between parks the rows it reaches for another 30 days. That
-- deletes nothing; running the same statement again once the new Worker is live wakes them.
UPDATE "MediaCleanupObligation"
SET "nextAttemptAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    "updatedAt" = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
WHERE "origin" = 'assigned_execution_artifact'
  AND "cleanupClass" = 'assigned_artifact'
  AND "completedAt" IS NULL
  AND "claimId" IS NULL
  AND "failureCode" = 'object_retained'
  AND "nextAttemptAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC');
