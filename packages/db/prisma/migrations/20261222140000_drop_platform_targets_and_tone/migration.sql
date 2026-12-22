-- A generation no longer has platform targets or tone preferences: each only added a line to the
-- proposer's prompt. The old Worker reads and writes both columns, so apply this with the deploy.
--
-- Not changed: AutopilotRule.executionInput and ZoomWebhookJob.executionTarget are hashed as stored.
-- Their readers ignore the two keys.
ALTER TABLE "ContentPack"
  DROP COLUMN "platformTargets",
  DROP COLUMN "toneConstraints";

UPDATE "Recipe"
SET "contentPack" = "contentPack" - 'platformTargets' - 'toneConstraints'
WHERE "contentPack" ?| ARRAY['platformTargets', 'toneConstraints'];

-- The settings an Upload Session froze.
UPDATE "UploadSession"
SET "generationSettings" = "generationSettings" #- '{contentPack,platformTargets}' #- '{contentPack,toneConstraints}'
WHERE "generationSettings" -> 'contentPack' ?| ARRAY['platformTargets', 'toneConstraints'];

-- A replayed Recipe create or duplicate answers with the Recipe it saved.
UPDATE "OperationReceipt"
SET "result" = "result" #- '{contentPack,platformTargets}' #- '{contentPack,toneConstraints}'
WHERE "command" IN ('create_recipe', 'duplicate_recipe')
  AND "result" -> 'contentPack' ?| ARRAY['platformTargets', 'toneConstraints'];
