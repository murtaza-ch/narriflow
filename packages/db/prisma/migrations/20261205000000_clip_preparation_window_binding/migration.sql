-- A Clip Preparation is bound to the source, its padded window and the engine, not to an
-- editor revision: the key is rebuilt from live Project, source and transcript state plus
-- the three columns below, so no copy of the input is stored on the row. Run only with
-- admission closed and ClipPreparation and RenderGroup drained
-- (docs/runbooks/serverless-cutover.md steps 3-5 and 9). Updates and deletes no row:
-- RenderGroup.preparationId cascades, so deleting an old row would delete its render history.
BEGIN;

ALTER TABLE "ClipPreparation"
  ADD COLUMN "windowStartMs" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "windowEndMs"   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "audiogramColor" VARCHAR(7);
ALTER TABLE "ClipPreparation" ALTER COLUMN "windowStartMs" DROP DEFAULT, ALTER COLUMN "windowEndMs" DROP DEFAULT;
-- Rows from before this migration keep [0,0]: dead by engine hash and binding, never read as reusable.
ALTER TABLE "ClipPreparation" ADD CONSTRAINT "ClipPreparation_window" CHECK (
  "windowStartMs" >= 0 AND "windowEndMs" >= "windowStartMs"
  AND ("audiogramColor" IS NULL OR "audiogramColor" ~ '^#[0-9A-Fa-f]{6}$'));

-- The immutable-input trigger function of 20261031020000_clip_preparation, with the window and
-- colour in the frozen-column comparison and the editor revision out of it. Nothing else differs.
CREATE OR REPLACE FUNCTION protect_clip_preparation_input() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW."projectId",NEW."clipId",NEW."sourceRevision",NEW."windowStartMs",NEW."windowEndMs",NEW."audiogramColor",NEW."bindingHash",NEW."engineHash",NEW."inputHash",NEW."inputStorageKey",NEW."inputEtag",NEW."inputByteLength",NEW."inputChecksumSha256",NEW."deploymentEpoch",NEW."operationDeadlineAt",NEW."createdAt") IS DISTINCT FROM
     ROW(OLD."projectId",OLD."clipId",OLD."sourceRevision",OLD."windowStartMs",OLD."windowEndMs",OLD."audiogramColor",OLD."bindingHash",OLD."engineHash",OLD."inputHash",OLD."inputStorageKey",OLD."inputEtag",OLD."inputByteLength",OLD."inputChecksumSha256",OLD."deploymentEpoch",OLD."operationDeadlineAt",OLD."createdAt")
  THEN RAISE EXCEPTION 'ClipPreparation input is immutable'; END IF;
  IF OLD.status IN ('completed','failed','superseded') AND (to_jsonb(NEW)-'updatedAt') IS DISTINCT FROM (to_jsonb(OLD)-'updatedAt') THEN
    RAISE EXCEPTION 'Terminal ClipPreparation is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW."chargedAttempts"<OLD."chargedAttempts" OR NEW."chargedAttempts">OLD."chargedAttempts"+1 THEN
    RAISE EXCEPTION 'ClipPreparation charge history cannot reset' USING ERRCODE='23514';
  END IF;
  IF NEW.generation<>OLD.generation AND NOT (NEW.generation=OLD.generation+1 AND NEW.status='queued'
    AND (OLD.status='running' OR (OLD.status='queued' AND OLD."attemptToken" IS NOT NULL))
    AND NEW."attemptToken" IS NULL AND NEW."executorOwner" IS NULL AND NEW."leaseExpiresAt" IS NULL) THEN
    RAISE EXCEPTION 'ClipPreparation retry requires prior ownership revocation' USING ERRCODE='23514';
  END IF;
  IF OLD."attemptToken" IS NOT NULL AND NEW."attemptToken" IS DISTINCT FROM OLD."attemptToken" AND NEW.generation=OLD.generation THEN
    RAISE EXCEPTION 'ClipPreparation attempt identity is immutable within its generation' USING ERRCODE='23514';
  END IF;
  IF OLD.status='running' AND NEW.status='running' AND NEW."executorOwner" IS DISTINCT FROM OLD."executorOwner" THEN
    RAISE EXCEPTION 'ClipPreparation executor owner is immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.status='completed' AND OLD.status<>'running' THEN
    RAISE EXCEPTION 'ClipPreparation completion requires started ownership' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE "ClipPreparation" DROP CONSTRAINT "ClipPreparation_positive";
ALTER TABLE "ClipPreparation" ADD CONSTRAINT "ClipPreparation_positive"
  CHECK ("sourceRevision">0 AND "generation">0 AND "deploymentEpoch">0 AND "chargedAttempts" BETWEEN 0 AND 3);
ALTER TABLE "ClipPreparation" DROP COLUMN "editorRevision";

-- One key no longer means one row for ever: a fresh row after a failed or superseded one, the retry of a
-- transient failure and a re-cut after the proxy retired all reuse a key. The invariant that remains is
-- one in-flight row per key and epoch.
ALTER TABLE "ClipPreparation" DROP CONSTRAINT "ClipPreparation_clipId_bindingHash_deploymentEpoch_key";
CREATE UNIQUE INDEX "ClipPreparation_in_flight_key" ON "ClipPreparation"("clipId","bindingHash","deploymentEpoch")
  WHERE status IN ('queued','running');
CREATE INDEX "ClipPreparation_adoption_idx" ON "ClipPreparation"("clipId","deploymentEpoch","status","windowStartMs");

COMMIT;
