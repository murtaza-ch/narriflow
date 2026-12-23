-- An Editor Package is a Clip Export of its own kind: the ZIP of one format of an ordinary export.
-- Additive only. The Worker that runs before the deploy reads and writes ClipExport unchanged.
CREATE TYPE "ClipExportKind" AS ENUM ('video', 'editor_package');

ALTER TABLE "ClipExport"
  ADD COLUMN "kind" "ClipExportKind" NOT NULL DEFAULT 'video',
  ADD COLUMN "packageSourceVariantId" UUID,
  ADD COLUMN "packageExpiresAt" TIMESTAMP(3);

ALTER TABLE "ClipExport"
  ADD CONSTRAINT "ClipExport_packageSourceVariantId_fkey"
    FOREIGN KEY ("packageSourceVariantId") REFERENCES "ClipExportVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "ClipExport_package_shape_check" CHECK (
    ("kind" = 'video' AND "packageSourceVariantId" IS NULL AND "packageExpiresAt" IS NULL)
    OR ("kind" = 'editor_package' AND "packageSourceVariantId" IS NOT NULL AND "dubId" IS NULL)
  );

-- One package per variant. The hourly sweep reads the ones that are due.
CREATE UNIQUE INDEX "ClipExport_packageSourceVariantId_key" ON "ClipExport"("packageSourceVariantId");
CREATE INDEX "ClipExport_packageExpiresAt_idx" ON "ClipExport"("packageExpiresAt", "id") WHERE "kind" = 'editor_package';
