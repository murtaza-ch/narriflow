-- A generation's clip limit and clip lengths become "maxClips" (null is Auto) and "clipLengthRanges".
-- They replace the clip count, the length preset and the five duration fields everywhere a Content
-- Pack is stored. Rollout: docs/runbooks/clip-limit-cutover.md, whose query must return no rows first.
--
-- The preset is mapped before its key is dropped, so no explicit choice silently becomes Auto.
-- "maxClips" starts null everywhere: the old count never had an effect and 10 was its default, so
-- what a person meant by it can't be recovered. Durations set by hand under Auto become plain Auto.
--
-- Not converted: Recipe revisions and Standing Grants (this is a remap, not an owner's edit),
-- request fingerprints, and packs frozen in running work (the runbook drains those).
--
-- The EXCLUSIVE lock waits out every writer that freezes a pack (each reads ExecutionEpoch FOR
-- SHARE). The check below then repeats the runbook's query under that lock, so a request the old
-- Worker accepted just before its fence cannot land between the query and this conversion.
--
-- Recipes and upload settings are whole JSON documents, so a write the old Worker still had in hand
-- could put an old pack back after the conversion. The two constraints refuse it.
BEGIN;
LOCK TABLE "ExecutionEpoch" IN EXCLUSIVE MODE;
-- Taken before any row here, and never waited for: a save still open on either table would deadlock with
-- the conversion. The migration then fails with nothing changed, and is run again once that save ends.
LOCK TABLE "Recipe", "UploadSession" IN ACCESS EXCLUSIVE MODE NOWAIT;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "WorkflowRun" WHERE "stage" = 'moment_detection' AND "status" NOT IN ('completed', 'partial', 'failed', 'cancelled'))
    OR EXISTS (SELECT 1 FROM "ClipSelectionWindow" WHERE "status" IN ('queued', 'running'))
    OR EXISTS (SELECT 1 FROM "UploadSession" WHERE "status" IN ('initiating', 'uploading', 'finalizing', 'reconciling', 'compensating'))
    OR EXISTS (SELECT 1 FROM "AutopilotRule" WHERE "executionInput" IS NOT NULL)
    OR EXISTS (SELECT 1 FROM "ZoomWebhookJob" WHERE "status" IN ('queued', 'running') AND "executionTarget" ->> 'kind' = 'recording') THEN
    RAISE EXCEPTION 'clip_limit_and_length_ranges: fence the Worker and drain the work in docs/runbooks/clip-limit-cutover.md first';
  END IF;
END $$;

CREATE FUNCTION pg_temp.clip_length_ranges(preset TEXT) RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE preset
    WHEN 'under_30s' THEN ARRAY['under_30s']
    WHEN '30_to_60s' THEN ARRAY['30_to_59s']
    WHEN '60_to_120s' THEN ARRAY['60_to_89s', '90s_to_3m']
    WHEN '120_to_180s' THEN ARRAY['90s_to_3m']
    ELSE ARRAY['auto']
  END
$$;

-- A Content Pack held as JSON. The same seven fields leave, and the same two arrive.
CREATE FUNCTION pg_temp.converted_content_pack(pack JSONB) RETURNS JSONB LANGUAGE sql IMMUTABLE AS $$
  SELECT (pack - ARRAY['clipCountTarget', 'clipLengthPreset', 'clipDurationSecTarget', 'minDurationSec',
                       'preferredMinDurationSec', 'preferredMaxDurationSec', 'maxDurationSec'])
    || jsonb_build_object('maxClips', 'null'::jsonb, 'clipLengthRanges', to_jsonb(pg_temp.clip_length_ranges(pack ->> 'clipLengthPreset')))
$$;

-- Every pack row: Configure drafts, committed packs and packs bound to a run.
ALTER TABLE "ContentPack"
  ADD COLUMN "maxClips" INTEGER,
  ADD COLUMN "clipLengthRanges" TEXT[] NOT NULL DEFAULT ARRAY['auto']::TEXT[];

UPDATE "ContentPack"
SET "clipLengthRanges" = pg_temp.clip_length_ranges("clipLengthPreset")
WHERE "clipLengthPreset" <> 'auto';

ALTER TABLE "ContentPack"
  DROP COLUMN "clipCountTarget",
  DROP COLUMN "clipLengthPreset",
  DROP COLUMN "clipDurationSecTarget",
  DROP COLUMN "minDurationSec",
  DROP COLUMN "preferredMinDurationSec",
  DROP COLUMN "preferredMaxDurationSec",
  DROP COLUMN "maxDurationSec";

UPDATE "Recipe"
SET "contentPack" = pg_temp.converted_content_pack("contentPack")
WHERE jsonb_typeof("contentPack") = 'object';

-- The settings an Upload Session froze, which its handoff and a resumed upload read.
UPDATE "UploadSession"
SET "generationSettings" = jsonb_set("generationSettings", '{contentPack}', pg_temp.converted_content_pack("generationSettings" -> 'contentPack'))
WHERE jsonb_typeof("generationSettings" -> 'contentPack') = 'object';

-- A replayed Recipe create or duplicate answers with the Recipe it saved.
UPDATE "OperationReceipt"
SET "result" = jsonb_set("result", '{contentPack}', pg_temp.converted_content_pack("result" -> 'contentPack'))
WHERE "command" IN ('create_recipe', 'duplicate_recipe')
  AND jsonb_typeof("result" -> 'contentPack') = 'object';

ALTER TABLE "Recipe" ADD CONSTRAINT "Recipe_contentPack_current_fields" CHECK (
  NOT ("contentPack" ?| ARRAY['clipCountTarget', 'clipLengthPreset', 'clipDurationSecTarget', 'minDurationSec',
                              'preferredMinDurationSec', 'preferredMaxDurationSec', 'maxDurationSec']));
ALTER TABLE "UploadSession" ADD CONSTRAINT "UploadSession_contentPack_current_fields" CHECK (
  NOT (("generationSettings" -> 'contentPack') ?| ARRAY['clipCountTarget', 'clipLengthPreset', 'clipDurationSecTarget', 'minDurationSec',
                                                        'preferredMinDurationSec', 'preferredMaxDurationSec', 'maxDurationSec']));

DROP FUNCTION pg_temp.converted_content_pack(JSONB);
DROP FUNCTION pg_temp.clip_length_ranges(TEXT);

COMMIT;
