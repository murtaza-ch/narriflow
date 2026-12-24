import { EDITOR_PACKAGE_DRAIN_MS } from "@narriflow/validators";
import type { ExecutionArtifact, MediaCleanupObligation, Prisma, RenderGroupStatus } from "@prisma/client";
import { publicationObjectIsHeld } from "./publication-cleanup";
import { generatedMediaJobUnsettled, generatedMediaObjectIsHeld } from "./generated-media-execution";
import { executionInputRetainUntil } from "./execution-input-retention";
import { isSelectionExecutionObjectKey, selectionExecutionObjectRetainUntil } from "./execution-object-cleanup";
import { MediaCleanupControlError, type MediaCleanupHold } from "./media-cleanup-control";
import { OBJECT_SUPERSEDED, PROJECT_HELD_REVISIT_MS, SUPERSEDED_RENDER_GRACE_MS } from "./media-cleanup-contract";
import { notificationBodyRetainUntil } from "./delivery-body-cleanup";
import { tryDerivePeaksStorageKey } from "./clip-preview-storage";
import { brandRowOwnerWorkspaceWhere } from "./brand-ownership";
import { executionUploadMayBeStored } from "./execution-upload-evidence";
import { renderGroupConfigurationFromIdentity } from "./render-group-contract";

type Tx = Prisma.TransactionClient;
/** Which kind of reference holds a row, and so how long until it is asked again.
 * "project": a live Project (or a Clip in it) references the object, so only an
 * event releases it; those producers wake their own row and the long check is a
 * backstop. "other": a library row, probe row, receipt or
 * publication holds it; no producer wakes those rows, so they are asked daily. */
export type HoldKind = "project" | "other";
export const holdRevisitAt = (kind: HoldKind, now: Date) => new Date(now.getTime() + (kind === "project" ? PROJECT_HELD_REVISIT_MS : 86_400_000));
/** Live: the Project exists and its purge has not started. An expired Project
 * stays hidden and intact until the purge begins, so its files stay held. */
async function projectHeld(tx: Tx, id: string) {
  const project = await tx.project.findUnique({ where: { id }, select: { purgeStartedAt: true } });
  return Boolean(project && !project.purgeStartedAt);
}
const byProject = (held: boolean): HoldKind | null => held ? "project" : null;
/** A closed Workspace's rows hold nothing: its closure inventory deletes them only after every key they name is
 * confirmed deleted, so the row stays the link to the key while the hold lets the delete run. */
async function workspaceClosed(tx: Tx, id: string) {
  return (await tx.workspace.findUnique({ where: { id }, select: { status: true } }))?.status === "closed";
}
/** How long a deleted library file keeps its object and thumbnail, so an open Studio tab, an export in flight and a
 * mistaken delete all have time to finish. A library row never changes its keys, so the row's own `deletedAt` is the
 * only record the deadline needs; the cleanup obligation has no stored deadline. */
export const ASSET_LIBRARY_DELETE_GRACE_MS = 24 * 60 * 60_000;
/** "held" has no end (a live row); a Date is the instant a deleted row stops holding; null holds nothing. */
type LibraryHold = "held" | Date | null;
const ownerRef = { userId: true, workspaceId: true } as const;
/** A closed Workspace's rows hold nothing. The owner is the row's `workspaceId`, or for a user-owned row that user's
 * personal Workspace (`brandRowOwnerWorkspaceWhere`), so a closed personal Workspace releases its owner's library the
 * same way a team does. */
async function ownerOpen(tx: Tx, row: { userId?: string | null; workspaceId?: string | null }) {
  const owner = brandRowOwnerWorkspaceWhere({ userId: row.userId ?? null, workspaceId: row.workspaceId ?? null });
  return !owner || !(await tx.workspace.findFirst({ where: { ...owner, status: "closed" }, select: { id: true } }));
}
const afterGrace = (deletedAt: Date | null): "held" | Date => deletedAt ? new Date(deletedAt.getTime() + ASSET_LIBRARY_DELETE_GRACE_MS) : "held";
/** The rows that name `key`: a visual file or its thumbnail, a user audio file, a font. Each column is unique, so at
 * most four rows match; the longest hold wins. A live row holds with no deadline, a deleted visual or user audio row
 * until its deadline, and any font row holds (fonts revive in place). */
async function libraryRowHolds(tx: Tx, key: string, now: Date): Promise<LibraryHold> {
  const visualSelect = { deletedAt: true, ...ownerRef } as const;
  const candidates: Array<{ hold: "held" | Date; userId?: string | null; workspaceId?: string | null }> = [];
  for (const asset of [await tx.visualAsset.findUnique({ where: { storageKey: key }, select: visualSelect }), await tx.visualAsset.findUnique({ where: { thumbnailStorageKey: key }, select: visualSelect })]) {
    if (asset) candidates.push({ ...asset, hold: afterGrace(asset.deletedAt) });
  }
  const audio = await tx.audioAsset.findUnique({ where: { storageKey: key }, select: { deletedAt: true, ...ownerRef } });
  // Curated rows (no user) belong to the catalog, which has its own bucket and is never cleaned here.
  if (audio?.userId) candidates.push({ ...audio, hold: afterGrace(audio.deletedAt) });
  const font = await tx.brandFont.findUnique({ where: { storageKey: key }, select: ownerRef });
  if (font) candidates.push({ ...font, hold: "held" });
  let longest: LibraryHold = null;
  const openOwners = new Map<string, boolean>();
  for (const { hold, ...owner } of candidates) {
    if (hold !== "held" && hold <= now) continue;
    if (longest === "held" || (longest && hold !== "held" && hold <= longest)) continue;
    const owned = `${owner.userId ?? ""}/${owner.workspaceId ?? ""}`;
    if (!openOwners.has(owned)) openOwners.set(owned, await ownerOpen(tx, owner));
    if (openOwners.get(owned)) longest = hold;
  }
  return longest;
}
const byOther = (held: boolean): HoldKind | null => held ? "other" : null;
/** Settled statuses. Any other status, including one added later, still holds. */
const SETTLED_RENDER_GROUP: readonly RenderGroupStatus[] = ["completed", "partial", "failed", "superseded"];
const SETTLED_WORKFLOW_RUN: readonly string[] = ["completed", "partial", "failed", "cancelled"];
/** A committed render file, once its Project is live and its Clip exists, is superseded (released after a grace)
 * only when all of these hold; anything else keeps it:
 * 1. its group and run have settled, so no attempt can still commit or replay it;
 * 2. the Project still has its source, so the Clip can be rendered again;
 * 3. no ordinary ClipRender of the Clip lacks a file: a pending, rendering or failed replacement holds every older
 *    file, because the replacement may never produce one;
 * 4. no ClipRender, export variant or frozen publication of the Clip names the key. A duplicated Clip always gets its
 *    own keys, so no row of another Clip can name it. Each lookup goes through a Clip index.
 * Rules 2 and 3 protect the last copy of a Clip that may have to do without a new render. A person who deletes an
 * export (or a dub, with its video) asks for the file to go, so they do not apply to a deleted export's files. */
async function renderVariantHeld(tx: Tx, key: string, group: { clipId: string; exportIdentity: string; status: RenderGroupStatus; workflowRun: { projectId: string; status: string } }): Promise<HoldKind | "superseded"> {
  if (!SETTLED_RENDER_GROUP.includes(group.status) || !SETTLED_WORKFLOW_RUN.includes(group.workflowRun.status)) return "other";
  const clipId = group.clipId;
  const { exportId } = renderGroupConfigurationFromIdentity(clipId, group.exportIdentity);
  if (!exportId || await tx.clipExport.findUnique({ where: { id: exportId }, select: { id: true } })) {
    const project = await tx.project.findUnique({ where: { id: group.workflowRun.projectId }, select: { sourceStorageKey: true } });
    if (!project?.sourceStorageKey) return "project";
    if (await tx.clipRender.findFirst({ where: { clipId, exportVariantId: null, storageKey: null }, select: { id: true } })) return "other";
  }
  if (await tx.clipRender.findFirst({ where: { clipId, storageKey: key }, select: { id: true } }) ||
    await tx.clipExportVariant.findFirst({ where: { storageKey: key, export: { clipId } }, select: { id: true } }) ||
    await tx.frozenPublicationState.findFirst({ where: { storageKey: key, clipExport: { clipId } }, select: { id: true } })) return "project";
  return "superseded";
}
/** An Editor Package's ZIP, once its Project is live. The variant that names it holds it until a fixed instant: the
 * package's expiry and the drain for a download that already started. Before the expiry is written the ordinary daily
 * look repeats. A package that was replaced, or went with its export, names the key no more and holds nothing. */
async function editorPackageHeld(tx: Tx, key: string, clipId: string, now: Date): Promise<HoldKind | Date | null> {
  const variant = await tx.clipExportVariant.findFirst({ where: { storageKey: key, export: { clipId } }, select: { export: { select: { packageExpiresAt: true } } } });
  if (!variant) return null;
  if (!variant.export.packageExpiresAt) return "other";
  const until = new Date(variant.export.packageExpiresAt.getTime() + EDITOR_PACKAGE_DRAIN_MS);
  return until > now ? until : null;
}
/** A superseded render file is parked once with `object_superseded` and released only when it is still superseded
 * at a look at least `SUPERSEDED_RENDER_GRACE_MS` after that parking. Every write to the row (a page's parking, a
 * claim that crashed, a delete that failed) moves `updatedAt`, and any other failure code starts the grace again.
 * The park runs a minute past the grace: the page writes `updatedAt` a few seconds after its own `now`, and a look
 * exactly one grace later would otherwise find the grace not yet over and park again. */
export const SUPERSEDED_RENDER_PARK_MS = SUPERSEDED_RENDER_GRACE_MS + 60_000;
function supersededRenderGrace(intent: Readonly<MediaCleanupObligation>, now: Date): { until: Date; code: typeof OBJECT_SUPERSEDED } | null {
  if (intent.failureCode === OBJECT_SUPERSEDED && now.getTime() - intent.updatedAt.getTime() >= SUPERSEDED_RENDER_GRACE_MS) return null;
  return { until: new Date(now.getTime() + SUPERSEDED_RENDER_PARK_MS), code: OBJECT_SUPERSEDED };
}
async function assignedReferenceHeld(tx: Tx, artifact: ExecutionArtifact, now: Date): Promise<HoldKind | "superseded" | Date | null> {
  const attempt = await tx.executionAttempt.findUniqueOrThrow({ where: { attemptToken: artifact.attemptToken }, select: { dispatch: { select: { subjectKind: true, subjectId: true } } } });
  const { subjectKind: kind, subjectId: id } = attempt.dispatch;
  switch (kind) {
    case "ingest_job": {
      
      const job = await tx.ingestJob.findUnique({ where: { id }, select: { projectId: true } });
      if (!job || !await projectHeld(tx,job.projectId)) return null;
      if(artifact.role==="source_video")return byProject(Boolean(await tx.project.findFirst({where:{id:job.projectId,sourceStorageKey:artifact.storageKey},select:{id:true}})));
      return "project";
    }
    case "clip_preparation": {
      const job = await tx.clipPreparation.findUnique({ where: { id }, select: { projectId: true, clipId: true } });
      return byProject(Boolean(job && await projectHeld(tx, job.projectId) && await tx.clip.findFirst({ where: { id: job.clipId, projectId: job.projectId }, select: { id: true } })));
    }
    case "render_group": {
      const job = await tx.renderGroup.findUnique({ where: { id }, select: { clipId: true, exportIdentity: true, status: true, workflowRun: { select: { projectId: true, status: true } } } });
      if (!job || !await projectHeld(tx, job.workflowRun.projectId) || !await tx.clip.findFirst({ where: { id: job.clipId, projectId: job.workflowRun.projectId }, select: { id: true } })) return null;
      if (artifact.role === "editor_package") return editorPackageHeld(tx, artifact.storageKey, job.clipId, now);
      return artifact.role === "render_variant" ? renderVariantHeld(tx, artifact.storageKey, job) : "project";
    }
    case "workflow_run": {
      const job = await tx.workflowRun.findUnique({ where: { id }, select: { projectId: true, stage: true, status: true } });
      if(job&&!await projectHeld(tx,job.projectId))return null;
      if (job?.stage === "export_bundle" && artifact.role === "export_bundle") {
        const bundle = await tx.exportBundle.findUnique({ where: { workflowRunId: id }, select: { status: true, storageKey: true, expiresAt: true } });
        if (!bundle) return null;
        if (["queued", "building"].includes(bundle.status) && ["queued", "running", "waiting"].includes(job.status)) return "project";
        return byProject(bundle.status === "completed" && bundle.storageKey === artifact.storageKey && (!bundle.expiresAt || bundle.expiresAt > now));
      }
      // A dubbing run's files are its dub's voice and the evidence behind it. A dub whose voice other dubs play keeps
      // its row (`removedAt`), so a run without a dub made nothing that is still used: its dub or Clip was deleted.
      if (job?.stage === "dubbing" && !await tx.clipDub.findUnique({ where: { workflowRunId: id }, select: { id: true } })) {
        return SETTLED_WORKFLOW_RUN.includes(job.status) ? "superseded" : "other";
      }
      return byProject(Boolean(job && await projectHeld(tx, job.projectId)));
    }
    // A generated image or an extracted frame is a library file (plan D7): the library row that names it holds it
    // (`libraryRowHolds`), live, or until its delete grace ends. The Project does not, so a deleted file goes at its
    // deadline and a binary the publication did not adopt (it reused another row) goes once its obligation is due.
    // Until a generation settles, its reconciliation can still adopt a committed binary, so the job holds it.
    case "generated_media": {
      const job = await tx.generatedMediaJob.findUnique({ where: { id }, select: { projectId: true, usageStatus: true, outcomeUnknown: true, status: true } });
      if (!job || !await projectHeld(tx, job.projectId)) return null;
      return artifact.role === "validated_asset" ? byOther(generatedMediaJobUnsettled(job)) : "project";
    }
    case "thumbnail_frame": {
      if (artifact.role === "thumbnail") return null;
      const job = await tx.thumbnailFrameOperation.findUnique({ where: { id }, select: { projectId: true } });
      return byProject(Boolean(job && await projectHeld(tx, job.projectId)));
    }
    case "outbound_probe": {
      const probe = await tx.outboundProbe.findFirst({ where: { id, resultStorageKey: artifact.storageKey }, select: { workspaceId: true } });
      return byOther(Boolean(probe && !await workspaceClosed(tx, probe.workspaceId)));
    }
    case "outbound_delivery": return byOther(Boolean(await tx.outboundDelivery.findFirst({ where: { id, lastReceiptArtifactId: artifact.id, expiresAt: { gt: now } }, select: { id: true } })));
    case "social_publication": return byOther(await publicationObjectIsHeld(tx, artifact.storageKey));
    case "clip_selection_window": {const row=await tx.clipSelectionWindow.findFirst({where:{id,resultStorageKey:artifact.storageKey},select:{projectId:true}});return byProject(Boolean(row&&await projectHeld(tx,row.projectId)));}
    case "dubbing": {
      const row = await tx.clipDub.findUnique({ where: { id }, select: { audioStorageKey: true, projectId: true } });
      return byProject(Boolean(row && await projectHeld(tx,row.projectId) && row.audioStorageKey === artifact.storageKey));
    }
    case "export_bundle": {const row=await tx.exportBundle.findFirst({where:{id,OR:[{storageKey:artifact.storageKey},{attemptStorageKey:artifact.storageKey}]},select:{operation:{select:{projectId:true}}}});return byProject(Boolean(row&&await projectHeld(tx,row.operation.projectId)));}
    default: throw new MediaCleanupControlError("cleanup_intent_invalid");
  }
}
/** A generated image whose upload completed but whose acknowledgement was lost is
 * never committed, yet reconciliation adopts exactly this artifact (validated,
 * checksummed, multipart complete or a planned single PUT) as the next run's
 * recovery source. Until the job settles it may be the only copy, so the job holds it. */
async function recoverableGeneratedOutputHeld(tx: Tx, artifact: ExecutionArtifact): Promise<HoldKind | null> {
  if (artifact.role !== "validated_asset" || !artifact.checksumSha256 || !executionUploadMayBeStored(artifact)) return null;
  const attempt = await tx.executionAttempt.findUnique({ where: { attemptToken: artifact.attemptToken }, select: { dispatch: { select: { subjectKind: true, subjectId: true } } } });
  if (attempt?.dispatch.subjectKind !== "generated_media") return null;
  const job = await tx.generatedMediaJob.findUnique({ where: { id: attempt.dispatch.subjectId }, select: { projectId: true, usageStatus: true, outcomeUnknown: true, status: true } });
  if (!job || !await projectHeld(tx, job.projectId)) return null;
  return byOther(generatedMediaJobUnsettled(job));
}
async function retiredReferenceHeld(tx: Tx, intent: Readonly<MediaCleanupObligation>): Promise<HoldKind | null> {
  const key = intent.objectKey;
  if(intent.projectId){const project=await tx.project.findUnique({where:{id:intent.projectId},select:{purgeStartedAt:true}});if(project?.purgeStartedAt)return null;}
  if (intent.cleanupClass === "generated_asset" || intent.cleanupClass === "thumbnail_asset") {
    // An unfinished generation job, not a Project, holds this object. Nothing wakes it.
    if (intent.cleanupClass === "generated_asset" && await generatedMediaObjectIsHeld(tx, key)) return "other";
  }
  if (intent.projectId) {
    const project = await tx.project.findUnique({ where: { id: intent.projectId }, select: { sourceStorageKey: true } });
    if (project?.sourceStorageKey === key) return "project";
  }
  if (intent.clipId) {
    const clip = await tx.clip.findUnique({ where: { id: intent.clipId }, select: { previewStorageKey: true } });
    if (clip?.previewStorageKey === key || (clip?.previewStorageKey && tryDerivePeaksStorageKey(clip.previewStorageKey) === key)) return "project";
    if (await tx.clipRender.findFirst({ where: { clipId: intent.clipId, storageKey: key }, select: { id: true } })) return "project";
    if (await tx.clipDub.findFirst({ where: { clipId: intent.clipId, audioStorageKey: key }, select: { id: true } })) return "project";
  }
  return null;
}
/** Only known exact references are read. Outstanding grants and bounded native
 * HTTP drain first; the storage adapter then aborts exact-key MPUs before delete.
 * Project-backed committed evidence is retained through its Project lifetime,
 * except a superseded render file (`renderVariantHeld`) and a deleted dub's files,
 * released after a grace, and an Editor Package (`editorPackageHeld`), released at a fixed instant.
 * Private probe evidence remains held until its owning row is purged. */
export const mediaCleanupObjectRetainUntil: MediaCleanupHold = async (tx, intent, now) => {
  const library = await libraryRowHolds(tx, intent.objectKey, now);
  if (library) return library === "held" ? holdRevisitAt("other", now) : library;
  const artifact = await tx.executionArtifact.findUnique({ where: { storageKey: intent.objectKey }, include: { attempt: { select: { operationDeadlineAt: true } } } });
  let superseded = false;
  if (artifact) {
    const until = new Date(Math.max(artifact.grantExpiresAt.getTime(), artifact.attempt.operationDeadlineAt.getTime()) + 120_000);
    if (until > now) return until;
    const assigned = artifact.committedAt ? await assignedReferenceHeld(tx, artifact, now) : await recoverableGeneratedOutputHeld(tx, artifact);
    if (assigned instanceof Date) return assigned;
    if (assigned === "superseded") superseded = true;
    else if (assigned) return holdRevisitAt(assigned, now);
  } else if (intent.cleanupClass === "assigned_artifact") {
    // Missing ownership evidence is not an orphan proof, unless the bytes are already gone: ledger retention drops an
    // artifact only after a delete of its key was acknowledged, and an attempt's key is never written again. The
    // acknowledged delete is the only completion that clears the failure code (a copy adoption keeps the object and
    // records `duplicate_media_adopted`), so this row's delete is a no-op that settles it.
    const deleted = await tx.mediaCleanupObligation.findFirst({
      where: { objectKey: intent.objectKey, completedAt: { not: null }, failureCode: null },
      select: { id: true },
    });
    if (deleted) return null;
    throw new MediaCleanupControlError("cleanup_intent_invalid");
  }
  const held = await objectClassRetainUntil(tx, intent, now);
  return held || !superseded ? held : supersededRenderGrace(intent, now);
};
/** The holds every obligation of a class gets, whatever produced its key. */
async function objectClassRetainUntil(tx: Tx, intent: Readonly<MediaCleanupObligation>, now: Date): Promise<Date | null> {
  if(intent.cleanupClass==="retention_receipt"){const match=/^retention-receipts\/v1\/([a-f0-9]{64})\.json$/.exec(intent.objectKey);if(!match)throw new MediaCleanupControlError("cleanup_intent_invalid");const row=await tx.projectDeletionReceipt.findUnique({where:{projectIdHash:match[1]!},select:{tombstoneStorageKey:true,deleteAfter:true}});if(row&&row.tombstoneStorageKey!==intent.objectKey)throw new MediaCleanupControlError("cleanup_intent_invalid");return row&&row.deleteAfter>now?row.deleteAfter:null;}
  if (intent.cleanupClass === "notification_body") {
    const delivery = await tx.outboundDelivery.findFirst({ where: { bodyStorageKey: intent.objectKey }, select: { expiresAt: true } });
    return delivery ? notificationBodyRetainUntil(delivery.expiresAt, now) : null;
  }
  if (intent.cleanupClass === "execution_input") return isSelectionExecutionObjectKey(intent.objectKey) ? selectionExecutionObjectRetainUntil(tx, intent.objectKey) : executionInputRetainUntil(tx, intent.objectKey);
  if (intent.cleanupClass === "publication_private" && await publicationObjectIsHeld(tx, intent.objectKey)) return holdRevisitAt("other", now);
  const retired = await retiredReferenceHeld(tx, intent);
  return retired ? holdRevisitAt(retired, now) : null;
}
