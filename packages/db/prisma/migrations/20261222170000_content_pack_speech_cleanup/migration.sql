-- One speech cleanup setting replaces the pause and filler switches. The old Worker reads and writes
-- both columns, so apply this with the deploy.
--
-- Stored settings convert to free Rule-based cleanup, so nothing saved before AI cleanup existed spends
-- credits: pauses at Balanced when silences were on, and hesitations and stutters when fillers were on.
--
-- Not changed: AutopilotRule.executionInput and ZoomWebhookJob.executionTarget are hashed as stored.
-- Their readers ignore the two keys, so a cycle frozen before the deploy runs without cleanup.
CREATE FUNCTION "narriflow_speech_cleanup_from_switches"(pack JSONB) RETURNS JSONB
LANGUAGE SQL IMMUTABLE AS $$
  SELECT CASE
    WHEN COALESCE((pack ->> 'removeFillerWords')::BOOLEAN, FALSE) THEN jsonb_build_object(
      'mode', 'rule',
      'pauses', CASE WHEN COALESCE((pack ->> 'removeSilences')::BOOLEAN, FALSE) THEN 'balanced' ELSE 'off' END,
      'fillers', '["hesitation", "stutter"]'::JSONB)
    WHEN COALESCE((pack ->> 'removeSilences')::BOOLEAN, FALSE) THEN '{"mode": "rule", "pauses": "balanced", "fillers": []}'::JSONB
    ELSE '{"mode": "off"}'::JSONB
  END
$$;

ALTER TABLE "ContentPack" ADD COLUMN "speechCleanup" JSONB NOT NULL DEFAULT '{"mode": "off"}';

UPDATE "ContentPack"
SET "speechCleanup" = "narriflow_speech_cleanup_from_switches"(
  jsonb_build_object('removeSilences', "removeSilences", 'removeFillerWords', "removeFillerWords"))
WHERE "removeSilences" OR "removeFillerWords";

ALTER TABLE "ContentPack"
  DROP COLUMN "removeSilences",
  DROP COLUMN "removeFillerWords";

UPDATE "Recipe"
SET "contentPack" = ("contentPack" - 'removeSilences' - 'removeFillerWords')
  || jsonb_build_object('speechCleanup', "narriflow_speech_cleanup_from_switches"("contentPack"))
WHERE "contentPack" ?| ARRAY['removeSilences', 'removeFillerWords'];

-- The settings an Upload Session froze.
UPDATE "UploadSession"
SET "generationSettings" = jsonb_set(
  "generationSettings",
  '{contentPack}',
  (("generationSettings" -> 'contentPack') - 'removeSilences' - 'removeFillerWords')
    || jsonb_build_object('speechCleanup', "narriflow_speech_cleanup_from_switches"("generationSettings" -> 'contentPack')))
WHERE "generationSettings" -> 'contentPack' ?| ARRAY['removeSilences', 'removeFillerWords'];

-- A replayed Recipe create or duplicate answers with the Recipe it saved.
UPDATE "OperationReceipt"
SET "result" = jsonb_set(
  "result",
  '{contentPack}',
  (("result" -> 'contentPack') - 'removeSilences' - 'removeFillerWords')
    || jsonb_build_object('speechCleanup', "narriflow_speech_cleanup_from_switches"("result" -> 'contentPack')))
WHERE "command" IN ('create_recipe', 'duplicate_recipe')
  AND "result" -> 'contentPack' ?| ARRAY['removeSilences', 'removeFillerWords'];

DROP FUNCTION "narriflow_speech_cleanup_from_switches"(JSONB);
