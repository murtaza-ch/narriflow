-- Recency for which Brand Profiles (kits) a plan lets an owner edit. Only the kit eligibility helper
-- writes it, after an edit passed the check; existing kits start at their creation time.
ALTER TABLE "BrandProfile" ADD COLUMN "editedAt" TIMESTAMP(3);
UPDATE "BrandProfile" SET "editedAt" = "createdAt";
ALTER TABLE "BrandProfile" ALTER COLUMN "editedAt" SET NOT NULL;
ALTER TABLE "BrandProfile" ALTER COLUMN "editedAt" SET DEFAULT CURRENT_TIMESTAMP;
