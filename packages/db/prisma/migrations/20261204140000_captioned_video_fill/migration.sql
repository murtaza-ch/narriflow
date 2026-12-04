-- Captioned video framing is named after the Studio layouts (opus-layout
-- ticket 13): "center" becomes "fill". Rewrite the frozen settings so stored
-- Content Packs and pending Upload Sessions still parse.
UPDATE "ContentPack"
SET "captionedVideo" = jsonb_set("captionedVideo", '{framing}', '"fill"'::jsonb)
WHERE "captionedVideo"->>'framing' = 'center';

UPDATE "UploadSession"
SET "generationSettings" = jsonb_set("generationSettings", '{contentPack,captionedVideo,framing}', '"fill"'::jsonb)
WHERE "generationSettings"->'contentPack'->'captionedVideo'->>'framing' = 'center';
