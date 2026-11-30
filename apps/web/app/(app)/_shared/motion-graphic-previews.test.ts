import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { motionGraphicTemplates } from "@narriflow/validators";
import { captionCardAssetHash } from "../../../scripts/caption-cards/asset-hash";
import { motionGraphicPreviewSharedSources, motionGraphicPreviewSourceHash } from "../../../scripts/motion-graphic-previews/source-hash";
import { MOTION_GRAPHIC_PREVIEW_FRAME, motionGraphicPreviewCrop, motionGraphicPreviewTimes } from "./motion-graphic-preview-frame";
import { MOTION_GRAPHIC_PREVIEWS, motionGraphicPreviewUrls } from "./motion-graphic-previews";

const PUBLIC = join(import.meta.dir, "../../../public/motion-graphics");
const RENDER = "bun run --cwd apps/web graphics:render (with a web dev server on port 3109; see the script)";

describe("motion graphic previews", () => {
  test("every catalogue template has a recorded clip and poster", () => {
    const missing = motionGraphicTemplates.filter((template) => !MOTION_GRAPHIC_PREVIEWS[template.id] || !existsSync(join(PUBLIC, `${template.id}.mp4`)) || !existsSync(join(PUBLIC, `${template.id}.webp`)));
    expect(missing.map((template) => template.id), `record them: ${RENDER}`).toEqual([]);
  });

  test("every preview was recorded from the template, family and program as they are now", () => {
    const stale = motionGraphicTemplates.filter((template) => MOTION_GRAPHIC_PREVIEWS[template.id] && MOTION_GRAPHIC_PREVIEWS[template.id]!.hash !== motionGraphicPreviewSourceHash(template));
    expect(stale.map((template) => template.id), `re-record them: ${RENDER}`).toEqual([]);
  });

  test("the manifest lists no template that left the catalogue", () => {
    const ids = new Set(motionGraphicTemplates.map((template) => template.id));
    expect(Object.keys(MOTION_GRAPHIC_PREVIEWS).filter((id) => !ids.has(id))).toEqual([]);
  });

  test("cache versions match the recorded clip and poster bytes", () => {
    const recorded = motionGraphicTemplates.filter((template) => existsSync(join(PUBLIC, `${template.id}.mp4`)) && existsSync(join(PUBLIC, `${template.id}.webp`)));
    const mismatched = recorded.filter((template) => MOTION_GRAPHIC_PREVIEWS[template.id]?.assetHash !== captionCardAssetHash(join(PUBLIC, `${template.id}.mp4`), join(PUBLIC, `${template.id}.webp`)));
    expect(mismatched.map((template) => template.id), `update the manifest: ${RENDER}`).toEqual([]);
  });

  test(`every clip fits ${MOTION_GRAPHIC_PREVIEW_FRAME.maxClipBytes / 1024} KB`, () => {
    const large = motionGraphicTemplates.filter((template) => existsSync(join(PUBLIC, `${template.id}.mp4`)) && statSync(join(PUBLIC, `${template.id}.mp4`)).size > MOTION_GRAPHIC_PREVIEW_FRAME.maxClipBytes);
    expect(large.map((template) => template.id)).toEqual([]);
  });

  test("urls carry the asset version; a template without a preview has none", () => {
    const [template] = motionGraphicTemplates;
    const urls = motionGraphicPreviewUrls(template!.id);
    expect(urls?.poster).toBe(`/motion-graphics/${template!.id}.webp?v=${MOTION_GRAPHIC_PREVIEWS[template!.id]!.assetHash.slice(0, 12)}`);
    expect(urls?.video).toStartWith(`/motion-graphics/${template!.id}.mp4?v=`);
    expect(motionGraphicPreviewUrls("not-recorded-yet")).toBeNull();
  });
});

describe("what makes a preview stale", () => {
  const REPO = join(import.meta.dir, "../../../../..");
  const read = (path: string) => readFileSync(join(REPO, path), "utf8");
  /** Every template's hash with one file's contents changed. */
  const hashesWith = (changed: string) => motionGraphicTemplates.map((template) => motionGraphicPreviewSourceHash(template, (path) => (path === changed ? `${read(path)}\n// changed` : read(path))));
  const current = motionGraphicTemplates.map((template) => motionGraphicPreviewSourceHash(template));

  test("the shared sources hold the kit, the build, the scene evaluator, the painter and its measurement, and the framing", () => {
    const shared = motionGraphicPreviewSharedSources();
    for (const file of [
      "packages/motion-graphics/src/kit/panel.ts",
      "packages/motion-graphics/src/kit/motion.ts",
      "packages/motion-graphics/src/build.ts",
      "packages/caption-scene/src/scene.ts",
      "packages/caption-scene/src/shapes.ts",
      "packages/validators/src/motion-graphic.ts",
      "apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-scene-painter.tsx",
      "apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-block-painter.tsx",
      "apps/web/app/(app)/_shared/motion-graphic-preview-frame.ts",
      "apps/web/app/prototype/motion-graphics/preview-frame.tsx",
    ]) expect(shared).toContain(file);
    // Per-template sources and wiring stay out, so a wave that adds a family stales nothing that exists.
    expect(shared.filter((file) => file.includes("/families/") || file.includes("motion-graphic-catalog/") || file.endsWith("motion-graphics/src/registry.ts"))).toEqual([]);
  });

  test("an edit to a shared drawing source stales every template", () => {
    for (const file of ["packages/motion-graphics/src/kit/panel.ts", "packages/motion-graphics/src/build.ts", "packages/caption-scene/src/scene.ts", "apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/caption-scene-painter.tsx"]) {
      const changed = hashesWith(file);
      expect(changed.filter((hash, at) => hash === current[at]), file).toEqual([]);
    }
  });

  test("a family program edit stales only that family's templates", () => {
    const [template] = motionGraphicTemplates;
    const changed = hashesWith(`packages/motion-graphics/src/families/${template!.family}.ts`);
    const stale = motionGraphicTemplates.filter((_, at) => changed[at] !== current[at]).map((other) => other.id);
    expect(stale).toEqual(motionGraphicTemplates.filter((other) => other.family === template!.family).map((other) => other.id));
  });
});

describe("preview framing", () => {
  const aspect = MOTION_GRAPHIC_PREVIEW_FRAME.width / MOTION_GRAPHIC_PREVIEW_FRAME.height;

  test("the crop holds the box with a margin, at the tile's aspect, centred on it", () => {
    const box = { x1: 140, y1: 760, x2: 940, y2: 1160 };
    const crop = motionGraphicPreviewCrop(box);
    expect(crop.width / crop.height).toBeCloseTo(aspect, 6);
    expect(crop.x).toBeLessThan(box.x1);
    expect(crop.x + crop.width).toBeGreaterThan(box.x2);
    expect(crop.y).toBeLessThan(box.y1);
    expect(crop.y + crop.height).toBeGreaterThan(box.y2);
    expect(crop.x + crop.width / 2).toBeCloseTo(540, 6);
    expect(crop.y + crop.height / 2).toBeCloseTo(960, 6);
  });

  test("a tall box sets the height; a small one is never cropped tighter than the minimum width", () => {
    const tall = motionGraphicPreviewCrop({ x1: 500, y1: 400, x2: 580, y2: 1500 });
    expect(tall.height).toBeGreaterThan(1100);
    expect(tall.width / tall.height).toBeCloseTo(aspect, 6);
    expect(motionGraphicPreviewCrop({ x1: 500, y1: 900, x2: 560, y2: 940 }).width).toBe(MOTION_GRAPHIC_PREVIEW_FRAME.minCropWidth);
  });

  test("the clip runs past the settle point within 2–3 s, and the poster is in the hold", () => {
    // 30 fps: nothing for 3 frames, moving until frame 30 (1 s), still to frame 120.
    const frames = Array.from({ length: 120 }, (_, frame) => (frame < 3 ? "" : frame < 30 ? `move ${frame}` : "hold"));
    expect(motionGraphicPreviewTimes(frames, 30)).toEqual({ settleMs: 1000, clipMs: 2000, posterMs: 1250 });
    const late = Array.from({ length: 120 }, (_, frame) => (frame < 80 ? `move ${frame}` : "hold"));
    const lateTimes = motionGraphicPreviewTimes(late, 30);
    expect(lateTimes.clipMs).toBe(3000);
    expect(lateTimes.posterMs).toBeCloseTo((80 * 1000) / 30 + 250, 6);
  });

  test("a graphic that never holds still is posted at its midpoint", () => {
    const frames = Array.from({ length: 120 }, (_, frame) => `move ${frame}`);
    expect(motionGraphicPreviewTimes(frames, 30)).toEqual({ settleMs: null, clipMs: 3000, posterMs: 2000 });
  });

  test("a short graphic's clip ends with it", () => {
    const frames = Array.from({ length: 45 }, (_, frame) => (frame < 10 ? `move ${frame}` : "hold"));
    expect(motionGraphicPreviewTimes(frames, 30).clipMs).toBe(1500);
  });
});
