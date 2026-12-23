import { logFailure } from "./log-failure";
import type { Prisma, PrismaClient } from "@prisma/client";
import { getPrismaClient } from "@narriflow/db/client";
import { AsyncLocalStorage } from "node:async_hooks";
import { createExecutionDispatch, ExecutionDispatchError, ExecutionDispatchPendingError, type ExecutionDispatchDeliveryResult, type ExecutionDispatchOptions, type ExecutionDispatchScheduler } from "./execution-dispatch";

type Tx = Prisma.TransactionClient;

const invocation = new AsyncLocalStorage<Set<string>>();
const transactionIds = new WeakMap<Tx, Set<string>>();
const flushObservers = new WeakMap<Set<string>, ExecutionDispatchFlushObserver>();

/** Sees the current invocation's flush: `flush` when delivery of collected IDs begins, `settled` once the invocation finishes. */
export interface ExecutionDispatchFlushObserver { flush(): void; settled(): void }
/** Observes the flush of the invocation this call runs in. Returns false when no invocation collects dispatches. */
export function observeExecutionDispatchFlush(observer: ExecutionDispatchFlushObserver): boolean {
  const ids = invocation.getStore();
  if (!ids) return false;
  flushObservers.set(ids, observer);
  return true;
}

/** An invocation owns its aftercommit flush and the resulting safe receipt. */
export function hasExecutionDispatchCollector(): boolean { return invocation.getStore() !== undefined; }

export function collectExecutionDispatch(tx: Tx, id: string): void {
  let ids = transactionIds.get(tx);
  if (!ids) { ids = new Set(); transactionIds.set(tx, ids); }
  ids.add(id);
  invocation.getStore()?.add(id);
}

/** Include these IDs in the same native receipt as its domain changes. */
export function takeExecutionDispatchIds(tx: Tx): string[] {
  const ids = transactionIds.get(tx);
  transactionIds.delete(tx);
  return ids ? [...ids] : [];
}

export interface ExecutionDispatchScopeOptions {
  database: PrismaClient;
  deliver(ids: readonly string[]): Promise<void>;
  /** Takes the committed dispatches the caller's result does not depend on (`runsBehindResult`) past the result, so
   * neither their time nor their failure reaches the caller; each stays a durable obligation. Without it they are
   * delivered like the rest. */
  deliverInBackground?(ids: readonly string[]): void;
  /** An actual RPC can outlive its outer HTTP response and must flush its own work. */
  independent?: boolean;
}

export interface ExecutionRegistrationReceipt {
  exportId?: string;
  receiptId?: string;
  sessionId?: string;
  uploadId?: string;
  projectId?: string;
  queuedJobId?: string;
  ingestJobId?: string;
  workflowRunId?: string;
  operationId?: string;
  taskId?: string;
  operation?: { kind: "intake" | "generation" | "export"; id: string };
}

/** The error transport retains only durable identifiers, never tool content,
 * grants, provider text or an arbitrary successful response body. */
export function executionRegistrationReceipt(value: unknown): ExecutionRegistrationReceipt {
  const record = (raw: unknown): Record<string, unknown> => raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const uuid = (raw: unknown): raw is string => typeof raw === "string" && raw.length === 36 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(raw);
  const root = record(value), httpData = record(root.data), upload = record(root.upload), data = record(record(root.structuredContent).data), lineage = record(record(root._meta)["narriflow/operation"]);
  const receipt: ExecutionRegistrationReceipt = {};
  for (const key of ["sessionId", "uploadId", "projectId", "queuedJobId", "ingestJobId", "workflowRunId", "taskId", "receiptId", "exportId"] as const) {
    const id = [root[key], httpData[key], upload[key], data[key],
      ...(key === "projectId" ? [record(root.project).id, record(httpData.project).id, record(data.project).id] : []),
      key === "projectId" ? lineage.projectId : key === "exportId" ? record(root.export).id ?? record(httpData.export).id ?? record(data.export).id : undefined].find(uuid);
    if (id) receipt[key] = id;
  }
  if (!receipt.exportId) {
    const snapshot = [root, httpData, data].find(item => uuid(item.id) && uuid(item.clipId) && uuid(item.projectId) &&
      Number.isSafeInteger(item.editorRevision) && Array.isArray(item.variants) && ["queued", "rendering", "partial_ready", "ready", "failed"].includes(String(item.status)));
    if (snapshot) receipt.exportId = snapshot.id as string;
  }
  const operationId = [root.operationId, httpData.operationId, data.operationId, record(root.operation).operationId, record(upload.operation).operationId].find(id => uuid(id) || typeof id === "string" && id.length === 26 && /^op_[A-Za-z0-9_-]{23}$/.test(id));
  if (typeof operationId === "string") receipt.operationId = operationId;
  const operation = [record(root.operation), record(httpData.operation), record(data.operation), { kind: lineage.domainKind, id: lineage.domainId }, { kind: "export", id: receipt.exportId }]
    .find(item => ["intake", "generation", "export"].includes(String(item.kind)) && uuid(item.id));
  if (operation) receipt.operation = { kind: operation.kind as "intake" | "generation" | "export", id: operation.id as string };
  return receipt;
}

const SETTLE_RETRIES = 4;
const SETTLE_WAIT_MS = 500;

/** For HTTP boundaries, after a handler has succeeded. A running Workflow can hold a
 * dispatch's lease at that moment, and it clears within a second or two, so a request
 * waits for it rather than failing work that is about to land. Workflows keep the plain
 * delivery: they turn a pending dispatch into a durable sleep. */
export async function settleExecutionDispatches(ids: readonly string[], dependencies: { deliver?(ids: readonly string[]): Promise<void>; wait?(ms: number): Promise<void> } = {}): Promise<void> {
  const deliver = dependencies.deliver ?? deliverExecutionDispatches;
  const wait = dependencies.wait ?? (ms => new Promise<void>(resolve => { setTimeout(resolve, ms); }));
  for (let retry = 0; ; retry++) {
    try { return await deliver(ids); } catch (error) {
      if (!(error instanceof ExecutionDispatchPendingError) || retry >= SETTLE_RETRIES) throw error;
      await wait(SETTLE_WAIT_MS);
    }
  }
}

/** Only HTTP/RPC boundaries construct this after the handler has returned.
 * The ordinary service/Workflow collector preserves its original failure. */
export class ExecutionRegistrationPendingError extends Error {
  readonly code = "scheduler_registration_pending";
  readonly receipt: ExecutionRegistrationReceipt;
  readonly retryAfterSeconds: number;
  constructor(receipt: ExecutionRegistrationReceipt, cause: unknown) {
    super("The request was saved, but scheduling is not confirmed. Retry the same request.", { cause });
    this.name = "ExecutionRegistrationPendingError";
    this.receipt = receipt;
    this.retryAfterSeconds = cause instanceof ExecutionDispatchPendingError ? Math.min(86400, Math.max(1, Math.ceil((cause.retryAt.getTime() - Date.now()) / 1000))) : 1;
  }
}

/** Must run inside the invocation's DB scope. Only explicitly collected,
 * committed obligations are read, never the global outbox. */
export async function withExecutionDispatches<T>(operation: () => Promise<T>, options?: Partial<ExecutionDispatchScopeOptions>): Promise<T> {
  if (invocation.getStore() && !options?.independent) return operation();
  const deliver = options?.deliver ?? deliverExecutionDispatches;
  const collected = new Set<string>();
  return invocation.run(collected, async () => {
    try {
      let result: T | undefined;
      let failed = false;
      let failure: unknown;
      try { result = await operation(); } catch (error) { failed = true; failure = error; }
      // The current Workflow must register its prerequisite before dependent
      // work. Replaying the command after this persisted retry repairs the same
      // committed IDs; an automatic flush cannot bypass that prerequisite.
      if(failed&&failure instanceof ExecutionDispatchPendingError)throw failure;
      const ids = [...collected];
      // DO-only invocations must retain the database scope's lazy construction.
      const database = ids.length ? (options?.database ?? getPrismaClient()) : null;
      if (ids.length && !database) throw new Error("Execution dispatch requires a database scope");
      if (ids.length) notify(collected, "flush");
      for (let offset = 0; offset < ids.length; offset += 128) {
        // A rolled-back transaction may have collected a tentative UUID. It
        // never escaped into PostgreSQL and cannot be scheduled here.
        const committed = await database!.executionDispatch.findMany({ where: { id: { in: ids.slice(offset, offset + 128) } }, select: { id: true, kind: true, subjectKind: true, subjectId: true } });
        const behind = options?.deliverInBackground ? committed.filter(runsBehindResult) : [];
        if (behind.length) options!.deliverInBackground!(behind.map(row => row.id));
        const awaited = committed.filter(row => !behind.includes(row));
        if (awaited.length) await deliver(awaited.map(row => row.id));
      }
      if (failed) throw failure;
      return result as T;
    } finally {
      notify(collected, "settled");
    }
  });
}

/** A progress event drain only moves open pages. An Upload Session's driver only finishes or cleans up what the
 * browser leaves behind: the upload itself needs its grants, and its hand-off is the Ingest Job's own dispatch. */
function runsBehindResult(row: { kind: string; subjectKind: string; subjectId: string }): boolean {
  return row.kind === "project_progress" && row.subjectKind === "maintenance" && row.subjectId.startsWith("pe1.")
    || row.kind === "operation_driver" && row.subjectKind === "upload_session";
}

/** An observer only logs: its failure never changes the command's result or its delivery. */
function notify(collected: Set<string>, event: keyof ExecutionDispatchFlushObserver): void {
  try { flushObservers.get(collected)?.[event](); } catch { /* observation is best effort */ }
}


const scheduling = new AsyncLocalStorage<ExecutionDispatchScheduler>();
export function withExecutionDispatchScheduler<T>(scheduler: ExecutionDispatchScheduler, operation: () => T): T {
  return scheduling.run(scheduler, operation);
}

/** Resolve the current invocation's client; never cache a service across scopes. */
export function getExecutionDispatch(scheduler = scheduling.getStore(), options?: ExecutionDispatchOptions) {
  if (!scheduler) throw new ExecutionDispatchError("scheduler_unavailable");
  const current = () => {
    const database = getPrismaClient();
    if (!database) throw new Error("Execution dispatch requires a database scope");
    return database;
  };
  current();
  return createExecutionDispatch({ get database() { return current(); }, scheduler, options });
}

/** Domain commits return identifiers. Confirmation happens after commit, and
 * exact callback/Workflow replays redeliver any unconfirmed obligations. */
export async function deliverExecutionDispatches(ids: readonly string[]): Promise<void> {
  if (ids.length > 128) throw new ExecutionDispatchError("invalid_dispatch");
  if (!ids.length) return;
  const dispatch = getExecutionDispatch(), unique = [...new Set(ids)];
  // Up to four are claimed side by side, so a read first would only add a round trip.
  const open = unique.length > DELIVERY_CONCURRENCY ? await withoutAcknowledgedDispatches(getPrismaClient()!, unique) : unique;
  await deliverDispatchesRolling(open, id => dispatch.deliver(id));
}

const DELIVERY_CONCURRENCY = 4;

/** A parent hands over all its children's dispatches on every wake, and most were confirmed long ago. Delivering one
 * of those changes nothing but costs a claim transaction, so one read drops them. Missing IDs stay and still fail. */
export async function withoutAcknowledgedDispatches(database: Pick<PrismaClient, "executionDispatch">, ids: readonly string[]): Promise<string[]> {
  const acknowledged = new Set((await database.executionDispatch.findMany({
    where: { id: { in: [...ids] }, acknowledgedAt: { not: null }, destinationId: { not: null } }, select: { id: true } })).map(row => row.id));
  return ids.filter(id => !acknowledged.has(id));
}

/** Four deliveries at a time, the next one starting as soon as one ends. After the first delivery that is not
 * settled no new one starts, but those already claimed finish: an abandoned claim holds its dispatch for a full
 * lease. The outcome covers every started delivery, and an unavailable one outranks a pending one. */
export async function deliverDispatchesRolling(ids: readonly string[], deliver: (id: string) => Promise<ExecutionDispatchDeliveryResult>): Promise<void> {
  const retryTimes: number[] = [];
  let cursor = 0, unavailable = false;
  await Promise.all(Array.from({ length: Math.min(DELIVERY_CONCURRENCY, ids.length) }, async () => {
    while (cursor < ids.length && !unavailable && !retryTimes.length) {
      const id = ids[cursor++]!;
      let result: ExecutionDispatchDeliveryResult;
      try { result = await deliver(id); } catch { unavailable = true; return; }
      if (result.status === "pending") retryTimes.push(result.retryAt.getTime());
      else if (result.status !== "acknowledged" && result.status !== "superseded") unavailable = true;
      if (result.status === "dead_lettered") {
        logFailure("execution_dispatch_dead_lettered", Object.assign(new Error("A dispatch ran out of delivery attempts"), { code: result.errorCode }), { dispatchId: result.dispatchId });
      }
    }
  }));
  if (unavailable) throw new ExecutionDispatchError("scheduler_unavailable");
  if (retryTimes.length) throw new ExecutionDispatchPendingError(new Date(Math.min(...retryTimes)));
}
