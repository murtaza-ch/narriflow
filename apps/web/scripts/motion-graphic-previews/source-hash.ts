import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findMotionGraphicFamily, type GraphicTemplateSpec } from "@narriflow/validators";

/**
 * Bump when a change outside a template's own catalogue row, its family's catalogue entry and its family program file
 * alters how previews draw (the shared kit in `packages/motion-graphics/src/kit`, `build.ts`, the scene painter, the
 * render page), then re-render every preview: `bun run --cwd apps/web graphics:render -- --all`.
 */
export const MOTION_GRAPHIC_PREVIEW_VERSION = 1;

const REPO = join(import.meta.dir, "../../../..");
const FRAME = join(REPO, "apps/web/app/(app)/_shared/motion-graphic-preview-frame.ts");

/**
 * What a template's preview is rendered from, hashed: the template as the library adds it (family, variant, category,
 * defaults), its family's fields, fonts, colours and duration, the family program (`families/<family>.ts`) and the
 * framing (size, crop, timing, backdrops). The manifest stores it beside each preview, and a test fails when a
 * template's current hash differs from its preview's.
 */
export function motionGraphicPreviewSourceHash(template: GraphicTemplateSpec): string {
  const family = findMotionGraphicFamily(template.family);
  if (!family) throw new Error(`${template.id}: family ${template.family} is not in the catalogue`);
  const hash = createHash("sha256");
  hash.update(JSON.stringify({ version: MOTION_GRAPHIC_PREVIEW_VERSION, template: { family: template.family, variant: template.variant, category: template.category, defaults: template.defaults }, family }));
  hash.update(readFileSync(FRAME));
  hash.update(readFileSync(join(REPO, "packages/motion-graphics/src/families", `${template.family}.ts`)));
  return hash.digest("hex");
}
