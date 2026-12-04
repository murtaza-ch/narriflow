-- A preparation keeps the exact input it was admitted with. Layout evidence
-- depends only on source, analysed range and engine, so a clip edit made while
-- the preparation runs must not strand its result; completion authority reads
-- this instead of rebuilding the input from the (now edited) live clip. It is
-- written on create only. Rows admitted before this column exist keep NULL and
-- behave as before.
ALTER TABLE "ClipPreparation" ADD COLUMN "input" JSONB;

-- The column is part of the sealed input: the immutable-input trigger freezes it
-- on every update, like the other input columns (a NULL stays NULL, a value never
-- changes). This is the existing function from 20261031020000_clip_preparation
-- with "input" added to the frozen-column comparison; nothing else differs.
CREATE OR REPLACE FUNCTION protect_clip_preparation_input() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW."projectId",NEW."clipId",NEW."sourceRevision",NEW."editorRevision",NEW."bindingHash",NEW."engineHash",NEW."inputHash",NEW."inputStorageKey",NEW."inputEtag",NEW."inputByteLength",NEW."inputChecksumSha256",NEW."deploymentEpoch",NEW."operationDeadlineAt",NEW."createdAt",NEW."input") IS DISTINCT FROM
     ROW(OLD."projectId",OLD."clipId",OLD."sourceRevision",OLD."editorRevision",OLD."bindingHash",OLD."engineHash",OLD."inputHash",OLD."inputStorageKey",OLD."inputEtag",OLD."inputByteLength",OLD."inputChecksumSha256",OLD."deploymentEpoch",OLD."operationDeadlineAt",OLD."createdAt",OLD."input")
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
