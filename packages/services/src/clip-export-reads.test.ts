import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * An Editor Package is a ClipExport that is not a video. Every read of exports
 * must either start from `ordinaryClipExportWhere` or be safe for a package, so
 * a new file that reads them stops here until someone has checked it.
 */
const SRC = import.meta.dir;
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.includes("test-support") && !file.includes("test-fixture"))
  .map((file) => ({ file, text: readFileSync(join(SRC, file), "utf8") }));

test("the ordinary-export filter is written once", () => {
  const spelled = sources.flatMap(({ file, text }) => text.split("\n").filter((line) => /dubId: null|"dubId" IS NULL/.test(line)).map((line) => `${file}: ${line.trim()}`));
  expect(spelled.sort()).toEqual([
    // An import or a post has no dub: not a filter.
    "admin/job-actions-runtime.ts: const none = { clipId: null, dubId: null };",
    "ordinary-clip-export.ts: export const ordinaryClipExportWhere = { dubId: null, kind: \"video\" } as const satisfies Prisma.ClipExportWhereInput;",
    // Raw SQL, over a LEFT JOIN: a clip's own render has no export at all.
    "workspace-library.service.ts: WHERE c.\"projectId\" = p.id AND cr.status = 'completed' AND e.\"dubId\" IS NULL AND e.\"kind\" IS DISTINCT FROM 'editor_package'",
  ]);
});

/** Why a package row cannot be taken for a video in each file that reads exports. */
const REVIEWED: Record<string, string> = {
  "admin/job-actions-runtime.ts": "filters kind",
  "admin/job-history.ts": "filters kind",
  "admin/jobs.ts": "filters kind",
  "campaign-operation.service.ts": "ordinary filter",
  "clip-export-aggregates.ts": "branches on kind",
  "clip-export.service.ts": "ordinary filter; the package's own functions",
  "clip-preparation.ts": "a package pins the preparation it renders from, as any render does",
  "clip.service.ts": "lists stored files, a package's included",
  "editor-package-expiry.ts": "packages only",
  "export-bundle-execution.ts": "variants the bundle's items already name",
  "generation-finishing-producers.ts": "never called for a package; reads by the id a finishing pick names",
  "generation-finishing.ts": "exports the picks already name",
  "integration-commands.ts": "ordinary filter",
  "media-cleanup-holds.ts": "a package's file has its own rule",
  "operation-finished.ts": "branches on kind",
  "operation-status.ts": "ordinary filter; a frozen post's own export",
  "platform-metrics.ts": "leaves packages out",
  "project.service.ts": "ordinary filter",
  "publication-execution-runtime.ts": "the variant a frozen post names",
  "publication-producers.ts": "never called for a package; the variant a frozen post names",
  "publishing-queue.service.ts": "ordinary filter",
  "render-group-lifecycle.ts": "locks and checks the group's own export, kind included",
  "render-input-snapshot.ts": "checks kind against the group",
  "review-approval-gate.prisma.ts": "ordinary filter",
  "review.service.ts": "ordinary filter",
  "social-publication-scheduling-runtime.ts": "ordinary filter",
  "standing-grant-runtime.ts": "ordinary filter",
  "thumbnail-frame-execution.ts": "ordinary filter",
  "watermark-clearance.ts": "marked exports only; a package has no mark",
  "workflow-run-lifecycle.ts": "admits, retries and settles by export id; branches on kind before telling people",
  "workspace-library.service.ts": "ordinary filter",
};

test("every file that reads exports has been checked against Editor Packages", () => {
  const reads = /\.clipExport(?:Variant)?\s*\.\s*(?:find|count|aggregate|groupBy)|(?:FROM|JOIN) "ClipExport(?:Variant)?"|exports: "ClipExport"|\bordinaryClipExportWhere\b/;
  const readers = sources.filter(({ file, text }) => file !== "ordinary-clip-export.ts" && reads.test(text)).map(({ file }) => file);
  expect(readers.sort()).toEqual(Object.keys(REVIEWED).sort());
});
