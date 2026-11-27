-- Configure's record on a link or Drive import's Content Pack: the draft
-- version, the language and the Finishing switch. Nullable; packs Configure
-- never wrote keep NULL.
ALTER TABLE "ContentPack" ADD COLUMN "configureDraft" JSONB;

-- A link or Drive import saved for later before this column existed is still
-- an open draft (draft = true). Resume reads its language and version from
-- this record, so give each one the record a fresh Commit writes: the first
-- draft version, the Project's language (NULL means detect) and no Finishing.
UPDATE "ContentPack" AS cp
SET "configureDraft" = jsonb_build_object(
  'version', 1,
  'languageCode', p."languageCode",
  'finishing', 'null'::jsonb
)
FROM "Project" AS p
WHERE p."id" = cp."projectId"
  AND cp."draft"
  AND cp."configureDraft" IS NULL
  AND p."sourceType" IN ('youtube', 'link');
