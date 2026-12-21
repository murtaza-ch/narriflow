import type { ExecutionArtifact, MediaCleanupObligation, Prisma, RenderGroupStatus } from "@prisma/client";
import { publicationObjectIsHeld } from "./publication-cleanup";
import { generatedMediaJobUnsettled, generatedMediaObjectIsHeld } from "./generated-media-execution";
import { executionInputRetainUntil } from "./execution-input-retention";
import { isSelectionExecutionObjectKey, selectionExecutionObjectRetainUntil } from "./execution-object-cleanup";
import { MediaCleanupControlError, type MediaCleanupHold } from "./media-cleanup-control";
import { PROJECT_HELD_REVISIT_MS } from "./media-cleanup-contract";
import { notificationBodyRetainUntil } from "./delivery-body-cleanup";
import { tryDerivePeaksStorageKey } from "./clip-preview-storage";
import { brandRowOwnerWorkspaceWhere } from "./brand-ownership";
import { executionUploadMayBeStored } from "./execution-upload-evidence";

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
const SETTLED_RENDER_GROUP: RenderGroupStatus[] = ["completed", "partial", "failed", "superseded"];
const SETTLED_WORKFLOW_RUN = ["completed", "partial", "failed", "cancelled"];
const SETTLED_PREPARATION = ["completed", "failed", "superseded"];
/** A Render Group's output, once its Project is live and its Clip exists. Until the group and its run settle, an
 * attempt may still commit or replay the output, so it holds. After that a `render_outcome` holds nothing: the commit
 * read it once and wrote the failure onto the ClipRender. A `render_variant` holds while a row still names its key:
 * the ClipRender it completed (an ordinary row is the Clip's latest-render cache, so a re-render replaces it), the
 * export variant written in the same commit, or a frozen publication copied from that variant. Copies (a duplicated
 * Clip) always get their own key, so every such row belongs to this Clip; each lookup goes through a Clip index. */
async function renderOutputHeld(tx: Tx, artifact: ExecutionArtifact, group: { clipId: string; status: RenderGroupStatus; workflowRun: { status: string } }): Promise<HoldKind | null> {
  if (!SETTLED_RENDER_GROUP.includes(group.status) || !SETTLED_WORKFLOW_RUN.includes(group.workflowRun.status)) return "other";
  if (artifact.role === "render_outcome") return null;
  if (artifact.role !== "render_variant") return "project";
  const key = artifact.storageKey, clipId = group.clipId;
  return byProject(Boolean(
    await tx.clipRender.findFirst({ where: { clipId, storageKey: key }, select: { id: true } }) ||
    await tx.clipExportVariant.findFirst({ where: { storageKey: key, export: { clipId } }, select: { id: true } }) ||
    await tx.frozenPublicationState.findFirst({ where: { storageKey: key, clipExport: { clipId } }, select: { id: true } })));
}
/** The proxy key a preparation output belongs to: the proxy itself, the proxy a peaks key was derived from, and the
 * proxy the preparation's ready objects name (which also covers its layout evidence manifest). */
function preparationPreviewKeys(artifact: ExecutionArtifact, readyObjects: Prisma.JsonValue | null): string[] {
  const keys = new Set<string>();
  if (artifact.role === "clip_preview") keys.add(artifact.storageKey);
  if (artifact.role === "preview_peaks" && artifact.storageKey.endsWith(".peaks.json")) keys.add(`${artifact.storageKey.slice(0, -".peaks.json".length)}.mp4`);
  const ready = (readyObjects as { preview?: { storageKey?: unknown } } | null)?.preview?.storageKey;
  if (typeof ready === "string") keys.add(ready);
  return [...keys];
}
/** A Clip Preparation's output (proxy, peaks, layout evidence), once its Project is live and its Clip exists. It
 * holds while the preparation is in flight; while the Clip's proxy is this preparation's proxy (the Studio plays it,
 * and it is the only completed preparation a new render or an epoch restore may adopt); and while an unsettled
 * Render Group is linked to this preparation or to a restored copy that names the same proxy. */
async function preparationOutputHeld(tx: Tx, artifact: ExecutionArtifact, job: { id: string; clipId: string; status: string; readyObjects: Prisma.JsonValue | null },
  clipPreviewKey: string | null): Promise<HoldKind | null> {
  if (!SETTLED_PREPARATION.includes(job.status)) return "other";
  const previewKeys = preparationPreviewKeys(artifact, job.readyObjects);
  if (clipPreviewKey !== null && previewKeys.includes(clipPreviewKey)) return "project";
  const sharing = previewKeys.length ? await tx.clipPreparation.findMany({ where: { clipId: job.clipId, OR: previewKeys.map(key => ({ readyObjects: { path: ["preview", "storageKey"], equals: key } })) }, select: { id: true } }) : [];
  const preparationIds = [...new Set([job.id, ...sharing.map(row => row.id)])];
  return byOther(Boolean(await tx.renderGroup.findFirst({ where: { preparationId: { in: preparationIds }, status: { notIn: SETTLED_RENDER_GROUP } }, select: { id: true } })));
}
async function assignedReferenceHeld(tx: Tx, artifact: ExecutionArtifact, now: Date): Promise<HoldKind | null> {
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
      const job = await tx.clipPreparation.findUnique({ where: { id }, select: { projectId: true, clipId: true, status: true, readyObjects: true } });
      if (!job || !await projectHeld(tx, job.projectId)) return null;
      const clip = await tx.clip.findFirst({ where: { id: job.clipId, projectId: job.projectId }, select: { previewStorageKey: true } });
      return clip ? preparationOutputHeld(tx, artifact, { id, ...job }, clip.previewStorageKey) : null;
    }
    case "render_group": {
      const job = await tx.renderGroup.findUnique({ where: { id }, select: { clipId: true, status: true, workflowRun: { select: { projectId: true, status: true } } } });
      if (!job || !await projectHeld(tx, job.workflowRun.projectId) || !await tx.clip.findFirst({ where: { id: job.clipId, projectId: job.workflowRun.projectId }, select: { id: true } })) return null;
      return renderOutputHeld(tx, artifact, job);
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
 * Project-backed committed evidence is retained through its Project lifetime.
 * Private probe evidence remains held until its owning row is purged. */
export const mediaCleanupObjectRetainUntil: MediaCleanupHold = async (tx, intent, now) => {
  const library = await libraryRowHolds(tx, intent.objectKey, now);
  if (library) return library === "held" ? holdRevisitAt("other", now) : library;
  const artifact = await tx.executionArtifact.findUnique({ where: { storageKey: intent.objectKey }, include: { attempt: { select: { operationDeadlineAt: true } } } });
  if (artifact) {
    const until = new Date(Math.max(artifact.grantExpiresAt.getTime(), artifact.attempt.operationDeadlineAt.getTime()) + 120_000);
    if (until > now) return until;
    const assigned = artifact.committedAt ? await assignedReferenceHeld(tx, artifact, now) : await recoverableGeneratedOutputHeld(tx, artifact);
    if (assigned) return holdRevisitAt(assigned, now);
  } else if (intent.cleanupClass === "assigned_artifact") {
    // Missing ownership evidence is not an orphan proof.
    throw new MediaCleanupControlError("cleanup_intent_invalid");
  }
  if(intent.cleanupClass==="retention_receipt"){const match=/^retention-receipts\/v1\/([a-f0-9]{64})\.json$/.exec(intent.objectKey);if(!match)throw new MediaCleanupControlError("cleanup_intent_invalid");const row=await tx.projectDeletionReceipt.findUnique({where:{projectIdHash:match[1]!},select:{tombstoneStorageKey:true,deleteAfter:true}});if(row&&row.tombstoneStorageKey!==intent.objectKey)throw new MediaCleanupControlError("cleanup_intent_invalid");return row&&row.deleteAfter>now?row.deleteAfter:null;}
  if (intent.cleanupClass === "notification_body") {
    const delivery = await tx.outboundDelivery.findFirst({ where: { bodyStorageKey: intent.objectKey }, select: { expiresAt: true } });
    return delivery ? notificationBodyRetainUntil(delivery.expiresAt, now) : null;
  }
  if (intent.cleanupClass === "execution_input") return isSelectionExecutionObjectKey(intent.objectKey) ? selectionExecutionObjectRetainUntil(tx, intent.objectKey) : executionInputRetainUntil(tx, intent.objectKey);
  if (intent.cleanupClass === "publication_private" && await publicationObjectIsHeld(tx, intent.objectKey)) return holdRevisitAt("other", now);
  const retired = await retiredReferenceHeld(tx, intent);
  return retired ? holdRevisitAt(retired, now) : null;
};
