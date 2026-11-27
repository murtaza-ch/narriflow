-- The logo belongs to the Brand Profile (`visualIdentity.logo`), not to its
-- caption styles. Frozen Project and Upload Session style snapshots keep the
-- logo fields they already hold.
BEGIN;

-- 1. Each profile's logo: its live default look's logo, else the first live
--    member look with one by membership position then id, else null. Only a
--    look with the profile's own owner counts (a legacy membership may cross
--    Workspaces of one owner; a personal profile owns its personal Workspace), and only a key within the schema's 1024 bound
--    (octet_length, so it also holds in UTF-16 code units). The old asset-id
--    keys are dropped. Bounds are clamped to the schema's so a stored profile
--    always parses.
UPDATE "BrandProfile" AS p
SET "visualIdentity" = (p."visualIdentity" - 'primaryLogoAssetId' - 'alternateLogoAssetId')
  || jsonb_build_object('logo', (
    SELECT jsonb_build_object(
      'storageKey', t."logoStorageKey",
      'position', CASE
        WHEN t."logoPosition" IN ('top-left', 'top-center', 'top-right', 'mid-left', 'center', 'mid-right', 'bot-left', 'bot-center', 'bot-right')
          THEN t."logoPosition"
        ELSE 'bot-right'
      END,
      'opacity', LEAST(GREATEST(t."logoOpacity", 10), 100),
      'scalePct', LEAST(GREATEST(t."logoScalePct", 5), 40)
    )
    FROM "BrandProfileTemplate" AS m
    JOIN "BrandTemplate" AS t ON t."id" = m."templateId"
    WHERE m."profileId" = p."id"
      AND t."deletedAt" IS NULL
      AND t."logoStorageKey" IS NOT NULL
      AND t."logoStorageKey" <> ''
      AND octet_length(t."logoStorageKey") <= 1024
      AND (
        (p."workspaceId" IS NOT NULL AND t."workspaceId" = p."workspaceId")
        -- A personal profile (no Workspace) owns its user's personal-Workspace
        -- looks, which carry that Workspace's id, and any legacy look with no
        -- Workspace. This is the service's membership rule for a personal
        -- owner (`templateMembershipOwnerWhere`).
        OR (p."workspaceId" IS NULL AND (
          (t."workspaceId" IS NULL AND t."userId" = p."userId")
          OR EXISTS (
            SELECT 1 FROM "Workspace" AS w
            WHERE w."id" = t."workspaceId" AND w."personalOwnerUserId" = p."userId"
          )
        ))
      )
    ORDER BY CASE WHEN t."id" = p."defaultTemplateId" THEN 0 ELSE 1 END, m."position", t."id"
    LIMIT 1
  ))
WHERE jsonb_typeof(p."visualIdentity") = 'object';

-- 2. The identity embedded in frozen profile snapshots uses the same strict
--    schema: drop the old keys and add an empty logo. Their `style` (and the
--    matching `brandSnapshot` column) keep their frozen logo fields.
UPDATE "Project"
SET "brandProfileSnapshot" = jsonb_set(
  "brandProfileSnapshot",
  '{identity}',
  (("brandProfileSnapshot" -> 'identity') - 'primaryLogoAssetId' - 'alternateLogoAssetId') || '{"logo": null}'::jsonb
)
WHERE jsonb_typeof("brandProfileSnapshot") = 'object'
  AND jsonb_typeof("brandProfileSnapshot" -> 'identity') = 'object';

UPDATE "UploadSession"
SET "brandProfileSnapshot" = jsonb_set(
  "brandProfileSnapshot",
  '{identity}',
  (("brandProfileSnapshot" -> 'identity') - 'primaryLogoAssetId' - 'alternateLogoAssetId') || '{"logo": null}'::jsonb
)
WHERE jsonb_typeof("brandProfileSnapshot") = 'object'
  AND jsonb_typeof("brandProfileSnapshot" -> 'identity') = 'object';

-- 3. A profile asset no longer has a logo role: existing ones become images.
UPDATE "BrandProfileAsset" SET "role" = 'image' WHERE "role" = 'logo';

CREATE TYPE "BrandProfileAssetRole_new" AS ENUM ('image', 'video', 'thumbnail', 'intro_source', 'outro_source');
ALTER TABLE "BrandProfileAsset"
  ALTER COLUMN "role" TYPE "BrandProfileAssetRole_new" USING ("role"::text::"BrandProfileAssetRole_new");
DROP TYPE "BrandProfileAssetRole";
ALTER TYPE "BrandProfileAssetRole_new" RENAME TO "BrandProfileAssetRole";

-- 4. Caption styles no longer carry a logo. Stored objects stay: frozen
--    Projects, Upload Sessions, accepted renders and profiles refer to them.
ALTER TABLE "BrandTemplate"
  DROP COLUMN "logoStorageKey",
  DROP COLUMN "logoPosition",
  DROP COLUMN "logoOpacity",
  DROP COLUMN "logoScalePct";

COMMIT;
