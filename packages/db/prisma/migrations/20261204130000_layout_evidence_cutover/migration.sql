-- Scene layouts cutover (opus-layout ticket 06). One `Clip.layoutEvidence`
-- envelope from `prepare_clip` replaces the three per-engine analyses and the
-- auto-layout work state. Every clip re-prepares under the bumped
-- CLIP_PREPARATION_POLICY, so the old evidence is dropped, not converted.
ALTER TABLE "Clip"
  DROP COLUMN "layoutAnalysis",
  DROP COLUMN "autoLayoutAnalysis",
  DROP COLUMN "splitLayoutAnalysis",
  DROP COLUMN "autoLayoutStatus",
  ADD COLUMN "layoutEvidence" JSONB;

DROP TYPE "ClipAutoLayoutStatus";

-- Studio edits lose the clip-wide framing mode, the per-ratio scene layout
-- presets and the speaker overrides; `layout` (preferences + scene edits)
-- replaces them and reads as the defaults when absent. An old-shape
-- background ({mode, color, imageUrl}) is dropped and reads as the default
-- blur. Pre-production policy: no conversion of these local-only shapes.
UPDATE "Clip"
SET "studioEdits" = ("studioEdits" - 'framing' - 'sceneLayouts' - 'speakerLayoutOverrides')
  - CASE WHEN "studioEdits"->'background' ? 'mode' THEN 'background' ELSE '' END
WHERE jsonb_typeof("studioEdits") = 'object'
  AND ("studioEdits" ?| ARRAY['framing', 'sceneLayouts', 'speakerLayoutOverrides']
    OR "studioEdits"->'background' ? 'mode');

-- The captured original editor document carries its own studio edits.
UPDATE "Clip"
SET "editorOriginal" = jsonb_set(
  "editorOriginal",
  '{studioEdits}',
  (("editorOriginal"->'studioEdits') - 'framing' - 'sceneLayouts' - 'speakerLayoutOverrides')
    - CASE WHEN "editorOriginal"->'studioEdits'->'background' ? 'mode' THEN 'background' ELSE '' END
)
WHERE jsonb_typeof("editorOriginal"->'studioEdits') = 'object'
  AND ("editorOriginal"->'studioEdits' ?| ARRAY['framing', 'sceneLayouts', 'speakerLayoutOverrides']
    OR "editorOriginal"->'studioEdits'->'background' ? 'mode');

-- Export renders freeze a clip snapshot: the same studio edits, plus the three
-- old evidence fields, which become the one new field.
UPDATE "ClipRender"
SET "clipSnapshot" = jsonb_set(
  "clipSnapshot" - 'layoutAnalysis' - 'autoLayoutAnalysis' - 'splitLayoutAnalysis',
  '{studioEdits}',
  (("clipSnapshot"->'studioEdits') - 'framing' - 'sceneLayouts' - 'speakerLayoutOverrides')
    - CASE WHEN "clipSnapshot"->'studioEdits'->'background' ? 'mode' THEN 'background' ELSE '' END
) || '{"layoutEvidence": null}'::jsonb
WHERE jsonb_typeof("clipSnapshot") = 'object'
  AND jsonb_typeof("clipSnapshot"->'studioEdits') = 'object';

-- A completed preparation's result held the three old analyses under
-- `layout`; the new result holds one envelope or null. The policy bump makes
-- these preparations stale, so they read as "not analysed". Terminal
-- preparations are immutable by trigger; this one schema rewrite lifts it.
ALTER TABLE "ClipPreparation" DISABLE TRIGGER "ClipPreparation_immutable_input";
UPDATE "ClipPreparation"
SET "result" = jsonb_set("result", '{layout}', 'null'::jsonb)
WHERE jsonb_typeof("result"->'layout') = 'object'
  AND "result"->'layout' ? 'automatic';
ALTER TABLE "ClipPreparation" ENABLE TRIGGER "ClipPreparation_immutable_input";
