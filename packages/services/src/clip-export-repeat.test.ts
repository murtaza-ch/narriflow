import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { buildClipExportFingerprint, clipExportService } from "./clip-export.service";
import { withExecutionDispatches } from "./execution-dispatch-runtime";
import * as progressOutbox from "./progress-outbox";
import { withServiceEnvironment } from "./runtime-environment";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import { workspaceService } from "./workspace.service";

/**
 * A create-export request that lands on an identical export, and the retry of a
 * failed one, over a fake at the Prisma boundary. The lifecycle's lock, retry
 * and handoff are stubbed on its class and recorded: they are the admission
 * contract this service calls, covered by their own code.
 */

const SCOPE = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const CLIP = "00000000-0000-4000-8000-0000000000c1";
const EXPORT = "00000000-0000-4000-8000-0000000000e1";
const SOURCE_KEY = "execution/1/token/owner/source_video";

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
});
function stub<T extends object, K extends keyof T>(target: T, key: K, implementation: T[K]) {
  const spy = spyOn(target, key as never).mockImplementation(implementation as never);
  restores.push(spy);
  return spy;
}

const probe = {
  durationSec: 20,
  video: { width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 }, startTimecode: null },
  audio: { sampleRate: 48000, channels: 2 },
  facts: {
    format: { name: "matroska", startTimeSec: 0, durationSec: 20, sizeBytes: 1000, bitRate: null }, attachedPictureCount: 0, videos: [],
    audios: [{ index: 0, codec: "opus", profile: null, timeBase: null, startPts: null, startTimeSec: 0, durationTs: null, durationSec: 20, endTimeSec: 20,
      frameCount: null, bitRate: null, sampleRate: 48000, channels: 2, channelLayout: "stereo", sampleFormat: "fltp", initialPadding: null, trailingPadding: null }],
  },
};
const liveProject = { id: PROJECT, sourceStorageKey: SOURCE_KEY, sourceSizeBytes: 1000n, sourceRevision: 1, sourceProbe: probe };
const liveArtifact = {
  role: "source_video", committedAt: new Date("2026-12-05T00:00:00Z"), byteLength: 1000n, etag: '"source"', checksumSha256: "c".repeat(64),
  sourceVideoBinding: { projectId: PROJECT, sourceRevision: 1, mediaIdentity: { provider: "upload", mediaId: "job" }, audioTrack: null, probe,
    wholeSource: true, audioStartTimeSec: 0, videoStartTimeSec: null, probeVersion: "normalized-probe-1", toolchainFingerprint: "e".repeat(64) },
};
const sourcelessProject = { ...liveProject, sourceStorageKey: null, sourceSizeBytes: null };

const clipRow = {
  id: CLIP, projectId: PROJECT, index: 0, startSec: 0, endSec: 20, wholeSource: false, title: null, hookText: "Hook", category: "hook",
  transcriptSlice: [], captionPreset: null, brollUrl: null, brollCues: null, studioEdits: null, deletedRanges: null, emphasisWords: null,
  layoutEvidence: null, previewStorageKey: null, editorRevision: 3, editorDocumentVersion: 1, sceneBlocks: [], censorSegments: [],
  llmModel: "model",
  project: { workspaceId: SCOPE.workspaceId, sourceDurationSeconds: 20, sourceProbe: probe, workspace: { personalOwnerUserId: SCOPE.actorUserId, pricingTier: "creator" } },
};

type VariantStatus = "pending" | "rendering" | "completed" | "failed";
function exportRow(variantStatuses: VariantStatus[], retryCount = 0) {
  const variants = variantStatuses.map((status, index) => ({
    id: `variant-${index}`, aspectRatio: index === 0 ? "ratio_9_16" : "ratio_16_9", resolution: "720p", watermark: false, status,
    storageKey: null, sizeBytes: null, durationSec: null, errorCode: status === "failed" ? "render_failed" : null, completedAt: null,
  }));
  return {
    id: EXPORT, projectId: PROJECT, clipId: CLIP, editorRevision: 3, resolution: "720p", watermark: false, retryCount,
    status: variants.some(v => v.status === "failed") ? "failed" : "queued", progress: 0, errorCode: null,
    createdAt: new Date("2026-12-05T00:00:00Z"), completedAt: null, clip: { title: null, hookText: "Hook", editorRevision: 3 },
    project: { title: "Episode" }, variants,
  };
}

type ExportUpsert = Parameters<typeof buildClipExportFingerprint>[0] & { fingerprint: string };

/** The database the create request sees. `existing` is what the upsert finds; `inFlight` is a covering queued export;
 * `clip` is the row prepared from; `tierUnderLock` is the plan once the admission lock is held. */
function fakeDatabase(options: { project?: object; existing?: ReturnType<typeof exportRow>; inFlight?: boolean; clip?: typeof clipRow; tierUnderLock?: string }) {
  const clip = options.clip ?? clipRow;
  const state = { row: options.existing ?? exportRow(["pending"]), receipts: [] as unknown[], writes: [] as string[], upserts: [] as ExportUpsert[] };
  const tx = {
    $queryRaw: async (query: TemplateStringsArray) => (query.join("?").includes('"ExecutionEpoch"') ? [{ epoch: 1, admissionOpen: true }] : []),
    clip: { findFirst: async () => ({ editorRevision: clip.editorRevision, project: { workspace: { pricingTier: options.tierUnderLock ?? clip.project.workspace.pricingTier } } }) },
    clipExport: {
      findMany: async () => (options.inFlight ? [{ id: EXPORT, variants: [{ aspectRatio: "ratio_9_16" }] }] : []),
      upsert: async ({ create }: { create: ExportUpsert }) => {
        state.upserts.push(create);
        return state.row;
      },
      findUniqueOrThrow: async () => state.row,
    },
    operationReceipt: { findUnique: async () => null, create: async ({ data }: { data: unknown }) => void state.receipts.push(data) },
  };
  const client = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(tx),
    operationReceipt: { findUnique: async () => null },
    clip: { findFirst: async () => clip },
    project: { findUnique: async () => options.project ?? liveProject },
    executionArtifact: { findUnique: async () => liveArtifact },
  };
  return { client, state };
}

function inDatabase<T>(client: object, run: () => Promise<T>) {
  const database = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
  return withServiceEnvironment({ R2_BUCKET: "test-bucket" }, () => withDatabaseScope(database, run));
}

function lifecycle(state: { row: ReturnType<typeof exportRow> }, retried = true) {
  stub(workspaceService, "requireActor", (async () => ({ ...SCOPE, workspaceOwnerUserId: SCOPE.actorUserId, pricingTier: "creator" })) as never);
  stub(WorkflowRunLifecycle.prototype, "lockRenderAdmissionWithinTransaction", (async () => ({ epoch: 1, admissionOpen: true })) as never);
  const retries: unknown[] = [];
  const handoffs: unknown[] = [];
  stub(WorkflowRunLifecycle.prototype, "retryFailedClipExportWithinTransaction", (async (_tx: unknown, input: { variantIds: string[]; expectedRetryCount: number }) => {
    retries.push(input);
    if (!retried) return false;
    // As the real retry: failed variants back to pending, the retry counted, the export queued.
    state.row = { ...state.row, status: "queued", retryCount: state.row.retryCount + 1,
      variants: state.row.variants.map(v => (input.variantIds.includes(v.id) ? { ...v, status: "pending", errorCode: null } : v)) };
    return true;
  }) as never);
  stub(WorkflowRunLifecycle.prototype, "handoffClipExportWithinTransaction", (async (_tx: unknown, exportId: string) => void handoffs.push(exportId)) as never);
  return { retries, handoffs };
}

const request = { expectedRevision: 3, aspectRatios: ["9:16" as const], resolution: "720p" as const };
const create = (client: object, key = "key-1") => inDatabase(client, () => clipExportService.create(SCOPE, PROJECT, CLIP, request, key));

describe("create-export on an identical export", () => {
  test("re-queues the failed export instead of returning the failure", async () => {
    const { client, state } = fakeDatabase({ existing: exportRow(["failed"], 1) });
    const { retries, handoffs } = lifecycle(state);
    const answer = await create(client);
    // Checked against the retry count the export had when the request found it, for the failed variant only.
    expect(retries).toEqual([expect.objectContaining({ exportId: EXPORT, projectId: PROJECT, expectedRetryCount: 1, variantIds: ["variant-0"] })]);
    // The retry dispatched the run itself: the handoff does not run a second time.
    expect(handoffs).toEqual([]);
    expect(answer.reused).toBe(true);
    expect(answer.export.status).toBe("queued");
    expect(answer.export.variants.map(variant => variant.status)).toEqual(["pending"]);
    expect(state.receipts).toHaveLength(1);
  });

  test("re-queues only the failed variants of a partly failed export", async () => {
    const { client, state } = fakeDatabase({ existing: exportRow(["completed", "failed"]) });
    const { retries } = lifecycle(state);
    const answer = await create(client);
    expect(retries).toEqual([expect.objectContaining({ expectedRetryCount: 0, variantIds: ["variant-1"] })]);
    expect(answer.export.variants.map(variant => variant.status)).toEqual(["completed", "pending"]);
  });

  test("a completed export is returned as reused with no re-queue", async () => {
    const { client, state } = fakeDatabase({ existing: exportRow(["completed"]) });
    const { retries, handoffs } = lifecycle(state);
    const answer = await create(client);
    expect(retries).toEqual([]);
    expect(handoffs).toEqual([EXPORT]);
    expect(answer.reused).toBe(true);
    expect(answer.export.variants.map(variant => variant.status)).toEqual(["completed"]);
  });

  test("an export already queued or rendering is not re-queued", async () => {
    const { client, state } = fakeDatabase({ existing: exportRow(["failed", "rendering"]) });
    const { retries, handoffs } = lifecycle(state);
    await create(client);
    expect(retries).toEqual([]);
    expect(handoffs).toEqual([EXPORT]);
  });

  test("an in-flight covering export stays the covering export with no re-queue", async () => {
    const { client, state } = fakeDatabase({ inFlight: true, existing: exportRow(["rendering"]) });
    const { retries, handoffs } = lifecycle(state);
    const answer = await create(client);
    expect(retries).toEqual([]);
    expect(handoffs).toEqual([EXPORT]);
    expect(answer.reused).toBe(true);
  });

  test("hands the export off as before when the retry found nothing eligible", async () => {
    const { client, state } = fakeDatabase({ existing: exportRow(["failed"]) });
    const { retries, handoffs } = lifecycle(state, false);
    await create(client);
    expect(retries).toHaveLength(1);
    expect(handoffs).toEqual([EXPORT]);
  });
});

describe("the live progress events of a create-export request", () => {
  // Delivered by the request's own flush after commit. Without it they wait for the run's next step or the sweep.
  const drainsOf = async (retried: boolean) => {
    const { client, state } = fakeDatabase({ existing: exportRow([retried ? "failed" : "pending"]) });
    lifecycle(state);
    const order: string[] = [];
    // The lifecycle appends the events; here each only marks when it ran.
    const appended = async () => { order.push("events appended"); return true; };
    stub(WorkflowRunLifecycle.prototype, retried ? "retryFailedClipExportWithinTransaction" : "handoffClipExportWithinTransaction", appended as never);
    stub(progressOutbox, "flushProjectProgressDrains", async () => { order.push("drain appended"); return ["drain-1"]; });
    let delivered: readonly string[] = [];
    const committed = { executionDispatch: { findMany: async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map(id => ({ id })) } };
    await withExecutionDispatches(() => create(client), { database: committed as never, deliver: async ids => { delivered = ids; } });
    return { order, delivered };
  };

  test.each([["a new export", false], ["a failed export queued again", true]])("%s delivers them with the request", async (_name, retried) => {
    expect(await drainsOf(retried)).toEqual({ order: ["events appended", "drain appended"], delivered: ["drain-1"] });
  });
});

describe("a plan that changes between the check and the admission", () => {
  const onPlan = (pricingTier: string, clip: object = {}) =>
    ({ ...clipRow, ...clip, project: { ...clipRow.project, sourceProbe: { ...probe, video: { ...probe.video, width: 3840, height: 2160 } },
      workspace: { ...clipRow.project.workspace, pricingTier } } }) as typeof clipRow;
  const createIn4k = (client: object) => inDatabase(client, () => clipExportService.create(SCOPE, PROJECT, CLIP, { ...request, resolution: "4k" }, "key-1"));

  test.each([
    ["pro", "free", { resolution: "720p", watermark: true }, "plan_limit"],
    ["pro", "creator", { resolution: "1080p", watermark: false }, "plan_limit"],
    ["creator", "pro", { resolution: "4k", watermark: false }, null],
    ["pro", "pro", { resolution: "4k", watermark: false }, null],
  ] as const)("%s to %s is granted what the current plan allows", async (prepared, current, granted, reason) => {
    const { client, state } = fakeDatabase({ clip: onPlan(prepared), tierUnderLock: current });
    lifecycle(state);
    const answer = await createIn4k(client);
    expect(answer.output).toEqual({ requested: { resolution: "4k" }, granted, reason });
    expect(state.upserts).toEqual([expect.objectContaining({ ...granted,
      fingerprint: buildClipExportFingerprint({ editorRevision: 3, aspectRatios: ["9:16"], ...granted }) })]);
  });

  test("a clip with a scene the current plan does not include is refused and nothing is written", async () => {
    const scene = { id: "8b16c1ce-6aaa-4fe0-88f2-6528a9193df1", schemaVersion: 1, anchorSec: 0, durationSec: 3,
      content: { kind: "color", color: "#111827" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null };
    const { client, state } = fakeDatabase({ clip: onPlan("pro", { sceneBlocks: [scene] }), tierUnderLock: "free" });
    const { handoffs } = lifecycle(state);
    await expect(createIn4k(client)).rejects.toMatchObject({ code: "plan_feature_required" });
    expect(state.upserts).toEqual([]);
    expect(state.receipts).toEqual([]);
    expect(handoffs).toEqual([]);
  });
});

describe("an export whose project has no source", () => {
  test("create fails at once with source_unavailable and writes nothing", async () => {
    const { client, state } = fakeDatabase({ project: sourcelessProject });
    const { retries, handoffs } = lifecycle(state);
    await expect(create(client)).rejects.toMatchObject({ code: "source_unavailable", kind: "unprocessable", message: "Import this video again to export it." });
    expect(state.receipts).toEqual([]);
    expect(retries).toEqual([]);
    expect(handoffs).toEqual([]);
  });

  test("retry of a failed export fails with source_unavailable before re-queueing", async () => {
    const { client, state } = fakeDatabase({ project: sourcelessProject });
    const { retries } = lifecycle(state);
    const owned = { ...state.row, project: { workspaceId: SCOPE.workspaceId, sourceDurationSeconds: 20, sourceProbe: probe, workspace: clipRow.project.workspace },
      variants: [{ id: "variant-0", status: "failed", render: { clipSnapshot: { wholeSource: false } } }] };
    const retryClient = { ...client, clipExport: { findFirst: async () => owned } };
    await expect(inDatabase(retryClient, () => clipExportService.retryFailed(SCOPE, PROJECT, CLIP, EXPORT)))
      .rejects.toMatchObject({ code: "source_unavailable", kind: "unprocessable" });
    expect(retries).toEqual([]);
  });
});
