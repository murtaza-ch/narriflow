-- Asset Library storage and intake (plan section 3, ticket 05). Five parts, in this order:
--   1. "AssetUpload": the intake row that is also the storage reservation.
--   2. "AudioAsset": size, type and fingerprint columns, and "AudioAsset_user_metadata_check" added NOT VALID
--      (the cutover script validates it once every live user row has the three values).
--   3. "VisualAsset": the validation thumbnail key, and the two listing indexes by provenance.
--   4. "VisualAsset": one live row per owner and fingerprint. The two full unique indexes, which counted deleted
--      rows, become partial unique indexes over live rows.
--   5. "NativeValidationJob_authority_check": the same predicates, with 'audio_asset' added to the kind list.

-- 1. Asset Upload ------------------------------------------------------------------------------------------------

CREATE TYPE "AssetUploadKind" AS ENUM ('font', 'image', 'video', 'audio');

CREATE TABLE "AssetUpload" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "kind" "AssetUploadKind" NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "declaredBytes" BIGINT NOT NULL,
    "reservedBytes" BIGINT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "audioKind" "AudioAssetKind",
    "storageKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "jobId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetUpload_pkey" PRIMARY KEY ("id"),
    -- The quota never holds less than the offered size; a converted file (SVG, GIF) may hold more.
    CONSTRAINT "AssetUpload_bytes_check" CHECK ("declaredBytes" > 0 AND "reservedBytes" >= "declaredBytes"),
    CONSTRAINT "AssetUpload_fingerprint_check" CHECK ("fingerprint" ~ '^[a-f0-9]{64}$')
);

CREATE UNIQUE INDEX "AssetUpload_storageKey_key" ON "AssetUpload"("storageKey");
CREATE UNIQUE INDEX "AssetUpload_jobId_key" ON "AssetUpload"("jobId");
CREATE INDEX "AssetUpload_workspaceId_expiresAt_idx" ON "AssetUpload"("workspaceId", "expiresAt");

-- No foreign key on "jobId": job retention deletes old job rows, and a missing job reserves nothing.
ALTER TABLE "AssetUpload" ADD CONSTRAINT "AssetUpload_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 2. Audio Asset metadata ----------------------------------------------------------------------------------------

ALTER TABLE "AudioAsset" ADD COLUMN "sizeBytes" BIGINT,
ADD COLUMN "fingerprint" TEXT,
ADD COLUMN "contentType" TEXT;

-- New and changed rows are checked at once; existing rows when the cutover script runs VALIDATE CONSTRAINT.
ALTER TABLE "AudioAsset" ADD CONSTRAINT "AudioAsset_user_metadata_check" CHECK ("userId" IS NULL OR "deletedAt" IS NOT NULL OR ("sizeBytes" IS NOT NULL AND "fingerprint" IS NOT NULL AND "contentType" IS NOT NULL)) NOT VALID;

-- 3. Visual Asset thumbnail and listing indexes ------------------------------------------------------------------

ALTER TABLE "VisualAsset" ADD COLUMN "thumbnailStorageKey" TEXT;

CREATE UNIQUE INDEX "VisualAsset_thumbnailStorageKey_key" ON "VisualAsset"("thumbnailStorageKey");
CREATE INDEX "VisualAsset_workspaceId_provenance_deletedAt_createdAt_idx" ON "VisualAsset"("workspaceId", "provenance", "deletedAt", "createdAt");
CREATE INDEX "VisualAsset_userId_provenance_deletedAt_createdAt_idx" ON "VisualAsset"("userId", "provenance", "deletedAt", "createdAt");

-- 4. Visual Asset: one live row per owner and fingerprint -------------------------------------------------------
-- Created by 20260830020000_brand_profiles_and_assets and never renamed since.

DROP INDEX "VisualAsset_workspaceId_fingerprint_key";
DROP INDEX "VisualAsset_userId_fingerprint_key";
CREATE UNIQUE INDEX "VisualAsset_workspace_fingerprint_live_key" ON "VisualAsset"("workspaceId", "fingerprint") WHERE "deletedAt" IS NULL;
CREATE UNIQUE INDEX "VisualAsset_user_fingerprint_live_key" ON "VisualAsset"("userId", "fingerprint") WHERE "deletedAt" IS NULL;

-- 5. Native Validation Job kinds ---------------------------------------------------------------------------------
-- The constraint as 20261031010000_serverless_execution defined it (no later migration redefined it):
--
--   CHECK (
--     num_nonnulls("ownerUserId", "ownerWorkspaceId") = 1
--     AND "kind" IN ('brand_font','visual_asset')
--     AND "requestFingerprint" ~ '^[a-f0-9]{64}$' AND "inputHash" ~ '^[a-f0-9]{64}$'
--     AND jsonb_typeof("input") = 'object' AND octet_length("input"::text) <= 65536
--     AND ("result" IS NULL OR (jsonb_typeof("result") = 'object' AND octet_length("result"::text) <= 65536))
--     AND "inputByteLength" > 0 AND "inputByteLength" <= 2147483648
--     AND "generation" > 0 AND "deploymentEpoch" > 0
--     AND "status" IN ('queued','processing','completed','failed','cancelled')
--     AND "chargedAttempts" >= 0 AND "maxAttempts" BETWEEN 1 AND 10 AND "chargedAttempts" <= "maxAttempts"
--     AND "operationDeadlineAt" > "createdAt"
--     AND (("executorOwner" IS NULL) = ("leaseExpiresAt" IS NULL))
--     AND ("executorOwner" IS NULL OR "attemptToken" IS NOT NULL)
--     AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= "operationDeadlineAt")
--     AND ("status" <> 'processing' OR "executorOwner" IS NOT NULL)
--     AND ("status" NOT IN ('completed','failed','cancelled') OR "completedAt" IS NOT NULL)
--     AND ("status" <> 'completed' OR "result" IS NOT NULL)
--   )
--
-- The only change is the second line.

ALTER TABLE "NativeValidationJob" DROP CONSTRAINT "NativeValidationJob_authority_check";
ALTER TABLE "NativeValidationJob" ADD CONSTRAINT "NativeValidationJob_authority_check" CHECK (
  num_nonnulls("ownerUserId", "ownerWorkspaceId") = 1
  AND "kind" IN ('brand_font','visual_asset','audio_asset')
  AND "requestFingerprint" ~ '^[a-f0-9]{64}$' AND "inputHash" ~ '^[a-f0-9]{64}$'
  AND jsonb_typeof("input") = 'object' AND octet_length("input"::text) <= 65536
  AND ("result" IS NULL OR (jsonb_typeof("result") = 'object' AND octet_length("result"::text) <= 65536))
  AND "inputByteLength" > 0 AND "inputByteLength" <= 2147483648
  AND "generation" > 0 AND "deploymentEpoch" > 0
  AND "status" IN ('queued','processing','completed','failed','cancelled')
  AND "chargedAttempts" >= 0 AND "maxAttempts" BETWEEN 1 AND 10 AND "chargedAttempts" <= "maxAttempts"
  AND "operationDeadlineAt" > "createdAt"
  AND (("executorOwner" IS NULL) = ("leaseExpiresAt" IS NULL))
  AND ("executorOwner" IS NULL OR "attemptToken" IS NOT NULL)
  AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= "operationDeadlineAt")
  AND ("status" <> 'processing' OR "executorOwner" IS NOT NULL)
  AND ("status" NOT IN ('completed','failed','cancelled') OR "completedAt" IS NOT NULL)
  AND ("status" <> 'completed' OR "result" IS NOT NULL)
);
