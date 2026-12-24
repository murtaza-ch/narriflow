import { validatedFontFaceSchema } from "@narriflow/validators/native-validation";
import { requireExecutionAdmissionOpen } from "./execution-admission";
import type { ActorScope } from "./actor-scope";
import { getOperationReceiptExecutor } from "./operation-receipt-runtime";
import { receiptCallback } from "./completion-callback";
import type { IntegrationMutation } from "./operation-receipt";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { NARRIFLOW_WATERMARK_ART } from "@narriflow/composition-plan";
import { Prisma } from "@prisma/client";
import {
  clipAspectRatioDbSchema,
  clipAspectRatioFromDb,
  clipAspectRatioOptions,
  clipAspectRatioToDb,
  clipExportResolutionSchema,
  clip4kRefusal,
  type ClipAspectRatio,
  type ClipExportOutputReason,
  type ClipExportResolution,
  type ClipExportSnapshot,
  type ClipExportStatus,
  type ClipRenderResolution,
  type EditorDocument,
  type EditorPackageDownload,
  type EditorPackageView,
  type PricingTier,
  clipExportDurationSec,
  clipSourceEdgeSec,
  editorDocumentUsesTransitions,
  EDITOR_PACKAGE_GLOBAL_IN_FLIGHT,
  EDITOR_PACKAGE_LINK_TTL_SEC,
  EDITOR_PACKAGE_MAX_CLIP_SEC,
  EDITOR_PACKAGE_WORKSPACE_IN_FLIGHT,
  isCensorSegmentStale,
  resolvePricingTier,
  sourceProbeSchema,
  sourceSupports4k,
  userErrorMessage,
} from "@narriflow/validators";
import type {
  ClipExportDetail,
  ExportDownloadGrant,
  WorkspaceExportItem,
  WorkspaceExportPage,
  WorkspaceExportVariant,
} from "@narriflow/validators/api/exports";
import { syncClipExportAggregate } from "./clip-export-aggregates";
import { collectExecutionDispatch } from "./execution-dispatch-runtime";
import { exportWithHistoryWhere } from "./clip-history";
import { releaseExecutionFiles } from "./media-cleanup-release";
import { flushProjectProgressDrains } from "./progress-outbox";
import { appendWorkflowEvent } from "./workflow-event-append";
import { flushWorkspaceEvents } from "./workspace-event";
export { deriveClipExportAggregate } from "./clip-export-aggregate";
import { hasFeature, requirePlanFeature } from "./plan-features";
import { brandOwnerForWorkspace, brandOwnerWhereFor } from "./brand-ownership";
import { analyticsService } from "./analytics.service";
import { accessibleProjectWhere, guestAccessibleProjectWhere } from "./project-access";
import { headObject, presignDownloadUrl } from "./r2-storage";
import { clipExportSubtitleFiles, effectiveCaptionLanguage, resolveRenderedClipDocument } from "./clip-export-subtitles";
import { type ActorCheck, workspaceService } from "./workspace.service";
import { WorkflowRunLifecycle, type WorkflowAttemptRef } from "./workflow-run-lifecycle";
import { projectHasLiveSource } from "./clip-preparation";
import { acquireLibraryLockShared } from "./library-reference-guard";
import { assertExportSnapshotFilesLive, libraryIdsOfDocuments, readExportSnapshotLibrary } from "./library-document-writers";
import { databaseNow } from "./execution-clock";
import { ordinaryClipExportWhere } from "./ordinary-clip-export";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
  type ExpectedDomainFailureDetails,
} from "./expected-domain-failure";
import {
  decodeClipEditorDocumentFromStorage,
  decodeFrozenClipEditorDocument,
  encodeClipEditorDocumentForStorage,
} from "./clip-editor-document-persistence";
import { requirePrisma } from "./require-prisma";

/** A download link handed to an API client or assistant. The app's own pages use the storage default of an hour: a
 * 15-minute clip is still playing when this one ends. */
const EXPORT_DOWNLOAD_TTL_SECONDS = 15 * 60;

/** What `workspaceLibraryService.listExports` returns; the service strips `storageKey` for the browser. */
export interface WorkspaceExportPageSource {
  items: Array<
    Omit<WorkspaceExportItem, "variants"> & {
      variants: Array<Omit<WorkspaceExportVariant, "hasAsset" | "previewUrl"> & { storageKey: string | null }>;
    }
  >;
  nextCursor: string | null;
}

const clipExportFailureCatalog = {
  clip_not_found: "missing",
  censor_segments_stale: "unprocessable",
  editor_package_busy: "rate_limited",
  editor_package_clip_too_long: "unprocessable",
  editor_package_expired: "missing",
  editor_package_not_ready: "conflict",
  editor_package_source_not_ready: "conflict",
  editor_package_unsupported_source: "unprocessable",
  editor_revision_conflict: "conflict",
  export_delete_busy: "conflict",
  export_delete_in_progress: "conflict",
  export_has_open_proposal: "conflict",
  export_has_publication_history: "conflict",
  export_not_found: "missing",
  export_not_ready: "conflict",
  export_snapshot_missing: "unprocessable",
  scene_asset_unavailable: "unprocessable",
  scene_font_unavailable: "unprocessable",
  source_unavailable: "unprocessable",
} as const satisfies ExpectedDomainFailureCatalog<string>;

type ClipExportFailureCode = keyof typeof clipExportFailureCatalog;

export class ClipExportError extends ExpectedDomainFailureError<ClipExportFailureCode> {
  constructor(
    code: ClipExportFailureCode,
    message: string,
    details?: ExpectedDomainFailureDetails,
  ) {
    super({ code, kind: clipExportFailureCatalog[code], message, details });
    this.name = "ClipExportError";
  }
}

type EditorPackageFailureCode = Extract<ClipExportFailureCode, `editor_package_${string}`>;

function editorPackageError(code: EditorPackageFailureCode): ClipExportError {
  return new ClipExportError(code, userErrorMessage(code)!);
}

type ExportDeleteRefusal = Extract<ClipExportFailureCode, `export_delete_${string}` | `export_has_${string}`>;

function exportDeleteRefusal(code: ExportDeleteRefusal): ClipExportError {
  return new ClipExportError(code, userErrorMessage(code)!);
}

export class ClipExportRevisionConflictError extends ClipExportError {
  constructor(currentRevision: number) {
    super("editor_revision_conflict", "The clip changed before export started", {
      currentRevision,
    });
    this.name = "ClipExportRevisionConflictError";
  }
}

export function staleCensorSegmentCount(document: EditorDocument): number {
  return document.censorSegments.filter(
    (segment) => segment.enabled && isCensorSegmentStale(segment, document.transcriptSlice),
  ).length;
}

/**
 * What a document must satisfy before a new export or an export retry is
 * accepted, on every surface (new export, retry, bulk render): Motion Graphics
 * need a plan with Motion Graphics, transitions and animations (Auto zoom blocks
 * included) need a plan with Transitions, Scenes (with their entrance and exit motion)
 * need a plan with Scenes, enabled Auto Censor segments
 * need a plan with Auto Censor, and they must still match the transcript. A
 * downgrade never edits the document: kept Scenes stay in it, and only a new
 * export that uses them is refused. Finished exports stay downloadable.
 */
export function assertClipExportDocumentAllowed(
  pricingTier: PricingTier,
  document: EditorDocument,
): void {
  if (document.studioEdits.motionGraphics.length > 0) requirePlanFeature(pricingTier, "editor.motionGraphics");
  if (editorDocumentUsesTransitions(document)) requirePlanFeature(pricingTier, "editor.transitions");
  if (document.sceneBlocks.length > 0) requirePlanFeature(pricingTier, "brand.scenes");
  // A frozen snapshot can outlive the plan that saved it: enabled censor edits
  // render only where the plan has Auto Censor. Disabled ones render nothing.
  if (document.censorSegments.some((segment) => segment.enabled)) {
    requirePlanFeature(pricingTier, "editor.censoring");
  }
  const staleCount = staleCensorSegmentCount(document);
  if (staleCount > 0) {
    throw new ClipExportError(
      "censor_segments_stale",
      "Review stale Auto Censor segments before exporting",
      { staleCount },
    );
  }
}

function normalizeAspectRatios(values: ClipAspectRatio[]): ClipAspectRatio[] {
  const requested = new Set(values);
  return clipAspectRatioOptions
    .map((option) => option.value)
    .filter((value) => requested.has(value));
}

export function clipTitleSlug(clipTitle: string) {
  return clipTitle
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "narriflow-clip";
}

/** Subtitles describe the revision, not a format, so one file serves every variant. */
export function clipExportSubtitleBaseName(clipTitle: string, editorRevision: number) {
  return `${clipTitleSlug(clipTitle)}-v${editorRevision}`;
}

export function clipExportDownloadFileName(input: {
  clipTitle: string;
  aspectRatio: ClipAspectRatio;
  resolution: ClipExportResolution;
  editorRevision: number;
}): string {
  const titleSlug = clipTitleSlug(input.clipTitle);
  const aspectSlug =
    clipAspectRatioOptions.find((option) => option.value === input.aspectRatio)
      ?.slug ?? input.aspectRatio.replace(":", "x");
  return `${titleSlug}-${aspectSlug}-${input.resolution}-v${input.editorRevision}.mp4`;
}

export function buildClipExportFingerprint(input: {
  editorRevision: number;
  aspectRatios: ClipAspectRatio[];
  resolution: ClipExportResolution;
  watermark: boolean;
  /** A dub's video export is its own output, never an ordinary export's match. */
  dubId?: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        contract: "clip-export-v1",
        editorRevision: input.editorRevision,
        aspectRatios: normalizeAspectRatios(input.aspectRatios),
        resolution: input.resolution,
        // The mark is part of the output: a different badge is a different export.
        watermark: input.watermark ? NARRIFLOW_WATERMARK_ART.id : false,
        ...(input.dubId ? { dubId: input.dubId } : {}),
      }),
    )
    .digest("hex");
}

export interface ClipExportOutput {
  requested: { resolution: ClipExportResolution };
  granted: { resolution: ClipExportResolution; watermark: boolean };
  /** Set when the granted output differs from the requested one. */
  reason: ClipExportOutputReason | null;
}

/** What the plan grants a render nobody chose 4K for: automatic and batch renders, dubs, captioned
 * videos and reissued files. The type keeps 4K out of them. */
export function resolvePlanRenderOutput(tier: PricingTier, requested: ClipRenderResolution): { resolution: ClipRenderResolution; watermark: boolean } {
  return {
    resolution: requested === "1080p" && !hasFeature(tier, "export.1080p") ? "720p" : requested,
    watermark: !hasFeature(tier, "export.noWatermark"),
  };
}

/** Exports never change silently: callers see what they asked for, what is
 * granted, and why the two differ. 4K depends on the clip as well as the plan;
 * the plan is named first because it applies to every clip. */
export function resolveClipExportOutput(
  tier: PricingTier,
  requested: ClipExportResolution,
  clip: Parameters<typeof clip4kRefusal>[0],
): ClipExportOutput {
  const plan = resolvePlanRenderOutput(tier, requested === "4k" ? "1080p" : requested);
  const refusal = requested !== "4k" ? null : hasFeature(tier, "export.4k") ? clip4kRefusal(clip) : "plan_limit";
  const resolution = requested === "4k" && !refusal ? "4k" : plan.resolution;
  return {
    requested: { resolution: requested },
    granted: { resolution, watermark: plan.watermark },
    reason: refusal ?? (resolution !== requested || plan.watermark ? "plan_limit" : null),
  };
}

export function hashClipShareToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function clipExportVariantStorageKey(input: {
  projectId: string;
  exportId: string;
  variantId: string;
  aspectRatio: ClipAspectRatio;
}): string {
  const slug =
    clipAspectRatioOptions.find((option) => option.value === input.aspectRatio)?.slug ??
    "9x16";
  return `projects/${input.projectId}/exports/${input.exportId}/${input.variantId}-${slug}.mp4`;
}

function frozenClipSnapshot(clip: {
  id: string;
  projectId: string;
  index: number;
  startSec: number;
  endSec: number;
  wholeSource: boolean;
  title: string | null;
  hookText: string;
  category: string;
  transcriptSlice: Prisma.JsonValue;
  captionPreset: Prisma.JsonValue | null;
  brollUrl: string | null;
  brollCues: Prisma.JsonValue | null;
  studioEdits: Prisma.JsonValue | null;
  deletedRanges: Prisma.JsonValue | null;
  emphasisWords: Prisma.JsonValue | null;
  layoutEvidence: Prisma.JsonValue | null;
  previewStorageKey: string | null;
  editorRevision: number;
  llmModel: string;
}, sourceDurationSec: number | null): Prisma.InputJsonValue {
  const document = encodeClipEditorDocumentForStorage(
    decodeClipEditorDocumentFromStorage(clip, { durationSec: sourceDurationSec, wholeSource: clip.wholeSource }),
    { durationSec: sourceDurationSec, wholeSource: clip.wholeSource },
  );
  return {
    id: clip.id,
    projectId: clip.projectId,
    index: clip.index,
    startSec: document.startSec,
    endSec: document.endSec,
    wholeSource: document.wholeSource,
    title: clip.title,
    hookText: clip.hookText,
    category: clip.category,
    transcriptSlice: document.transcriptSlice,
    captionPreset: document.captionPreset,
    brollUrl: document.brollUrl,
    brollCues: clip.brollCues ?? Prisma.JsonNull,
    studioEdits: document.studioEdits,
    deletedRanges: document.deletedRanges,
    editorDocumentVersion: document.editorDocumentVersion,
    sceneBlocks: document.sceneBlocks,
    censorSegments: document.censorSegments,
    ...(document.emphasisWords ? { emphasisWords: document.emphasisWords } : {}),
    layoutEvidence: clip.layoutEvidence ?? Prisma.JsonNull,
    previewStorageKey: clip.previewStorageKey,
    editorRevision: clip.editorRevision,
    llmModel: clip.llmModel,
  } as Prisma.InputJsonValue;
}

/** A live export of this revision and output that already renders every format
 * asked for, whatever else it renders. A fingerprint only matches the identical
 * format set, so without this a 9:16 request would render 9:16 again beside a
 * running [9:16, 1:1] export. A request that adds a format is real new work and
 * proceeds: automation records any refusal as a permanent failure, so it must
 * not meet one for an overlap. Failed exports are not live, and their retries
 * go through `retryFailed`. Call with the Clip locked. */
export async function findCoveringInFlightExport(
  tx: Pick<Prisma.TransactionClient, "clipExport">,
  input: {
    clipId: string;
    editorRevision: number;
    resolution: ClipExportResolution;
    watermark: boolean;
    aspectRatios: ClipAspectRatio[];
  },
): Promise<{ id: string } | null> {
  const live = await tx.clipExport.findMany({
    where: {
      clipId: input.clipId,
      ...ordinaryClipExportWhere,
      editorRevision: input.editorRevision,
      resolution: input.resolution,
      watermark: input.watermark,
      status: { in: ["queued", "rendering"] },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, variants: { select: { aspectRatio: true } } },
  });
  const requested = input.aspectRatios.map((aspectRatio) => clipAspectRatioToDb[aspectRatio]);
  const covering = live.find((row) =>
    requested.every((aspectRatio) => row.variants.some((variant) => variant.aspectRatio === aspectRatio)));
  return covering ? { id: covering.id } : null;
}

/** Inserts the Clip Export for one exact revision and output configuration,
 * or finds the identical one: the output fingerprint also reuses matching
 * exports requested under distinct keys. The caller commits their render-run
 * handoff in this same transaction before the export can be accepted. */
async function upsertClipExport(
  tx: Prisma.TransactionClient,
  input: {
    workspaceId: string;
    createdByUserId: string | null;
    projectId: string;
    clipId: string;
    /** The revision and clip content this export renders. */
    frozen: { editorRevision: number; clipSnapshot: Prisma.InputJsonValue };
    fingerprint: string;
    resolution: ClipExportResolution;
    watermark: boolean;
    aspectRatios: ClipAspectRatio[];
    /** Set for a dub's video export; every other export has none. */
    dubId?: string;
    /** Set for an Editor Package: the finished variant it is made from. */
    packageSourceVariantId?: string;
  },
) {
  const { frozen, clipId, resolution, watermark } = input;
  const exportId = randomUUID();
  const row = await tx.clipExport.upsert({
    where: { clipId_fingerprint: { clipId, fingerprint: input.fingerprint } },
    create: {
      id: exportId,
      workspaceId: input.workspaceId,
      createdByUserId: input.createdByUserId,
      projectId: input.projectId,
      clipId,
      editorRevision: frozen.editorRevision,
      fingerprint: input.fingerprint,
      resolution,
      watermark,
      ...(input.dubId ? { dubId: input.dubId } : {}),
      ...(input.packageSourceVariantId ? { kind: "editor_package" as const, packageSourceVariantId: input.packageSourceVariantId } : {}),
      variants: {
        create: input.aspectRatios.map((aspectRatio) => ({
          id: randomUUID(),
          aspectRatio: clipAspectRatioToDb[aspectRatio],
          resolution,
          watermark,
          render: {
            create: {
              clipId,
              aspectRatio: clipAspectRatioToDb[aspectRatio],
              resolution,
              ...frozen,
            },
          },
        })),
      },
    },
    update: {},
    include: exportInclude,
  });
  if (row.id === exportId) await syncClipExportAggregate(tx, row.id);
  return { row, reused: row.id !== exportId };
}

export async function admitCaptionedExportWithinTransaction(tx: Prisma.TransactionClient, origin: { projectId: string; workflowRunId: string },
  settings: { aspectRatios: ClipAspectRatio[]; resolution: ClipRenderResolution }): Promise<{ exportId: string; clipId: string }> {
      const clip = await tx.clip.findFirst({
        where: { projectId: origin.projectId, workflowRunId: origin.workflowRunId },
        include: {
          project: {
            select: {
              workspaceId: true,
              createdByUserId: true,
              sourceDurationSeconds: true,
              sourceProbe: true,
              workspace: { select: { pricingTier: true } },
            },
          },
        },
      });
      if (!clip) throw new ClipExportError("clip_not_found", "Clip not found");
      const granted = resolvePlanRenderOutput(resolvePricingTier(clip.project.workspace.pricingTier), settings.resolution);
      const aspectRatios = normalizeAspectRatios(settings.aspectRatios);
      const { row } = await upsertClipExport(tx, {
        workspaceId: clip.project.workspaceId,
        createdByUserId: clip.project.createdByUserId,
        projectId: origin.projectId,
        clipId: clip.id,
        frozen: { editorRevision: clip.editorRevision, clipSnapshot: frozenClipSnapshot(clip, clipSourceEdgeSec(clip.project)) },
        fingerprint: buildClipExportFingerprint({ editorRevision: clip.editorRevision, aspectRatios, ...granted }),
        resolution: granted.resolution,
        watermark: granted.watermark,
        aspectRatios,
      });
      return { exportId: row.id, clipId: clip.id };
}

/** The dub a video export is made for. */
export interface DubExportTarget {
  dubId: string;
  projectId: string;
  workspaceId: string;
  /** The actor who asked for the dub; recorded as the export's creator. */
  actorUserId: string | null;
  clipId: string;
  aspectRatio: ClipAspectRatio;
  editorRevision: number;
}

/**
 * Creates a dub's video export, one variant at the dub's aspect ratio, and hands
 * it to a `clip_rendering` run, in the caller's transaction. The Clip is locked
 * and must still be at the dub's revision, so the export freezes exactly the
 * clip the dub was made for. Throws `ClipExportError` (or a plan error) when the
 * document may not be exported; the caller decides what that means for the dub.
 */
export async function admitDubExportWithinTransaction(
  tx: Prisma.TransactionClient,
  target: DubExportTarget,
): Promise<{ exportId: string }> {
  const lifecycle = new WorkflowRunLifecycle();
  await lifecycle.lockRenderAdmissionWithinTransaction(tx, target.projectId, target.workspaceId);
  await tx.$queryRaw`SELECT "id" FROM "Clip" WHERE "id" = ${target.clipId}::uuid FOR UPDATE`;
  const clip = await tx.clip.findFirst({
    where: {
      id: target.clipId,
      projectId: target.projectId,
      project: { workspaceId: target.workspaceId, ...accessibleProjectWhere() },
    },
    include: {
      project: { select: { sourceDurationSeconds: true, sourceProbe: true, workspace: { select: { pricingTier: true } } } },
    },
  });
  if (!clip) throw new ClipExportError("clip_not_found", "Clip not found");
  if (clip.editorRevision !== target.editorRevision) throw new ClipExportRevisionConflictError(clip.editorRevision);
  const tier = resolvePricingTier(clip.project.workspace.pricingTier);
  assertClipExportDocumentAllowed(tier, decodeClipEditorDocumentFromStorage(clip, {
    durationSec: clipSourceEdgeSec(clip.project),
    wholeSource: clip.wholeSource,
  }));
  const granted = resolvePlanRenderOutput(tier, "1080p");
  const aspectRatios = [target.aspectRatio];
  const { row } = await upsertClipExport(tx, {
    workspaceId: target.workspaceId,
    createdByUserId: target.actorUserId,
    projectId: target.projectId,
    clipId: clip.id,
    frozen: { editorRevision: clip.editorRevision, clipSnapshot: frozenClipSnapshot(clip, clipSourceEdgeSec(clip.project)) },
    fingerprint: buildClipExportFingerprint({
      editorRevision: clip.editorRevision, aspectRatios, ...granted, dubId: target.dubId,
    }),
    resolution: granted.resolution,
    watermark: granted.watermark,
    aspectRatios,
    dubId: target.dubId,
  });
  await lifecycle.handoffClipExportWithinTransaction(tx, row.id, target.workspaceId);
  return { exportId: row.id };
}

/** The finished format of an export an Editor Package is asked for. */
export interface EditorPackageTarget {
  workspaceId: string;
  /** The actor who asked; recorded as the package's creator. */
  actorUserId: string | null;
  projectId: string;
  clipId: string;
  exportId: string;
  /** May be left out when the export has one format. */
  variantId?: string;
}

/** The variant a request means. Without an id the export must have only one. */
function editorPackageVariant<T extends { id: string }>(variants: readonly T[], variantId: string | undefined): T {
  const [only, ...others] = variantId ? variants.filter((variant) => variant.id === variantId) : variants;
  if (!only) throw new ClipExportError("export_not_found", "Export variant not found");
  if (others.length > 0) throw new ClipExportError("export_not_found", "This export has several formats. Choose one with variantId.");
  return only;
}

/**
 * Creates the Editor Package of one finished export format and hands it to a
 * `clip_rendering` run of its own, in the caller's transaction. It copies the
 * frozen clip of the format's render, so the package is the version on that
 * export page even when the clip was edited since. One package exists per
 * format: a live one is returned as it is, and one that failed or expired is
 * deleted and made again. The deleted row's file goes through its own cleanup
 * obligation. The caller holds the library lock shared, taken before every other
 * lock, when the frozen clip names library files.
 */
export async function admitEditorPackageWithinTransaction(
  tx: Prisma.TransactionClient,
  target: EditorPackageTarget,
): Promise<{ packageId: string }> {
  await requireExecutionAdmissionOpen(tx);
  const lifecycle = new WorkflowRunLifecycle();
  await lifecycle.lockRenderAdmissionWithinTransaction(tx, target.projectId, target.workspaceId);
  await tx.$queryRaw`SELECT "id" FROM "Clip" WHERE "id" = ${target.clipId}::uuid FOR UPDATE`;
  const parent = await tx.clipExport.findFirst({
    where: {
      id: target.exportId,
      ...ordinaryClipExportWhere,
      projectId: target.projectId,
      clipId: target.clipId,
      workspaceId: target.workspaceId,
      project: { workspaceId: target.workspaceId, ...accessibleProjectWhere() },
    },
    include: {
      project: { select: { sourceProbe: true, workspace: { select: { pricingTier: true } } } },
      variants: {
        orderBy: exportVariantOrder,
        include: {
          render: { select: { editorRevision: true, clipSnapshot: true } },
          editorPackage: { select: { id: true, status: true, packageExpiresAt: true } },
        },
      },
    },
  });
  if (!parent) throw new ClipExportError("export_not_found", "Export not found");
  requirePlanFeature(resolvePricingTier(parent.project.workspace.pricingTier), "export.timelines");
  const variant = editorPackageVariant(parent.variants, target.variantId);
  if (variant.status !== "completed" || !variant.storageKey || variant.durationSec === null) throw editorPackageError("editor_package_source_not_ready");
  if (isAudioOnly(parent.project.sourceProbe)) throw editorPackageError("editor_package_unsupported_source");
  if (variant.durationSec > EDITOR_PACKAGE_MAX_CLIP_SEC) throw editorPackageError("editor_package_clip_too_long");

  const existing = variant.editorPackage;
  if (existing) {
    const live = existing.status === "queued" || existing.status === "rendering" ||
      (existing.packageExpiresAt !== null && existing.packageExpiresAt > await databaseNow(tx));
    if (live) return { packageId: existing.id };
  }
  await assertExportSourceAvailable(tx, target.projectId);
  const inFlight = { kind: "editor_package" as const, status: { in: ["queued" as const, "rendering" as const] } };
  if (await tx.clipExport.count({ where: { ...inFlight, workspaceId: target.workspaceId } }) >= EDITOR_PACKAGE_WORKSPACE_IN_FLIGHT ||
    await tx.clipExport.count({ where: inFlight }) >= EDITOR_PACKAGE_GLOBAL_IN_FLIGHT) throw editorPackageError("editor_package_busy");
  const frozen = variant.render;
  if (!frozen?.clipSnapshot) throw new ClipExportError("export_snapshot_missing", "Export snapshot is missing");
  const library = await readExportSnapshotLibrary(tx, target.projectId, [variant.id]);
  if (library) await assertExportSnapshotFilesLive(tx, library);

  if (existing) await tx.clipExport.delete({ where: { id: existing.id } });
  const { row } = await upsertClipExport(tx, {
    workspaceId: target.workspaceId,
    createdByUserId: target.actorUserId,
    projectId: target.projectId,
    clipId: target.clipId,
    frozen: { editorRevision: frozen.editorRevision ?? parent.editorRevision, clipSnapshot: frozen.clipSnapshot },
    fingerprint: createHash("sha256").update(`editor-package-v1:${variant.id}`).digest("hex"),
    resolution: "1080p",
    watermark: false,
    aspectRatios: [clipAspectRatioFromDb[clipAspectRatioDbSchema.parse(variant.aspectRatio)]],
    packageSourceVariantId: variant.id,
  });
  await lifecycle.handoffClipExportWithinTransaction(tx, row.id, target.workspaceId);
  return { packageId: row.id };
}

/** Whether the Project's source has no picture. A source that was never probed counts as video. */
function isAudioOnly(sourceProbe: unknown): boolean {
  return sourceProbeSchema.safeParse(sourceProbe).data?.video === null;
}

/** The export whose packages are read. A caller that names a Project and Clip gets only their export. */
type EditorPackageParent = { exportId: string; projectId?: string; clipId?: string };

/** An export's formats with the package made from each, for `toEditorPackageViews`. */
const editorPackageVariantInclude = {
  editorPackage: { select: { id: true, status: true, progress: true, errorCode: true, packageExpiresAt: true, variants: { select: { storageKey: true, sizeBytes: true } } } },
};
type EditorPackageVariantRow = Prisma.ClipExportVariantGetPayload<{ include: typeof editorPackageVariantInclude }>;

/** The packages people can act on. An expired one reads as absent, by the database clock. */
async function toEditorPackageViews(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
  variants: readonly EditorPackageVariantRow[],
): Promise<EditorPackageView[]> {
  const now = variants.some((variant) => variant.editorPackage?.packageExpiresAt) ? await databaseNow(db) : null;
  return variants.flatMap((variant): EditorPackageView[] => {
    const row = variant.editorPackage;
    if (!row) return [];
    const base = {
      id: row.id, variantId: variant.id, aspectRatio: clipAspectRatioFromDb[clipAspectRatioDbSchema.parse(variant.aspectRatio)],
      progress: null, sizeBytes: null, expiresAt: null, failure: null,
    };
    if (row.status === "queued" || row.status === "rendering") return [{ ...base, status: "preparing", progress: row.progress }];
    if (row.packageExpiresAt) {
      if (row.packageExpiresAt <= now!) return [];
      const sizeBytes = row.variants[0]?.sizeBytes ?? null;
      return [{ ...base, status: "ready", sizeBytes: sizeBytes === null ? null : Number(sizeBytes), expiresAt: row.packageExpiresAt.toISOString() }];
    }
    const code = row.errorCode ?? "editor_package_incomplete";
    return [{ ...base, status: "failed", failure: { code, message: userErrorMessage(code)! } }];
  });
}

/** When a signed link stops working, read from the link itself. */
function signedLinkExpiry(url: string): Date {
  const query = new URL(url).searchParams;
  const signed = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(query.get("X-Amz-Date") ?? "");
  const seconds = Number(query.get("X-Amz-Expires") ?? Number.NaN);
  if (!signed || !Number.isFinite(seconds)) throw new Error("A signed link carries no expiry");
  const [, year, month, day, hour, minute, second] = signed;
  return new Date(Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`) + seconds * 1000);
}

async function toExportSnapshot(
  row: {
    id: string;
    projectId: string;
    clipId: string;
    editorRevision: number;
    resolution: string;
    watermark: boolean;
    status: string;
    progress: number;
    errorCode: string | null;
    createdAt: Date;
    completedAt: Date | null;
    clip: { title: string | null; hookText: string; editorRevision: number };
    project: { title: string };
    variants: Array<{
      id: string;
      aspectRatio: string;
      resolution: string;
      watermark: boolean;
      status: string;
      storageKey: string | null;
      sizeBytes: bigint | null;
      durationSec: number | null;
      errorCode: string | null;
      completedAt: Date | null;
    }>;
  },
  includeDownloadUrls: boolean,
): Promise<ClipExportSnapshot> {
  const clipTitle = row.clip.title?.trim() || row.clip.hookText;
  const variants = await Promise.all(
    row.variants.map(async (variant) => {
      const aspectRatioDb = clipAspectRatioDbSchema.parse(variant.aspectRatio);
      const aspectRatio = clipAspectRatioFromDb[aspectRatioDb];
      const resolution = clipExportResolutionSchema.parse(variant.resolution);
      const [previewUrl, downloadUrl] =
        includeDownloadUrls && variant.status === "completed" && variant.storageKey
          ? await Promise.all([
              presignDownloadUrl({
                key: variant.storageKey,
              }).catch(() => null),
              presignDownloadUrl({
                key: variant.storageKey,
                fileName: clipExportDownloadFileName({
                  clipTitle,
                  aspectRatio,
                  resolution,
                  editorRevision: row.editorRevision,
                }),
              }).catch(() => null),
            ])
          : [null, null];
      return {
        id: variant.id,
        aspectRatio,
        resolution,
        watermark: variant.watermark,
        status: variant.status as "pending" | "rendering" | "completed" | "failed",
        sizeBytes: variant.sizeBytes === null ? null : Number(variant.sizeBytes),
        durationSec: variant.durationSec,
        errorCode: variant.errorCode,
        hasAsset: variant.status === "completed" && Boolean(variant.storageKey),
        previewUrl,
        downloadUrl,
        completedAt: variant.completedAt?.toISOString() ?? null,
      };
    }),
  );

  return {
    id: row.id,
    projectId: row.projectId,
    clipId: row.clipId,
    clipTitle,
    projectTitle: row.project.title,
    editorRevision: row.editorRevision,
    currentEditorRevision: row.clip.editorRevision,
    isOlderVersion: row.clip.editorRevision > row.editorRevision,
    resolution: clipExportResolutionSchema.parse(row.resolution),
    watermark: row.watermark,
    status: row.status as ClipExportStatus,
    progress: row.progress,
    errorCode: row.errorCode,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    variants,
  };
}

/** One fixed order, the one the export menu lists. An export's variants are all
 * created at the same moment, so their creation time leaves the order open. */
const exportVariantOrder = { aspectRatio: "asc" as const };

const exportInclude = {
  clip: { select: { title: true, hookText: true, editorRevision: true } },
  project: { select: { title: true } },
  variants: { orderBy: exportVariantOrder },
};

async function assertSceneExportAvailability(
  document: EditorDocument,
  owner: { workspaceId: string } | { userId: string },
): Promise<void> {
  const visualReferences = [...new Map(document.sceneBlocks.flatMap((scene) =>
    scene.content.kind === "image" || scene.content.kind === "video"
      ? [[scene.content.asset.id, {
          id: scene.content.asset.id,
          fingerprint: scene.content.asset.fingerprint,
          kind: scene.content.kind,
        }] as const]
      : [],
  )).values()];
  const fontReferences = [...new Map(document.sceneBlocks.flatMap((scene) =>
    scene.content.kind === "text" && scene.content.fontAsset
      ? [[scene.content.fontAsset.id, {
          id: scene.content.fontAsset.id,
          fingerprint: scene.content.fontAsset.fingerprint,
          family: scene.content.fontFamily,
        }] as const]
      : [],
  )).values()];
  if (visualReferences.length === 0 && fontReferences.length === 0) return;
  const prisma = requirePrisma();
  const [visuals, fonts] = await Promise.all([
    visualReferences.length > 0
      ? prisma.visualAsset.findMany({
          where: { id: { in: visualReferences.map((reference) => reference.id) }, ...owner },
          select: { id: true, fingerprint: true, kind: true, storageKey: true },
        })
      : [],
    fontReferences.length > 0
      ? prisma.brandFont.findMany({
          where: { id: { in: fontReferences.map((reference) => reference.id) }, ...owner },
          select: { id: true, fingerprint: true, family: true, storageKey: true, face: true },
        })
      : [],
  ]);
  assertSceneExportReferenceRows(document, visuals, fonts.filter(font => validatedFontFaceSchema.safeParse(font.face).success));
  const objects = await Promise.all(
    [...visuals, ...fonts].map((asset) => headObject(asset.storageKey).catch(() => null)),
  );
  if (objects.some((object) => object === null)) {
    throw new ClipExportError(
      "scene_asset_unavailable",
      "Replace or remove the unavailable Scene asset or Brand font before exporting",
    );
  }
}

export function assertSceneExportReferenceRows(
  document: EditorDocument,
  visuals: readonly { id: string; fingerprint: string; kind: string }[],
  fonts: readonly { id: string; fingerprint: string; family: string }[],
): void {
  const visualById = new Map(visuals.map((asset) => [asset.id, asset]));
  const fontById = new Map(fonts.map((font) => [font.id, font]));
  const invalidVisual = document.sceneBlocks.some((scene) => {
    if (scene.content.kind !== "image" && scene.content.kind !== "video") return false;
    const asset = visualById.get(scene.content.asset.id);
    return !asset || asset.fingerprint !== scene.content.asset.fingerprint || asset.kind !== scene.content.kind;
  });
  if (invalidVisual) {
    throw new ClipExportError(
      "scene_asset_unavailable",
      "Replace or remove the unavailable Scene asset before exporting",
    );
  }
  const invalidFont = document.sceneBlocks.some((scene) => {
    if (scene.content.kind !== "text" || !scene.content.fontAsset) return false;
    const font = fontById.get(scene.content.fontAsset.id);
    return !font || font.fingerprint !== scene.content.fontAsset.fingerprint || font.family !== scene.content.fontFamily;
  });
  if (invalidFont) {
    throw new ClipExportError(
      "scene_font_unavailable",
      "Replace or remove the unavailable Brand font before exporting",
    );
  }
}

async function loadDeliverableExport(scope: ActorScope, where: { id: string; projectId?: string; clipId?: string }) {
  await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.download");
  const row = await requirePrisma().clipExport.findFirst({
    where: { ...where, ...ordinaryClipExportWhere, workspaceId: scope.workspaceId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
    include: {
      clip: { select: { title: true, hookText: true } },
      project: { select: { sourceDurationSeconds: true, sourceProbe: true, languageCode: true, transcript: { select: { languageCode: true } } } },
      variants: { orderBy: exportVariantOrder, include: { render: { select: { clipSnapshot: true } } } },
    },
  });
  if (!row) throw new ClipExportError("export_not_found", "Export not found");
  return row;
}

/** Every variant of an export freezes the same revision, so any render's
 * snapshot is the export's snapshot. Never falls back to the live clip. */
function exportSubtitles(row: Awaited<ReturnType<typeof loadDeliverableExport>>) {
  const snapshot = row.variants.find((variant) => variant.render?.clipSnapshot)?.render?.clipSnapshot;
  if (!snapshot) throw new ClipExportError("export_snapshot_missing", "Export snapshot is missing");
  return clipExportSubtitleFiles(snapshot, clipSourceEdgeSec(row.project),
    clipExportSubtitleBaseName(row.clip.title?.trim() || row.clip.hookText, row.editorRevision),
    effectiveCaptionLanguage(row.project));
}

/** Queues the failed variants of an export a create request landed on again,
 * through the manual retry's implementation. False when it has nothing failed
 * to queue (completed, in flight, still queued or rendering) or the retry found
 * nothing eligible. An in-flight covering export carries no variants here. */
async function requeueFailedExport(
  tx: Prisma.TransactionClient,
  projectId: string,
  row: { id: string; retryCount?: number; variants?: Array<{ id: string; status: string }> },
): Promise<boolean> {
  const variants = row.variants ?? [];
  const failed = variants.filter((variant) => variant.status === "failed");
  if (row.retryCount === undefined || failed.length === 0 || variants.some((variant) => variant.status === "pending" || variant.status === "rendering")) return false;
  return new WorkflowRunLifecycle().retryFailedClipExportWithinTransaction(tx, {
    projectId, exportId: row.id, expectedRetryCount: row.retryCount, variantIds: failed.map((variant) => variant.id),
  });
}

/** An export of a project whose source video is gone could only wait out its render deadline. */
async function assertExportSourceAvailable(db: Parameters<typeof projectHasLiveSource>[0], projectId: string): Promise<void> {
  if (!(await projectHasLiveSource(db, projectId))) throw new ClipExportError("source_unavailable", "Import this video again to export it.");
}

export class ClipExportService {
  async create(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    input: {
      expectedRevision: number;
      aspectRatios: ClipAspectRatio[];
      resolution: ClipExportResolution;
    },
    idempotencyKey: string,
    mutation?: IntegrationMutation,
  ): Promise<{ export: ClipExportSnapshot; reused: boolean; output: ClipExportOutput; replayed: boolean; receiptId: string }> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume", mutation);
    const prisma = requirePrisma();
    let clip: NonNullable<Awaited<ReturnType<typeof loadClip>>>;
    let resolution: ClipExportResolution;
    let watermark: boolean;
    let aspectRatios: ClipAspectRatio[];
    let fingerprint: string;
    let output: ClipExportOutput;
    let document: EditorDocument;
    let grantedTier: PricingTier;
    // Whether the prepared document names library files; decides the library lock (see `firstInTransaction`).
    let namesLibraryFiles = false;
    const loadClip = () =>
      prisma.clip.findFirst({
        where: {
          id: clipId,
          projectId,
          project: {
            workspaceId: scope.workspaceId,
            ...accessibleProjectWhere(),
          },
        },
        include: {
          project: {
            select: {
              workspaceId: true,
              sourceDurationSeconds: true,
              sourceProbe: true,
              workspace: {
                select: { personalOwnerUserId: true, pricingTier: true },
              },
            },
          },
        },
      });
    /** The output this plan grants the prepared clip, and the fingerprint that names it. */
    const grantOutput = (tier: PricingTier) => {
      const rendered = resolveRenderedClipDocument(clip, clipSourceEdgeSec(clip.project));
      output = resolveClipExportOutput(tier, input.resolution, {
        sourceSupports4k: sourceSupports4k(sourceProbeSchema.safeParse(clip.project.sourceProbe).data ?? null),
        durationSec: clipExportDurationSec({ ...rendered, startSec: rendered.clipStartSec, endSec: rendered.clipEndSec }),
      });
      ({ resolution, watermark } = output.granted);
      aspectRatios = normalizeAspectRatios(input.aspectRatios);
      fingerprint = buildClipExportFingerprint({
        editorRevision: clip.editorRevision,
        aspectRatios,
        resolution,
        watermark,
      });
      grantedTier = tier;
    };
    const prepare = async () => {
      const loaded = await loadClip();
      if (!loaded) throw new ClipExportError("clip_not_found", "Clip not found");
      clip = loaded;
      const tier = resolvePricingTier(clip.project.workspace.pricingTier);
      if (clip.editorRevision !== input.expectedRevision) {
        throw new ClipExportRevisionConflictError(clip.editorRevision);
      }
      await assertExportSourceAvailable(prisma, projectId);
      document = decodeClipEditorDocumentFromStorage(clip, {
        durationSec: clipSourceEdgeSec(clip.project),
        wholeSource: clip.wholeSource,
      });
      const libraryIds = libraryIdsOfDocuments([document]);
      namesLibraryFiles = libraryIds.visualIds.length + libraryIds.audioIds.length > 0;
      // `mutate` fences this revision under the Clip lock before accepting.
      try {
        assertClipExportDocumentAllowed(tier, document);
      } catch (error) {
        if (error instanceof ClipExportError && error.code === "censor_segments_stale") {
          await analyticsService
            .recordProjectEvent({
              projectId,
              clipId,
              type: "auto_censor_export_notice",
              metadata: { staleCount: staleCensorSegmentCount(document) },
            })
            .catch(() => undefined);
        }
        throw error;
      }
      await assertSceneExportAvailability(
        document,
        brandOwnerWhereFor(brandOwnerForWorkspace({
          id: clip.project.workspaceId,
          personalOwnerUserId: clip.project.workspace.personalOwnerUserId,
        })),
      );

      grantOutput(tier);
    };
    const accepted = await getOperationReceiptExecutor().execute({
      identity: {
        workspaceId: scope.workspaceId,
        actorUserId: scope.actorUserId,
        command: "create_clip_export",
        clientIdempotencyKey: mutation?.clientIdempotencyKey ?? idempotencyKey,
      },
      input: {
        projectId,
        clipId,
        expectedRevision: input.expectedRevision,
        aspectRatios: normalizeAspectRatios(input.aspectRatios),
        resolution: input.resolution,
      },
      callback: receiptCallback(scope.workspaceId, mutation, (value: { export: { id: string } }) => ({ kind: "export", id: value.export.id })),
      authorize: async () => {
        await workspaceService.requireActor(
          scope.actorUserId,
          scope.workspaceId,
          "processing.consume",
          mutation,
        );
      },
      beforeAccept: mutation?.beforeAccept,
      beforeMutation: mutation?.beforeMutation,
      prepare,
      // library lock before any asset or kit lock; see library-reference-guard.ts. A request that lands on its
      // own failed export reactivates that snapshot (`requeueFailedExport` checks its files are live), and
      // an identical fingerprint means the same revision, so the same files the prepared document names.
      firstInTransaction: async (tx) => {
        if (namesLibraryFiles) await acquireLibraryLockShared(tx, scope.workspaceId);
      },
      mutate: async (tx) => {
        await requireExecutionAdmissionOpen(tx);
        await new WorkflowRunLifecycle().lockRenderAdmissionWithinTransaction(tx, projectId, scope.workspaceId);
        // Fence the prepared document against an edit that races admission. This fence is the whole
        // reference check for NEW admission: under the Clip row lock the revision must still equal the
        // prepared one, so the snapshot frozen below is the clip's current document byte for byte, and
        // every save of that document ran its own library guard (a file it introduced was live then).
        // A delete refuses while the live document names the file, so no second liveness check is
        // needed here; a save that changes the document bumps the revision and gets the conflict below.
        // Only reusing a terminal failed snapshot is reactivation, and that path checks (above).
        await tx.$queryRaw`SELECT "id" FROM "Clip" WHERE "id" = ${clipId}::uuid FOR UPDATE`;
        const current = await tx.clip.findFirst({
          where: {
            id: clipId,
            projectId,
            project: {
              workspaceId: scope.workspaceId,
              ...accessibleProjectWhere(),
            },
          },
          select: { editorRevision: true, project: { select: { workspace: { select: { pricingTier: true } } } } },
        });
        if (!current) throw new ClipExportError("clip_not_found", "Clip not found");
        if (current.editorRevision !== input.expectedRevision)
          throw new ClipExportRevisionConflictError(current.editorRevision);
        // Billing changes the plan under the usage lock held above, so this tier is the one that admits the export.
        const tier = resolvePricingTier(current.project.workspace.pricingTier);
        if (tier !== grantedTier) {
          assertClipExportDocumentAllowed(tier, document);
          grantOutput(tier);
        }
        const inFlight = await findCoveringInFlightExport(tx, {
          clipId, editorRevision: input.expectedRevision, resolution, watermark, aspectRatios,
        });
        const { row, reused } = inFlight ? { row: inFlight, reused: true } : await upsertClipExport(tx, {
          workspaceId: scope.workspaceId,
          createdByUserId: scope.actorUserId,
          projectId,
          clipId,
          frozen: { editorRevision: clip.editorRevision, clipSnapshot: frozenClipSnapshot(clip, clipSourceEdgeSec(clip.project)) },
          fingerprint,
          resolution,
          watermark,
          aspectRatios,
        });
        // An identical export whose variants all failed is asked for again: queue
        // its failed variants as the manual retry does. That path admits and
        // dispatches the run itself, so the handoff below runs only when it
        // queued nothing. The admission and Clip locks above are re-entrant for it.
        const retried = reused && await requeueFailedExport(tx, projectId, row);
        if (!retried) await new WorkflowRunLifecycle().handoffClipExportWithinTransaction(tx, row.id, scope.workspaceId);
        // This transaction is the receipt's, not the lifecycle's, so nothing else collects its progress events.
        for (const id of await flushProjectProgressDrains(tx)) collectExecutionDispatch(tx, id);
        const currentExport = await tx.clipExport.findUniqueOrThrow({ where: { id: row.id }, include: exportInclude });
        return {
          resourceType: "clip_export",
          resourceId: row.id,
          // The receipt records the granted output; the idempotency fingerprint
          // above covers the requested input.
          value: { export: await toExportSnapshot(currentExport, false), reused, output },
        };
      },
    });
    const current = accepted.replayed ? await prisma.clipExport.findUnique({ where: { id: accepted.value.export.id }, include: exportInclude }) : null;
    return { ...accepted.value, ...(current ? { export: await toExportSnapshot(current, false) } : {}), replayed: accepted.replayed, receiptId: accepted.receiptId };
  }

  /**
   * The write that admits a captioned video's export, for the transaction that
   * completes its moment detection (`completeMomentDetection`'s `admit`): the
   * whole-source clip at the formats frozen when the video was accepted. The
   * acceptance already authorized the work for an actor, so no actor is checked
   * here (the completion atomically admits its render handoff). The detection attempt that
   * owns the clip is the only one whose completion commits, and the export
   * exists only with that completion.
   */
  captionedExportWrite(attempt: WorkflowAttemptRef, settings: { aspectRatios: ClipAspectRatio[]; resolution: ClipRenderResolution }) {
    return (tx: Prisma.TransactionClient) => admitCaptionedExportWithinTransaction(tx, attempt, settings);
  }

  async getOwned(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    exportId: string,
    check?: ActorCheck,
  ): Promise<ClipExportSnapshot | null> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.download", check);
    const prisma = requirePrisma();
    const row = await prisma.clipExport.findFirst({
      where: {
        id: exportId,
        ...ordinaryClipExportWhere,
        projectId,
        clipId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      },
      include: exportInclude,
    });
    return row ? toExportSnapshot(row, true) : null;
  }

  /** What the export page polls: the export, and the Editor Package of each format that has one. */
  async getOwnedDetail(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    exportId: string,
  ): Promise<Omit<ClipExportDetail, "lastSeq"> | null> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.download");
    const prisma = requirePrisma();
    const row = await prisma.clipExport.findFirst({
      where: {
        id: exportId,
        ...ordinaryClipExportWhere,
        projectId,
        clipId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      },
      include: {
        ...exportInclude,
        project: { select: { ...exportInclude.project.select, sourceProbe: true } },
        variants: { ...exportInclude.variants, include: editorPackageVariantInclude },
      },
    });
    if (!row) return null;
    const [snapshot, editorPackages] = await Promise.all([toExportSnapshot(row, true), toEditorPackageViews(prisma, row.variants)]);
    return { ...snapshot, editorPackages, audioOnly: isAudioOnly(row.project.sourceProbe) };
  }

  /** Starts the Editor Package of one finished format, or returns the live one.
   * Asking twice is safe: a format has one package. */
  async createEditorPackage(
    scope: ActorScope,
    input: { projectId: string; clipId: string; exportId: string; variantId?: string },
    options: { beforeMutation?: (tx: Prisma.TransactionClient) => Promise<void>; check?: ActorCheck } = {},
  ): Promise<EditorPackageView> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume", options.check);
    return requirePrisma().$transaction(async (tx) => {
      // library lock before any asset or kit lock; see library-reference-guard.ts. A package makes the format's
      // frozen snapshot executable again, so it is a reference writer.
      const formats = await tx.clipExportVariant.findMany({
        where: { exportId: input.exportId, ...(input.variantId ? { id: input.variantId } : {}), export: { projectId: input.projectId, workspaceId: scope.workspaceId } },
        select: { id: true },
      });
      if (await readExportSnapshotLibrary(tx, input.projectId, formats.map((format) => format.id))) await acquireLibraryLockShared(tx, scope.workspaceId);
      await options.beforeMutation?.(tx);
      const { packageId } = await admitEditorPackageWithinTransaction(tx, { ...input, workspaceId: scope.workspaceId, actorUserId: scope.actorUserId });
      await flushWorkspaceEvents(tx);
      // This transaction is not the lifecycle's, so nothing else collects its progress events.
      for (const id of await flushProjectProgressDrains(tx)) collectExecutionDispatch(tx, id);
      const source = await tx.clipExportVariant.findFirstOrThrow({ where: { editorPackage: { id: packageId } }, include: editorPackageVariantInclude });
      const [view] = await toEditorPackageViews(tx, [source]);
      if (!view) throw editorPackageError("editor_package_expired");
      return view;
    });
  }

  /** The live Editor Packages of an export, one per format that has one. */
  async getEditorPackages(scope: ActorScope, exportId: string): Promise<EditorPackageView[]> {
    return toEditorPackageViews(requirePrisma(), (await this.loadEditorPackages(scope, { exportId })).variants);
  }

  /** One short-lived private link to a finished Editor Package. A package stays downloadable for its whole day
   * after a downgrade, as finished exports do. No link outlives the package, and the audit log never records one. */
  async issueEditorPackageGrant(
    scope: ActorScope,
    input: EditorPackageParent & { variantId?: string },
    options: { credentialKind: string },
  ): Promise<EditorPackageDownload> {
    const row = await this.loadEditorPackages(scope, input);
    const variant = editorPackageVariant(row.variants, input.variantId);
    const [view] = await toEditorPackageViews(requirePrisma(), [variant]);
    if (!view) throw editorPackageError("editor_package_expired");
    const key = variant.editorPackage?.variants[0]?.storageKey;
    if (view.status !== "ready" || !view.expiresAt || !key) throw editorPackageError("editor_package_not_ready");
    const packageExpiresAt = new Date(view.expiresAt);
    const fileName = `${clipTitleSlug(row.clip.title?.trim() || row.clip.hookText)}-editor-package.zip`;
    const downloadUrl = await presignDownloadUrl({ key, expiresIn: EDITOR_PACKAGE_LINK_TTL_SEC, notAfter: packageExpiresAt, fileName }).catch((error: unknown) => {
      // Under a second is left, so no link can be signed: the package ends now.
      if (packageExpiresAt.getTime() - Date.now() < 1000) throw editorPackageError("editor_package_expired");
      throw error;
    });
    const linkExpiresAt = signedLinkExpiry(downloadUrl).toISOString();
    console.warn(JSON.stringify({ level: "info", message: "editor_package_download_granted", exportId: row.id, projectId: row.projectId,
      variantId: variant.id, packageId: view.id, actorUserId: scope.actorUserId, workspaceId: scope.workspaceId,
      credentialKind: options.credentialKind, expiresAt: linkExpiresAt }));
    return { downloadUrl, fileName, linkExpiresAt, packageExpiresAt: view.expiresAt };
  }

  private async loadEditorPackages(scope: ActorScope, { exportId, projectId, clipId }: EditorPackageParent) {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.download");
    const row = await requirePrisma().clipExport.findFirst({
      where: { id: exportId, projectId, clipId, ...ordinaryClipExportWhere, workspaceId: scope.workspaceId, project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() } },
      select: {
        id: true, projectId: true, clip: { select: { title: true, hookText: true } },
        variants: { orderBy: exportVariantOrder, include: editorPackageVariantInclude },
      },
    });
    if (!row) throw new ClipExportError("export_not_found", "Export not found");
    return row;
  }

  /** Download Grants: fresh short-lived private URLs for one completed
   * export's files, issued only on explicit request, plus subtitles derived
   * from the export's frozen snapshot. The audit log never records a URL. */
  async issueDownloadGrants(
    scope: ActorScope,
    exportId: string,
    options: { variantId?: string; credentialKind: string },
  ) {
    const row = await loadDeliverableExport(scope, { id: exportId });
    if (options.variantId && !row.variants.some((variant) => variant.id === options.variantId)) {
      throw new ClipExportError("export_not_found", "Export variant not found");
    }
    const ready = row.variants.filter((variant) =>
      variant.status === "completed" && variant.storageKey && (!options.variantId || variant.id === options.variantId));
    if (ready.length === 0) throw new ClipExportError("export_not_ready", "No finished file is available for this export yet");
    const clipTitle = row.clip.title?.trim() || row.clip.hookText;
    const expiresAt = new Date(Date.now() + EXPORT_DOWNLOAD_TTL_SECONDS * 1000).toISOString();
    const variants = await Promise.all(ready.map(async (variant) => {
      const aspectRatio = clipAspectRatioFromDb[clipAspectRatioDbSchema.parse(variant.aspectRatio)];
      const resolution = clipExportResolutionSchema.parse(variant.resolution);
      const fileName = clipExportDownloadFileName({ clipTitle, aspectRatio, resolution, editorRevision: row.editorRevision });
      return {
        variantId: variant.id, aspectRatio, resolution, watermark: variant.watermark, fileName,
        sizeBytes: variant.sizeBytes === null ? null : Number(variant.sizeBytes),
        downloadUrl: await presignDownloadUrl({ key: variant.storageKey!, expiresIn: EXPORT_DOWNLOAD_TTL_SECONDS, fileName }),
        expiresAt,
      };
    }));
    const subtitles = exportSubtitles(row);
    console.warn(JSON.stringify({ level: "info", message: "export_download_granted", exportId: row.id, projectId: row.projectId,
      variantIds: variants.map((variant) => variant.variantId), actorUserId: scope.actorUserId, workspaceId: scope.workspaceId,
      credentialKind: options.credentialKind, expiresAt }));
    return { exportId: row.id, projectId: row.projectId, clipId: row.clipId, editorRevision: row.editorRevision, variants, subtitles };
  }

  /** Subtitle files for the web export page; same derivation as Download Grants. */
  async getSubtitles(scope: ActorScope, projectId: string, clipId: string, exportId: string) {
    return exportSubtitles(await loadDeliverableExport(scope, { id: exportId, projectId, clipId }));
  }

  async getWorkspaceOwned(
    scope: ActorScope,
    exportId: string,
  ): Promise<ClipExportSnapshot | null> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.download");
    const row = await requirePrisma().clipExport.findFirst({
      where: {
        id: exportId,
        ...ordinaryClipExportWhere,
        workspaceId: scope.workspaceId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      },
      include: exportInclude,
    });
    return row ? toExportSnapshot(row, true) : null;
  }

  /**
   * One Download Grant for a Workspace export file: the requested finished
   * variant, or the first finished one. Short-lived; the audit log never
   * records the URL.
   */
  async issueWorkspaceDownloadGrant(
    scope: ActorScope,
    exportId: string,
    variantId?: string,
  ): Promise<ExportDownloadGrant> {
    const grants = await this.issueDownloadGrants(scope, exportId, {
      ...(variantId ? { variantId } : {}),
      credentialKind: "session",
    });
    const [grant] = grants.variants;
    if (!grant) throw new ClipExportError("export_not_ready", "No finished file is available for this export yet");
    return {
      exportId: grants.exportId,
      variantId: grant.variantId,
      fileName: grant.fileName,
      sizeBytes: grant.sizeBytes,
      downloadUrl: grant.downloadUrl,
      expiresAt: grant.expiresAt,
    };
  }

  /** Retry a failed Workspace export from the Exports list, which knows only the export id. */
  async retryWorkspaceExport(scope: ActorScope, exportId: string) {
    const exported = await this.getWorkspaceOwned(scope, exportId);
    if (!exported) throw new ClipExportError("export_not_found", "Export not found");
    return this.retryFailed(scope, exported.projectId, exported.clipId, exported.id);
  }

  /**
   * Shapes a Workspace export page for the browser: storage keys never leave
   * the service, and each finished file gets a short-lived playback URL for
   * its card thumbnail.
   */
  async presentWorkspaceExports(page: WorkspaceExportPageSource): Promise<WorkspaceExportPage> {
    const items = await Promise.all(
      page.items.map(async (item) => ({
        ...item,
        variants: await Promise.all(
          item.variants.map(async ({ storageKey, ...variant }) => {
            const hasAsset = variant.status === "completed" && Boolean(storageKey);
            const previewUrl =
              hasAsset && storageKey
                ? await presignDownloadUrl({ key: storageKey }).catch(() => null)
                : null;
            return { ...variant, hasAsset, previewUrl };
          }),
        ),
      })),
    );
    return { items, nextCursor: page.nextCursor };
  }

  async listCurrentProjectExports(
    scope: ActorScope,
    projectId: string,
  ): Promise<ClipExportSnapshot[]> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.view");
    const rows = await requirePrisma().clipExport.findMany({
      where: {
        workspaceId: scope.workspaceId,
        ...ordinaryClipExportWhere,
        projectId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
        status: { in: ["partial_ready", "ready"] },
      },
      orderBy: { createdAt: "desc" },
      include: exportInclude,
    });
    const current: ClipExportSnapshot[] = [];
    for (const row of rows) {
      if (row.editorRevision !== row.clip.editorRevision) continue;
      const snapshot = await toExportSnapshot(row, true);
      if (snapshot.variants.some((variant) => variant.hasAsset)) {
        current.push(snapshot);
      }
    }
    return current;
  }

  /** Every export of a clip's present revision in any status, newest first, for
   * a surface that follows renders: unlike `listCurrentProjectExports`, this
   * includes the queued, rendering and failed ones that have no file. */
  async listProjectRenderStates(
    scope: ActorScope,
    projectId: string,
  ): Promise<ClipExportSnapshot[]> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.view");
    const prisma = requirePrisma();
    // The clips' present revisions first, so the export read loads only those and never the
    // history. The clip and project facts a snapshot shows come from this read too.
    const project = await prisma.project.findFirst({
      where: { id: projectId, workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      select: { title: true, clips: { select: { id: true, title: true, hookText: true, editorRevision: true } } },
    });
    if (!project || project.clips.length === 0) return [];
    const clips = new Map(project.clips.map((clip) => [clip.id, clip]));
    const rows = await prisma.clipExport.findMany({
      where: {
        workspaceId: scope.workspaceId,
        ...ordinaryClipExportWhere,
        projectId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
        OR: project.clips.map((clip) => ({ clipId: clip.id, editorRevision: clip.editorRevision })),
      },
      orderBy: { createdAt: "desc" },
      include: { variants: exportInclude.variants },
    });
    return Promise.all(
      rows.map((row) => toExportSnapshot({ ...row, clip: clips.get(row.clipId)!, project: { title: project.title } }, true)),
    );
  }

  async retryFailed(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    exportId: string,
    beforeMutation?: (tx: Prisma.TransactionClient) => Promise<void>,
    check?: ActorCheck,
  ) {
    await this.retryFailedExport(scope, projectId, clipId, exportId, false, beforeMutation, check);
    return this.getOwned(scope, projectId, clipId, exportId, check);
  }

  /** Queues a dub's failed video render again. A dub export is reachable only
   * through its dub, so the caller passes the export it read from the dub. */
  async retryDubExport(scope: ActorScope, projectId: string, clipId: string, exportId: string) {
    await this.retryFailedExport(scope, projectId, clipId, exportId, true);
  }

  private async retryFailedExport(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    exportId: string,
    dub: boolean,
    beforeMutation?: (tx: Prisma.TransactionClient) => Promise<void>,
    check?: ActorCheck,
  ) {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume", check);
    const prisma = requirePrisma();
    const owned = await prisma.clipExport.findFirst({
      where: {
        id: exportId,
        ...(dub ? { dubId: { not: null } } : ordinaryClipExportWhere),
        projectId,
        clipId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      },
      include: {
        project: {
          select: {
            workspaceId: true,
            sourceDurationSeconds: true,
            sourceProbe: true,
            workspace: { select: { personalOwnerUserId: true, pricingTier: true } },
          },
        },
        variants: { include: { render: true } },
      },
    });
    if (!owned) throw new ClipExportError("export_not_found", "Export not found");
    const failed = owned.variants.filter((variant) => variant.status === "failed");
    if (failed.length === 0) {
      // The prior retry may have committed before scheduler confirmation failed.
      await new WorkflowRunLifecycle({ prisma }).retryFailedClipExport({
        beforeMutation, projectId, exportId, expectedRetryCount: owned.retryCount, variantIds: [],
      });
      return;
    }
    await assertExportSourceAvailable(prisma, projectId);
    const frozenSnapshot = failed.find((variant) => variant.render)?.render?.clipSnapshot;
    if (!frozenSnapshot || failed.some((variant) => !variant.render?.clipSnapshot)) {
      throw new ClipExportError("export_snapshot_missing", "Export snapshot is missing");
    }
    const frozenDocument = decodeFrozenClipEditorDocument(
      frozenSnapshot,
      clipSourceEdgeSec(owned.project),
    );
    assertClipExportDocumentAllowed(
      resolvePricingTier(owned.project.workspace?.pricingTier),
      frozenDocument,
    );
    // The remote HEAD preflight stays outside the transaction, but its refusal is held, not raised: a deleted
    // library file is the more specific answer (`asset_library_asset_deleted`) and the object of a deleted,
    // cleaned file is exactly what this preflight would report missing.
    let sceneUnavailable: ClipExportError | undefined;
    try {
      await assertSceneExportAvailability(
        frozenDocument,
        brandOwnerWhereFor(brandOwnerForWorkspace({
          id: owned.project.workspaceId,
          personalOwnerUserId: owned.project.workspace.personalOwnerUserId,
        })),
      );
    } catch (error) {
      if (!(error instanceof ClipExportError)) throw error;
      sceneUnavailable = error;
    }

    // Ordinary and dub retries both end here. The lifecycle's transaction takes the library lock first and
    // refuses (`asset_library_asset_deleted`) when a file the frozen snapshot names is no longer live; only then
    // is the held preflight refusal raised, before any reset.
    await new WorkflowRunLifecycle({ prisma }).retryFailedClipExport({
      beforeMutation, projectId, exportId, expectedRetryCount: owned.retryCount, variantIds: failed.map((variant) => variant.id),
      refuseWhenFilesLive: sceneUnavailable,
    });
  }

  async createShareLink(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    exportId: string,
    expiresInDays: 1 | 7 | 30 | null,
  ): Promise<{ path: string; expiresAt: string | null }> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.edit");
    const prisma = requirePrisma();
    const owned = await prisma.clipExport.findFirst({
      where: {
        id: exportId,
        ...ordinaryClipExportWhere,
        projectId,
        clipId,
        project: {
          workspaceId: scope.workspaceId,
          ...accessibleProjectWhere(),
        },
        variants: { some: { status: "completed" } },
      },
      select: { id: true },
    });
    if (!owned) throw new ClipExportError("export_not_ready", "Export is not ready to share");
    const token = randomBytes(32).toString("base64url");
    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
      : null;
    await prisma.clipShareLink.create({
      data: { exportId, tokenHash: hashClipShareToken(token), expiresAt },
    });
    return { path: `/share/${token}`, expiresAt: expiresAt?.toISOString() ?? null };
  }

  async revokeShareLinks(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    exportId: string,
  ) {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.edit");
    const prisma = requirePrisma();
    const owned = await prisma.clipExport.findFirst({
      where: {
        id: exportId,
        ...ordinaryClipExportWhere,
        projectId,
        clipId,
        project: {
          workspaceId: scope.workspaceId,
          ...accessibleProjectWhere(),
        },
      },
      select: { id: true },
    });
    if (!owned) throw new ClipExportError("export_not_found", "Export not found");
    const result = await prisma.clipShareLink.updateMany({
      where: { exportId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { revoked: result.count };
  }

  async getShared(token: string): Promise<ClipExportSnapshot | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const prisma = requirePrisma();
    const now = new Date();
    const link = await prisma.clipShareLink.findFirst({
      where: {
        tokenHash: hashClipShareToken(token),
        revokedAt: null,
        export: { ...ordinaryClipExportWhere, project: guestAccessibleProjectWhere(now) },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      include: { export: { include: exportInclude } },
    });
    if (!link) return null;
    await prisma.clipShareLink.update({ where: { id: link.id }, data: { lastUsedAt: now } });
    return toExportSnapshot(link.export, true);
  }

  async cancelQueuedOperation(scope: ActorScope, exportId: string): Promise<boolean> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume");
    return requirePrisma().$transaction(async (tx) => {
      const owned = await tx.clipExport.findFirst({
        where: {
          id: exportId,
          ...ordinaryClipExportWhere,
          workspaceId: scope.workspaceId,
          project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
        },
        select: { projectId: true, clipId: true, workflowRunId: true },
      });
      if (!owned) throw new ClipExportError("export_not_found", "Export not found");
      // The event below takes the Project row after the export's rows; admission takes them the
      // other way round, so both hold the Project's admission lock first.
      await new WorkflowRunLifecycle().lockRenderAdmissionWithinTransaction(tx, owned.projectId, scope.workspaceId);

      // Match the worker's child-before-aggregate lock order. A worker which has
      // claimed a variant wins; shared runs and already rendering variants continue.
      const pending = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT r."id" FROM "ClipRender" r
        JOIN "ClipExportVariant" v ON v."id" = r."exportVariantId"
        WHERE v."exportId" = ${exportId}::uuid
          AND v."status" = 'pending' AND r."status" = 'pending'
        ORDER BY r."id" FOR UPDATE OF r
      `;
      const completedAt = new Date();
      await tx.clipRender.updateMany({
        where: { id: { in: pending.map((render) => render.id) }, status: "pending" },
        data: { status: "failed", errorCode: "MCP_CANCELLED", failureDisposition: "permanent", completedAt },
      });
      const cancelled = await tx.clipExportVariant.updateMany({
        where: {
          exportId,
          status: "pending",
          OR: [{ render: null }, { render: { status: "failed", errorCode: "MCP_CANCELLED" } }],
        },
        data: { status: "failed", errorCode: "MCP_CANCELLED", completedAt },
      });
      if (cancelled.count === 0) return false;

      await syncClipExportAggregate(tx, exportId);
      // Open pages follow exports on the Project's live channel. Pending variants always wait on a
      // live run (`handoffClipExportWithinTransaction`): the export's own, or the clips' run after a watermark reset.
      const live = await tx.workflowRun.findMany({
        where: { projectId: owned.projectId, stage: "clip_rendering", status: { in: ["queued", "running", "waiting"] } },
        select: { id: true, attemptId: true, status: true, progress: true },
      });
      const run = live.find((row) => row.id === owned.workflowRunId) ?? live[0];
      if (run) await appendWorkflowEvent(tx, {
        projectId: owned.projectId, workflowRunId: run.id, attemptId: run.attemptId ?? run.id,
        stage: "clip_rendering", status: run.status as "queued" | "running" | "waiting", progress: run.progress, errorCode: null,
        transition: `export_cancelled:${exportId}:${completedAt.getTime()}`,
        changes: [{ kind: "export", id: exportId, clipId: owned.clipId, status: "failed" }],
      });
      await flushWorkspaceEvents(tx);
      for (const id of await flushProjectProgressDrains(tx)) collectExecutionDispatch(tx, id);
      return true;
    });
  }

  /**
   * Permanently deletes one export with its files, share links and Editor
   * Packages. The clip stays, and the same export can be made again. Refused
   * while the export or something made from it is still in progress, while a
   * Proposal waits on it, and once publishing or review evidence names it.
   */
  async deleteExport(scope: ActorScope, exportId: string): Promise<void> {
    await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.edit");
    await requirePrisma().$transaction(async (tx) => {
      const where = {
        id: exportId,
        ...ordinaryClipExportWhere,
        workspaceId: scope.workspaceId,
        project: { workspaceId: scope.workspaceId, ...accessibleProjectWhere() },
      } satisfies Prisma.ClipExportWhereInput;
      const owned = await tx.clipExport.findFirst({ where, select: { projectId: true } });
      if (!owned) throw new ClipExportError("export_not_found", "Export not found");
      // Renders, retries and Editor Packages start under this lock, so none can start until this commits.
      await new WorkflowRunLifecycle().lockRenderAdmissionWithinTransaction(tx, owned.projectId, scope.workspaceId);
      const row = await tx.clipExport.findFirst({
        where,
        select: { variants: { select: { id: true, status: true, storageKey: true,
          editorPackage: { select: { status: true, variants: { select: { storageKey: true } } } } } } },
      });
      if (!row) throw new ClipExportError("export_not_found", "Export not found");
      if (row.variants.some((variant) => variant.status === "pending" || variant.status === "rendering")) throw exportDeleteRefusal("export_delete_in_progress");
      const packages = row.variants.flatMap((variant) => variant.editorPackage ?? []);
      if (packages.some((item) => item.status === "queued" || item.status === "rendering")) throw exportDeleteRefusal("export_delete_busy");

      // Posts, reviews, ZIPs and thumbnails do not take that lock. Their rows reference these, so each either
      // committed before the locks below and is seen by the checks after them, or waits and finds the export gone.
      await tx.$queryRaw`SELECT "id" FROM "ClipExport" WHERE "id" = ${exportId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "ClipExportVariant" WHERE "exportId" = ${exportId}::uuid ORDER BY "id" FOR UPDATE`;
      const uses = (use: Prisma.ClipExportWhereInput) => tx.clipExport.findFirst({ where: { AND: [{ id: exportId }, use] }, select: { id: true } });
      if (await uses(exportWithHistoryWhere)) throw exportDeleteRefusal("export_has_publication_history");
      if (await uses({ variants: { some: { socialPostProposals: { some: { socialPost: { status: "draft" } } } } } })) throw exportDeleteRefusal("export_has_open_proposal");
      if (await uses({ OR: [
        { campaignOperationItems: { some: { operation: { bundle: { status: { in: ["queued", "building"] } } } } } },
        { variants: { some: { thumbnailFrameOperations: { some: { status: { in: ["queued", "processing"] } } } } } },
      ] })) throw exportDeleteRefusal("export_delete_busy");

      const files = [...row.variants, ...packages.flatMap((item) => item.variants)].flatMap((variant) => variant.storageKey ?? []);
      await tx.clipExport.delete({ where: { id: exportId } });
      await releaseExecutionFiles(tx, { storageKey: { in: files } });
    });
  }

  async syncAggregate(exportId: string) {
    return requirePrisma().$transaction(async (tx) => {
      const aggregate = await syncClipExportAggregate(tx, exportId);
      await flushWorkspaceEvents(tx);
      return aggregate;
    });
  }
}

export const clipExportService = new ClipExportService();
