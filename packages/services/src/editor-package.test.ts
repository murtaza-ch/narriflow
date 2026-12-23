import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { captionPresetSchema, editorDocumentSchema, EDITOR_PACKAGE_GLOBAL_IN_FLIGHT, EDITOR_PACKAGE_LINK_TTL_SEC, EDITOR_PACKAGE_MAX_CLIP_SEC, EDITOR_PACKAGE_WORKSPACE_IN_FLIGHT, editorPackageDownloadSchema,
  editorPackageViewSchema, studioEditsSchema, userErrorMessage } from "@narriflow/validators";
import { clipExportService } from "./clip-export.service";
import { encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";
import { withExecutionDispatches } from "./execution-dispatch-runtime";
import { readEditorPackages } from "./integration-editor-package";
import * as libraryWriters from "./library-document-writers";
import * as libraryGuard from "./library-reference-guard";
import { withServiceEnvironment } from "./runtime-environment";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import { workspaceService } from "./workspace.service";

/** Editor Packages over a fake at the Prisma boundary. The lifecycle's lock and handoff are stubbed on its class and
 * recorded, as in `clip-export-repeat.test.ts`. */

const uuid = (tail: string) => `00000000-0000-4000-8000-${tail.padStart(12, "0")}`;
const SCOPE = { actorUserId: uuid("1"), workspaceId: uuid("aa") };
const PROJECT = uuid("b1"), CLIP = uuid("c1"), EXPORT = uuid("e1"), VARIANT = uuid("d1"), OTHER_VARIANT = uuid("d2"), OLD_PACKAGE = uuid("f1");
const HOUR = 3_600_000;
const target = { projectId: PROJECT, clipId: CLIP, exportId: EXPORT, variantId: VARIANT };

const spies: Array<{ mockRestore(): void }> = [];
function stub<T extends object, K extends keyof T>(object: T, key: K, implementation: unknown) {
  const spy = spyOn(object, key as never).mockImplementation(implementation as never);
  spies.push(spy);
  return spy;
}
/** Every lock, write and handoff, in order. */
const steps: string[] = [];
beforeEach(() => {
  steps.length = 0;
  stub(workspaceService, "requireActor", async () => ({}));
  stub(WorkflowRunLifecycle.prototype, "lockRenderAdmissionWithinTransaction", async () => { steps.push("admission lock"); return { epoch: 1, admissionOpen: true }; });
  stub(WorkflowRunLifecycle.prototype, "handoffClipExportWithinTransaction", async () => { steps.push("handoff"); });
});
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

const probe = {
  durationSec: 1200,
  video: { width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 }, startTimecode: null } as object | null,
  audio: { sampleRate: 48000, channels: 2 },
  facts: {
    format: { name: "matroska", startTimeSec: 0, durationSec: 1200, sizeBytes: 1000, bitRate: null }, attachedPictureCount: 0, videos: [],
    audios: [{ index: 0, codec: "opus", profile: null, timeBase: null, startPts: null, startTimeSec: 0, durationTs: null, durationSec: 1200, endTimeSec: 1200,
      frameCount: null, bitRate: null, sampleRate: 48000, channels: 2, channelLayout: "stereo", sampleFormat: "fltp", initialPadding: null, trailingPadding: null }],
  },
};
const snapshot = {
  ...encodeClipEditorDocumentForStorage(editorDocumentSchema.parse({ version: 1, clipStartSec: 0, clipEndSec: 12, captionPreset: captionPresetSchema.parse({}), transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({}), brollUrl: null, deletedRanges: [] }), { durationSec: 1200, wholeSource: false }),
  llmModel: "test",
};

type PackageRow = { id: string; status: string; progress: number; errorCode: string | null; packageExpiresAt: Date | null; variants: Array<{ storageKey: string | null; sizeBytes: bigint | null }> };
const packageRow = (over: Partial<PackageRow> = {}): PackageRow => ({ id: OLD_PACKAGE, status: "queued", progress: 0, errorCode: null, packageExpiresAt: null, variants: [{ storageKey: null, sizeBytes: null }], ...over });
const ready = (packageExpiresAt: Date) => packageRow({ status: "ready", progress: 100, packageExpiresAt, variants: [{ storageKey: "execution/1/package.zip", sizeBytes: 5000n }] });

function world(options: { tier?: string; variant?: object; editorPackage?: PackageRow; video?: object | null; secondFormat?: boolean; secondPackage?: PackageRow; inFlight?: { workspace?: number; global?: number };
  sourceGone?: boolean; missing?: boolean; now?: Date; projectExpiresAt?: Date } = {}) {
  const now = options.now ?? new Date();
  const variant = { id: VARIANT, exportId: EXPORT, aspectRatio: "ratio_9_16", resolution: "4k", watermark: true, status: "completed", storageKey: "video.mp4", durationSec: 12, sizeBytes: 9n, errorCode: null, completedAt: now,
    render: { editorRevision: 3, clipSnapshot: snapshot }, editorPackage: options.editorPackage ?? null as PackageRow | null, ...options.variant };
  const variants = [variant, ...(options.secondFormat ? [{ ...variant, id: OTHER_VARIANT, aspectRatio: "ratio_1_1", editorPackage: options.secondPackage ?? null }] : [])];
  const row = { id: EXPORT, projectId: PROJECT, clipId: CLIP, editorRevision: 3, resolution: "4k", watermark: true, status: "ready", progress: 100, errorCode: null, createdAt: now, completedAt: now, clip: { title: "Big Idea!", hookText: "Hook", editorRevision: 9 },
    project: { title: "Episode", sourceProbe: { ...probe, ...(options.video === undefined ? {} : { video: options.video }) }, workspace: { pricingTier: options.tier ?? "pro" } }, variants };
  const inserted: Array<Record<string, unknown>> = [];
  const client = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(client),
    $queryRaw: async (query: TemplateStringsArray) => {
      const text = query.join("?");
      if (text.includes('"ExecutionEpoch"')) return [{ epoch: 1, admissionOpen: true }];
      if (text.includes("clock_timestamp")) return [{ now }];
      if (text.includes('FROM "Clip"') && text.includes("FOR UPDATE")) steps.push("clip lock");
      if (text.includes('"packageExpiresAt" FROM "ClipExport"')) return [{ status: "queued", progress: 0, kind: inserted.at(-1)?.kind, packageExpiresAt: null }];
      return [];
    },
    clipExport: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        // An Editor Package or a dub can never be the export a package is made from.
        expect(where).toMatchObject({ id: EXPORT, kind: "video", dubId: null });
        const elsewhere = (where.projectId ?? PROJECT) !== PROJECT || (where.clipId ?? CLIP) !== CLIP;
        return options.missing || elsewhere ? null : row;
      },
      count: async ({ where }: { where: { workspaceId?: string; kind: string; status: unknown } }) => {
        expect(where).toMatchObject({ kind: "editor_package", status: { in: ["queued", "rendering"] } });
        return (where.workspaceId ? options.inFlight?.workspace : options.inFlight?.global) ?? 0;
      },
      delete: async ({ where }: { where: { id: string } }) => { steps.push(`delete ${where.id}`); variant.editorPackage = null; },
      upsert: async ({ create }: { create: Record<string, unknown> }) => {
        steps.push("insert");
        inserted.push(create);
        variant.editorPackage = packageRow({ id: create.id as string });
        return { id: create.id };
      },
      update: async () => {},
    },
    clipExportVariant: {
      findMany: async ({ where }: { where: { id?: string } }) => variants.filter((item) => !where.id || item.id === where.id).map(({ id }) => ({ id, status: "pending", errorCode: null })),
      findFirstOrThrow: async ({ where }: { where: { editorPackage: { id: string } } }) => variants.find((item) => item.editorPackage?.id === where.editorPackage.id)!,
    },
    clipRender: { findMany: async () => [{ clipSnapshot: snapshot }] },
    project: { findUnique: async () => ({ id: PROJECT, workspaceId: SCOPE.workspaceId, workspace: { personalOwnerUserId: null }, sourceDurationSeconds: 1200, expiresAt: options.projectExpiresAt ?? null, purgeStartedAt: null,
      sourceStorageKey: options.sourceGone ? null : "source", sourceSizeBytes: options.sourceGone ? null : 1000n, sourceRevision: 1, sourceProbe: probe }) },
    executionArtifact: { findUnique: async () => ({ role: "source_video", committedAt: new Date(0), byteLength: 1000n, etag: '"source"', checksumSha256: "c".repeat(64),
      sourceVideoBinding: { projectId: PROJECT, sourceRevision: 1, mediaIdentity: { provider: "upload", mediaId: "job" }, audioTrack: null, probe,
        wholeSource: true, audioStartTimeSec: 0, videoStartTimeSec: null, probeVersion: "normalized-probe-1", toolchainFingerprint: "e".repeat(64) } }) },
  };
  const run = <T>(work: () => Promise<T>) => withServiceEnvironment({ R2_ACCOUNT_ID: "account", R2_ACCESS_KEY_ID: "access", R2_SECRET_ACCESS_KEY: "secret", R2_BUCKET: "bucket" }, () =>
    withDatabaseScope(createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) }), () => withExecutionDispatches(work, { deliver: async () => {} })));
  return { inserted, now,
    create: (input: Omit<typeof target, "variantId"> & { variantId?: string } = target) => run(() => clipExportService.createEditorPackage(SCOPE, input)),
    detail: () => run(() => clipExportService.getOwnedDetail(SCOPE, PROJECT, CLIP, EXPORT)),
    views: () => run(() => clipExportService.getEditorPackages(SCOPE, EXPORT)),
    grant: (variantId?: string, parent: { projectId?: string; clipId?: string } = {}) =>
      run(() => clipExportService.issueEditorPackageGrant(SCOPE, { exportId: EXPORT, variantId, ...parent }, { credentialKind: "session" })),
    read: (variantId?: string) => run(() => readEditorPackages(SCOPE, { exportId: EXPORT, variantId }, { credentialKind: "api_key" })) };
}

describe("creating an Editor Package", () => {
  test("freezes the format's own render, unmarked at 1080p, and hands it off under the ordinary lock order", async () => {
    const { create, inserted } = world();
    const view = editorPackageViewSchema.parse(await create());
    expect(view).toMatchObject({ variantId: VARIANT, aspectRatio: "9:16", status: "preparing", progress: 0, expiresAt: null, failure: null });
    expect(inserted).toMatchObject([{ id: view.id, kind: "editor_package", packageSourceVariantId: VARIANT, workspaceId: SCOPE.workspaceId, createdByUserId: SCOPE.actorUserId, projectId: PROJECT, clipId: CLIP,
      editorRevision: 3, resolution: "1080p", watermark: false,
      variants: { create: [{ aspectRatio: "ratio_9_16", resolution: "1080p", watermark: false, render: { create: { editorRevision: 3, clipSnapshot: snapshot } } }] } }]);
    expect(inserted[0]).not.toHaveProperty("dubId");
    expect(steps).toEqual(["admission lock", "clip lock", "insert", "handoff"]);
  });

  test("takes the library lock before every other lock when the frozen clip names library files, and checks they are live", async () => {
    stub(libraryWriters, "readExportSnapshotLibrary", async () => ({}));
    stub(libraryGuard, "acquireLibraryLockShared", async () => { steps.push("library lock"); });
    stub(libraryWriters, "assertExportSnapshotFilesLive", async () => { steps.push("files live"); });
    await world().create();
    expect(steps).toEqual(["library lock", "admission lock", "clip lock", "files live", "insert", "handoff"]);
  });

  test("refuses, writing nothing, what it cannot make a package of", async () => {
    const cases: Array<[Parameters<typeof world>[0], string]> = [
      [{ tier: "creator" }, "plan_feature_required"],
      [{ missing: true }, "export_not_found"],
      [{ variant: { status: "rendering", storageKey: null, durationSec: null } }, "editor_package_source_not_ready"],
      [{ variant: { status: "failed", storageKey: null } }, "editor_package_source_not_ready"],
      [{ video: null }, "editor_package_unsupported_source"],
      [{ variant: { durationSec: EDITOR_PACKAGE_MAX_CLIP_SEC + 0.1 } }, "editor_package_clip_too_long"],
      [{ sourceGone: true }, "source_unavailable"],
      [{ inFlight: { workspace: EDITOR_PACKAGE_WORKSPACE_IN_FLIGHT } }, "editor_package_busy"],
      [{ inFlight: { global: EDITOR_PACKAGE_GLOBAL_IN_FLIGHT } }, "editor_package_busy"],
      [{ variant: { render: { editorRevision: 3, clipSnapshot: null } } }, "export_snapshot_missing"],
    ];
    for (const [options, code] of cases) {
      const { create, inserted } = world(options);
      const error = await create().then(() => null, (thrown) => thrown);
      expect(error).toMatchObject({ code });
      if (code.startsWith("editor_package_")) expect(error.message).toBe(userErrorMessage(code));
      expect(inserted).toEqual([]);
    }
    expect(steps.filter((step) => step === "insert" || step === "handoff" || step.startsWith("delete"))).toEqual([]);
  });

  test("the limits themselves are allowed", async () => {
    await world({ variant: { durationSec: EDITOR_PACKAGE_MAX_CLIP_SEC }, inFlight: { workspace: EDITOR_PACKAGE_WORKSPACE_IN_FLIGHT - 1, global: EDITOR_PACKAGE_GLOBAL_IN_FLIGHT - 1 } }).create();
    expect(steps).toContain("insert");
  });

  test("a format may be left out only when the export has one", async () => {
    const { variantId: _, ...withoutFormat } = target;
    expect(await world().create(withoutFormat)).toMatchObject({ variantId: VARIANT });
    await expect(world({ secondFormat: true }).create(withoutFormat)).rejects.toMatchObject({ code: "export_not_found" });
    await expect(world().create({ ...target, variantId: OTHER_VARIANT })).rejects.toMatchObject({ code: "export_not_found" });
  });

  test("returns the package in progress or still downloadable, even at the limit, and starts nothing", async () => {
    const full = { inFlight: { workspace: EDITOR_PACKAGE_WORKSPACE_IN_FLIGHT } };
    for (const [editorPackage, status] of [[packageRow(), "preparing"], [packageRow({ status: "rendering", progress: 40 }), "preparing"], [ready(new Date(Date.now() + HOUR)), "ready"]] as const) {
      const { create, inserted } = world({ ...full, editorPackage });
      expect(await create()).toMatchObject({ id: OLD_PACKAGE, status });
      expect(inserted).toEqual([]);
    }
    expect(steps).not.toContain("handoff");
  });

  test("makes a failed or expired one again, deleting the old row first; the exact instant of expiry is expired", async () => {
    const now = new Date();
    for (const editorPackage of [packageRow({ status: "failed", errorCode: "render_failed" }), ready(now)]) {
      steps.length = 0;
      const view = await world({ editorPackage, now }).create();
      expect(view.id).not.toBe(OLD_PACKAGE);
      expect(view.status).toBe("preparing");
      expect(steps).toEqual(["admission lock", "clip lock", `delete ${OLD_PACKAGE}`, "insert", "handoff"]);
    }
  });

  test("a rebuild refused by the limit keeps the failed package on the page", async () => {
    await expect(world({ editorPackage: packageRow({ status: "failed" }), inFlight: { workspace: EDITOR_PACKAGE_WORKSPACE_IN_FLIGHT } }).create()).rejects.toMatchObject({ code: "editor_package_busy", kind: "rate_limited" });
    expect(steps).toEqual(["admission lock", "clip lock"]);
  });
});

describe("reading Editor Packages", () => {
  test("shows progress, the finished file, or why it failed", async () => {
    expect(await world().views()).toEqual([]);
    expect(await world({ editorPackage: packageRow({ status: "rendering", progress: 40 }) }).views()).toMatchObject([{ status: "preparing", progress: 40, sizeBytes: null }]);
    const expiresAt = new Date(Date.now() + HOUR);
    const [done] = await world({ editorPackage: ready(expiresAt) }).views();
    expect(editorPackageViewSchema.parse(done)).toMatchObject({ status: "ready", progress: null, sizeBytes: 5000, expiresAt: expiresAt.toISOString() });
    const [failed] = await world({ editorPackage: packageRow({ status: "failed", errorCode: "editor_package_too_large" }) }).views();
    expect(editorPackageViewSchema.parse(failed)).toMatchObject({ status: "failed", failure: { code: "editor_package_too_large", message: userErrorMessage("editor_package_too_large")! } });
  });

  test("an expired one is absent, by the database clock and not this machine's", async () => {
    const expiry = new Date(Date.now() + HOUR);
    expect(await world({ editorPackage: ready(expiry), now: expiry }).views()).toEqual([]);
    expect(await world({ editorPackage: ready(expiry), now: new Date(expiry.getTime() - 1) }).views()).toHaveLength(1);
  });
});

test("the export page's detail carries the export and its live packages in one answer", async () => {
  const detail = await world({ editorPackage: packageRow({ status: "rendering", progress: 40 }), secondFormat: true }).detail();
  expect(detail).toMatchObject({ id: EXPORT, status: "ready", audioOnly: false, editorPackages: [{ id: OLD_PACKAGE, variantId: VARIANT, status: "preparing", progress: 40 }] });
  expect(detail?.variants.map((variant) => variant.id)).toEqual([VARIANT, OTHER_VARIANT]);
  expect(detail?.variants[0]).not.toHaveProperty("editorPackage");
  const now = new Date();
  expect((await world({ editorPackage: ready(now), now }).detail())?.editorPackages).toEqual([]);
  // A source without a picture never has one, and the page says so before anyone asks for it.
  expect((await world({ video: null }).detail())?.audioOnly).toBe(true);
  expect(await world({ missing: true }).detail()).toBeNull();
});

describe("a download link", () => {
  test("is an attachment that works for an hour, and never past the package's own expiry", async () => {
    const logs: string[] = [];
    stub(console, "warn", (line: unknown) => { logs.push(String(line)); });
    const later = new Date(Date.now() + 5 * HOUR), soon = new Date(Date.now() + 10 * 60_000);
    const link = editorPackageDownloadSchema.parse(await world({ editorPackage: ready(later) }).grant(VARIANT));
    const query = new URL(link.downloadUrl).searchParams;
    expect(link).toMatchObject({ fileName: "Big-Idea-editor-package.zip", packageExpiresAt: later.toISOString() });
    expect(query.get("X-Amz-Expires")).toBe(String(EDITOR_PACKAGE_LINK_TTL_SEC));
    expect(query.get("response-content-disposition")).toContain('attachment; filename="Big-Idea-editor-package.zip"');
    expect(Math.abs(Date.parse(link.linkExpiresAt) - Date.now() - HOUR)).toBeLessThan(5000);
    const last = await world({ editorPackage: ready(soon) }).grant();
    expect(Date.parse(last.linkExpiresAt)).toBeLessThanOrEqual(soon.getTime());
    expect(Date.parse(last.linkExpiresAt)).toBeGreaterThan(soon.getTime() - 5000);
    expect(JSON.parse(logs[0]!)).toMatchObject({ message: "editor_package_download_granted", exportId: EXPORT, variantId: VARIANT, credentialKind: "session" });
    expect(logs.join("\n")).not.toContain("https://");
  });

  test("is refused at and after expiry, before the package is ready, and for a format with none", async () => {
    const now = new Date();
    const refusal = (options: Parameters<typeof world>[0], code: string) => expect(world({ now, ...options }).grant(VARIANT)).rejects.toMatchObject({ code });
    await refusal({ editorPackage: ready(now) }, "editor_package_expired");
    await refusal({ editorPackage: ready(new Date(now.getTime() - 1)) }, "editor_package_expired");
    // Still live by the database clock, with too little left to sign a link.
    await refusal({ editorPackage: ready(new Date(now.getTime() + 500)) }, "editor_package_expired");
    await refusal({}, "editor_package_expired");
    await refusal({ editorPackage: packageRow({ status: "rendering" }) }, "editor_package_not_ready");
    await refusal({ editorPackage: packageRow({ status: "failed" }) }, "editor_package_not_ready");
    await refusal({ missing: true }, "export_not_found");
  });

  test("is only given for the Project and Clip the caller names", async () => {
    const { grant } = world({ editorPackage: ready(new Date(Date.now() + HOUR)) });
    expect(await grant(VARIANT, { projectId: PROJECT, clipId: CLIP })).toMatchObject({ fileName: "Big-Idea-editor-package.zip" });
    await expect(grant(VARIANT, { projectId: uuid("b2"), clipId: CLIP })).rejects.toMatchObject({ code: "export_not_found" });
    await expect(grant(VARIANT, { projectId: PROJECT, clipId: uuid("c2") })).rejects.toMatchObject({ code: "export_not_found" });
  });

  test("one format that ends during an integration's read leaves the others readable", async () => {
    const now = new Date();
    // Live by the database clock, with too little left to sign a link.
    const ending = ready(new Date(now.getTime() + 500));
    const both = world({ now, secondFormat: true, editorPackage: ending, secondPackage: { ...ready(new Date(now.getTime() + HOUR)), id: uuid("f2") } });
    expect(await both.read()).toMatchObject({ exportId: EXPORT, packages: [{ variantId: OTHER_VARIANT, status: "ready", download: { fileName: "Big-Idea-editor-package.zip" } }] });
    await expect(both.read(VARIANT)).rejects.toMatchObject({ code: "editor_package_expired" });
    await expect(world({ now, editorPackage: ending }).read()).rejects.toMatchObject({ code: "editor_package_expired" });
  });
});
