import { Prisma, type ClipSelectionWindow, type PrismaClient, type Transcript } from "@prisma/client";
import { executionDispatchReferenceSchema, type ExecutionDispatchReference } from "@narriflow/validators/execution";
import { appendExecutionDispatch, appendStableExecutionDispatch, readExecutionDispatch } from "./execution-dispatch";
import { lockWorkspaceUsage } from "./processing-usage";
import { accessibleProjectWhere } from "./project-access";
import { workflowRunExecutionInputHash } from "./workflow-execution-input";
import { admitMediaCleanupObligations } from "./media-cleanup";
import { lockPlannedExecutionObject } from "./execution-object-cleanup";
import { databaseNow } from "./execution-clock";
import { sha256Hex } from "./execution-hash";
import { CLIP_SELECTION_MAX_PROPOSER_ROWS } from "@narriflow/validators";
import { DATABASE_CLIENT_WAIT_MS } from "@narriflow/db/client";

type Tx = Prisma.TransactionClient;
const CAPACITY_LOCK = "provider_capacity:openai:clip_selection";
export const CLIP_SELECTION_CAPACITY_WAIT = "selection_capacity_wait";

export interface ClipSelectionObjectReference {
  storageKey: string;
  etag: string;
  sha256: string;
  byteLength: number;
}
export interface ClipSelectionWindowAttempt {
  reference: ExecutionDispatchReference;
  token: string;
  owner: string;
}
export type ClipSelectionWindowAdmission =
  | { kind: "acquired"; attempt: ClipSelectionWindowAttempt; input: ClipSelectionObjectReference; windowIndex: number; operationDeadlineAt: Date; leaseExpiresAt: Date; dispatchIds: string[] }
  | { kind: "wait"; dueAt: Date; dispatchIds: string[] }
  | { kind: "completed" | "failed" | "cancelled" | "superseded"; dispatchIds: string[] };
export type ClipSelectionWindowSettlement = { kind: "completed" | "retried" | "failed" | "cancelled" | "superseded"; dispatchIds: string[] };
/** `attempt` counts paid calls for this row, this one included. */
export type ClipSelectionWindowStart = { kind: "started"; attempt: number; now: Date; leaseExpiresAt: Date; operationDeadlineAt: Date }
  | { kind: "already_started"; now: Date; leaseExpiresAt: Date; operationDeadlineAt: Date }
  /** Nothing was written, so the attempt is not charged. */
  | Extract<ClipSelectionStartBudget, { kind: "insufficient_time" }> | { kind: "superseded" };

export type ClipSelectionRole = "proposer" | "editor";
/** A dead editor holds its capacity slot until its lease ends, so the lease is short: editor calls took
 * 33 s at p50 and 105 s at p99 (2026-12-13), well inside the 150 s call. */
const EDITOR_LEASE_MS = 240_000, EDITOR_ATTEMPTS = 3;
const PROPOSER_LEASE_MS = 220_000, PROPOSER_ATTEMPTS = 3;
/** Uncharged attempts of one row that a dead instance's retry replaces at once. A row that keeps killing its isolate
 * before its paid call then waits out each lease, so it cannot do it every few seconds until its deadline. */
const UNCHARGED_FAST_RECOVERIES = 5;
/** A row's queue-plus-execution bound from its creation (2026-12-14 overload). One proposer holds a slot
 * ~110 s (a ~95 s call plus admit, start and settle); 65 of them drain in ~10 min at 12 slots, so 60 min
 * covers ~6× that backlog queued ahead of a row. Editors are created after their run's proposers end;
 * ≤ 65 of them at ~95 s drain in ~9 min, so 30 min covers ~3.5× that. Leases and paid attempts still bind. */
export const CLIP_SELECTION_PROPOSER_OPERATION_MS = 3_600_000;
export const CLIP_SELECTION_EDITOR_OPERATION_MS = 1_800_000;
/** One storage request's timeout; the result write makes at most three (PUT, HEAD, and a GET after a lost PUT reply). */
export const CLIP_SELECTION_STORAGE_REQUEST_MS = 10_000;
/** How long a step waits to decode a capsule before it goes ahead over the cap (`clip-selection-control.ts`). */
export const CLIP_SELECTION_DECODE_WAIT_MS = 10_000;
/** The longest settlement after a provider call: the wait to encode the answer, a reopened database client's wait for a
 * Database Slot, the result write's storage requests, then two short transactions. An editor also reads its capsule and
 * its proposer's result again to encode. */
const CLIP_SELECTION_SETTLEMENT_MS = CLIP_SELECTION_DECODE_WAIT_MS + DATABASE_CLIENT_WAIT_MS.request + 3 * CLIP_SELECTION_STORAGE_REQUEST_MS + 6_000;
const EDITOR_SETTLEMENT_MS = CLIP_SELECTION_SETTLEMENT_MS + 2 * CLIP_SELECTION_STORAGE_REQUEST_MS;
/** Time and paid-attempt limits by role. `settlementReserveMs` is the time kept after the provider
 * call to store the result; it is a target, and the lease fences hold when it is missed.
 * `minRemainingAtStartMs` is the smallest useful call plus that reserve plus 10 s for the start reply.
 * `operationMs` is the row's whole life from creation: queue time plus every attempt. */
export const CLIP_SELECTION_ROLE_BUDGET = {
  proposer: { leaseMs: PROPOSER_LEASE_MS, providerMs: 150_000, settlementReserveMs: CLIP_SELECTION_SETTLEMENT_MS, minRemainingAtStartMs: CLIP_SELECTION_SETTLEMENT_MS + 10_001, minProviderMs: 1, maxAttempts: PROPOSER_ATTEMPTS,
    /** Queue plus execution; see CLIP_SELECTION_PROPOSER_OPERATION_MS. */
    operationMs: CLIP_SELECTION_PROPOSER_OPERATION_MS },
  editor: { leaseMs: EDITOR_LEASE_MS, providerMs: 150_000, settlementReserveMs: EDITOR_SETTLEMENT_MS, minRemainingAtStartMs: 60_000 + EDITOR_SETTLEMENT_MS + 10_000, minProviderMs: 60_000, maxAttempts: EDITOR_ATTEMPTS,
    /** Queue plus execution; see CLIP_SELECTION_EDITOR_OPERATION_MS. */
    operationMs: CLIP_SELECTION_EDITOR_OPERATION_MS },
} as const satisfies Record<ClipSelectionRole, unknown>;

/** Proposers hold slots `0 … windowCount − 1`, pass-major: pass `p` over plan window `i` holds `p × W + i`, where `W` is the
 * plan's window count and `windowCount` is the plan's passes × `W`. The editor over proposer slot `s` holds `windowCount + s`. */
export function isEditorSlot(row: Pick<ClipSelectionWindow, "windowIndex" | "windowCount">): boolean {
  return row.windowIndex >= row.windowCount;
}
/** The proposer slot an editor slot reads. */
export function editorProposerIndex(row: Pick<ClipSelectionWindow, "windowIndex" | "windowCount">): number {
  return row.windowIndex - row.windowCount;
}

type MembershipRow = Pick<ClipSelectionWindow, "windowIndex" | "windowCount" | "status" | "selectionHash" | "inputStorageKey" | "inputEtag" | "inputChecksumSha256" | "inputByteLength">;
export interface ClipSelectionMembership<Row extends MembershipRow = ClipSelectionWindow> {
  /** In `windowIndex` order. */
  proposers: Row[];
  /** In `windowIndex` order, so in the order of the proposer slots they read. A proposer that failed or returned no
   * usable candidate has no editor, so this can be shorter than `proposers`. */
  editors: Row[];
}

/** One parent generation's window rows, read in any order. Editors are created together once every proposer has
 * ended, and only over completed ones: an editor beside a live proposer, or over one that did not complete, is a defect. */
export function clipSelectionMembership<Row extends MembershipRow>(rows: readonly Row[]): ClipSelectionMembership<Row> {
  const first = rows[0];
  const bySlot = (left: Row, right: Row) => left.windowIndex - right.windowIndex;
  const proposers = rows.filter(row => !isEditorSlot(row)).sort(bySlot);
  const editors = rows.filter(isEditorSlot).sort(bySlot);
  if (!first || first.windowCount < 1 || first.windowCount > CLIP_SELECTION_MAX_PROPOSER_ROWS || proposers.length !== first.windowCount || proposers.some((row, index) => row.windowIndex !== index) ||
    editors.some((row, index) => row.windowIndex >= 2 * row.windowCount || row.windowIndex === editors[index - 1]?.windowIndex ||
      proposers[editorProposerIndex(row)]?.status !== "completed") ||
    (editors.length > 0 && proposers.some(row => row.status === "queued" || row.status === "running")) ||
    rows.some(row => row.windowCount !== first.windowCount || row.selectionHash !== first.selectionHash || row.inputStorageKey !== first.inputStorageKey ||
      row.inputEtag !== first.inputEtag || row.inputChecksumSha256 !== first.inputChecksumSha256 || row.inputByteLength !== first.inputByteLength)) throw new Error("Selection membership is incomplete");
  return { proposers, editors };
}

export type ClipSelectionPhase = "failed" | "proposing" | "needs_editor" | "editing" | "edited";
const live = (row: MembershipRow) => row.status === "queued" || row.status === "running";
/** A cancelled row (supersession or a user cancel) fails the run. A proposer or an editor that failed after its
 * attempts loses only its own row: the run waits for every live proposer, fails when none completed, waits for every
 * live editor, and is `edited` when at least one editor completed and `failed` when none did. */
export function clipSelectionPhase({ proposers, editors }: ClipSelectionMembership<MembershipRow>): ClipSelectionPhase {
  if (proposers.some(row => row.status === "cancelled") || editors.some(row => row.status === "cancelled")) return "failed";
  if (proposers.some(live)) return "proposing";
  if (!proposers.some(row => row.status === "completed")) return "failed";
  if (!editors.length) return "needs_editor";
  if (editors.some(live)) return "editing";
  return editors.some(row => row.status === "completed") ? "edited" : "failed";
}

type ParentClockRow = Pick<ClipSelectionWindow, "status" | "leaseExpiresAt" | "retryAt" | "operationDeadlineAt">;
/** When a selection parent next looks at its live rows: the earliest running lease, future retry time or
 * deadline. A capacity wait's `retryAt` is the earliest running lease, so the parent wakes with the
 * account's next free slot and re-offers its pending child registrations then (Stage 1b may change this). */
export function selectionParentDueAt(rows: readonly ParentClockRow[], now: Date): Date | null {
  const due = rows.filter(row => row.status === "queued" || row.status === "running")
    .map(row => (row.leaseExpiresAt ?? (row.retryAt && row.retryAt > now ? row.retryAt : row.operationDeadlineAt)).getTime());
  return due.length ? new Date(Math.min(...due)) : null;
}

export type ClipSelectionStartBudget = { kind: "start" } | { kind: "insufficient_time"; now: Date; leaseExpiresAt: Date; operationDeadlineAt: Date };
/** Whether an attempt is worth charging. All three times are database times. */
export function startBudget({ minRemainingMs, ...times }: { now: Date; leaseExpiresAt: Date; operationDeadlineAt: Date; minRemainingMs: number }): ClipSelectionStartBudget {
  const remaining = Math.min(times.leaseExpiresAt.getTime(), times.operationDeadlineAt.getTime()) - times.now.getTime();
  return remaining < minRemainingMs ? { kind: "insufficient_time", ...times } : { kind: "start" };
}

export type ClipSelectionProviderBudget = { kind: "send"; abortMs: number } | { kind: "too_late"; limit: "lease" | "deadline" };
/** The abort for a provider call about to be sent. `elapsedMs` is the caller's own clock since just
 * before it asked to start, so it is compared with no database time. */
export function providerBudget(input: { startedNow: Date; leaseExpiresAt: Date; operationDeadlineAt: Date; elapsedMs: number; role: ClipSelectionRole }): ClipSelectionProviderBudget {
  const budget = CLIP_SELECTION_ROLE_BUDGET[input.role];
  const leaseAt = input.leaseExpiresAt.getTime(), deadlineAt = input.operationDeadlineAt.getTime();
  const left = Math.min(leaseAt, deadlineAt) - budget.settlementReserveMs - input.startedNow.getTime() - input.elapsedMs;
  if (left >= budget.minProviderMs) return { kind: "send", abortMs: Math.min(budget.providerMs, left) };
  // `admit` caps a lease at the deadline, so equal times mean the deadline binds.
  return { kind: "too_late", limit: deadlineAt <= leaseAt ? "deadline" : "lease" };
}

/** Whether a settled attempt goes back to the queue. `retryAt` is the due time already capped at the
 * deadline; the row's own `maxAttempts` is the whole attempt rule. */
export function retriesAfter({ status, attemptCount, maxAttempts, retryAt, operationDeadlineAt }:
  Pick<ClipSelectionWindow, "status" | "attemptCount" | "maxAttempts" | "retryAt" | "operationDeadlineAt">): boolean {
  return status === "running" && retryAt !== null && retryAt < operationDeadlineAt && attemptCount < maxAttempts;
}

/** An editor charged for every attempt is never sent again, so what ended its last call stays its failure
 * code even past the operation deadline. A late admission's lease ends at that deadline, so both pass together. */
function editorCallSpent(row: ClipSelectionWindow, now: Date): boolean {
  return isEditorSlot(row) && row.attemptCount >= row.maxAttempts && (row.status === "queued" || row.leaseExpiresAt! <= now);
}

/** The transcript fields selection lineage compares. `selectionContentHash` is generated by PostgreSQL
 * from the content, so a content replacement with unchanged provider lineage still invalidates selection,
 * and no Worker loads the full word graph to prove it. */
export type ClipSelectionTranscriptLineage = Pick<Transcript, "id" | "selectionGeneration" | "workflowAttemptId" | "sourceAudioId" | "sourceRevision" | "selectionContentHash">
  & { sourceAudio: { bindingHash: string } | null };
export const CLIP_SELECTION_TRANSCRIPT_LINEAGE = { id: true, selectionGeneration: true, workflowAttemptId: true, sourceAudioId: true, sourceRevision: true, selectionContentHash: true,
  sourceAudio: { select: { bindingHash: true } } } as const satisfies Prisma.TranscriptSelect;

type LineageRow = Pick<ClipSelectionWindow, "transcriptId" | "transcriptGeneration" | "transcriptAttemptId" | "transcriptContentHash" | "sourceRevision" | "sourceAudioId" | "sourceAudioBindingHash">;
/** Whether a parent generation's rows were all frozen from the transcript the parent holds now. */
export function clipSelectionLineageCurrent(rows: readonly LineageRow[], transcript: ClipSelectionTranscriptLineage): boolean {
  const first = rows[0];
  if (!first || rows.some(row => row.transcriptId !== transcript.id || row.transcriptGeneration !== transcript.selectionGeneration || row.transcriptAttemptId !== transcript.workflowAttemptId ||
    row.sourceRevision !== transcript.sourceRevision || row.sourceAudioId !== transcript.sourceAudioId || row.sourceAudioBindingHash !== (transcript.sourceAudio?.bindingHash ?? null) ||
    row.transcriptContentHash !== first.transcriptContentHash)) return false;
  return first.transcriptContentHash === transcript.selectionContentHash;
}

function sameReference(left: ExecutionDispatchReference, right: ExecutionDispatchReference): boolean {
  return left.dispatchId === right.dispatchId && left.kind === right.kind && left.subject.kind === right.subject.kind && left.subject.id === right.subject.id &&
    left.generation === right.generation && left.deploymentEpoch === right.deploymentEpoch && left.inputHash === right.inputHash;
}
function uuid(value: string): boolean { return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value); }

/** The attempt owner of one Workflow instance, as the UUID the owner columns hold. An instance belongs to one row
 * generation or one wake and runs its commands one after another, so a row still running under its own owner was left
 * by an earlier try of it that died. Not the step: a failed delivery moves the retry to the next command. */
export async function clipSelectionWindowOwner(instanceId: string): Promise<string> {
  return (await sha256Hex(instanceId)).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5");
}

export async function lockClipSelectionWindow(tx: Tx, value: ExecutionDispatchReference, historicalResult = false): Promise<{ row: ClipSelectionWindow; now: Date; current: boolean } | null> {
  const parsed = executionDispatchReferenceSchema.safeParse(value);
  if (!parsed.success || value.kind !== "operation_driver" || value.subject.kind !== "clip_selection_window") return null;
  const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE id = 1 FOR SHARE`;
  const registered = await readExecutionDispatch(tx, value.dispatchId);
  if (epoch?.epoch !== value.deploymentEpoch || !registered || !sameReference(registered.reference, value)) return null;
  const initial = await tx.clipSelectionWindow.findUnique({ where: { id: value.subject.id }, include: { workflowRun: { include: { project: { select: { workspaceId: true } } } } } });
  if (!initial) return null;
  // Shared: a window command never touches the ledger, capacity inputs or Workspace access, and it never
  // later asks for exclusive on this key. Billing and closure still exclude it (ADR 0012).
  await lockWorkspaceUsage(tx, initial.workflowRun.project.workspaceId, "shared");
  // Also shared: it writes its own window row and attempt, and only reads the Project and the parent run. The parent,
  // cancellation and source replacement still exclude it, while sibling windows no longer queue behind each other.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${initial.projectId}, 0)) IS NULL AS "locked"`;
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${initial.projectId}::uuid FOR KEY SHARE`;
  await tx.$queryRaw`SELECT id FROM "WorkflowRun" WHERE id = ${initial.workflowRunId}::uuid FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM "ClipSelectionWindow" WHERE id = ${initial.id}::uuid FOR UPDATE`;
  const row = await tx.clipSelectionWindow.findUniqueOrThrow({ where: { id: initial.id } }), now = await databaseNow(tx);
  if (row.deploymentEpoch !== value.deploymentEpoch || row.generation !== value.generation || row.inputHash !== value.inputHash) return null;
  if (historicalResult && row.status === "completed") return { row, now, current: true };
  const parent = await tx.workflowRun.findUniqueOrThrow({ where: { id: row.workflowRunId } });
  const project = await tx.project.findFirst({ where: { id: row.projectId, ...accessibleProjectWhere(now), ingestStatus: { not: "failed" }, workspace: { status: "active" } } });
  const transcript = await tx.transcript.findUnique({ where: { projectId: row.projectId }, select: { ...CLIP_SELECTION_TRANSCRIPT_LINEAGE, status: true } });
  if (!project || !transcript || parent.stage !== "moment_detection" || parent.status !== "waiting" || parent.attemptId || parent.leaseOwner || parent.leaseExpiresAt ||
    parent.deploymentEpoch !== row.deploymentEpoch || parent.generation !== row.workflowGeneration || transcript.status !== "completed" ||
    project.sourceRevision !== row.sourceRevision || transcript.sourceRevision !== row.sourceRevision || transcript.id !== row.transcriptId ||
    transcript.selectionGeneration !== row.transcriptGeneration || transcript.workflowAttemptId !== row.transcriptAttemptId ||
    transcript.sourceAudioId !== row.sourceAudioId || (transcript.sourceAudio?.bindingHash ?? null) !== row.sourceAudioBindingHash ||
    transcript.selectionContentHash !== row.transcriptContentHash) return { row, now, current: false };
  return { row, now, current: true };
}

/** Parent commands freeze inputs and finalize children without a long-lived lease. */
export async function lockClipSelectionParent(tx: Tx, value: ExecutionDispatchReference) {
  const parsed = executionDispatchReferenceSchema.safeParse(value);
  if (!parsed.success || value.kind !== "operation_driver" || value.subject.kind !== "workflow_run") return null;
  const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT epoch FROM "ExecutionEpoch" WHERE id = 1 FOR SHARE`;
  const registered = await readExecutionDispatch(tx, value.dispatchId);
  if (epoch?.epoch !== value.deploymentEpoch || !registered || !sameReference(registered.reference, value)) return null;
  const initial = await tx.workflowRun.findUnique({ where: { id: value.subject.id }, include: { project: { select: { workspaceId: true } } } });
  if (!initial) return null;
  await lockWorkspaceUsage(tx, initial.project.workspaceId);
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${initial.projectId}, 0)) IS NULL AS "locked"`;
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${initial.projectId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "WorkflowRun" WHERE id = ${initial.id}::uuid FOR UPDATE`;
  const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: initial.id }, include: { contentPack: true } }), now = await databaseNow(tx);
  const project = await tx.project.findFirst({ where: { id: initial.projectId, ...accessibleProjectWhere(now), ingestStatus: { not: "failed" }, workspace: { status: "active" } } });
  const transcript = await tx.transcript.findUnique({ where: { projectId: initial.projectId }, select: { ...CLIP_SELECTION_TRANSCRIPT_LINEAGE, status: true } });
  if (!project || !transcript || transcript.status !== "completed" || project.sourceRevision !== transcript.sourceRevision || run.stage !== "moment_detection" ||
    run.deploymentEpoch !== value.deploymentEpoch || run.generation !== value.generation || run.attemptId || run.leaseOwner || run.leaseExpiresAt || !["queued", "waiting", "completed", "failed", "cancelled"].includes(run.status)) return null;
  const inputHash = await workflowRunExecutionInputHash({ id: run.id, projectId: run.projectId, stage: run.stage, contentPackId: run.contentPackId,
    deploymentEpoch: run.deploymentEpoch, generation: run.generation, sourceAudioId: transcript.sourceAudioId, sourceRevision: transcript.sourceRevision,
    sourceTranscript: { id: transcript.id, generation: transcript.selectionGeneration, attemptId: transcript.workflowAttemptId } });
  return inputHash === value.inputHash ? { run, project, transcript, now } : null;
}

export async function registerClipSelectionWindow(tx: Tx, row: ClipSelectionWindow): Promise<ExecutionDispatchReference> {
  return (await appendStableExecutionDispatch(tx, { deploymentEpoch: row.deploymentEpoch, kind: "operation_driver", subject: { kind: "clip_selection_window", id: row.id }, generation: row.generation,
    inputHash: row.inputHash, dueAt: row.retryAt ?? row.createdAt })).reference;
}
async function parentWake(tx: Tx, row: ClipSelectionWindow): Promise<string> {
  const registration = await tx.executionDispatch.findFirstOrThrow({ where: { subjectKind: "workflow_run", subjectId: row.workflowRunId, kind: "operation_driver",
    deploymentEpoch: row.deploymentEpoch, generation: row.workflowGeneration, wakeKind: null, deadlineKind: null }, orderBy: { createdAt: "asc" } });
  return (await appendExecutionDispatch(tx, { deploymentEpoch: row.deploymentEpoch, kind: "operation_driver", subject: { kind: "workflow_run", id: row.workflowRunId },
    generation: row.workflowGeneration, inputHash: registration.inputHash, dueAt: row.completedAt ?? row.updatedAt, wakeKind: `sel_${row.id.replaceAll("-", "")}` })).reference.dispatchId;
}
async function leaseWake(tx: Tx, row: ClipSelectionWindow, reference: ExecutionDispatchReference): Promise<string> {
  if (!row.leaseExpiresAt) throw new Error("Selection lease missing");
  return (await appendExecutionDispatch(tx, { ...reference, subject: reference.subject, dueAt: row.leaseExpiresAt,
    wakeKind: "selection_lease", deadlineKind: "lease", observedDeadlineAt: row.leaseExpiresAt })).reference.dispatchId;
}

/** A replay can recover obligations committed by its former owner, never new authority. */
async function replayWakes(tx: Tx, reference: ExecutionDispatchReference): Promise<string[]> {
  const parsed = executionDispatchReferenceSchema.safeParse(reference);
  if (!parsed.success || reference.kind !== "operation_driver" || reference.subject.kind !== "clip_selection_window") return [];
  const [epoch] = await tx.$queryRaw<Array<{ epoch: number }>>`SELECT "epoch" FROM "ExecutionEpoch" WHERE id = 1 FOR SHARE`;
  const registered = await readExecutionDispatch(tx, reference.dispatchId);
  if (epoch?.epoch !== reference.deploymentEpoch || !registered || !sameReference(registered.reference, reference)) return [];
  const row = await tx.clipSelectionWindow.findUnique({ where: { id: reference.subject.id } });
  if (!row || row.deploymentEpoch !== reference.deploymentEpoch || row.inputHash !== reference.inputHash || row.generation < reference.generation) return [];
  if (["completed", "failed", "cancelled"].includes(row.status)) return [await parentWake(tx, row)];
  if (row.generation > reference.generation) return [(await registerClipSelectionWindow(tx, row)).dispatchId];
  return row.status === "running" ? [await leaseWake(tx, row, reference)] : [];
}

/** Every Project shares this one account lock, so a command that only changes its own row takes it without the counts. */
async function lockCapacity(tx: Tx): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${CAPACITY_LOCK}, 0)) IS NULL AS "locked"`;
}
/** No other Project or window row is locked while holding this account lock. */
async function capacity(tx: Tx, deploymentEpoch: number, now: Date) {
  await lockCapacity(tx);
  // The account lock may have waited behind another Project.
  now = await databaseNow(tx);
  const current = Prisma.sql`run.status = 'waiting' AND run.generation = w."workflowGeneration" AND run."deploymentEpoch" = w."deploymentEpoch"
    AND run."attemptId" IS NULL AND run."leaseOwner" IS NULL AND run."leaseExpiresAt" IS NULL
    AND p."ingestStatus" <> 'failed' AND p."sourceRevision" = w."sourceRevision" AND p."purgeStartedAt" IS NULL
    AND (p."expiresAt" IS NULL OR p."expiresAt" > (${now}::timestamp)) AND workspace.status = 'active'
    AND transcript.status = 'completed' AND transcript.id = w."transcriptId" AND transcript."selectionGeneration" = w."transcriptGeneration"
    AND transcript."sourceRevision" = w."sourceRevision" AND transcript."workflowAttemptId" IS NOT DISTINCT FROM w."transcriptAttemptId"
    AND transcript."sourceAudioId" IS NOT DISTINCT FROM w."sourceAudioId"`;
  const [usage] = await tx.$queryRaw<Array<{ requests: number; tokens: number; dueAt: Date | null }>>`
    SELECT COUNT(*)::integer AS requests, COALESCE(SUM(w."estimatedTokens"), 0)::double precision AS tokens, MIN(w."leaseExpiresAt") AS "dueAt"
    FROM "ClipSelectionWindow" w JOIN "WorkflowRun" run ON run.id = w."workflowRunId" JOIN "Project" p ON p.id = w."projectId"
    JOIN "Transcript" transcript ON transcript."projectId" = p.id JOIN "Workspace" workspace ON workspace.id = p."workspaceId"
    WHERE w."deploymentEpoch" = ${deploymentEpoch} AND w.status = 'running' AND w."leaseExpiresAt" > (${now}::timestamp)
      AND ${current}
  `;
  if (!usage) throw new Error("Selection capacity unavailable");
  // A Project takes one turn at a time. Its next turn sorts after every Project
  // that has not started since, independent of the number of queued windows.
  const [head] = await tx.$queryRaw<Array<{ id: string; operationDeadlineAt: Date }>>`
    SELECT w.id, w."operationDeadlineAt" FROM "ClipSelectionWindow" w
    JOIN "WorkflowRun" run ON run.id = w."workflowRunId" JOIN "Project" p ON p.id = w."projectId"
    JOIN "Transcript" transcript ON transcript."projectId" = p.id JOIN "Workspace" workspace ON workspace.id = p."workspaceId"
    WHERE w."deploymentEpoch" = ${deploymentEpoch} AND w.status = 'queued' AND (w."retryAt" IS NULL OR w."retryAt" <= (${now}::timestamp) OR w."errorCode" = ${CLIP_SELECTION_CAPACITY_WAIT})
      AND w."operationDeadlineAt" > (${now}::timestamp) AND ${current}
    ORDER BY (SELECT MAX(turn."lastProviderStartedAt") FROM "ClipSelectionWindow" turn WHERE turn."projectId" = w."projectId" AND turn."deploymentEpoch" = w."deploymentEpoch") ASC NULLS FIRST,
      w."providerQueuedAt" ASC, w."windowIndex" ASC, w.id ASC LIMIT 1
  `;
  return { ...usage, head, now };
}
export async function appendClipSelectionCapacityWake(tx: Tx, deploymentEpoch: number, cause: string, now: Date): Promise<string[]> {
  const { head } = await capacity(tx, deploymentEpoch, now);
  if (!head) return [];
  const row = await tx.clipSelectionWindow.findUniqueOrThrow({ where: { id: head.id } });
  const reference = await registerClipSelectionWindow(tx, row);
  // Epoch zero is a stable due time for replay of this exact release hint.
  const wake = await appendExecutionDispatch(tx, { ...reference, subject: reference.subject, dueAt: new Date(0), wakeKind: `sel_${cause.replaceAll("-", "")}` });
  return [wake.reference.dispatchId];
}

async function retireSupersededWindow(tx: Tx, state: { row: ClipSelectionWindow; now: Date }): Promise<string[]> {
  const { row, now } = state;
  if (!["queued", "running"].includes(row.status)) return [await parentWake(tx, row)];
  await lockCapacity(tx);
  if (row.attemptToken) {
    await tx.$queryRaw`SELECT "attemptToken" FROM "ExecutionAttempt" WHERE "attemptToken" = ${row.attemptToken}::uuid FOR UPDATE`;
    await tx.executionAttempt.updateMany({ where: { attemptToken: row.attemptToken, status: { in: ["admitted", "running"] } }, data: { status: "superseded", failureCode: "selection_source_superseded", revokedAt: now, finishedAt: now } });
  }
  const cancelled = await tx.clipSelectionWindow.update({ where: { id: row.id }, data: { status: "cancelled", errorCode: "selection_source_superseded", leaseExpiresAt: null, completedAt: now } });
  return [await parentWake(tx, cancelled), ...await appendClipSelectionCapacityWake(tx, row.deploymentEpoch, row.attemptToken ?? row.id, now)];
}

/** Caller holds the Project/parent locks; finished results remain reusable. */
export async function cancelClipSelectionWindowsWithinTransaction(tx: Tx, input: { projectId: string; workflowRunId?: string; deploymentEpoch: number; errorCode: string; now: Date; cause: string }): Promise<string[]> {
  await lockCapacity(tx);
  const active = await tx.clipSelectionWindow.findMany({ where: { projectId: input.projectId, deploymentEpoch: input.deploymentEpoch,
    ...(input.workflowRunId ? { workflowRunId: input.workflowRunId } : {}), status: { in: ["queued", "running"] } }, orderBy: { id: "asc" }, select: { id: true, attemptToken: true } });
  const tokens = active.flatMap(row => row.attemptToken ? [row.attemptToken] : []).sort();
  if (tokens.length) {
    await tx.$queryRaw(Prisma.sql`SELECT "attemptToken" FROM "ExecutionAttempt" WHERE "attemptToken" IN (${Prisma.join(tokens.map(token => Prisma.sql`${token}::uuid`))}) ORDER BY "attemptToken" FOR UPDATE`);
    await tx.executionAttempt.updateMany({ where: { attemptToken: { in: tokens }, status: { in: ["admitted", "running"] } }, data: { status: "cancelled", failureCode: input.errorCode, revokedAt: input.now, finishedAt: input.now } });
  }
  if (active.length) await tx.clipSelectionWindow.updateMany({ where: { id: { in: active.map(row => row.id) } }, data: { status: "cancelled", errorCode: input.errorCode, leaseExpiresAt: null, completedAt: input.now } });
  return active.length ? appendClipSelectionCapacityWake(tx, input.deploymentEpoch, input.cause, input.now) : [];
}

export function clipSelectionWindowResultKey(attempt: ClipSelectionWindowAttempt, sha: string, nonce: string): string {
  if (!uuid(attempt.token) || !uuid(attempt.owner) || !uuid(nonce) || !/^[a-f0-9]{64}$/.test(sha)) throw new Error("Invalid selection result identity");
  return `execution/${attempt.reference.deploymentEpoch}/clip_selection_window/${attempt.reference.subject.id}/${attempt.reference.generation}/${attempt.token}/${attempt.owner}/selection_window/${nonce}/${sha}.json`;
}

/** Short authoritative commands. Provider and storage I/O never run under locks. `database` is read for
 * each command, so a step that released its client between commands holds no reference to it. */
export function createClipSelectionLifecycle(config: { database: () => PrismaClient; maxInFlightRequests: number; maxEstimatedTokens: number }) {
  if (!Number.isSafeInteger(config.maxInFlightRequests) || config.maxInFlightRequests <= 0 || !Number.isSafeInteger(config.maxEstimatedTokens) || config.maxEstimatedTokens <= 0) throw new RangeError("Explicit selection provider request and token limits are required");
  const transaction = <T>(body: (tx: Tx) => Promise<T>) => config.database().$transaction(body, { maxWait: 10_000, timeout: 30_000 });

  async function finish(tx: Tx, row: ClipSelectionWindow, input: { failureCode: string; dueAt?: Date; requireLiveOwner?: boolean }): Promise<ClipSelectionWindowSettlement> {
    await lockCapacity(tx);
    if (row.attemptToken) {
      await tx.$queryRaw`SELECT "attemptToken" FROM "ExecutionAttempt" WHERE "attemptToken" = ${row.attemptToken}::uuid FOR UPDATE`;
    }
    const now = await databaseNow(tx);
    if (input.requireLiveOwner && (!row.leaseExpiresAt || row.leaseExpiresAt <= now || row.operationDeadlineAt <= now)) return { kind: "superseded", dispatchIds: [await leaseWake(tx, row, await registerClipSelectionWindow(tx, row))] };
    if (row.attemptToken) {
      await tx.executionAttempt.updateMany({ where: { attemptToken: row.attemptToken, status: { in: ["admitted", "running"] } },
        data: { status: "failed", failureCode: input.failureCode, revokedAt: now, finishedAt: now } });
    }
    const retryAt = input.dueAt ? new Date(Math.min(Math.max(now.getTime(), input.dueAt.getTime()), row.operationDeadlineAt.getTime())) : null;
    const retry = retriesAfter({ ...row, retryAt });
    const next = await tx.clipSelectionWindow.update({ where: { id: row.id }, data: retry
      ? { status: "queued", generation: { increment: 1 }, attemptToken: null, executorOwner: null, leaseExpiresAt: null, retryAt, errorCode: input.failureCode }
      : { status: "failed", leaseExpiresAt: null, errorCode: input.failureCode, completedAt: now } });
    const dispatchIds = retry ? [(await registerClipSelectionWindow(tx, next)).dispatchId] : [await parentWake(tx, next)];
    dispatchIds.push(...await appendClipSelectionCapacityWake(tx, row.deploymentEpoch, row.attemptToken ?? row.id, now));
    return { kind: retry ? "retried" : "failed", dispatchIds };
  }

  return {
    async admit(reference: ExecutionDispatchReference, invocation: { owner: string }): Promise<ClipSelectionWindowAdmission> {
      if (!uuid(invocation.owner)) throw new Error("Invalid selection invocation owner");
      return transaction(async tx => {
        const state = await lockClipSelectionWindow(tx, reference, true);
        if (!state) return { kind: "superseded", dispatchIds: await replayWakes(tx, reference) };
        if (!state.current) return { kind: "superseded", dispatchIds: await retireSupersededWindow(tx, state) };
        const { row, now } = state;
        if (["completed", "failed", "cancelled"].includes(row.status)) return { kind: row.status as "completed" | "failed" | "cancelled", dispatchIds: [await parentWake(tx, row)] };
        if (row.operationDeadlineAt <= now && !editorCallSpent(row, now)) return { ...await finish(tx, row, { failureCode: "operation_deadline_exceeded" }), kind: "failed" };
        if (row.status === "running") {
          // Each attempt has its own generation and `start` counts the paid ones, so the difference is the uncharged ones, this one included.
          const lost = row.executorOwner === invocation.owner && row.generation - row.attemptCount <= UNCHARGED_FAST_RECOVERIES;
          if (lost || row.leaseExpiresAt! <= now) {
            const ended = await finish(tx, row, { failureCode: lost ? "executor_lost" : "executor_lease_expired", dueAt: now });
            return { kind: "superseded", dispatchIds: ended.dispatchIds };
          }
          return { kind: "wait", dueAt: row.leaseExpiresAt!, dispatchIds: [await leaseWake(tx, row, reference)] };
        }
        if (row.attemptCount >= row.maxAttempts) return { ...await finish(tx, row, { failureCode: "selection_attempts_exhausted" }), kind: "failed" };
        if (row.retryAt && row.retryAt > now && row.errorCode !== CLIP_SELECTION_CAPACITY_WAIT) return { kind: "wait", dueAt: row.retryAt, dispatchIds: [] };
        // No amount of waiting admits a request above the cap, so the window fails now.
        if (row.estimatedTokens > config.maxEstimatedTokens) return { ...await finish(tx, row, { failureCode: "selection_request_too_large" }), kind: "failed" };
        const used = await capacity(tx, row.deploymentEpoch, now);
        if (row.operationDeadlineAt <= used.now) return { ...await finish(tx, row, { failureCode: "operation_deadline_exceeded" }), kind: "failed" };
        if (used.head?.id !== row.id || used.requests >= config.maxInFlightRequests || used.tokens + row.estimatedTokens > config.maxEstimatedTokens) {
          const dueAt = new Date(Math.min(row.operationDeadlineAt.getTime(), used.dueAt?.getTime() ?? used.head?.operationDeadlineAt.getTime() ?? row.operationDeadlineAt.getTime()));
          await tx.clipSelectionWindow.update({ where: { id: row.id }, data: { errorCode: CLIP_SELECTION_CAPACITY_WAIT, retryAt: dueAt } });
          const dispatchIds = used.head && used.head.id !== row.id && used.requests < config.maxInFlightRequests && used.tokens < config.maxEstimatedTokens
            ? await appendClipSelectionCapacityWake(tx, row.deploymentEpoch, row.id, now) : [];
          return { kind: "wait", dueAt, dispatchIds };
        }
        const activeNow = await databaseNow(tx);
        if (row.operationDeadlineAt <= activeNow) return { ...await finish(tx, row, { failureCode: "operation_deadline_exceeded" }), kind: "failed" };
        const { leaseMs } = CLIP_SELECTION_ROLE_BUDGET[isEditorSlot(row) ? "editor" : "proposer"];
        const token = crypto.randomUUID(), leaseExpiresAt = new Date(Math.min(activeNow.getTime() + leaseMs, row.operationDeadlineAt.getTime()));
        await tx.executionAttempt.create({ data: { attemptToken: token, dispatchId: reference.dispatchId, deploymentEpoch: row.deploymentEpoch, generation: row.generation,
          inputHash: row.inputHash, functionName: "clip_selection_window", inputStorageKey: row.inputStorageKey, inputEtag: row.inputEtag, inputByteLength: row.inputByteLength,
          inputChecksumSha256: row.inputChecksumSha256, owner: invocation.owner, leaseExpiresAt, operationDeadlineAt: row.operationDeadlineAt, status: "admitted" } });
        await tx.clipSelectionWindow.update({ where: { id: row.id }, data: { status: "running", attemptToken: token, executorOwner: invocation.owner, leaseExpiresAt,
          lastProviderStartedAt: activeNow, errorCode: null, retryAt: null } });
        const dispatchIds = [await leaseWake(tx, { ...row, leaseExpiresAt }, reference), ...await appendClipSelectionCapacityWake(tx, row.deploymentEpoch, token, activeNow)];
        return { kind: "acquired", attempt: { reference, token, owner: invocation.owner }, input: { storageKey: row.inputStorageKey, etag: row.inputEtag,
          sha256: row.inputChecksumSha256, byteLength: Number(row.inputByteLength) }, windowIndex: row.windowIndex, operationDeadlineAt: row.operationDeadlineAt, leaseExpiresAt, dispatchIds };
      });
    },
    /** Only a fresh started response authorizes one provider POST. An attempt with less than
     * `minRemainingMs` left is refused uncharged. The caller settles it afterwards: this holds the
     * attempt row without the capacity lock, which `finish` takes first. */
    async start(attempt: ClipSelectionWindowAttempt, { minRemainingMs }: { minRemainingMs: number }): Promise<ClipSelectionWindowStart> {
      return transaction(async tx => {
        const state = await lockClipSelectionWindow(tx, attempt.reference);
        if (!state?.current || state.row.status !== "running" || state.row.attemptToken !== attempt.token || state.row.executorOwner !== attempt.owner ||
          state.row.leaseExpiresAt! <= state.now || state.row.operationDeadlineAt <= state.now) return { kind: "superseded" };
        await tx.$queryRaw`SELECT "attemptToken" FROM "ExecutionAttempt" WHERE "attemptToken" = ${attempt.token}::uuid FOR UPDATE`;
        const activeNow = await databaseNow(tx);
        const execution = await tx.executionAttempt.findUnique({ where: { attemptToken: attempt.token } });
        if (!execution || execution.owner !== attempt.owner || execution.revokedAt || !["admitted", "running"].includes(execution.status) ||
          !execution.leaseExpiresAt || execution.leaseExpiresAt <= activeNow || execution.operationDeadlineAt <= activeNow) return { kind: "superseded" };
        const times = { now: activeNow, leaseExpiresAt: execution.leaseExpiresAt, operationDeadlineAt: execution.operationDeadlineAt };
        if (execution.processStartedAt) return { kind: "already_started", ...times };
        if (state.row.attemptCount >= state.row.maxAttempts) return { kind: "superseded" };
        const budget = startBudget({ ...times, minRemainingMs });
        if (budget.kind === "insufficient_time") return budget;
        await tx.executionAttempt.update({ where: { attemptToken: attempt.token }, data: { status: "running", processStartedAt: activeNow } });
        await tx.clipSelectionWindow.update({ where: { id: state.row.id }, data: { attemptCount: { increment: 1 } } });
        return { kind: "started", attempt: state.row.attemptCount + 1, ...times };
      });
    },
    async rejectInput(reference: ExecutionDispatchReference): Promise<ClipSelectionWindowSettlement> {
      return transaction(async tx => {
        const state = await lockClipSelectionWindow(tx, reference);
        if (state && !state.current) return { kind: "superseded", dispatchIds: await retireSupersededWindow(tx, state) };
        if (!state || state.row.status !== "queued") return { kind: "superseded", dispatchIds: await replayWakes(tx, reference) };
        return finish(tx, state.row, { failureCode: "selection_input_invalid" });
      });
    },
    async planResultWrite(attempt: ClipSelectionWindowAttempt, sha256: string): Promise<{ storageKey: string }> {
      const storageKey = clipSelectionWindowResultKey(attempt, sha256, crypto.randomUUID());
      return transaction(async tx => {
        const state = await lockClipSelectionWindow(tx, attempt.reference, true);
        if (!state?.current || state.row.status !== "running" || state.row.attemptToken !== attempt.token || state.row.executorOwner !== attempt.owner) throw new Error("Selection owner lost");
        await tx.$queryRaw`SELECT "attemptToken" FROM "ExecutionAttempt" WHERE "attemptToken" = ${attempt.token}::uuid FOR UPDATE`;
        const execution = await tx.executionAttempt.findUnique({ where: { attemptToken: attempt.token } });
        const now = await databaseNow(tx);
        if (!execution || execution.owner !== attempt.owner || execution.status !== "running" || execution.revokedAt || !execution.processStartedAt ||
          !execution.leaseExpiresAt || execution.leaseExpiresAt <= now || execution.operationDeadlineAt <= now || state.row.leaseExpiresAt! <= now || state.row.operationDeadlineAt <= now) throw new Error("Selection owner lost");
        await admitMediaCleanupObligations(tx, [{ origin: "selection_execution", cleanupClass: "execution_input", projectId: state.row.projectId,
          objectKey: storageKey, notBefore: new Date(state.row.operationDeadlineAt.getTime() + 120_000) }]);
        return { storageKey };
      });
    },
    async complete(attempt: ClipSelectionWindowAttempt, result: ClipSelectionObjectReference & { tokensUsed: number; providerRequestId: string | null }): Promise<ClipSelectionWindowSettlement> {
      if (result.storageKey !== clipSelectionWindowResultKey(attempt, result.sha256, result.storageKey.split("/").at(-2) ?? "") || !/^"[^\r\n"]+"$/.test(result.etag) || !Number.isSafeInteger(result.byteLength) || result.byteLength < 1 || result.byteLength > 1_048_576 ||
        !Number.isSafeInteger(result.tokensUsed) || result.tokensUsed < 0 || (result.providerRequestId !== null && result.providerRequestId.length > 160)) throw new Error("Invalid selection result reference");
      return transaction(async tx => {
        const state = await lockClipSelectionWindow(tx, attempt.reference, true);
        if (!state) return { kind: "superseded", dispatchIds: await replayWakes(tx, attempt.reference) };
        if (!state.current) return { kind: "superseded", dispatchIds: await retireSupersededWindow(tx, state) };
        const { row, now } = state;
        if (row.status === "completed") {
          if (row.attemptToken !== attempt.token || row.executorOwner !== attempt.owner || row.resultStorageKey !== result.storageKey || row.resultEtag !== result.etag || row.resultHash !== result.sha256 || row.resultByteLength !== BigInt(result.byteLength) ||
            row.tokensUsed !== result.tokensUsed || row.providerRequestId !== result.providerRequestId) throw new Error("Selection result receipt conflict");
          return { kind: "completed", dispatchIds: [await parentWake(tx, row), ...await appendClipSelectionCapacityWake(tx, row.deploymentEpoch, attempt.token, now)] };
        }
        if (row.status !== "running" || row.attemptToken !== attempt.token || row.executorOwner !== attempt.owner || row.leaseExpiresAt! <= now || row.operationDeadlineAt <= now) return { kind: "superseded", dispatchIds: [] };
        await lockCapacity(tx);
        await tx.$queryRaw`SELECT "attemptToken" FROM "ExecutionAttempt" WHERE "attemptToken" = ${attempt.token}::uuid FOR UPDATE`;
        await lockPlannedExecutionObject(tx, { origin: "selection_execution", storageKey: result.storageKey });
        // The commit fence follows the last lock that can wait: cleanup may hold this row past the lease.
        const commitAt = await databaseNow(tx);
        if (row.leaseExpiresAt! <= commitAt || row.operationDeadlineAt <= commitAt) return { kind: "superseded", dispatchIds: [await leaseWake(tx, row, attempt.reference)] };
        const closed = await tx.executionAttempt.updateMany({ where: { attemptToken: attempt.token, owner: attempt.owner, status: "running", revokedAt: null, leaseExpiresAt: { gt: commitAt }, operationDeadlineAt: { gt: commitAt } },
          data: { status: "completed", finishedAt: commitAt } });
        if (closed.count !== 1) return { kind: "superseded", dispatchIds: [] };
        const completed = await tx.clipSelectionWindow.update({ where: { id: row.id }, data: { status: "completed", leaseExpiresAt: null, completedAt: commitAt, resultStorageKey: result.storageKey,
          resultEtag: result.etag, resultHash: result.sha256, resultByteLength: BigInt(result.byteLength), tokensUsed: result.tokensUsed, providerRequestId: result.providerRequestId } });
        return { kind: "completed", dispatchIds: [await parentWake(tx, completed), ...await appendClipSelectionCapacityWake(tx, row.deploymentEpoch, attempt.token, now)] };
      });
    },
    async retry(attempt: ClipSelectionWindowAttempt, failure: { code: string; dueAt?: Date }): Promise<ClipSelectionWindowSettlement> {
      if (!/^[a-z][a-z0-9_]{0,99}$/.test(failure.code) || (failure.dueAt && !Number.isFinite(failure.dueAt.getTime()))) throw new Error("Invalid selection failure");
      return transaction(async tx => {
        const state = await lockClipSelectionWindow(tx, attempt.reference);
        if (state && !state.current) return { kind: "superseded", dispatchIds: await retireSupersededWindow(tx, state) };
        if (!state || state.row.status !== "running" || state.row.attemptToken !== attempt.token || state.row.executorOwner !== attempt.owner || state.row.leaseExpiresAt! <= state.now || state.row.operationDeadlineAt <= state.now) return { kind: "superseded", dispatchIds: await replayWakes(tx, attempt.reference) };
        return finish(tx, state.row, { failureCode: failure.code, dueAt: failure.dueAt, requireLiveOwner: true });
      });
    },
    async expire(reference: ExecutionDispatchReference): Promise<ClipSelectionWindowAdmission> {
      return transaction(async tx => {
        const state = await lockClipSelectionWindow(tx, reference, true);
        if (!state) return { kind: "superseded", dispatchIds: await replayWakes(tx, reference) };
        if (!state.current) return { kind: "superseded", dispatchIds: await retireSupersededWindow(tx, state) };
        const { row, now } = state;
        if (["completed", "failed", "cancelled"].includes(row.status)) return { kind: row.status as "completed" | "failed" | "cancelled", dispatchIds: [await parentWake(tx, row)] };
        const spent = editorCallSpent(row, now);
        if (row.operationDeadlineAt <= now && !spent) return { ...await finish(tx, row, { failureCode: "operation_deadline_exceeded" }), kind: "failed" };
        if (row.status === "running" && row.leaseExpiresAt! <= now) return { kind: "superseded", dispatchIds: (await finish(tx, row, { failureCode: "executor_lease_expired", dueAt: now })).dispatchIds };
        if (spent) return { ...await finish(tx, row, { failureCode: "selection_attempts_exhausted" }), kind: "failed" };
        return { kind: "wait", dueAt: row.leaseExpiresAt ?? row.operationDeadlineAt, dispatchIds: [] };
      });
    },
  };
}
