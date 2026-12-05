import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { findMotionGraphicFamily, type GraphicTemplateSpec } from "@narriflow/validators";

/**
 * Escape hatch: bump when something the source scan below cannot see changes how previews draw (font files, a package
 * imported by name rather than path, Chrome or ffmpeg settings), then re-render every preview:
 * `bun run --cwd apps/web graphics:render -- --all`. Source edits never need it.
 */
export const MOTION_GRAPHIC_PREVIEW_VERSION = 1;

const REPO = join(import.meta.dir, "../../../..");
const WEB = join(REPO, "apps/web");
const STUDIO = "apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components";

/**
 * Where the shared drawing code starts: the render page (and through it the framing file), the scene painter and its
 * measurement, the graphic build and the shared kit, the scene evaluator and shapes, and `resolveMotionGraphic`. Every
 * file these reach through relative or `@/` imports is in the shared digest, so an edit to any of them marks every
 * preview stale.
 */
const SHARED_ENTRIES = [
  "apps/web/app/prototype/motion-graphics/preview-frame.tsx",
  `${STUDIO}/caption-scene-painter.tsx`,
  `${STUDIO}/caption-block-painter.tsx`,
  "packages/motion-graphics/src/build.ts",
  "packages/motion-graphics/src/kit/index.ts",
  "packages/caption-scene/src/scene.ts",
  "packages/caption-scene/src/shapes.ts",
  "packages/caption-scene/src/ease.ts",
  "packages/caption-scene/src/frames.ts",
  "packages/caption-scene/src/measure-memo.ts",
  "packages/caption-scene/src/piece-index.ts",
  "packages/caption-scene/src/text-layer/index.ts",
  "packages/validators/src/motion-graphic.ts",
];

/**
 * Never in the shared digest. Per-template sources: a family program is hashed into its own templates only, the
 * catalogue rows are hashed as data, and the registry only wires families up, so adding a family in a wave stales
 * nothing that exists. App chrome: the brand-font menu's plan notices and upgrade dialogs never draw in a graphic.
 */
const NOT_SHARED = [
  "packages/motion-graphics/src/families/",
  "packages/motion-graphics/src/registry.ts",
  "packages/validators/src/motion-graphic-catalog/",
  "apps/web/app/(app)/_components/",
];

type ReadSource = (path: string) => string;
const readSource: ReadSource = (path) => readFileSync(join(REPO, path), "utf8");

function resolveImport(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith(".")) base = join(dirname(join(REPO, fromFile)), specifier);
  else if (specifier.startsWith("@/")) base = join(WEB, specifier.slice(2));
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (/\.tsx?$/.test(candidate) && existsSync(candidate) && statSync(candidate).isFile()) return relative(REPO, candidate);
  }
  return null;
}

/** The shared drawing sources, repository-relative and sorted: the entries and every file they reach (type-only imports aside). */
export function motionGraphicPreviewSharedSources(read: ReadSource = readSource): string[] {
  const transpiler = new Bun.Transpiler({ loader: "tsx" });
  const seen = new Set<string>();
  const queue = [...SHARED_ENTRIES];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file) || NOT_SHARED.some((prefix) => file!.startsWith(prefix))) continue;
    seen.add(file);
    for (const { path } of transpiler.scanImports(read(file))) {
      const target = resolveImport(file, path);
      if (target) queue.push(target);
    }
  }
  return [...seen].sort();
}

function sharedDigest(read: ReadSource): string {
  const hash = createHash("sha256");
  for (const file of motionGraphicPreviewSharedSources(read)) hash.update(`${file}\0${read(file)}\0`);
  return hash.digest("hex");
}

// One scan per process (and per substituted reader): every template shares it.
let cachedShared: string | null = null;
const sharedByReader = new WeakMap<ReadSource, string>();

/**
 * What a template's preview is rendered from, hashed: the template as the library adds it (family, variant, category,
 * defaults), its family's fields, fonts, colours and duration, its family program (`families/<family>.ts`), and the
 * shared drawing sources (`motionGraphicPreviewSharedSources`). The manifest stores it beside each preview, and a test
 * fails when a template's current hash differs from its preview's. `read` substitutes file contents (tests).
 */
export function motionGraphicPreviewSourceHash(template: GraphicTemplateSpec, read?: ReadSource): string {
  const family = findMotionGraphicFamily(template.family);
  if (!family) throw new Error(`${template.id}: family ${template.family} is not in the catalogue`);
  if (!read) cachedShared ??= sharedDigest(readSource);
  let shared = cachedShared;
  if (read) {
    shared = sharedByReader.get(read) ?? sharedDigest(read);
    sharedByReader.set(read, shared);
  }
  const hash = createHash("sha256");
  hash.update(JSON.stringify({ version: MOTION_GRAPHIC_PREVIEW_VERSION, template: { family: template.family, variant: template.variant, category: template.category, defaults: template.defaults }, family, shared }));
  hash.update((read ?? readSource)(`packages/motion-graphics/src/families/${template.family}.ts`));
  return hash.digest("hex");
}
