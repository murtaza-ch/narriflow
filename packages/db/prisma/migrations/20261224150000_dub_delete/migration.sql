-- A person can delete one dub (ADR 0010, amended 2026-12-24). A dub whose voice other dubs still play is
-- hidden instead: its row keeps the voice until the last of them is deleted.
-- The Worker that runs before the deploy keeps working: nothing sets the column before the new Worker does.
ALTER TABLE "ClipDub" ADD COLUMN "removedAt" TIMESTAMP(3);
ALTER TABLE "ClipDub" ADD CONSTRAINT "ClipDub_removed_voice_shape" CHECK (
  "removedAt" IS NULL OR ("status" = 'completed' AND "voiceDubId" IS NULL)
);

-- The same dub can be made again while the hidden row keeps the voice.
DROP INDEX "ClipDub_current_tuple_key";
CREATE UNIQUE INDEX "ClipDub_current_tuple_key" ON "ClipDub"("clipId","targetLanguageCode","voice","aspectRatio","editorRevision") WHERE status<>'failed' AND "removedAt" IS NULL;

-- A completed dub stays immutable, except that it can be removed, once.
CREATE OR REPLACE FUNCTION protect_dub_request() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."frozenRequest" IS NOT NULL AND (NEW."workflowRunId",NEW."frozenRequest",NEW."requestHash",NEW."operationDeadlineAt",NEW."projectId",NEW."clipId",NEW."aspectRatio",NEW."targetLanguageCode",NEW.voice,NEW.provider,NEW.model,NEW."createdAt",NEW."voiceSubjectHash") IS DISTINCT FROM
    (OLD."workflowRunId",OLD."frozenRequest",OLD."requestHash",OLD."operationDeadlineAt",OLD."projectId",OLD."clipId",OLD."aspectRatio",OLD."targetLanguageCode",OLD.voice,OLD.provider,OLD.model,OLD."createdAt",OLD."voiceSubjectHash") THEN
    RAISE EXCEPTION 'Accepted dubbing request is immutable' USING ERRCODE='23514';
  END IF;
  IF OLD."removedAt" IS NOT NULL AND NEW."removedAt" IS DISTINCT FROM OLD."removedAt" THEN
    RAISE EXCEPTION 'A removed dub stays removed' USING ERRCODE='23514';
  END IF;
  IF (OLD.status::text='completed' OR OLD."frozenRequest" IS NOT NULL AND OLD.status::text='failed' AND EXISTS(SELECT 1 FROM "WorkflowRun" WHERE id=OLD."workflowRunId" AND status IN ('failed','cancelled','completed','partial')))
    AND (to_jsonb(NEW)-'updatedAt'-'removedAt') IS DISTINCT FROM (to_jsonb(OLD)-'updatedAt'-'removedAt') THEN
    RAISE EXCEPTION 'Terminal dubbing request history is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
