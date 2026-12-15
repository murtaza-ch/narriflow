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
BEGIN;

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

DROP FUNCTION pg_temp.converted_content_pack(JSONB);
DROP FUNCTION pg_temp.clip_length_ranges(TEXT);

COMMIT;
