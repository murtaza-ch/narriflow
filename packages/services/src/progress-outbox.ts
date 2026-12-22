import type { Prisma, PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { appendExecutionDispatch, createExecutionDispatch, type ExecutionDispatchConfirmation, type ExecutionDispatchRecord } from "./execution-dispatch";
import { progressDeliveryPort } from "./progress-delivery";
import { progressEvent, type ProgressRevocation } from "./progress-feed";
import { sha256Hex } from "./execution-hash";

type Tx = Prisma.TransactionClient;
type Revocation = Omit<ProgressRevocation, "projectId" | "authorizedBefore"> & { projectId?: string; authorizedBefore: number; afterProjectId?: string };
const reasons = { workspace_membership_required: "m", workspace_restricted: "w", project_inaccessible: "p" } as const;
/** Longest a transaction may still run after it recorded its revocation (the default timeout in `packages/db/src/client.ts`). */
const REVOCATION_COMMIT_MAX_MS = 30_000;
const pendingEventRanges = new WeakMap<Tx, Set<string>>();
function compact(id: string): string {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) throw new Error("Invalid progress revocation identity");
  return btoa(String.fromCharCode(...id.replaceAll("-", "").match(/../g)!.map((value) => Number.parseInt(value, 16)))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
function expanded(id: string): string {
  if (!/^[A-Za-z0-9_-]{22}$/.test(id)) throw new Error("Invalid progress revocation identity");
  const hex = Array.from(atob(id.replaceAll("-", "+").replaceAll("_", "/")), (value) => value.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  if (compact(uuid) !== id) throw new Error("Noncanonical progress revocation identity");
  return uuid;
}
function encode(input: Revocation): string {
  return ["pr1", compact(input.workspaceId), input.actorUserId ? compact(input.actorUserId) : "all", input.projectId ? compact(input.projectId) : "all", input.authorizedBefore, reasons[input.error], input.afterProjectId ? compact(input.afterProjectId) : "start"].join(".");
}
function decode(id: string): Revocation {
  const [version, workspace, actor, project, cutoff, reason, after, extra] = id.split(".");
  const error = (Object.entries(reasons) as Array<[ProgressRevocation["error"], string]>).find(([, value]) => value === reason)?.[0];
  const authorizedBefore = Number(cutoff);
  if (version !== "pr1" || !workspace || !actor || !project || !after || extra !== undefined || !error || !Number.isSafeInteger(authorizedBefore) || authorizedBefore < 0) throw new Error("Invalid progress revocation reference");
  const value: Revocation = { workspaceId: expanded(workspace), ...(actor === "all" ? {} : { actorUserId: expanded(actor) }), ...(project === "all" ? {} : { projectId: expanded(project) }), authorizedBefore, error, ...(after === "start" ? {} : { afterProjectId: expanded(after) }) };
  if (encode(value) !== id) throw new Error("Noncanonical progress revocation reference");
  return value;
}
async function hash(kind: string, id: string): Promise<string> {
  return await sha256Hex(JSON.stringify(["project_progress", kind, id]));
}
async function append(tx: Tx, subject: ExecutionDispatchReference["subject"], dueAt: Date, deploymentEpoch?: number): Promise<ExecutionDispatchRecord> {
  const epoch = deploymentEpoch ?? (await tx.executionEpoch.findUniqueOrThrow({ where: { id: 1 } })).epoch;
  return appendExecutionDispatch(tx, { deploymentEpoch: epoch, kind: "project_progress", subject, wakeKind: subject.kind === "workflow_event" ? "progress.event" : "progress.revoke", generation: 1, inputHash: await hash(subject.kind, subject.id), dueAt });
}

/** Called in the same transaction as the event. No delivery can precede commit. */
export async function appendProgressEventDispatch(tx: Tx, event: { id: string; projectId: string; seq: number; emittedAt: Date }): Promise<ExecutionDispatchRecord> {
  const record = await append(tx, { kind: "workflow_event", id: event.id }, event.emittedAt);
  queueProjectProgressCatchup(tx, event.projectId);
  return record;
}

/** A replay must recover committed, unconfirmed event obligations even when it
 * changes no domain row. This queues identities only until all locks are held. */
export function queueProjectProgressCatchup(tx: Tx, projectId: string): void {
  compact(projectId);
  let projects = pendingEventRanges.get(tx);
  if (!projects) { projects = new Set(); pendingEventRanges.set(tx, projects); }
  projects.add(projectId);
}

function eventRangeId(projectId: string, after: number, through: number) { return `pe1.${compact(projectId)}.${after}.${through}`; }
function eventRange(id: string) {
  const [version, project, lower, upper, extra] = id.split(".");
  const after = Number(lower), through = Number(upper);
  if (version !== "pe1" || !project || extra !== undefined || !Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(through) || through <= after || through > 2147483647) throw new Error("Invalid progress event range");
  const projectId = expanded(project);
  if (eventRangeId(projectId, after, through) !== id) throw new Error("Noncanonical progress event range");
  return { projectId, after, through };
}

/** A Workspace channel that missed patches re-reads its snapshot. The time only
 * makes each request's identity distinct; at most one is pending per Workspace. */
function workspaceResyncPrefix(workspaceId: string) { return `ws1.${compact(workspaceId)}.`; }
function workspaceResyncId(workspaceId: string, requestedAt: number) { return `${workspaceResyncPrefix(workspaceId)}${requestedAt}`; }
function workspaceResync(id: string): string {
  const [version, workspace, requestedAt, extra] = id.split(".");
  if (version !== "ws1" || !workspace || extra !== undefined || !Number.isSafeInteger(Number(requestedAt))) throw new Error("Invalid Workspace resync");
  const workspaceId = expanded(workspace);
  if (workspaceResyncId(workspaceId, Number(requestedAt)) !== id) throw new Error("Noncanonical Workspace resync");
  return workspaceId;
}
/**
 * Best effort: never fails or delays the Project's delivery. A resync still
 * pending (not acknowledged, not dead-lettered) will snapshot after this
 * failure, so nothing is appended: one pending row per Workspace, retried by its
 * own delivery through an outage, one snapshot after it. Accepted race: a
 * failure while the pending row is mid-delivery may land after its snapshot;
 * the Project's next patch or a reconnect corrects that card. A lost row or
 * registration waits for the dispatch reconciliation like any other obligation.
 */
async function requestWorkspaceResync(database: PrismaClient, workspaceId: string, deploymentEpoch: number) {
  try {
    const pending = await database.executionDispatch.findFirst({ where: { deploymentEpoch, kind: "project_progress", subjectKind: "maintenance", subjectId: { startsWith: workspaceResyncPrefix(workspaceId) }, generation: 1, acknowledgedAt: null, deadLetteredAt: null }, select: { id: true } });
    if (pending) return;
    const resync = await database.$transaction(tx => append(tx, { kind: "maintenance", id: workspaceResyncId(workspaceId, Date.now()) }, new Date(0), deploymentEpoch));
    await progressDeliveryPort()!.registerContinuations([resync.reference.dispatchId]);
  } catch {
    console.warn(JSON.stringify({ level: "warn", message: "workspace_progress_resync_pending", workspaceId }));
  }
}

/** One receipt identifier per Project and transaction, even for cancellation
 * pages that emit more than a hundred events. Rollback discards both ledgers. */
export async function flushProjectProgressDrains(tx: Tx): Promise<string[]> {
  const ranges = pendingEventRanges.get(tx);
  pendingEventRanges.delete(tx);
  if (!ranges) return [];
  if (ranges.size > 128) throw new Error("Progress transaction exceeds its Project limit");
  const ids: string[] = [];
  for (const projectId of ranges) {
    const [first] = await tx.$queryRaw<Array<{ seq: number }>>`SELECT event.seq FROM "WorkflowEvent" event WHERE event."projectId" = ${projectId}::uuid
      AND event."progressRequired" = true AND event."progressPublishedAt" IS NULL AND EXISTS (
        SELECT 1 FROM "ExecutionDispatch" dispatch JOIN "ExecutionEpoch" epoch ON epoch.id = 1 AND epoch.epoch = dispatch."deploymentEpoch"
        WHERE dispatch.kind = 'project_progress' AND dispatch."subjectKind" = 'workflow_event' AND dispatch."subjectId" = event.id::text)
      ORDER BY event.seq ASC LIMIT 1`;
    if (!first) continue;
    const [last] = await tx.$queryRaw<Array<{ seq: number }>>`SELECT event.seq FROM "WorkflowEvent" event WHERE event."projectId" = ${projectId}::uuid
      AND event."progressRequired" = true AND event."progressPublishedAt" IS NULL AND EXISTS (
        SELECT 1 FROM "ExecutionDispatch" dispatch JOIN "ExecutionEpoch" epoch ON epoch.id = 1 AND epoch.epoch = dispatch."deploymentEpoch"
        WHERE dispatch.kind = 'project_progress' AND dispatch."subjectKind" = 'workflow_event' AND dispatch."subjectId" = event.id::text)
      ORDER BY event.seq DESC LIMIT 1`;
    if (last) ids.push((await append(tx, { kind: "maintenance", id: eventRangeId(projectId, first.seq - 1, last.seq) }, new Date(0))).reference.dispatchId);
  }
  return ids;
}

/** The recorded cutoff is read from PostgreSQL, never from a caller's clock, and
 * precedes the commit: delivery moves it past the commit. Reference contains
 * identities and a cutoff, without content. */
export async function appendProgressRevocation(tx: Tx, scope: Omit<Revocation, "authorizedBefore" | "afterProjectId">): Promise<ExecutionDispatchRecord> {
  const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS "now"`;
  if (!clock) throw new Error("Progress revocation clock unavailable");
  return append(tx, { kind: "maintenance", id: encode({ ...scope, authorizedBefore: clock.now.getTime() }) }, clock.now);
}

export interface ProgressDispatchConfirmation extends ExecutionDispatchConfirmation { continuationDispatchIds: string[] }
/** Invoked by the Worker dispatch scheduler. One delivery is one bounded page. */
export async function deliverProgressDispatch(database: PrismaClient, reference: ExecutionDispatchReference): Promise<ProgressDispatchConfirmation> {
  if (reference.kind !== "project_progress" || reference.generation !== 1 || reference.inputHash !== await hash(reference.subject.kind, reference.subject.id)) throw new Error("Invalid progress dispatch");
  const port = progressDeliveryPort();
  if (!port) throw new Error("Progress destination unavailable");
  const continuationDispatchIds: string[] = [];
  if (reference.subject.kind === "workflow_event") {
    // A deleted or expired Project's purge starts in the transaction that ends access. Expiry
    // itself is enforced by the ticket and the replay, so a payment rescue never loses an event.
    const event = await database.workflowEvent.findFirst({ where: { id: reference.subject.id, progressPublishedAt: null, project: { purgeStartedAt: null } }, include: { project: { select: { workspaceId: true } } } });
    if (!event) {
      // Published already, gone, or its Project is being purged: a late retry broadcasts nothing.
      await database.workflowEvent.updateMany({ where: { id: reference.subject.id, progressPublishedAt: null }, data: { progressPublishedAt: new Date() } });
    } else {
      const frame = progressEvent(event);
      const workspaceId = event.project.workspaceId;
      // The Project's ordered log is the delivery guarantee: its failure fails the delivery.
      await port.publish({ projectId: event.projectId, workspaceId }, frame);
      // The Workspace patch never holds up the Project's drain. A missed patch becomes
      // a durable resync, which makes every open Workspace socket re-read its snapshot.
      try { await port.publish({ projectId: null, workspaceId }, frame); }
      catch {
        console.warn(JSON.stringify({ level: "warn", message: "workspace_progress_publish_failed", workspaceId }));
        await requestWorkspaceResync(database, workspaceId, reference.deploymentEpoch);
      }
      await database.workflowEvent.updateMany({ where: { id: event.id, progressPublishedAt: null }, data: { progressPublishedAt: new Date() } });
    }
  } else if (reference.subject.kind === "maintenance" && reference.subject.id.startsWith("ws1.")) {
    await port.resync(workspaceResync(reference.subject.id));
  } else if (reference.subject.kind === "maintenance" && reference.subject.id.startsWith("pe1.")) {
    const range = eventRange(reference.subject.id);
    const events = await database.workflowEvent.findMany({ where: { projectId: range.projectId, seq: { gt: range.after, lte: range.through }, progressPublishedAt: null }, orderBy: { seq: "asc" }, take: 101, select: { id: true, seq: true, emittedAt: true } });
    const page = events.slice(0, 100);
    const obligations = await database.executionDispatch.findMany({ where: { deploymentEpoch: reference.deploymentEpoch, kind: "project_progress", subjectKind: "workflow_event", subjectId: { in: page.map(event => event.id) } }, select: { id: true, subjectId: true } });
    const byEvent = new Map(obligations.map(row => [row.subjectId, row.id]));
    const dispatch = createExecutionDispatch({ database, scheduler: { deliver: delivery => deliverProgressDispatch(database, delivery.reference) } });
    // The progress socket resets on any gap in seq, so a page publishes in order.
    for (const event of page) {
      const id = byEvent.get(event.id);
      if (!id) throw new Error("Progress event obligation unavailable");
      const outcome = await dispatch.deliver(id);
      if (outcome.status !== "acknowledged" && outcome.status !== "superseded") throw new Error("Progress event page unconfirmed");
    }
    if (events.length > 100) {
      const next = await database.$transaction(tx => append(tx, { kind: "maintenance", id: eventRangeId(range.projectId, page.at(-1)!.seq, range.through) }, new Date(0), reference.deploymentEpoch));
      continuationDispatchIds.push(next.reference.dispatchId);
    }
  } else if (reference.subject.kind === "maintenance") {
    const scope = decode(reference.subject.id);
    const projects = scope.projectId ? [{ id: scope.projectId }] : await database.project.findMany({ where: { workspaceId: scope.workspaceId, ...(scope.afterProjectId ? { id: { gt: scope.afterProjectId } } : {}) }, orderBy: { id: "asc" }, take: 100, select: { id: true } });
    if (!scope.projectId && projects.length === 100) {
      const next = await database.$transaction((tx) => append(tx, { kind: "maintenance", id: encode({ ...scope, afterProjectId: projects.at(-1)!.id }) }, new Date(scope.authorizedBefore), reference.deploymentEpoch));
      continuationDispatchIds.push(next.reference.dispatchId);
    }
    // Until the owning transaction committed, a request could still read the old access and mint a ticket
    // newer than the recorded cutoff. Delivery follows the commit, so its own clock covers every such ticket.
    // The bound keeps a late retry from ending access that was granted again since.
    const authorizedBefore = Math.min(Date.now(), scope.authorizedBefore + REVOCATION_COMMIT_MAX_MS);
    const revocation = { workspaceId: scope.workspaceId, ...(scope.actorUserId ? { actorUserId: scope.actorUserId } : {}), authorizedBefore, error: scope.error };
    // A Workspace-wide revocation also closes the Workspace channel, once, with its first page.
    // No channel's failure stops another's; any failure fails the delivery, and a retry repeats all (idempotent).
    const channels: Array<string | null> = [...(!scope.projectId && !scope.afterProjectId ? [null] : []), ...projects.map((project) => project.id)];
    const settled: PromiseSettledResult<void>[] = [];
    // Bound simultaneous DO calls as well as the SQL page.
    for (let offset = 0; offset < channels.length; offset += 10) {
      settled.push(...await Promise.allSettled(channels.slice(offset, offset + 10).map((projectId) => port.revoke({ projectId, ...revocation }))));
    }
    if (settled.some((result) => result.status === "rejected")) throw new Error("Progress revocation unconfirmed");
    // A deleted Project leaves every member's open lists: a notice, or failing that a durable resync.
    if (scope.projectId && scope.error === "project_inaccessible") {
      try { await port.notify(scope.workspaceId, [{ kind: "project", id: scope.projectId }]); }
      catch { await requestWorkspaceResync(database, scope.workspaceId, reference.deploymentEpoch); }
    }
  } else throw new Error("Unsupported progress dispatch subject");
  if (continuationDispatchIds.length) await port.registerContinuations(continuationDispatchIds);
  return { status: "confirmed_notified", destinationId: `project-progress:${reference.subject.id}`, continuationDispatchIds };
}

/** Fast post-commit delivery uses the same durable claim and checkpoint. A
 * failed push remains due in ExecutionDispatch for its normal retry owner. */
export async function deliverProgressAfterCommit(database: PrismaClient, records: readonly (ExecutionDispatchRecord | undefined)[]): Promise<void> {
  if (!progressDeliveryPort()) return;
  const dispatch = createExecutionDispatch({ database, scheduler: { deliver: (delivery) => deliverProgressDispatch(database, delivery.reference) } });
  for (const record of records) if (record) {
    try {
      const result = await dispatch.deliver(record.reference.dispatchId);
      if (result.status === "pending" || result.status === "unavailable") {
        await progressDeliveryPort()!.registerContinuations([record.reference.dispatchId]);
      }
      if (result.status !== "acknowledged") console.warn(JSON.stringify({ level: "warn", message: "progress_revocation_delivery_pending", dispatchId: record.reference.dispatchId, outcome: result.status }));
    }
    catch { console.warn(JSON.stringify({ level: "warn", message: "progress_revocation_delivery_pending", dispatchId: record.reference.dispatchId })); }
  }
}
