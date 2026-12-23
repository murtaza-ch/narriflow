-- The LinkedIn post and the newsletter become two formats, and a Content Asset holds its piece in the
-- shape of its format instead of a title and a Markdown body.
-- Not compatible with the Worker that runs before the deploy: its Repurpose tab fails until the new one is live.
ALTER TYPE "OutputType" RENAME VALUE 'newsletter_excerpt' TO 'newsletter';
ALTER TYPE "OutputType" ADD VALUE 'linkedin_post' BEFORE 'newsletter';

-- Test drafts in the old shape. Generating again replaces them.
DELETE FROM "ContentAsset";
ALTER TABLE "ContentAsset"
  DROP COLUMN "title",
  DROP COLUMN "body",
  ADD COLUMN "content" JSONB NOT NULL;
