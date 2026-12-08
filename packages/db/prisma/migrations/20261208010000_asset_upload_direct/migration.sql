-- Simple Asset Library uploads (.scratch/asset-library/simplify-spec.md). An upload is now an offer, one PUT to the
-- final key (R2 checks its SHA-256) and one synchronous `complete` that publishes the library row. The validation
-- job and its execution subject are gone. Pre-production policy: open uploads and validation history are dropped,
-- not converted.

-- 1. Asset Upload: no job, no separate reservation; the published row is recorded for replays.
DELETE FROM "AssetUpload";
DROP INDEX "AssetUpload_jobId_key";
ALTER TABLE "AssetUpload" DROP CONSTRAINT "AssetUpload_bytes_check";
ALTER TABLE "AssetUpload" DROP COLUMN "jobId",
DROP COLUMN "reservedBytes",
ADD COLUMN "publishedAssetId" UUID;
ALTER TABLE "AssetUpload" ADD CONSTRAINT "AssetUpload_bytes_check" CHECK ("declaredBytes" > 0);

-- 2. Cleanup the validation path admitted: its upload inputs, and its outputs (assigned artifacts, whose ownership
-- evidence step 3 deletes). An obligation's identity cannot change (`execution_cleanup_identity_guard`), so each
-- pending object gets a fresh upload-origin obligation, which keeps the object while a library row names it and
-- deletes it otherwise (`mediaCleanupObjectRetainUntil`); then the old obligations are removed.
INSERT INTO "MediaCleanupObligation" ("id", "origin", "cleanupClass", "objectKey", "nextAttemptAt", "createdAt", "updatedAt")
SELECT gen_random_uuid(), 'asset_upload_input', 'upload_source', k."objectKey", now(), now(), now()
  FROM (SELECT DISTINCT o."objectKey" FROM "MediaCleanupObligation" o
         WHERE o."completedAt" IS NULL
           AND (o."origin" = 'native_validation_input'
                OR (o."cleanupClass" = 'assigned_artifact' AND o."objectKey" IN (
                    SELECT ar."storageKey" FROM "ExecutionArtifact" ar
                      JOIN "ExecutionAttempt" a ON a."attemptToken" = ar."attemptToken"
                      JOIN "ExecutionDispatch" d ON d."id" = a."dispatchId"
                     WHERE d."subjectKind" = 'native_validation')))) k
ON CONFLICT ("origin", "cleanupClass", "objectKey") DO NOTHING;
DELETE FROM "MediaCleanupObligation" o
 WHERE o."origin" = 'native_validation_input'
    OR (o."cleanupClass" = 'assigned_artifact' AND o."objectKey" IN (
        SELECT ar."storageKey" FROM "ExecutionArtifact" ar
          JOIN "ExecutionAttempt" a ON a."attemptToken" = ar."attemptToken"
          JOIN "ExecutionDispatch" d ON d."id" = a."dispatchId"
         WHERE d."subjectKind" = 'native_validation'));

-- 3. The validation subject's execution history: artifacts, then attempts, then dispatches (each restricts the next).
DELETE FROM "ExecutionArtifact" WHERE "attemptToken" IN (
  SELECT a."attemptToken" FROM "ExecutionAttempt" a JOIN "ExecutionDispatch" d ON d."id" = a."dispatchId"
   WHERE d."subjectKind" = 'native_validation');
DELETE FROM "ExecutionAttempt" WHERE "dispatchId" IN (SELECT "id" FROM "ExecutionDispatch" WHERE "subjectKind" = 'native_validation');
DELETE FROM "ExecutionDispatch" WHERE "subjectKind" = 'native_validation';

-- 4. The validation job table and its trigger function.
DROP TABLE "NativeValidationJob";
DROP FUNCTION native_validation_input_immutable();
