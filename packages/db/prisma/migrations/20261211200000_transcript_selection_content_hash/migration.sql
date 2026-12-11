-- Selection windows frozen before this migration carry a JavaScript digest the new code never
-- reproduces: an in-flight selection would wait forever or halt execution restore. The EXCLUSIVE
-- lock waits out every execution writer (each reads ExecutionEpoch FOR SHARE), and the check below
-- proves under that lock that no execution is live. The insert trigger at the end then refuses any
-- later window whose hash is not the transcript's current one, so an old Worker that outlives the
-- check fails instead of freezing an old digest. Rollout: docs/runbooks/transcript-selection-hash-rollout.md.
-- One explicit transaction keeps the epoch lock until the trigger exists.
BEGIN;
LOCK TABLE "ExecutionEpoch" IN EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "ExecutionDispatch" WHERE "acknowledgedAt" IS NULL AND "deadLetteredAt" IS NULL)
    OR EXISTS (SELECT 1 FROM "IngestJob" WHERE "status" IN ('queued', 'running'))
    OR EXISTS (SELECT 1 FROM "WorkflowRun" WHERE "status" NOT IN ('completed', 'partial', 'failed', 'cancelled'))
    OR EXISTS (SELECT 1 FROM "ClipSelectionWindow" WHERE "status" IN ('queued', 'running')) THEN
    RAISE EXCEPTION 'transcript_selection_content_hash: fence the Worker and drain execution first';
  END IF;
END $$;

-- Selection proves a transcript's content is unchanged by comparing this column, so a Worker
-- never loads and hashes the full word graph per admission (a 2-hour transcript is ~3.5 MB of JSON).
-- `convert_to` is marked STABLE only because encoding conversions could change; this database
-- is UTF8 and the target is fixed, so the wrapper is immutable in fact.
CREATE FUNCTION "narriflow_utf8_sha256"(value text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$ SELECT encode(sha256(convert_to(value, 'UTF8')), 'hex') $$;

-- Covers what a transcript says. Its lineage (generation, attempt, source audio, revision) is
-- compared column by column beside it. Existing rows are filled when the column is added.
ALTER TABLE "Transcript" ADD COLUMN "selectionContentHash" CHAR(64) NOT NULL
  GENERATED ALWAYS AS ("narriflow_utf8_sha256"(
    coalesce(length("text"), -1)::text || ':' || coalesce("text", '') || ':' ||
    coalesce("utterancesJson"::text, 'null') || ':' || coalesce("speakerCount"::text, '') || ':' ||
    coalesce(length("languageCode"), -1)::text || ':' || coalesce("languageCode", ''))) STORED;

-- A window is frozen from the transcript as it is now. Old Workers computed a different digest
-- and are refused here; current code reads this column under the parent lock before inserting.
CREATE FUNCTION protect_clip_selection_window_transcript() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Transcript" WHERE "id" = NEW."transcriptId" AND "selectionContentHash" = NEW."transcriptContentHash") THEN
    RAISE EXCEPTION 'Selection window transcript content is not current' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "ClipSelectionWindow_transcript_current" BEFORE INSERT ON "ClipSelectionWindow"
  FOR EACH ROW EXECUTE FUNCTION protect_clip_selection_window_transcript();
COMMIT;
