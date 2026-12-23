-- Dubs cost monthly credits instead of a monthly count (ADR 0012, amended 2026-12-24).
-- The Worker that runs before the deploy keeps working: the columns are nullable and the enum
-- values it still uses ("DubStatus" unknown, "GenerationUsageKind" dub) stay in the database, and so do
-- its dub reservations, which the new Worker never reads.
-- DEPLOY NOTE: apply with no live dubbing run. A dub accepted before the deploy has no debit,
-- so the new Worker fails it (free) instead of starting it.
CREATE TYPE "DubCreditDebitState" AS ENUM ('reserved', 'settled', 'released');

-- No foreign keys: deleting a clip, Project or Workspace never refunds a settled debit.
CREATE TABLE "DubCreditDebit" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "dubId" UUID NOT NULL,
  "projectId" UUID NOT NULL,
  "clipId" UUID NOT NULL,
  "actorUserId" UUID NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "debitSeconds" INTEGER NOT NULL,
  "state" "DubCreditDebitState" NOT NULL DEFAULT 'reserved',
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "settledAt" TIMESTAMP(3),
  "releasedAt" TIMESTAMP(3),
  CONSTRAINT "DubCreditDebit_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DubCreditDebit_debitSeconds_whole_credits" CHECK ("debitSeconds" > 0 AND "debitSeconds" % 60 = 0),
  CONSTRAINT "DubCreditDebit_state_times" CHECK (
    ("state" = 'settled') = ("settledAt" IS NOT NULL) AND ("state" = 'released') = ("releasedAt" IS NOT NULL)
  )
);
CREATE UNIQUE INDEX "DubCreditDebit_dubId_key" ON "DubCreditDebit"("dubId");
CREATE INDEX "DubCreditDebit_workspaceId_periodStart_state_idx" ON "DubCreditDebit"("workspaceId", "periodStart", "state");
CREATE INDEX "DubCreditDebit_state_createdAt_id_idx" ON "DubCreditDebit"("state", "createdAt", "id");

-- What a dub's voice says and when. A later dub of the same clip with the same subject plays the
-- voice of the dub it names, so nobody pays twice for the same words.
ALTER TABLE "ClipDub"
  ADD COLUMN "voiceSubjectHash" CHAR(64),
  ADD COLUMN "voiceDubId" UUID;
ALTER TABLE "ClipDub"
  ADD CONSTRAINT "ClipDub_voiceDubId_fkey"
    FOREIGN KEY ("voiceDubId") REFERENCES "ClipDub"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ClipDub_voiceSubjectHash_hex" CHECK ("voiceSubjectHash" ~ '^[0-9a-f]{64}$'),
  -- A dub that plays another dub's voice is born finished: it has no run, no request and no debit.
  ADD CONSTRAINT "ClipDub_reused_voice_shape" CHECK (
    "voiceDubId" IS NULL OR ("voiceDubId" <> "id" AND "status" = 'completed' AND "workflowRunId" IS NULL AND "audioStorageKey" IS NOT NULL)
  );
CREATE INDEX "ClipDub_voiceDubId_idx" ON "ClipDub"("voiceDubId");

-- Every completed dub is immutable, also one without a request of its own.
CREATE OR REPLACE FUNCTION protect_dub_request() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."frozenRequest" IS NOT NULL AND (NEW."workflowRunId",NEW."frozenRequest",NEW."requestHash",NEW."operationDeadlineAt",NEW."projectId",NEW."clipId",NEW."aspectRatio",NEW."targetLanguageCode",NEW.voice,NEW.provider,NEW.model,NEW."createdAt",NEW."voiceSubjectHash") IS DISTINCT FROM
    (OLD."workflowRunId",OLD."frozenRequest",OLD."requestHash",OLD."operationDeadlineAt",OLD."projectId",OLD."clipId",OLD."aspectRatio",OLD."targetLanguageCode",OLD.voice,OLD.provider,OLD.model,OLD."createdAt",OLD."voiceSubjectHash") THEN
    RAISE EXCEPTION 'Accepted dubbing request is immutable' USING ERRCODE='23514';
  END IF;
  IF (OLD.status::text='completed' OR OLD."frozenRequest" IS NOT NULL AND OLD.status::text='failed' AND EXISTS(SELECT 1 FROM "WorkflowRun" WHERE id=OLD."workflowRunId" AND status IN ('failed','cancelled','completed','partial')))
    AND (to_jsonb(NEW)-'updatedAt') IS DISTINCT FROM (to_jsonb(OLD)-'updatedAt') THEN
    RAISE EXCEPTION 'Terminal dubbing request history is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

-- A dub whose provider outcome is unknown is a failed dub now: it is free and can be made again.
DROP TRIGGER "ClipDub_unknown_immutable" ON "ClipDub";
DROP FUNCTION protect_unknown_dub_outcome();
UPDATE "ClipDub" SET "status" = 'failed', "errorCode" = 'dub_provider_outcome_unknown', "updatedAt" = CURRENT_TIMESTAMP WHERE "status" = 'unknown';
