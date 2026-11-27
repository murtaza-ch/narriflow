-- A look (Brand Template) is edited from a stored draft and in more than one
-- tab. Every update bumps `revision`, and a look update names the revision it
-- was made from, so a stale draft is refused instead of undoing a newer save.
ALTER TABLE "BrandTemplate" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1;
