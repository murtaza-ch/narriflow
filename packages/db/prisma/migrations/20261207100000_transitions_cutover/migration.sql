-- Transitions cutover (opus-transitions T4/T5). The whole-clip transition
-- (`studioEdits.transition`) and the Motion tool's per-target media motions
-- (`Clip.mediaMotions`) are gone: `studioEdits.transitions` (seam records) and
-- `studioEdits.animations` (blocks) replace them and read as their defaults
-- when absent. Pre-production policy: the old values are dropped, not
-- converted. The `motion_applied` analytics enum value stays in Postgres.

-- A clip whose output changes here is treated like a saved edit, before its
-- old fields are stripped (the selection reads them):
-- 1. Its ordinary renders (not bound to an export) still show the removed
--    Motion effects. They are deleted and their objects handed to Media
--    Cleanup as a document save does (clip_editor_document_persistence /
--    mutable_render). The retention sweep queues obligations admitted here.
--    Export-bound renders are history and stay.
-- 2. It gets a new revision: export reuse matches on revision, so a finished
--    export with the removed effects is not handed out for the new document.
CREATE TEMP TABLE "_transitions_cutover_clip" AS
SELECT "id", "projectId"
FROM "Clip"
WHERE (jsonb_typeof("studioEdits") = 'object' AND "studioEdits" ? 'transition')
   OR (jsonb_typeof("mediaMotions") = 'array' AND jsonb_array_length("mediaMotions") > 0);

WITH "stale" AS (
  DELETE FROM "ClipRender" r
  USING "_transitions_cutover_clip" c
  WHERE r."clipId" = c."id"
    AND r."exportVariantId" IS NULL
  RETURNING r."clipId", r."storageKey"
)
INSERT INTO "MediaCleanupObligation" ("id", "origin", "projectId", "clipId", "cleanupClass", "objectKey", "updatedAt")
SELECT DISTINCT ON (s."storageKey")
  gen_random_uuid(), 'clip_editor_document_persistence', c."projectId", s."clipId", 'mutable_render', s."storageKey", now()
FROM "stale" s
JOIN "_transitions_cutover_clip" c ON c."id" = s."clipId"
WHERE s."storageKey" IS NOT NULL
ON CONFLICT ("origin", "cleanupClass", "objectKey") DO NOTHING;

UPDATE "Clip" k
SET "editorRevision" = k."editorRevision" + 1
FROM "_transitions_cutover_clip" c
WHERE k."id" = c."id";

DROP TABLE "_transitions_cutover_clip";

-- Studio edits lose the whole-clip transition.
UPDATE "Clip"
SET "studioEdits" = "studioEdits" - 'transition'
WHERE jsonb_typeof("studioEdits") = 'object'
  AND "studioEdits" ? 'transition';

-- The captured original editor document is a whole Editor Document: it loses
-- `mediaMotions` (the document schema is strict) and the studio-edits transition.
UPDATE "Clip"
SET "editorOriginal" = "editorOriginal" - 'mediaMotions'
WHERE jsonb_typeof("editorOriginal") = 'object'
  AND "editorOriginal" ? 'mediaMotions';

UPDATE "Clip"
SET "editorOriginal" = jsonb_set(
  "editorOriginal",
  '{studioEdits}',
  ("editorOriginal"->'studioEdits') - 'transition'
)
WHERE jsonb_typeof("editorOriginal"->'studioEdits') = 'object'
  AND "editorOriginal"->'studioEdits' ? 'transition';

-- Export renders freeze a clip snapshot with the same two fields.
UPDATE "ClipRender"
SET "clipSnapshot" = "clipSnapshot" - 'mediaMotions'
WHERE jsonb_typeof("clipSnapshot") = 'object'
  AND "clipSnapshot" ? 'mediaMotions';

UPDATE "ClipRender"
SET "clipSnapshot" = jsonb_set(
  "clipSnapshot",
  '{studioEdits}',
  ("clipSnapshot"->'studioEdits') - 'transition'
)
WHERE jsonb_typeof("clipSnapshot"->'studioEdits') = 'object'
  AND "clipSnapshot"->'studioEdits' ? 'transition';

ALTER TABLE "Clip" DROP COLUMN IF EXISTS "mediaMotions";
