-- Configure's record on a link or Drive import's Content Pack: the draft
-- version and the Finishing switch. Additive and nullable; existing packs keep
-- NULL, which reads as a version-0 draft with no Finishing.
ALTER TABLE "ContentPack" ADD COLUMN "configureDraft" JSONB;
