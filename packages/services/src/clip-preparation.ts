import {ExecutionDispatchPendingError} from "./execution-dispatch";
import { assertExecutionRestorePage } from "./execution-restore-pages";
import type { ExecutionRestorePage } from "./execution-restore";
import { createHash } from "node:crypto";
import { Prisma, type PrismaClient, type ClipPreparation, type ExecutionArtifact, type RenderGroup, type ClipRender, type Clip, type Project } from "@prisma/client";
import { executionDispatchReferenceSchema, sourceVideoBindingSchema, type ExecutionDispatchReference, type ExecutionDeadline } from "@narriflow/validators/execution";
import { clipPreparationInputFields, clipPreparationResultSchema, clipPreparationReadyObjectsSchema, type ClipPreparationInput, type ClipPreparationResult, type ClipPreparationObject } from "@narriflow/validators/clip-preparation";
import { compositionAssetRef } from "@narriflow/composition-plan";
import { transcriptUtteranceSchema, type EditorDocument, type TranscriptUtterance } from "@narriflow/validators";
import { clipPreparationBinding, encodeClipPreparationInput } from "./clip-preparation-input";
import { decodeClipEditorDocumentFromStorage, decodeFrozenClipEditorDocument } from "./clip-editor-document-codec";
import { appendExecutionDispatch, appendExecutionDispatches, readExecutionDispatch } from "./execution-dispatch";
import { accessibleProjectSql } from "./project-access";
import { lockWorkspaceUsage } from "./processing-usage";
import { uuidV5 } from "./uuid-v5";
import { admitMediaCleanupObligations } from "./media-cleanup";
import { lockPlannedExecutionObject } from "./execution-object-cleanup";
import { clipPreparationSpeech, resolveDisplayGeometry, type ClipPreviewWindow } from "./clip-preparation-policy";
import { preparationAudiogramColor, preparationNeed, preparationWindow, previewWindowOf, type MsWindow } from "./clip-preparation-window";
import { linkedPreparationAdmission, preparationBindingHash, preparationKey, preparationLiveInput, preparationPublication, preparationServes, preparationUnusable, rebuildPreparationInput,
  rowWindow, RUN_ENDED_STATUSES, selectPreparationAdoption, stalePreparationWakeKind, type PreparationGroupNeed, type PreparationLiveFacts, type PreparationRowKey } from "./clip-preparation-authority";
import { FENCE_RUN_ROUNDS, eligibleAdmittingRunsSql } from "./clip-preparation-runs";
import type { ExecutorArtifactCommit, ExecutorDomainLock, ExecutorMutationContext, ExecutorMutationResult, ExecutorFailureInput, ExecutorReleaseInput, ExecutorProgressInput, ExecutorExpiryObservation, ExecutorExpiryResult } from "./executor-domain-control";
import { derivePeaksStorageKey } from "./clip-preview-storage";
import type { ExecutorLiveAuthority } from "./executor-control";

type Tx = Prisma.TransactionClient;
type GroupInputRead = Pick<RenderGroup, "id" | "workflowRunId" | "clipId" | "exportIdentity" | "status" | "deploymentEpoch" | "generation" | "preparationId" | "operationDeadlineAt"> & {
  runProjectId: string; runDeploymentEpoch: number; runStage: string; runStatus: string; runLeaseOwner: string | null; runAttemptId: string | null;
  memberIds: string[]; invalidatedMemberCount: number;
};
type VariantInputRead = Pick<ClipRender, "id" | "clipId" | "workflowRunId" | "resolution" | "editorRevision" | "clipSnapshot"> & { exportId: string | null };
type InputSnapshotRead = Clip & {
  clockNow: Date;
  groupId: string; groupWorkflowRunId: string; groupClipId: string; groupExportIdentity: string;
  groupStatus: RenderGroup["status"]; groupDeploymentEpoch: number; groupGeneration: number;
  groupPreparationId: string | null; groupOperationDeadlineAt: Date | null;
  runProjectId: string; runDeploymentEpoch: number; runStage: string; runStatus: string;
  runLeaseOwner: string | null; runAttemptId: string | null; memberIds: string[]; invalidatedMemberCount: number;
  projectIdChecked: string | null; projectSourceStorageKey: string | null; projectSourceSizeBytes: bigint | null;
  projectSourceRevision: number; projectSourceProbe: Project["sourceProbe"]; projectIngestStatus: Project["ingestStatus"];
  projectExpiresAt: Date | null;
  sourceId: string | null; sourceRole: ExecutionArtifact["role"] | null; sourceCommittedAt: Date | null;
  sourceByteLength: bigint | null; sourceEtag: string | null; sourceChecksumSha256: string | null;
  sourceVideoBinding: ExecutionArtifact["sourceVideoBinding"];
  variantId: string | null; variantClipId: string; variantWorkflowRunId: string | null;
  variantResolution: ClipRender["resolution"]; variantEditorRevision: number | null;
  variantClipSnapshot: ClipRender["clipSnapshot"]; variantExportId: string | null;
};
/** What a group's command read under its locks: the edit it freezes and the live facts a preparation key is rebuilt from. */
export interface ClipPreparationGroupState {
  groupId: string; projectId: string; clipId: string; groupStatus: RenderGroup["status"];
  /** The preparation the group is already linked to, if any. */
  linkedPreparationId: string | null;
  deploymentEpoch: number; clock: Date; groupDeadlineAt: Date; permissionExpiresAt?: Date;
  /** `Clip.previewStorageKey`: the proxy the Studio holds, which admission prefers to reuse. */
  clipPreviewStorageKey: string | null;
  live: PreparationLiveFacts;
  edit: { editorRevision: number; wholeSource: boolean; llmModel: string; document: EditorDocument };
}
const namespace = "7d4f8579-d68c-5240-bd5e-05411d012f22";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** A group inserts at most one preparation, so the group names it; a restore names its copy of an old row. */
export const clipPreparationAdmissionId = (epoch: number, groupId: string) => uuidV5(namespace, JSON.stringify(["admit", epoch, groupId]));
export const clipPreparationRestoreId = (newEpoch: number, oldPreparationId: string) => uuidV5(namespace, JSON.stringify(["restore", newEpoch, oldPreparationId]));
export const clipPreparationExecutionInputHash = (id:string,bindingHash:string)=>digest(["clip-preparation-v1",id,bindingHash]);
const deadlineMs = 45 * 60_000;
/** Failures before process start (runtime check, start confirmation) never
 * charge, so they need their own budget or a deterministic pre-start failure
 * re-invokes Modal until the 45-minute deadline. Mirrors render groups. */
export const CLIP_PREPARATION_MAX_UNCHARGED_ATTEMPTS = 5;
/** Every attempt ends in finishFailure, which advances generation exactly once
 * per retry, so generation counts finished attempts including the current one. */
export const clipPreparationUnchargedAttempts = (job: Pick<ClipPreparation, "generation" | "chargedAttempts">) =>
  Math.max(0, job.generation - job.chargedAttempts);
export const clipPreparationRetryDelayMs = (job: Pick<ClipPreparation, "generation" | "chargedAttempts">) =>
  5000 * 2 ** Math.max(job.chargedAttempts, clipPreparationUnchargedAttempts(job) - 1);
export class ClipPreparationError extends Error {
  constructor(readonly code: "clip_preparation_unavailable" | "clip_preparation_input_invalid", readonly preparationId?: string) { super(code); this.name = "ClipPreparationError"; }
}
export interface ClipPreparationDependencies {
  toolchainFingerprint: string;
  engineHash: string;
  storage: { write(key: string, bytes: Uint8Array): Promise<{ etag: string; byteLength: number; sha256: string }> };
  register(ids: readonly string[]): Promise<void>;
}
export interface ClipPreparationAdmission {
  kind: "wait" | "ready" | "failed";
  /** Why a failed admission settles its group. Set exactly when `kind` is "failed". */
  code?: "clip_preparation_failed" | "clip_preparation_stale";
  preparationId: string;
  bindingHash: string;
  dueAt: Date;
  dispatchIds: string[];
}
/** Invocation-local rows already locked by lockExecution; never an authority cache. */
export interface ClipPreparationExecutionReference { id: string; attemptToken: string; input: ClipPreparationInput; job: Readonly<ClipPreparation>; permissionExpiresAt?: Date }
export type ClipPreparationArtifactCommit = ExecutorArtifactCommit & (
  { role: "clip_preview" | "preview_peaks" } | { role: "layout_evidence"; result: ClipPreparationResult }
);
export type ClipPreparationExecution = { kind: "terminal" | "superseded"; dispatchIds: string[] }
  | { kind: "sleep"; dueAt: Date; dispatchIds: string[] }
  | { kind: "waiting"; deadline: ExecutionDeadline; deliveryId: string; dispatchIds: string[] };
/** A completed preparation that serves a group, with the edit the group freezes. Rebuilt under the
 * group's locks from live facts plus the row; the binding hash pins it, so no stored copy is read. */
export interface ReadyClipPreparation {
  preparationId: string;
  bindingHash: string;
  preparation: ClipPreparationInput;
  edit: { editorRevision: number; wholeSource: boolean; llmModel: string; document: EditorDocument };
  result: ClipPreparationResult;
}

async function now(tx: Tx): Promise<Date> {
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;
  if (!clock) throw new ClipPreparationError("clip_preparation_unavailable");
  return clock.now;
}

/** The committed source and its probe, proved equal to the source binding; null when either is not a valid ready source. */
function liveSourceOf(
  project: { id: string; sourceStorageKey: string | null; sourceSizeBytes: bigint | null; sourceRevision: number; sourceProbe: unknown },
  source: { role: ExecutionArtifact["role"] | null; committedAt: Date | null; byteLength: bigint | null; etag: string | null; checksumSha256: string | null; sourceVideoBinding: unknown } | null,
): { source: ClipPreparationObject; sourceProbe: ClipPreparationInput["sourceProbe"] } | null {
  if (!project.sourceStorageKey || !source || source.role !== "source_video" || !source.committedAt || source.byteLength === null || !source.etag ||
    !source.checksumSha256 || source.byteLength !== project.sourceSizeBytes) return null;
  const measured = sourceVideoBindingSchema.safeParse(source.sourceVideoBinding), probe = clipPreparationInputFields.shape.sourceProbe.safeParse(project.sourceProbe);
  if (!measured.success || !probe.success || measured.data.projectId !== project.id || measured.data.sourceRevision !== project.sourceRevision ||
    JSON.stringify(measured.data.probe) !== JSON.stringify(probe.data)) return null;
  return { source: { storageKey: project.sourceStorageKey, etag: source.etag, byteLength: Number(source.byteLength), sha256: source.checksumSha256 }, sourceProbe: probe.data };
}

/** Whether the project still has a usable source video: the one `liveSourceOf` rule, read for a project outside a preparation. */
export async function projectHasLiveSource(db: Pick<Tx, "project" | "executionArtifact">, projectId: string): Promise<boolean> {
  const project = await db.project.findUnique({ where: { id: projectId },
    select: { id: true, sourceStorageKey: true, sourceSizeBytes: true, sourceRevision: true, sourceProbe: true } });
  if (!project?.sourceStorageKey) return false;
  const source = await db.executionArtifact.findUnique({ where: { storageKey: project.sourceStorageKey },
    select: { role: true, committedAt: true, byteLength: true, etag: true, checksumSha256: true, sourceVideoBinding: true } });
  return liveSourceOf(project, source) !== null;
}

/** One `readSpeechWindow` row: the stored value's JSON shape, and one array element in stored order.
 * With nothing in the window, one sentinel row carries the shape and a null `ord`. */
export interface SpeechWindowRow { shape: string | null; ord: bigint | number | null; utterance: unknown }

/**
 * The transcript speech over a padded preview window, reading only that window's utterances. SQL is a
 * superset prefilter: it keeps every element whose times overlap the window with 1 s of margin on both
 * sides, and every element whose times are not both JSON numbers (casts run only on numbers). JS stays the
 * authority: Zod parses the returned elements in stored order, then `clipPreparationSpeech` applies the
 * strict window. Null when the stored value is not an array, null or absent, or a returned element is invalid.
 * An invalid element outside the margin with numeric times no longer refuses this window.
 */
export async function readSpeechWindow(tx: Pick<Tx, "$queryRaw">, projectId: string, window: Pick<ClipPreviewWindow, "startSec" | "endSec">): Promise<TranscriptUtterance[] | null> {
  const rows = await tx.$queryRaw<SpeechWindowRow[]>`
    SELECT jsonb_typeof(t."utterancesJson") AS shape, e.ord, e.value AS utterance
    FROM "Transcript" t
    LEFT JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(t."utterancesJson") = 'array' THEN t."utterancesJson" ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS e(value, ord)
      ON CASE WHEN jsonb_typeof(e.value -> 'startSec') = 'number' AND jsonb_typeof(e.value -> 'endSec') = 'number'
              THEN (e.value -> 'startSec')::numeric < ${window.endSec + 1}::numeric
               AND (e.value -> 'endSec')::numeric > ${window.startSec - 1}::numeric
              ELSE true END
    WHERE t."projectId" = ${projectId}::uuid
    ORDER BY e.ord`;
  return speechOfWindowRows(rows, window);
}

/** The JS half of `readSpeechWindow`. Keeps the returned order and never sorts before `clipPreparationSpeech`. */
export function speechOfWindowRows(rows: readonly SpeechWindowRow[], window: Pick<ClipPreviewWindow, "startSec" | "endSec">): TranscriptUtterance[] | null {
  const shape = rows[0]?.shape ?? null;
  // No Transcript row, SQL NULL or JSON null read as an empty transcript, as `utterancesJson ?? []` did.
  if (shape !== null && shape !== "null" && shape !== "array") return null;
  const parsed = transcriptUtteranceSchema.array().safeParse(rows.filter(row => row.ord !== null).map(row => row.utterance));
  return parsed.success ? clipPreparationSpeech(parsed.data, window) : null;
}

/** A memoised `PreparationLiveFacts.speech` for one transaction: each distinct window is read once. */
export function transcriptSpeechReader(tx: Pick<Tx, "$queryRaw">, projectId: string): PreparationLiveFacts["speech"] {
  const read = new Map<string, Promise<TranscriptUtterance[] | null>>();
  return (window: MsWindow) => {
    const key = `${window.startMs}:${window.endMs}`;
    const cached = read.get(key);
    if (cached) return cached;
    const speech = readSpeechWindow(tx, projectId, previewWindowOf(window));
    read.set(key, speech);
    return speech;
  };
}

/**
 * A render group's preparation deadline. A deadline holds a render slot, so only render-capacity admission
 * writes one; a group without one is refused here (production admits capacity first). Restore only
 * validates: it computes the deadline a fresh admission would get and writes nothing.
 */
export function groupDeadlineFor(group: { operationDeadlineAt: Date | null }, clock: Date, options: { readOnly?: boolean } = {}): Date {
  if (group.operationDeadlineAt) return group.operationDeadlineAt;
  if (!options.readOnly) throw new ClipPreparationError("clip_preparation_input_invalid");
  return new Date(clock.getTime() + deadlineMs);
}

const rowKey = (row: ClipPreparation): PreparationRowKey => row;

export function validateClipPreparationManifest(input: ClipPreparationInput, raw: ClipPreparationResult): ClipPreparationResult {
  const result = clipPreparationResultSchema.parse(raw), window = previewWindowOf(input.window);
  const hasVideo = input.sourceProbe.video !== null;
  if (result.preparationId !== input.preparationId || result.bindingHash !== input.bindingHash || Math.abs(result.preview.startSec - window.startSec) > 0.001 ||
    Math.abs(result.preview.durationSec - window.durationSec) > 0.001 || (result.layout === null) === hasVideo ||
    (result.peaks.state === "unavailable" && (result.peaks.reason === "no_audio") !== (input.sourceProbe.audio === null))) throw new ClipPreparationError("clip_preparation_input_invalid");
  const layout = result.layout;
  if (!layout) return result;
  if (layout.sourceIdentity !== compositionAssetRef("source", input.projectId)) throw new ClipPreparationError("clip_preparation_input_invalid");
  if ("state" in layout) return result;
  const geometry = resolveDisplayGeometry({ width: input.sourceProbe.video?.width ?? 0, height: input.sourceProbe.video?.height ?? 0, facts: input.sourceProbe.facts });
  // Evidence is source-time over the preview proxy's padded window, whatever the clip's trim or cuts.
  if (layout.sourceWidth !== (geometry.width || 1) || layout.sourceHeight !== (geometry.height || 1) ||
    Math.abs(layout.rangeStartSec - window.startSec) > 0.001 || Math.abs(layout.rangeEndSec - window.endSec) > 0.001) throw new ClipPreparationError("clip_preparation_input_invalid");
  return result;
}


/**
 * Group admission and preparation commands of one Clip take turns; those of different Clips run side by side.
 * Both hold the Project lock shared, so this is all that keeps them apart. Without it a command locks its row and
 * waits for the Clip while an admission holds the Clip and links that row (a deadlock), or a command supersedes a
 * row that an admission is linking to, and neither wakes that group (a lost render). Order: usage, Project, this,
 * then rows. One Clip per transaction, unless the caller holds the Project lock exclusive, as restore does.
 */
async function lockClipPreparations(tx: Tx, clipId: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clip_preparation:${clipId}`}, 0)) IS NULL AS locked`;
}

/** Owns immutable preparation admission and publication. Native code receives
 * one sealed capsule and assigned artifacts; it never reads domain tables. */
export class ClipPreparationService {
  constructor(private readonly database: PrismaClient, private readonly dependencies: ClipPreparationDependencies) {
    if (![dependencies.engineHash, dependencies.toolchainFingerprint].every(value => /^[a-f0-9]{64}$/.test(value))) throw new ClipPreparationError("clip_preparation_input_invalid");
  }

  private async inputForGroup(tx: Tx, reference: ExecutionDispatchReference) {
    const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT epoch FROM "ExecutionEpoch" WHERE id = 1 FOR SHARE`;
    const record = await readExecutionDispatch(tx, reference.dispatchId);
    if (!epoch || reference.kind !== "operation_driver" || reference.subject.kind !== "render_group" || reference.deploymentEpoch !== epoch.epoch ||
      !record || JSON.stringify(record.reference) !== JSON.stringify(reference)) throw new ClipPreparationError("clip_preparation_input_invalid");
    return this.inputForGroupIdentity(tx, { id: reference.subject.id, generation: reference.generation, deploymentEpoch: epoch.epoch });
  }

  private async inputForGroupIdentity(tx: Tx, identity: { id: string; generation: number; deploymentEpoch: number }, options: { readOnly?: boolean } = {}) {
    const epoch = { epoch: identity.deploymentEpoch }, reference = { subject: { id: identity.id }, generation: identity.generation };
    const initial = await tx.renderGroup.findUnique({ where: { id: reference.subject.id } });
    if (!initial) throw new ClipPreparationError("clip_preparation_input_invalid");
    const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: initial.workflowRunId }, include: { project: true } });
    // Shared: group preparation admission writes no ledger, capacity input or access, and never asks for
    // exclusive later in this transaction. Billing and closure still exclude it (ADR 0012).
    await lockWorkspaceUsage(tx, run.project.workspaceId, "shared");
    // Also shared: admission only reads the Project and the run. Source replacement, cancellation and settlement
    // still exclude it, while the groups of one run no longer queue behind each other.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${run.projectId}, 0)) IS NULL AS locked`;
    await lockClipPreparations(tx, initial.clipId);
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${run.projectId}::uuid FOR KEY SHARE`;
    // The run is shared because sibling groups admit at the same time. The group is exclusive because admission links
    // its preparation, and the Clip because a live document edit must wait for that choice. Each materialized lock
    // consumes the prior row, preserving WorkflowRun -> RenderGroup -> Clip lock order.
    await tx.$queryRaw`
      WITH run_lock AS MATERIALIZED (
        SELECT id FROM "WorkflowRun" WHERE id = ${initial.workflowRunId}::uuid FOR SHARE
      ), group_lock AS MATERIALIZED (
        SELECT g.id, g."clipId" FROM "RenderGroup" g JOIN run_lock r ON r.id = g."workflowRunId"
        WHERE g.id = ${initial.id}::uuid FOR UPDATE OF g
      )
      SELECT c.id FROM "Clip" c JOIN group_lock g ON g."clipId" = c.id FOR UPDATE OF c`;
    // READ COMMITTED's statement snapshot precedes any lock wait. This MUST
    // remain a separate statement after all locks, not a join to those CTEs.
    // Keep timestamps and byte lengths as native columns, never JSON values.
    const rows = await tx.$queryRaw<InputSnapshotRead[]>`
      WITH clock AS MATERIALIZED (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now)
      SELECT c.*, clock.now AS "clockNow",
        g.id AS "groupId", g."workflowRunId" AS "groupWorkflowRunId", g."clipId" AS "groupClipId",
        g."exportIdentity" AS "groupExportIdentity", g.status AS "groupStatus", g."deploymentEpoch" AS "groupDeploymentEpoch",
        g.generation AS "groupGeneration", g."preparationId" AS "groupPreparationId", g."operationDeadlineAt" AS "groupOperationDeadlineAt",
        r."projectId" AS "runProjectId", r."deploymentEpoch" AS "runDeploymentEpoch", r.stage AS "runStage", r.status AS "runStatus", r."leaseOwner" AS "runLeaseOwner", r."attemptId" AS "runAttemptId",
        members.ids AS "memberIds", members.invalidated AS "invalidatedMemberCount",
        p.id AS "projectIdChecked", p."sourceStorageKey" AS "projectSourceStorageKey", p."sourceSizeBytes" AS "projectSourceSizeBytes",
        p."sourceRevision" AS "projectSourceRevision", p."sourceProbe" AS "projectSourceProbe", p."ingestStatus" AS "projectIngestStatus", p."expiresAt" AS "projectExpiresAt",
        source.id AS "sourceId", source.role AS "sourceRole", source."committedAt" AS "sourceCommittedAt", source."byteLength" AS "sourceByteLength",
        source.etag AS "sourceEtag", source."checksumSha256" AS "sourceChecksumSha256", source."sourceVideoBinding",
        variant.id AS "variantId", variant."clipId" AS "variantClipId", variant."workflowRunId" AS "variantWorkflowRunId",
        variant.resolution AS "variantResolution", variant."editorRevision" AS "variantEditorRevision", variant."clipSnapshot" AS "variantClipSnapshot", exported."exportId" AS "variantExportId"
      FROM "RenderGroup" g JOIN "WorkflowRun" r ON r.id = g."workflowRunId"
      CROSS JOIN clock
      CROSS JOIN LATERAL (SELECT COALESCE(array_agg(m."clipRenderId" ORDER BY m."clipRenderId"), ARRAY[]::uuid[]) AS ids,
        count(*) FILTER (WHERE m."invalidatedAt" IS NOT NULL)::int AS invalidated FROM "RenderGroupMember" m WHERE m."groupId" = g.id) members
      LEFT JOIN "Project" p ON p.id = r."projectId" AND ${accessibleProjectSql("p", Prisma.sql`clock.now`)}
        AND EXISTS (SELECT 1 FROM "Workspace" workspace WHERE workspace.id = p."workspaceId" AND workspace.status = 'active')
      JOIN "Clip" c ON c.id = g."clipId" AND c."projectId" = r."projectId"
      LEFT JOIN "ExecutionArtifact" source ON source."storageKey" = p."sourceStorageKey"
      LEFT JOIN "ClipRender" variant ON variant.id = ANY(members.ids)
      LEFT JOIN "ClipExportVariant" exported ON exported.id = variant."exportVariantId"
      WHERE g.id = ${initial.id}::uuid ORDER BY variant.id`;
    const snapshot = rows[0];
    if (!snapshot) throw new ClipPreparationError("clip_preparation_input_invalid");
    const clock = snapshot.clockNow, clip = snapshot;
    const group: GroupInputRead = { id: snapshot.groupId, workflowRunId: snapshot.groupWorkflowRunId, clipId: snapshot.groupClipId,
      exportIdentity: snapshot.groupExportIdentity, status: snapshot.groupStatus, deploymentEpoch: snapshot.groupDeploymentEpoch,
      generation: snapshot.groupGeneration, preparationId: snapshot.groupPreparationId, operationDeadlineAt: snapshot.groupOperationDeadlineAt,
      runProjectId: snapshot.runProjectId, runDeploymentEpoch: snapshot.runDeploymentEpoch, runStage: snapshot.runStage, runStatus: snapshot.runStatus,
      runLeaseOwner: snapshot.runLeaseOwner, runAttemptId: snapshot.runAttemptId, memberIds: snapshot.memberIds, invalidatedMemberCount: snapshot.invalidatedMemberCount };
    const project = snapshot.projectIdChecked ? { id: snapshot.projectIdChecked, sourceStorageKey: snapshot.projectSourceStorageKey,
      sourceSizeBytes: snapshot.projectSourceSizeBytes, sourceRevision: snapshot.projectSourceRevision, sourceProbe: snapshot.projectSourceProbe,
      ingestStatus: snapshot.projectIngestStatus, expiresAt: snapshot.projectExpiresAt } : null;
    if (!project || !clip || project.ingestStatus !== "ready" || !project.sourceStorageKey || group.deploymentEpoch !== epoch.epoch || group.generation !== reference.generation ||
      group.runDeploymentEpoch !== epoch.epoch || group.runStage !== "clip_rendering" || !["waiting", "queued"].includes(group.runStatus) ||
      group.runLeaseOwner || group.runAttemptId || !["queued", "running"].includes(group.status) ||
      group.memberIds.length === 0 || group.invalidatedMemberCount !== 0) throw new ClipPreparationError("clip_preparation_input_invalid");
    const sourceRow = snapshot.sourceId ? { role: snapshot.sourceRole, committedAt: snapshot.sourceCommittedAt, byteLength: snapshot.sourceByteLength,
      etag: snapshot.sourceEtag, checksumSha256: snapshot.sourceChecksumSha256, sourceVideoBinding: snapshot.sourceVideoBinding } : null;
    const liveSource = liveSourceOf({ id: project.id, sourceStorageKey: project.sourceStorageKey, sourceSizeBytes: project.sourceSizeBytes, sourceRevision: project.sourceRevision, sourceProbe: project.sourceProbe }, sourceRow);
    if (!liveSource) throw new ClipPreparationError("clip_preparation_input_invalid");
    const probe = liveSource.sourceProbe;
    const configuration: unknown = JSON.parse(group.exportIdentity);
    if (!Array.isArray(configuration) || configuration.length !== 5 || !["automatic", "export"].includes(configuration[0]) ||
      !Number.isSafeInteger(configuration[2]) || configuration[2] < 0 || typeof configuration[3] !== "string" || typeof configuration[4] !== "boolean") throw new ClipPreparationError("clip_preparation_input_invalid");
    const frozen = configuration[0] === "export";
    if ((configuration[1] === null) === frozen || (!frozen && clip.editorRevision !== configuration[2])) throw new ClipPreparationError("clip_preparation_input_invalid");
    const variants: VariantInputRead[] = rows.flatMap(row => row.variantId ? [{ id: row.variantId, clipId: row.variantClipId,
      workflowRunId: row.variantWorkflowRunId, resolution: row.variantResolution, editorRevision: row.variantEditorRevision,
      clipSnapshot: row.variantClipSnapshot, exportId: row.variantExportId }] : []);
    if (variants.length !== group.memberIds.length || variants.some(variant => variant.clipId !== clip.id || variant.workflowRunId !== group.workflowRunId ||
      variant.resolution !== configuration[3] || (variant.editorRevision ?? clip.editorRevision) !== configuration[2] || variant.exportId !== configuration[1])) throw new ClipPreparationError("clip_preparation_input_invalid");
    const document = frozen ? decodeFrozenClipEditorDocument(variants[0]!.clipSnapshot, probe.durationSec) : decodeClipEditorDocumentFromStorage(clip, { durationSec: probe.durationSec, wholeSource: clip.wholeSource });
    const first = frozen ? variants[0]!.clipSnapshot as Record<string, unknown> : clip;
    const wholeSource = first.wholeSource, llmModel = first.llmModel;
    if (typeof wholeSource !== "boolean" || typeof llmModel !== "string" || !llmModel) throw new ClipPreparationError("clip_preparation_input_invalid");
    if (frozen && variants.some(variant => {
      const snapshot = variant.clipSnapshot as Record<string, unknown> | null;
      return !snapshot || snapshot.editorRevision !== configuration[2] || snapshot.wholeSource !== wholeSource || snapshot.llmModel !== llmModel ||
        digest(decodeFrozenClipEditorDocument(snapshot, probe.durationSec)) !== digest(document);
    })) throw new ClipPreparationError("clip_preparation_input_invalid");
    if ((group.status === "running" && group.preparationId === null)) throw new ClipPreparationError("clip_preparation_input_invalid");
    // A linked preparation must already have the deadline frozen by admission, and an unlinked one by render
    // capacity: this transaction never writes it, so it cannot take a render slot or upgrade a shared lock.
    const groupDeadlineAt = groupDeadlineFor(group, clock, options);
    // Speech shares describe the whole analysed range, so they read the source transcript, not the clip's caption slice.
    // The reader reads only the windows a caller asks for; each caller maps malformed speech to its own outcome.
    const live: PreparationLiveFacts = { projectId: project.id, clipId: clip.id, sourceRevision: project.sourceRevision, source: liveSource.source, sourceProbe: probe,
      speech: transcriptSpeechReader(tx, project.id), toolchainFingerprint: this.dependencies.toolchainFingerprint, engineHash: this.dependencies.engineHash };
    return { groupId: group.id, projectId: project.id, clipId: clip.id, groupStatus: group.status, linkedPreparationId: group.preparationId, deploymentEpoch: epoch.epoch, clock, groupDeadlineAt,
      permissionExpiresAt: project.expiresAt ?? undefined, clipPreviewStorageKey: snapshot.previewStorageKey, live,
      edit: { editorRevision: configuration[2] as number, wholeSource, llmModel, document } };
  }

  /** Reuses the same source/editor/export validation without registering any
   * product permission while the proved restore remains fenced. */
  async restoreInputForGroup(tx: Tx, groupId: string, page: ExecutionRestorePage): Promise<ClipPreparationGroupState> {
    await assertExecutionRestorePage(tx,page);
    const group=await tx.renderGroup.findUniqueOrThrow({where:{id:groupId},select:{generation:true,deploymentEpoch:true}});
    if(group.deploymentEpoch!==page.deploymentEpoch)throw new ClipPreparationError("clip_preparation_input_invalid");
    return this.inputForGroupIdentity(tx,{id:groupId,generation:group.generation,deploymentEpoch:group.deploymentEpoch},{readOnly:true});
  }

  /** This service's engine, which a restore filters its candidates by. */
  get engineHash(): string { return this.dependencies.engineHash; }

  private groupNeed(state: ClipPreparationGroupState): PreparationGroupNeed {
    return { projectId: state.projectId, clipId: state.clipId, deploymentEpoch: state.deploymentEpoch, document: state.edit.document, llmModel: state.edit.llmModel };
  }

  /** Whether `row` serves the group under its live facts (§3.1). */
  servesGroup(row: PreparationRowKey, state: ClipPreparationGroupState): Promise<boolean> {
    return preparationServes(row, this.groupNeed(state), state.live);
  }

  /** The sealed input `row`'s key rebuilds to under the live facts of a group's state; null when its live key broke. */
  rebuildInput(row: PreparationRowKey, state: ClipPreparationGroupState): Promise<ClipPreparationInput | null> {
    return rebuildPreparationInput(row, state.live);
  }

  private async admission(tx: Tx, row: ClipPreparation, groupId: string): Promise<ClipPreparationAdmission> {
    await tx.renderGroup.updateMany({ where: { id: groupId, preparationId: null, status: "queued", attemptToken: null, leaseOwner: null }, data: { preparationId: row.id } });
    if ((await tx.renderGroup.findUniqueOrThrow({ where: { id: groupId }, select: { preparationId: true } })).preparationId !== row.id) throw new ClipPreparationError("clip_preparation_input_invalid");
    const kind = row.status === "completed" ? "ready" : ["failed", "superseded"].includes(row.status) ? "failed" : "wait";
    const dispatchIds: string[] = [];
    if (kind === "wait") dispatchIds.push((await appendExecutionDispatch(tx, { deploymentEpoch: row.deploymentEpoch, kind: "operation_driver", subject: { kind: "clip_preparation", id: row.id }, generation: row.generation,
      inputHash: row.inputHash, dueAt: row.retryAt ?? row.createdAt })).reference.dispatchId);
    return { kind, ...(kind === "failed" ? { code: "clip_preparation_failed" as const } : {}), preparationId: row.id, bindingHash: row.bindingHash, dueAt: row.operationDeadlineAt, dispatchIds };
  }

  /**
   * A group already linked to a preparation (§3.4 steps 1-5). Lineage is corruption; an ended row fails
   * before `serves`; an in-flight row whose live key broke waits for its own supersession, with a dedicated
   * idempotent wake so that happens even when its first driver errored; a completed row whose key broke is stale.
   */
  private async linkedAdmission(tx: Tx, state: ClipPreparationGroupState): Promise<ClipPreparationAdmission> {
    const row = await tx.clipPreparation.findUnique({ where: { id: state.linkedPreparationId! } });
    if (!row || row.projectId !== state.projectId || row.clipId !== state.clipId || row.deploymentEpoch !== state.deploymentEpoch) throw new ClipPreparationError("clip_preparation_input_invalid");
    const decision = await linkedPreparationAdmission(row, state.live, () => this.servesGroup(row, state));
    if (decision.kind === "input_invalid") throw new ClipPreparationError("clip_preparation_input_invalid");
    if (decision.kind === "failed") return { kind: "failed", code: decision.code, preparationId: row.id, bindingHash: row.bindingHash, dueAt: row.operationDeadlineAt, dispatchIds: [] };
    const admitted = await this.admission(tx, row, state.groupId);
    if (decision.kind === "admit") return admitted;
    const liveHash = await preparationBindingHash(state.live, rowWindow(row), row.audiogramColor);
    if (!liveHash) throw new ClipPreparationError("clip_preparation_input_invalid");
    // The identity is subject, epoch, generation and wake kind; `dueAt` is immutable, so a repeat appends the same row.
    const wake = await appendExecutionDispatch(tx, { deploymentEpoch: row.deploymentEpoch, kind: "operation_driver", subject: { kind: "clip_preparation", id: row.id }, generation: row.generation,
      inputHash: row.inputHash, dueAt: row.createdAt, wakeKind: stalePreparationWakeKind(liveHash) });
    return { ...admitted, dispatchIds: [...new Set([...admitted.dispatchIds, wake.reference.dispatchId])] };
  }

  /** §3.2: the usable completed row, the exact-key in-flight row, then other covering in-flight rows. Inserts nothing. */
  private async adoptionFor(tx: Tx, state: ClipPreparationGroupState) {
    const need = preparationNeed(state.edit.document, state.edit.llmModel);
    const window = preparationWindow(need, state.live.sourceProbe.durationSec);
    const audiogramColor = preparationAudiogramColor(state.edit.document, state.live.sourceProbe);
    // The group's own window decides whether its input is valid; candidates with malformed speech in theirs only fail to serve.
    const exactBindingHash = await preparationBindingHash(state.live, window, audiogramColor);
    if (!exactBindingHash) throw new ClipPreparationError("clip_preparation_input_invalid");
    const scope = { projectId: state.projectId, clipId: state.clipId, deploymentEpoch: state.deploymentEpoch };
    const inFlight = { status: { in: ["queued", "running"] } };
    const adoption = await selectPreparationAdoption<ClipPreparation>({
      need, exactBindingHash, serves: row => this.servesGroup(row, state),
      onBrokenInvariant: rows => console.warn(JSON.stringify({ level: "error", message: "clip_preparation_current_proxy_ambiguous", clipId: state.clipId, preparationIds: rows.map(row => row.id) })),
      store: {
        // Both filters run before the limit, so rejected history can never hide the usable row.
        completed: async () => state.clipPreviewStorageKey === null ? [] : tx.$queryRaw<ClipPreparation[]>`
          SELECT p.* FROM "ClipPreparation" p
          WHERE p."clipId" = ${state.clipId}::uuid AND p."projectId" = ${state.projectId}::uuid AND p."deploymentEpoch" = ${state.deploymentEpoch}
            AND p."sourceRevision" = ${state.live.sourceRevision} AND p."engineHash" = ${state.live.engineHash} AND p.status = 'completed'
            AND p."readyObjects" #>> '{preview,storageKey}' = ${state.clipPreviewStorageKey}
            AND (p."result" #>> '{layout,reason}') IS DISTINCT FROM 'analysis_unavailable'
          ORDER BY p.id LIMIT 2`,
        exact: bindingHash => tx.clipPreparation.findFirst({ where: { ...scope, bindingHash, ...inFlight } }),
        covering: needed => tx.clipPreparation.findMany({ where: { ...scope, sourceRevision: state.live.sourceRevision, engineHash: state.live.engineHash, ...inFlight,
          windowStartMs: { lte: needed.startMs }, windowEndMs: { gte: needed.endMs } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 8 }),
      },
    });
    return { adoption, window, audiogramColor };
  }

  /** The row a group could adopt in its epoch, never inserting one (restore's link phase). */
  async adoptableForRestore(tx: Tx, state: ClipPreparationGroupState): Promise<ClipPreparation | null> {
    const { adoption } = await this.adoptionFor(tx, state);
    return adoption.kind === "adopt" ? adoption.row : null;
  }

  async admitForGroup(value: ExecutionDispatchReference): Promise<ClipPreparationAdmission> {
    const reference = executionDispatchReferenceSchema.parse(value);
    const prepared = await this.database.$transaction(async tx => {
      const frozen = await this.inputForGroup(tx, reference);
      if (frozen.groupDeadlineAt <= frozen.clock) throw new ClipPreparationError("clip_preparation_input_invalid");
      if (frozen.linkedPreparationId) return { kind: "done" as const, result: await this.linkedAdmission(tx, frozen) };
      const { adoption, window, audiogramColor } = await this.adoptionFor(tx, frozen);
      if (adoption.kind === "adopt") return { kind: "done" as const, result: await this.admission(tx, adoption.row, frozen.groupId) };
      const input = await this.newInput(frozen, window, audiogramColor);
      const key = `projects/${input.projectId}/preparations/${input.preparationId}/${crypto.randomUUID()}.json`;
      await admitMediaCleanupObligations(tx, [{ origin: "clip_preparation_input", cleanupClass: "execution_input", projectId: input.projectId,
        clipId: input.clipId, objectKey: key, notBefore: new Date(frozen.clock.getTime() + deadlineMs + 120_000) }]);
      return { kind: "insert" as const, input, key };
    });
    let result: ClipPreparationAdmission;
    if (prepared.kind === "done") result = prepared.result;
    else {
      const encoded = await encodeClipPreparationInput(prepared.input);
      const key = prepared.key;
      const stored = await this.dependencies.storage.write(key, encoded.bytes);
      if (stored.byteLength !== encoded.byteLength || stored.sha256 !== encoded.sha256 || !/^"[^\r\n"]+"$/.test(stored.etag)) throw new ClipPreparationError("clip_preparation_input_invalid");
      result = await this.database.$transaction(async tx => {
        const fresh = await this.inputForGroup(tx, reference);
        // Linked meanwhile: follow the linked rules. The R2 object stays ordinary cleanup work.
        if (fresh.linkedPreparationId) return this.linkedAdmission(tx, fresh);
        const { adoption, window, audiogramColor } = await this.adoptionFor(tx, fresh);
        if (adoption.kind === "adopt") return this.admission(tx, adoption.row, fresh.groupId);
        const input = await this.newInput(fresh, window, audiogramColor);
        if (input.bindingHash !== prepared.input.bindingHash || input.preparationId !== prepared.input.preparationId) throw new ClipPreparationError("clip_preparation_input_invalid");
        const deadline = new Date(Math.min(fresh.clock.getTime() + deadlineMs, fresh.groupDeadlineAt.getTime()));
        if (deadline <= fresh.clock) throw new ClipPreparationError("clip_preparation_input_invalid");
        await lockPlannedExecutionObject(tx, { origin: "clip_preparation_input", storageKey: key });
        const row = await tx.clipPreparation.create({ data: {
          id: input.preparationId, projectId: input.projectId, clipId: input.clipId, sourceRevision: input.sourceRevision,
          windowStartMs: input.window.startMs, windowEndMs: input.window.endMs, audiogramColor: input.audiogramColor,
          bindingHash: input.bindingHash, engineHash: input.engineHash, inputHash: clipPreparationExecutionInputHash(input.preparationId, input.bindingHash),
          inputStorageKey: key, inputEtag: stored.etag, inputByteLength: BigInt(stored.byteLength), inputChecksumSha256: stored.sha256,
          deploymentEpoch: fresh.deploymentEpoch, createdAt: fresh.clock, operationDeadlineAt: deadline,
        } });
        await tx.mediaCleanupObligation.updateMany({ where: { origin: "clip_preparation_input", cleanupClass: "execution_input", objectKey: row.inputStorageKey, completedAt: null },
          data: { nextAttemptAt: new Date(row.operationDeadlineAt.getTime() + 120_000) } });
        return this.admission(tx, row, fresh.groupId);
      });
    }
    try { await this.dependencies.register(result.dispatchIds); }
    catch(error) { if(error instanceof ExecutionDispatchPendingError)throw error; throw new ClipPreparationError("clip_preparation_unavailable", result.preparationId); }
    return result;
  }

  private async newInput(state: ClipPreparationGroupState, window: { startMs: number; endMs: number }, audiogramColor: string | null): Promise<ClipPreparationInput> {
    const preparationId = clipPreparationAdmissionId(state.deploymentEpoch, state.groupId), base = await preparationKey(state.live, window, audiogramColor);
    if (!base) throw new ClipPreparationError("clip_preparation_input_invalid");
    return { ...base, preparationId, bindingHash: await clipPreparationBinding({ ...base, preparationId }) };
  }

  private async lockPreparation(tx: Tx, reference: ExecutionDispatchReference) {
    if (reference.subject.kind !== "clip_preparation" || !["operation_driver", "modal_execution"].includes(reference.kind)) return null;
    const parsed = executionDispatchReferenceSchema.safeParse(reference);
    if (!parsed.success || JSON.stringify(parsed.data) !== JSON.stringify(reference)) return null;
    // Dispatch subjects are generic strings; this domain alone requires a UUID.
    if (!clipPreparationInputFields.shape.preparationId.safeParse(reference.subject.id).success) return null;
    const [initial] = await tx.$queryRaw<Array<Pick<ClipPreparation, "id" | "projectId" | "clipId" | "inputHash" | "generation" | "deploymentEpoch"> & { workspaceId: string; currentEpoch: number; wakeKind: string | null }>>`
      SELECT preparation.id, preparation."projectId", preparation."clipId", preparation."inputHash", preparation.generation, preparation."deploymentEpoch", project."workspaceId", epoch.epoch AS "currentEpoch"
        , dispatch."wakeKind"
      FROM "ClipPreparation" preparation JOIN "Project" project ON project.id = preparation."projectId"
      JOIN "ExecutionDispatch" dispatch ON dispatch.id = ${reference.dispatchId}::uuid
        AND dispatch.kind = ${reference.kind} AND dispatch."subjectKind" = 'clip_preparation'
        AND dispatch."subjectId" = ${reference.subject.id} AND dispatch."generation" = ${reference.generation}
        AND dispatch."deploymentEpoch" = ${reference.deploymentEpoch} AND dispatch."inputHash" = ${reference.inputHash}
      CROSS JOIN "ExecutionEpoch" epoch WHERE preparation.id = ${reference.subject.id}::uuid AND epoch.id = 1`;
    if (!initial || reference.deploymentEpoch !== initial.currentEpoch) return null;
    if (initial.inputHash !== reference.inputHash || initial.generation !== reference.generation || initial.deploymentEpoch !== reference.deploymentEpoch) return null;
    // No usage, Project or parent mutation occurs in a preparation command.
    // Shared locks still conflict with billing, admission, source replacement
    // and cancellation writers; only this preparation and its Clip are mutable.
    // Protect Project deletion without blocking its event-counter updates.
    await lockWorkspaceUsage(tx, initial.workspaceId, "shared");
    await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${initial.projectId}, 0)) IS NULL AS locked`;
    await lockClipPreparations(tx, initial.clipId);
    const [job] = await tx.$queryRaw<ClipPreparation[]>`
      WITH project_lock AS MATERIALIZED (
        SELECT id FROM "Project" WHERE id = ${initial.projectId}::uuid FOR KEY SHARE
      )
      SELECT preparation.* FROM "ClipPreparation" preparation JOIN project_lock project ON project.id = preparation."projectId"
      WHERE preparation.id = ${initial.id}::uuid FOR UPDATE OF preparation`;
    if (!job || job.inputHash !== reference.inputHash || job.generation !== reference.generation || job.deploymentEpoch !== reference.deploymentEpoch) return null;
    return { job, record: { wakeKind: initial.wakeKind } };
  }

  /**
   * The one completion authority of a preparation command: is its analysis still wanted, and is its
   * live key still its own? Its key is rebuilt from live Project, source and transcript state plus the
   * row, so it needs neither a render group nor a stored copy of the input. A document edit is not a fact it
   * reads. Lock order: the candidate runs FOR SHARE (ordered by id), then the Clip FOR UPDATE.
   * Candidates are only runs that are not cancelled or failed, so a long history of
   * ended runs cannot hide a surviving one. Live facts, including each locked run's
   * status, are read afterwards in their own statements (the READ COMMITTED rule in
   * inputForGroupIdentity), so a cancellation that won a lock wait is seen. When every
   * locked candidate ended while we waited, search again (bounded) before concluding
   * that no eligible run exists. Earlier rounds' shared run locks stay held until the
   * transaction ends; that only delays writers of runs that are already ended.
   * Transcript writers take the exclusive project advisory lock (the STT executor does), so the
   * transcript read below never interleaves with a replacement.
   */
  private async liveInput(tx: Tx, job: ClipPreparation): Promise<{ input: ClipPreparationInput; permissionExpiresAt?: Date } | null> {
    for (let round = 0; round < FENCE_RUN_ROUNDS; round++) {
      const candidates = await tx.$queryRaw<Array<{ id: string }>>(eligibleAdmittingRunsSql(job));
      if (candidates.length === 0) return null;
      const runIds = Prisma.join(candidates.map(run => Prisma.sql`${run.id}::uuid`));
      await tx.$queryRaw`SELECT id FROM "WorkflowRun" WHERE id IN (${runIds}) ORDER BY id FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "Clip" WHERE id = ${job.clipId}::uuid FOR UPDATE`;
      const [live] = await tx.$queryRaw<Array<{
        sourceRevision: number; ingestStatus: Project["ingestStatus"]; sourceStorageKey: string | null; sourceSizeBytes: bigint | null; sourceProbe: Project["sourceProbe"]; expiresAt: Date | null;
        workspaceActive: boolean; sourceRole: ExecutionArtifact["role"] | null; sourceCommittedAt: Date | null; sourceByteLength: bigint | null;
        sourceEtag: string | null; sourceChecksumSha256: string | null; sourceVideoBinding: ExecutionArtifact["sourceVideoBinding"]; clipExists: boolean; runStatuses: string[] | null;
      }>>`
        WITH clock AS MATERIALIZED (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now)
        SELECT p."sourceRevision", p."ingestStatus", p."sourceStorageKey", p."sourceSizeBytes", p."sourceProbe", p."expiresAt",
          EXISTS (SELECT 1 FROM "Workspace" workspace WHERE workspace.id = p."workspaceId" AND workspace.status = 'active') AS "workspaceActive",
          source.role AS "sourceRole", source."committedAt" AS "sourceCommittedAt", source."byteLength" AS "sourceByteLength",
          source.etag AS "sourceEtag", source."checksumSha256" AS "sourceChecksumSha256", source."sourceVideoBinding",
          EXISTS (SELECT 1 FROM "Clip" c WHERE c.id = ${job.clipId}::uuid AND c."projectId" = p.id) AS "clipExists",
          (SELECT array_agg(run.status) FROM "WorkflowRun" run WHERE run.id IN (${runIds}) AND EXISTS (
            SELECT 1 FROM "RenderGroup" g WHERE g."workflowRunId" = run.id AND g."preparationId" = ${job.id}::uuid AND g."deploymentEpoch" = ${job.deploymentEpoch})) AS "runStatuses"
        FROM clock JOIN "Project" p ON p.id = ${job.projectId}::uuid AND ${accessibleProjectSql("p", Prisma.sql`clock.now`)}
        LEFT JOIN "ExecutionArtifact" source ON source."storageKey" = p."sourceStorageKey"`;
      const runStatuses = live?.runStatuses ?? [];
      // Every candidate ended while the lock waited: the next page may hold a survivor.
      if (live && !runStatuses.some(status => !RUN_ENDED_STATUSES.has(status))) continue;
      let facts: PreparationLiveFacts | null = null;
      if (live) {
        const source = liveSourceOf({ id: job.projectId, sourceStorageKey: live.sourceStorageKey, sourceSizeBytes: live.sourceSizeBytes, sourceRevision: live.sourceRevision, sourceProbe: live.sourceProbe },
          { role: live.sourceRole, committedAt: live.sourceCommittedAt, byteLength: live.sourceByteLength, etag: live.sourceEtag, checksumSha256: live.sourceChecksumSha256, sourceVideoBinding: live.sourceVideoBinding });
        // Malformed speech in the row's window rebuilds to null, so the job is superseded.
        if (source) facts = { projectId: job.projectId, clipId: job.clipId, sourceRevision: live.sourceRevision, source: source.source, sourceProbe: source.sourceProbe,
          speech: transcriptSpeechReader(tx, job.projectId), toolchainFingerprint: this.dependencies.toolchainFingerprint, engineHash: this.dependencies.engineHash };
      }
      const input = await preparationLiveInput({ job: rowKey(job), clipInProject: live?.clipExists ?? false, runStatuses,
        project: live ? { ingestReady: live.ingestStatus === "ready", workspaceActive: live.workspaceActive, live: facts } : null });
      return input ? { input, permissionExpiresAt: live!.expiresAt ?? undefined } : null;
    }
    return null;
  }

  /** Plain reads in `failPreparation`'s own transaction: whether a group's failed admission still stands (§3.4). */
  async unusableWithinTransaction(tx: Tx, preparationId: string): Promise<boolean> {
    const row = await tx.clipPreparation.findUnique({ where: { id: preparationId } });
    if (!row) return false;
    const live = row.status === "completed" ? await this.readLiveFacts(tx, row.projectId, row.clipId) : null;
    return preparationUnusable({ ...rowKey(row), status: row.status }, live);
  }

  /** Live source, probe and a transcript speech reader from plain reads; null when the project's source is not a valid ready one.
   * The caller's rebuild reads speech only over the row's own window, and malformed speech there makes the row unusable. */
  private async readLiveFacts(tx: Tx, projectId: string, clipId: string): Promise<PreparationLiveFacts | null> {
    const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true, sourceStorageKey: true, sourceSizeBytes: true, sourceRevision: true, sourceProbe: true, ingestStatus: true } });
    if (!project || project.ingestStatus !== "ready" || !project.sourceStorageKey) return null;
    const artifact = await tx.executionArtifact.findUnique({ where: { storageKey: project.sourceStorageKey } });
    const source = liveSourceOf(project, artifact);
    return source ? { projectId, clipId, sourceRevision: project.sourceRevision, source: source.source, sourceProbe: source.sourceProbe, speech: transcriptSpeechReader(tx, projectId),
      toolchainFingerprint: this.dependencies.toolchainFingerprint, engineHash: this.dependencies.engineHash } : null;
  }

  private async revoke(tx: Tx, job: ClipPreparation, clock: Date, code: string) {
    if (!job.attemptToken) return;
    await tx.$queryRaw`SELECT "attemptToken" FROM "ExecutionAttempt" WHERE "attemptToken" = ${job.attemptToken}::uuid FOR UPDATE`;
    await tx.executionAttempt.updateMany({ where: { attemptToken: job.attemptToken, deploymentEpoch: job.deploymentEpoch, generation: job.generation, inputHash: job.inputHash,
      status: { in: ["admitted", "running"] } }, data: { status: "superseded", revokedAt: clock, finishedAt: clock, failureCode: code } });
  }

  private async wakeGroups(tx: Tx, job: ClipPreparation, after?: string): Promise<string[]> {
    const groups = await tx.renderGroup.findMany({ where: { preparationId: job.id, deploymentEpoch: job.deploymentEpoch, status: { in: ["queued", "running"] }, ...(after ? { id: { gt: after } } : {}) },
      orderBy: { id: "asc" }, take: 101 });
    const page = groups.slice(0, 100);
    const bases = await tx.executionDispatch.findMany({ where: { deploymentEpoch: job.deploymentEpoch, kind: "operation_driver", subjectKind: "render_group", subjectId: { in: page.map(group => group.id) },
      wakeKind: null, deadlineKind: null }, select: { subjectId: true, generation: true, inputHash: true } });
    const byGroup = new Map(bases.map(base => [`${base.subjectId}:${base.generation}`, base]));
    const rows = await appendExecutionDispatches(tx, page.flatMap(group => {
      const base = byGroup.get(`${group.id}:${group.generation}`);
      if (!base) throw new ClipPreparationError("clip_preparation_unavailable", job.id);
      return [{ deploymentEpoch: group.deploymentEpoch, kind: "operation_driver" as const, subject: { kind: "render_group" as const, id: group.id }, generation: group.generation,
        inputHash: base.inputHash, dueAt: job.completedAt ?? job.createdAt, wakeKind: "preparation_outcome" }];
    }));
    const ids = rows.map(row => row.reference.dispatchId);
    if (groups.length > 100) ids.push((await appendExecutionDispatch(tx, { deploymentEpoch: job.deploymentEpoch, kind: "operation_driver", subject: { kind: "clip_preparation", id: job.id }, generation: job.generation,
      inputHash: job.inputHash, dueAt: job.completedAt ?? job.createdAt, wakeKind: `groups_${groups[99]!.id.replaceAll("-", "")}` })).reference.dispatchId);
    return ids;
  }

  async prepareExecution(value: ExecutionDispatchReference): Promise<ClipPreparationExecution> {
    const reference = executionDispatchReferenceSchema.parse(value);
    const result = await this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT epoch FROM "ExecutionEpoch" WHERE id = 1 FOR SHARE`;
      const state = reference.kind === "operation_driver" ? await this.lockPreparation(tx, reference) : null;
      if (!state) return { kind: "superseded" as const, dispatchIds: [] };
      const { job, record } = state;
      if (["completed", "failed", "superseded"].includes(job.status)) {
        const cursor = /^groups_([a-f0-9]{32})$/.exec(record.wakeKind ?? "")?.[1];
        const after = cursor ? `${cursor.slice(0, 8)}-${cursor.slice(8, 12)}-${cursor.slice(12, 16)}-${cursor.slice(16, 20)}-${cursor.slice(20)}` : undefined;
        return { kind: "terminal" as const, dispatchIds: await this.wakeGroups(tx, job, after) };
      }
      const input = await this.liveInput(tx, job), clock = await now(tx);
      if (!input) {
        await this.revoke(tx, job, clock, "clip_preparation_superseded");
        const ended = await tx.clipPreparation.update({ where: { id: job.id }, data: { status: "superseded", executorOwner: null, leaseExpiresAt: null, completedAt: clock, errorCode: "clip_preparation_superseded" } });
        return { kind: "superseded" as const, dispatchIds: await this.wakeGroups(tx, ended) };
      }
      if (job.operationDeadlineAt <= clock) return { kind: "terminal" as const, dispatchIds: (await this.finishFailure(tx, job, clock, "clip_preparation_deadline", false)).dispatchIds };
      if (job.retryAt && job.retryAt > clock) return { kind: "sleep" as const, dueAt: job.retryAt, dispatchIds: [] };
      const attemptToken = job.attemptToken ?? crypto.randomUUID();
      const native = await appendExecutionDispatch(tx, { deploymentEpoch: job.deploymentEpoch, kind: "modal_execution", subject: { kind: "clip_preparation", id: job.id }, generation: job.generation,
        inputHash: job.inputHash, dueAt: job.retryAt ?? job.createdAt });
      await tx.executionAttempt.upsert({ where: { attemptToken }, update: {}, create: { attemptToken, dispatchId: native.reference.dispatchId, deploymentEpoch: job.deploymentEpoch,
        generation: job.generation, inputHash: job.inputHash, functionName: "prepare_clip", operationDeadlineAt: job.operationDeadlineAt, inputStorageKey: job.inputStorageKey,
        inputEtag: job.inputEtag, inputByteLength: job.inputByteLength, inputChecksumSha256: job.inputChecksumSha256 } });
      if (!job.attemptToken) await tx.clipPreparation.update({ where: { id: job.id }, data: { attemptToken } });
      const until = job.leaseExpiresAt ?? job.operationDeadlineAt, kind = job.leaseExpiresAt ? "lease" as const : "operation" as const;
      const watchdog = await appendExecutionDispatch(tx, { deploymentEpoch: job.deploymentEpoch, kind: "operation_driver", subject: { kind: "clip_preparation", id: job.id }, generation: job.generation,
        inputHash: job.inputHash, dueAt: until, deadlineKind: kind, observedDeadlineAt: until });
      return { kind: "waiting" as const, deadline: { reference: native.reference, attemptToken, kind, observedDeadlineAt: until.toISOString() }, deliveryId: watchdog.reference.dispatchId,
        dispatchIds: [watchdog.reference.dispatchId, native.reference.dispatchId] };
    });
    // The driver confirms a waiting job's watchdog and then starts it, without a client while Modal answers.
    if (result.kind !== "waiting") await this.dependencies.register(result.dispatchIds);
    return result;
  }

  async lockExecution(tx: Tx, reference: ExecutionDispatchReference, attemptToken: string): Promise<ExecutorDomainLock<ClipPreparationExecutionReference>> {
    const state = reference.kind === "modal_execution" ? await this.lockPreparation(tx, reference) : null;
    if (!state || state.job.attemptToken !== attemptToken) return { kind: "terminal", disposition: { disposition: "superseded" } };
    const { job } = state;
    if (["completed", "failed", "superseded"].includes(job.status)) return { kind: "terminal", disposition: job.status === "failed" ? { disposition: "failed", failureCode: job.errorCode ?? "clip_preparation_failed" }
      : { disposition: job.status === "completed" ? "completed" : "superseded" }, dispatchIds: await this.wakeGroups(tx, job) };
    const input = await this.liveInput(tx, job);
    if (!input) {
      const clock = await now(tx);
      await this.revoke(tx, job, clock, "clip_preparation_superseded");
      const ended = await tx.clipPreparation.update({ where: { id: job.id }, data: { status: "superseded", executorOwner: null, leaseExpiresAt: null, completedAt: clock, errorCode: "clip_preparation_superseded" } });
      return { kind: "terminal", disposition: { disposition: "superseded" }, dispatchIds: await this.wakeGroups(tx, ended) };
    }
    return { kind: "current", ref: { id: job.id, attemptToken, input: input.input, job, permissionExpiresAt: input.permissionExpiresAt } };
  }

  private async owned(tx: Tx, ref: ClipPreparationExecutionReference, context: Omit<ExecutorMutationContext, "now">) {
    const clock = await now(tx);
    const job = ref.job;
    if (job.id !== ref.id || job.status !== "running" || job.attemptToken !== context.attemptToken || job.executorOwner !== context.owner ||
      job.generation !== context.reference.generation || job.deploymentEpoch !== context.reference.deploymentEpoch || job.inputHash !== context.reference.inputHash ||
      !job.leaseExpiresAt || job.leaseExpiresAt <= clock || job.operationDeadlineAt <= clock ||
      ref.attemptToken !== context.attemptToken || context.functionName !== "prepare_clip" || context.reference.subject.kind !== "clip_preparation" || context.reference.subject.id !== ref.id ||
      ref.input.preparationId !== job.id || ref.input.bindingHash !== job.bindingHash) throw new ClipPreparationError("clip_preparation_input_invalid");
    return { job, clock };
  }

  async acquireExecution(tx: Tx, ref: ClipPreparationExecutionReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> {
    const clock = await now(tx), job = await tx.clipPreparation.findUniqueOrThrow({ where: { id: ref.id } });
    if (job.status !== "queued" || job.executorOwner || job.attemptToken !== context.attemptToken || job.chargedAttempts >= 3 || context.functionName !== "prepare_clip" ||
      job.operationDeadlineAt <= clock || job.operationDeadlineAt.getTime() !== context.operationDeadlineAt.getTime() || (job.retryAt && job.retryAt > clock) ||
      context.leaseExpiresAt <= clock || context.leaseExpiresAt > job.operationDeadlineAt) throw new ClipPreparationError("clip_preparation_input_invalid");
    await tx.clipPreparation.update({ where: { id: job.id }, data: { status: "running", executorOwner: context.owner, leaseExpiresAt: context.leaseExpiresAt, errorCode: null } });
    const wake = await appendExecutionDispatch(tx, { deploymentEpoch: job.deploymentEpoch, kind: "operation_driver", subject: { kind: "clip_preparation", id: job.id }, generation: job.generation,
      inputHash: job.inputHash, dueAt: clock, wakeKind: "preparation_acquired", deadlineKind: "lease", observedDeadlineAt: context.leaseExpiresAt });
    return { dispatchIds: [wake.reference.dispatchId] };
  }
  async renewExecution(tx: Tx, ref: ClipPreparationExecutionReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> {
    await this.owned(tx, ref, context);
    await tx.clipPreparation.update({ where: { id: ref.id }, data: { leaseExpiresAt: context.leaseExpiresAt } });
    return undefined;
  }
  async startExecution(tx: Tx, ref: ClipPreparationExecutionReference, context: ExecutorMutationContext): Promise<ExecutorMutationResult> {
    const { job } = await this.owned(tx, ref, context);
    if (job.chargedAttempts >= 3) throw new ClipPreparationError("clip_preparation_input_invalid");
    await tx.clipPreparation.update({ where: { id: job.id }, data: { chargedAttempts: { increment: 1 } } });
    return undefined;
  }
  async progressExecution(tx: Tx, ref: ClipPreparationExecutionReference, context: ExecutorMutationContext, _progress: ExecutorProgressInput): Promise<ExecutorMutationResult> {
    await this.owned(tx, ref, context); return undefined;
  }

  private async finishFailure(tx: Tx, job: ClipPreparation, clock: Date, code: string, retryable: boolean): Promise<{ dispatchIds: string[] }> {
    const uncharged = clipPreparationUnchargedAttempts(job);
    const retry = retryable && job.chargedAttempts < 3 && uncharged < CLIP_PREPARATION_MAX_UNCHARGED_ATTEMPTS && clock < job.operationDeadlineAt;
    await this.revoke(tx, job, clock, code);
    const ended = await tx.clipPreparation.update({ where: { id: job.id }, data: { status: retry ? "queued" : "failed", generation: retry ? { increment: 1 } : undefined,
      attemptToken: retry ? null : job.attemptToken, executorOwner: null, leaseExpiresAt: null, result: Prisma.DbNull, errorCode: code,
      retryAt: retry ? new Date(Math.min(job.operationDeadlineAt.getTime(), clock.getTime() + clipPreparationRetryDelayMs(job))) : null, completedAt: retry ? null : clock } });
    if (!retry) return { dispatchIds: await this.wakeGroups(tx, ended) };
    const registration = await appendExecutionDispatch(tx, { deploymentEpoch: ended.deploymentEpoch, kind: "operation_driver", subject: { kind: "clip_preparation", id: ended.id }, generation: ended.generation,
      inputHash: ended.inputHash, dueAt: ended.retryAt! });
    return { dispatchIds: [registration.reference.dispatchId] };
  }
  async failExecution(tx: Tx, ref: ClipPreparationExecutionReference, context: ExecutorMutationContext, failure: ExecutorFailureInput): Promise<ExecutorMutationResult> {
    const { job, clock } = await this.owned(tx, ref, context); return this.finishFailure(tx, job, clock, failure.failureCode, failure.retryable);
  }
  async releaseExecution(tx: Tx, ref: ClipPreparationExecutionReference, context: ExecutorMutationContext, release: ExecutorReleaseInput): Promise<ExecutorMutationResult> {
    const { job, clock } = await this.owned(tx, ref, context); return this.finishFailure(tx, job, clock, `clip_preparation_${release.reason}`, release.reason !== "cancelled");
  }
  async expireExecution(tx: Tx, reference: ExecutionDispatchReference, attemptToken: string, observation: ExecutorExpiryObservation): Promise<ExecutorExpiryResult> {
    const locked = await this.lockExecution(tx, reference, attemptToken);
    if (locked.kind === "terminal") return { kind: locked.disposition.disposition === "superseded" ? "superseded" : "terminal", dispatchIds: locked.dispatchIds };
    const job = await tx.clipPreparation.findUniqueOrThrow({ where: { id: locked.ref.id } }), clock = await now(tx);
    const due = observation.kind === "lease" ? job.leaseExpiresAt : job.operationDeadlineAt;
    if (!due || due.getTime() !== observation.observedDeadlineAt.getTime()) return { kind: "sleep", dueAt: new Date(Math.min(job.leaseExpiresAt?.getTime() ?? Infinity, job.operationDeadlineAt.getTime())) };
    if (due > clock) return { kind: "sleep", dueAt: due };
    return { kind: "expired", dispatchIds: (await this.finishFailure(tx, job, clock, "clip_preparation_deadline", observation.kind === "lease")).dispatchIds };
  }


  private object(row: ExecutionArtifact): ClipPreparationObject {
    if (!row.committedAt || !row.etag || !row.checksumSha256 || row.byteLength === null) throw new ClipPreparationError("clip_preparation_input_invalid");
    return { storageKey: row.storageKey, etag: row.etag, byteLength: Number(row.byteLength), sha256: row.checksumSha256 };
  }

  private async ready(tx: Tx, job: ClipPreparation, result: ClipPreparationResult, current?: { artifact: ClipPreparationArtifactCommit; clock: Date }) {
    if (!job.attemptToken) throw new ClipPreparationError("clip_preparation_input_invalid");
    const attempt = await tx.executionAttempt.findUniqueOrThrow({ where: { attemptToken: job.attemptToken }, select: { owner: true } });
    if (!attempt.owner) throw new ClipPreparationError("clip_preparation_input_invalid");
    const rows = await tx.executionArtifact.findMany({ where: { attemptToken: job.attemptToken, owner: attempt.owner, bindingHash: job.bindingHash,
      role: { in: ["clip_preview", "preview_peaks", "layout_evidence"] } } });
    if (current) {
      const row = rows.find(row => row.id === current.artifact.artifactId);
      if (!row) throw new ClipPreparationError("clip_preparation_input_invalid");
      Object.assign(row, { committedAt: current.clock, byteLength: current.artifact.byteLength, checksumSha256: current.artifact.sha256, etag: current.artifact.etag });
    }
    const preview = rows.find(row => row.id === result.preview.artifactId && row.role === "clip_preview");
    const peaksId = result.peaks.state === "ready" ? result.peaks.artifactId : null;
    const peaks = peaksId ? rows.find(row => row.id === peaksId && row.role === "preview_peaks") : null;
    const manifest = rows.find(row => row.role === "layout_evidence");
    if (!preview?.committedAt || !manifest?.committedAt || (peaksId && !peaks?.committedAt)) return null;
    if (preview.contentType !== "video/mp4" || manifest.contentType !== "application/json" || (peaks && (peaks.contentType !== "application/json" || peaks.storageKey !== derivePeaksStorageKey(preview.storageKey)))) throw new ClipPreparationError("clip_preparation_input_invalid");
    return { preview: this.object(preview), peaks: peaks ? this.object(peaks) : null, manifest: this.object(manifest) };
  }

  async commitArtifactExecution(tx: Tx, ref: ClipPreparationExecutionReference, context: ExecutorMutationContext, artifact: ClipPreparationArtifactCommit): Promise<ExecutorMutationResult> {
    const { job, clock } = await this.owned(tx, ref, context);
    if (artifact.bindingHash !== job.bindingHash || !["clip_preview", "preview_peaks", "layout_evidence"].includes(artifact.role)) throw new ClipPreparationError("clip_preparation_input_invalid");
    const result = artifact.role === "layout_evidence" ? validateClipPreparationManifest(ref.input, artifact.result) : job.result === null ? null : validateClipPreparationManifest(ref.input, job.result as ClipPreparationResult);
    if (!result) return undefined;
    if (artifact.role === "layout_evidence") await tx.clipPreparation.update({ where: { id: job.id }, data: { result: result as Prisma.InputJsonValue } });
    const ready = await this.ready(tx, job, result, { artifact, clock });
    if (!ready) return undefined;
    const clip = await tx.clip.findUniqueOrThrow({ where: { id: job.clipId } });
    let liveDocument = null;
    try { liveDocument = decodeClipEditorDocumentFromStorage(clip, { durationSec: ref.input.sourceProbe.durationSec, wholeSource: clip.wholeSource }); }
    catch { /* A frozen export can finish without replacing corrupt/newer live editor state. */ }
    // The proxy publishes when its window strictly contains the live document's effective window (and its baked
    // colour is the live one); evidence publishes by coverage of the live window.
    const publish = preparationPublication(clip, ref.input, result, liveDocument);
    if (publish.preview || publish.evidence) {
      await tx.clip.update({ where: { id: clip.id }, data: {
        ...(publish.preview ? { previewStorageKey: ready.preview.storageKey, previewStartSec: result.preview.startSec, previewDurationSec: result.preview.durationSec } : {}),
        ...(publish.evidence ? { layoutEvidence: result.layout as Prisma.InputJsonValue } : {}) } });
    }
    const completed = await tx.clipPreparation.update({ where: { id: job.id }, data: { status: "completed", completedAt: clock, executorOwner: null, leaseExpiresAt: null,
      errorCode: null, retryAt: null, result: result as Prisma.InputJsonValue, readyObjects: clipPreparationReadyObjectsSchema.parse({ preview: ready.preview, peaks: ready.peaks, manifest: ready.manifest }) as Prisma.InputJsonValue } });
    return { dispatchIds: await this.wakeGroups(tx, completed) };
  }

  /** Kept inside the current command scope; only private object references and
   * metadata leave the Workflow handler, never this layout/caption payload. A
   * preparation that no longer serves the group (its live key broke after admission
   * returned ready) is not ready: the caller retries and reaches the linked rules. */
  async readReadyForGroup(reference: ExecutionDispatchReference): Promise<ReadyClipPreparation | null> {
    return this.database.$transaction(async tx => {
      const state = await this.inputForGroup(tx, executionDispatchReferenceSchema.parse(reference));
      if (!state.linkedPreparationId) return null;
      const job = await tx.clipPreparation.findUnique({ where: { id: state.linkedPreparationId } });
      // Malformed speech in the linked row's window refuses the group whatever the row's status, as a whole-transcript check did.
      if (job && await state.live.speech(rowWindow(job)) === null) throw new ClipPreparationError("clip_preparation_input_invalid");
      if (!job || job.status !== "completed" || job.result === null) return null;
      if (job.projectId !== state.projectId || job.clipId !== state.clipId || job.deploymentEpoch !== state.deploymentEpoch) throw new ClipPreparationError("clip_preparation_input_invalid");
      const preparation = await this.servesGroup(job, state) ? await this.rebuildInput(job, state) : null;
      if (!preparation) return null;
      const result = validateClipPreparationManifest(preparation, job.result as ClipPreparationResult);
      const objects = clipPreparationReadyObjectsSchema.safeParse(job.readyObjects);
      if (!objects.success || (result.peaks.state === "ready") !== (objects.data.peaks !== null)) throw new ClipPreparationError("clip_preparation_input_invalid");
      return { preparationId: job.id, bindingHash: job.bindingHash, preparation, edit: state.edit, result };
    });
  }

  /** Consume only the input freshly validated by lockExecution in this same
   * authority transaction. No capsule/provider I/O or second authority lookup. */
  async workInputWithinAuthority(tx: Tx, authority: ExecutorLiveAuthority, ref: ClipPreparationExecutionReference) {
    const fence = authority.fence;
    await this.owned(tx, ref, { ...fence, reference: fence.reference, leaseExpiresAt: authority.leaseExpiresAt,
      operationDeadlineAt: authority.operationDeadlineAt, functionName: authority.functionName });
    return { inputHash: fence.reference.inputHash, source: ref.input.source, permissionExpiresAt: ref.permissionExpiresAt, outputs: [
      { role: "clip_preview" as const, bindingHash: ref.input.bindingHash, contentType: "video/mp4", maxBytes: 512 * 1024 ** 2 },
      { role: "preview_peaks" as const, bindingHash: ref.input.bindingHash, contentType: "application/json", maxBytes: 256 * 1024 },
      { role: "layout_evidence" as const, bindingHash: ref.input.bindingHash, contentType: "application/json", maxBytes: 1024 ** 2 },
    ] };
  }
}
