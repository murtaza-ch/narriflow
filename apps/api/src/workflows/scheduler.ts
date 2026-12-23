import { getPrismaClient, releaseDatabaseClient } from "@narriflow/db/client";
import { deliverExecutionDispatches, getExecutionDispatch } from "@narriflow/services/execution-dispatch-runtime";
import { ExecutionDispatchError, type ExecutionDispatchConfirmation, type ExecutionDispatchDeliveryResult, type ExecutionDispatchScheduler } from "@narriflow/services/execution-dispatch";
import { deliverProgressDispatch } from "@narriflow/services/progress-outbox";
import { createModalDispatch } from "@narriflow/services/modal-dispatch";
import { createModalBridgeClient } from "@narriflow/services/modal-bridge";
import { readServiceEnvironment } from "@narriflow/services/runtime-environment";
import { requireLocalFetchDevelopment } from "@narriflow/services/local-fetch-device";
import { executionKeyRing } from "../execution-keys";
import { executionDispatchReferenceSchema, type ExecutionDeadline, type ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { ApiWorkerBindings } from "../worker-bindings";
import { assertMetadataBound, dispatchContinuationInstanceId, WAKE_BACKUP_DELAY_MS, wakeRepeatsWaiter, workflowDispatchEventSchema, WORKFLOW_DISPATCH_EVENT } from "./protocol";
import { canRunWhileFenced } from "./execution-fence";
import { recordSchedulerCall } from "../http/logging";

/** The instance can still read an event it has accepted. */
const LIVE = new Set(["queued", "running", "waiting"]);
const REGISTERED = new Set(["queued", "running", "paused", "errored", "terminated", "complete", "waiting", "waitingForPause"]);
/** A reconnect may redeliver an acknowledged mailbox message. Only the
 * database acquire command can grant the device an executor owner. */
export async function deliverLocalFetchReference(reference: ExecutionDispatchReference, bindings: ApiWorkerBindings): Promise<ExecutionDispatchConfirmation> {
  const database = getPrismaClient();
  if (!database || !bindings.LOCAL_FETCH_MAILBOX || reference.kind !== "local_fetch" || reference.subject.kind !== "ingest_job") throw new ExecutionDispatchError("scheduler_unavailable");
  const job = await database.ingestJob.findUnique({ where: { id: reference.subject.id }, include: { project: { select: { workspaceId: true } } } });
  if (!job || job.deploymentEpoch !== reference.deploymentEpoch || job.generation !== reference.generation || !["queued", "running"].includes(job.status) || job.jobType !== "link_import" ||
    !job.payload || Array.isArray(job.payload) || typeof job.payload !== "object" || job.payload.provider !== "youtube") throw new ExecutionDispatchError("invalid_dispatch");
  requireLocalFetchDevelopment(readServiceEnvironment(), job.project.workspaceId);
  const attempts = await database.executionAttempt.findMany({ where: { dispatchId: reference.dispatchId }, take: 2 });
  const attempt = attempts[0];
  if (attempts.length !== 1 || !attempt || attempt.inputHash !== reference.inputHash || attempt.functionName !== "fetch_source") throw new ExecutionDispatchError("invalid_dispatch");
  const confirmed = await bindings.LOCAL_FETCH_MAILBOX.getByName(job.project.workspaceId).deliver({ reference, attemptToken: attempt.attemptToken });
  // A native spawn is a registration: the mailbox holds it for the device to acquire.
  return { status: "confirmed_created", destinationId: confirmed.destinationId };
}

/** Text settings are read per call; each command resolves its own client. */
export function createWorkerModalDispatch({ releaseForSpawn = false }: Pick<SchedulerOptions, "releaseForSpawn"> = {}) {
  const database = getPrismaClient(), environment = readServiceEnvironment();
  const keyId = environment.MODAL_BRIDGE_KEY_ID, origin = environment.MODAL_BRIDGE_ORIGIN;
  if (!database || !keyId || !origin) throw new ExecutionDispatchError("scheduler_unavailable");
  const key = executionKeyRing(environment.MODAL_BRIDGE_KEYS_JSON).get(keyId);
  if (!key) throw new ExecutionDispatchError("scheduler_unavailable");
  return createModalDispatch(database, createModalBridgeClient({ origin, keyId, key }), releaseForSpawn ? { releaseDatabase: releaseDatabaseClient } : {});
}
async function createConfirmed(binding: Workflow, id: string, reference: ExecutionDispatchReference): Promise<ExecutionDispatchConfirmation> {
  assertMetadataBound(reference);
  try {
    const instance = await binding.create({ id, params: reference });
    if (instance.id !== id) throw new ExecutionDispatchError("invalid_confirmation");
    return { status: "confirmed_created", destinationId: id };
  } catch (error) {
    // A create transport failure is ambiguous. Confirm independently rather
    // than interpreting every exception as an already-existing instance.
    try {
      const instance = await binding.get(id);
      const status = await instance.status();
      if (instance.id === id && REGISTERED.has(status.status)) return { status: "confirmed_existing", destinationId: id };
    } catch { /* Preserve the original registration failure. */ }
    throw error;
  }
}

interface SchedulerOptions {
  /** False when the caller itself repeats a failed delivery, so one failure never leaves two owners. */
  retryProgress?: boolean;
  /** Returns the scope's Database Slot while Modal answers a spawn. Only for a caller that delivers one
   * dispatch at a time and keeps no client across it: the scope opens a fresh one afterwards. */
  releaseForSpawn?: boolean;
}

/** Called in a request/command step's fresh scope. Only text settings and
 * bindings are captured; each SQL lookup resolves that invocation's client. */
export function createWorkerExecutionScheduler(bindings: ApiWorkerBindings, options: SchedulerOptions = {}): ExecutionDispatchScheduler {
  const scheduler = createDestinationScheduler(bindings, options);
  return {
    // A request's log line reports how long its destinations took to confirm.
    async deliver(delivery) {
      const startedAt = performance.now();
      try { return await scheduler.deliver(delivery); }
      finally { recordSchedulerCall(performance.now() - startedAt); }
    },
  };
}

function createDestinationScheduler(bindings: ApiWorkerBindings, { retryProgress = true, releaseForSpawn }: SchedulerOptions): ExecutionDispatchScheduler {
  return {
    async deliver(delivery) {
      const reference = executionDispatchReferenceSchema.parse(delivery.reference);
      assertMetadataBound(delivery.reference);
      // Restore metadata can advance while every physical consumer remains
      // stopped. A refused dispatch stays pending; it is never acknowledged.
      if (bindings.ADMISSION_STATE === "fenced" && !canRunWhileFenced(reference)) throw new ExecutionDispatchError("scheduler_unavailable");
      if (bindings.DEV_CLOUD) return bindings.DEV_CLOUD.dispatch(reference);
      if (reference.kind === "project_progress") {
        const database = getPrismaClient();
        if (!database) throw new Error("Progress dispatch requires a database scope");
        try { return await deliverProgressDispatch(database, reference); }
        catch (cause) {
          // A known delivery failure enqueues its bounded retry immediately;
          // the sweep is recovery for abandoned gaps only.
          if (retryProgress) await enqueueDeliveries(bindings, [reference.dispatchId], DELIVERY_RETRY_SECONDS);
          throw cause;
        }
      }
      if (reference.kind === "modal_execution") {
        if (delivery.mode !== "registration") throw new ExecutionDispatchError("invalid_dispatch");
        return createWorkerModalDispatch({ releaseForSpawn }).spawn(reference);
      }
      if (reference.kind === "local_fetch") return deliverLocalFetchReference(reference, bindings);
      const wake = delivery.mode === "wake";
      // Runs this reference's handler once, whatever its own instance is doing. A row that names
      // no waiter is confirmed by its own instance id, as the ledger requires of a registration.
      const run = async (delayMs = 0): Promise<ExecutionDispatchConfirmation> => {
        // A selection window's command can hold a provider call for nine minutes, longer than a
        // consumer may keep its place, so it gets a Workflow instance.
        if (reference.subject.kind === "clip_selection_window") {
          const confirmed = await createConfirmed(bindings.OPERATION_DRIVER, dispatchContinuationInstanceId(reference), reference);
          return wake ? { ...confirmed, status: "confirmed_notified" } : confirmed;
        }
        await bindings.WAKES.send({ type: "run", reference, ...(delayMs ? { notBefore: new Date(Date.now() + delayMs).toISOString() } : {}) }, { delaySeconds: delayMs / 1_000 });
        return wake ? { status: "confirmed_notified", destinationId: `queue:${reference.dispatchId}` } : { status: "confirmed_created", destinationId: delivery.instanceId };
      };
      if (reference.kind === "maintenance") {
        // The restore operator describes and restarts a page by its instance id.
        return !wake && reference.subject.id.startsWith("rs2.") ? createConfirmed(bindings.OPERATION_DRIVER, delivery.instanceId, reference) : run();
      }
      const binding = reference.kind === "import_pipeline" ? bindings.IMPORT_PIPELINE
        : reference.kind === "render_run" ? bindings.RENDER_RUN
        : reference.kind === "operation_driver" ? bindings.OPERATION_DRIVER : null;
      if (!binding) throw new ExecutionDispatchError("scheduler_unavailable");
      if (delivery.deadlineKind !== null || /^(?:cancel_|stt_)[a-f0-9]{32}$/.test(delivery.wakeKind ?? "")) return run();
      if (!wake) return createConfirmed(binding, delivery.instanceId, reference);
      const payload = workflowDispatchEventSchema.parse({ reference, wakeKind: delivery.wakeKind, deadlineKind: delivery.deadlineKind, observedDeadlineAt: delivery.observedDeadlineAt?.toISOString() ?? null });
      assertMetadataBound(payload);
      let waiterTold = false;
      try {
        const instance = await binding.get(delivery.instanceId);
        await instance.sendEvent({ type: WORKFLOW_DISPATCH_EVENT, payload });
        waiterTold = wakeRepeatsWaiter(reference, delivery.wakeKind) && LIVE.has((await instance.status()).status);
      } catch { /* The separately accepted command owns delivery. */ }
      // sendEvent can acknowledge an event after the instance has closed. It
      // accelerates the original waiter, but only a separately accepted command
      // guarantees that this committed obligation will be re-read. A live waiter
      // acts within a second, so its backup reads later instead of competing
      // with it for the same locks.
      return run(waiterTold ? WAKE_BACKUP_DELAY_MS : 0);
    },
  };
}

/** The native driver's deliveries. A spawn that is alone returns the Database Slot while Modal answers;
 * beside others it would close the client they are using. */
export function deliverNativeDispatches(bindings: ApiWorkerBindings, ids: readonly string[]): Promise<ExecutionDispatchDeliveryResult[]> {
  const dispatch = getExecutionDispatch(createWorkerExecutionScheduler(bindings, { releaseForSpawn: ids.length === 1 }));
  return Promise.all(ids.map(id => dispatch.deliver(id)));
}

/** The first retry of a delivery that just failed; the row's own backoff starts at the same second. */
const DELIVERY_RETRY_SECONDS = 1;
const QUEUE_BATCH_MAX = 100;

/** Hands committed rows to the wake Queue, which redelivers each on the outbox's own backoff. It
 * reads nothing, so a database fault cannot stop it; a row that is already settled costs one read there. */
async function enqueueDeliveries(bindings: ApiWorkerBindings, ids: readonly string[], delaySeconds: number): Promise<void> {
  const messages = [...new Set(ids)].map(dispatchId => ({ body: { type: "deliver" as const, dispatchId } }));
  for (let offset = 0; offset < messages.length; offset += QUEUE_BATCH_MAX) await bindings.WAKES.sendBatch(messages.slice(offset, offset + QUEUE_BATCH_MAX), { delaySeconds });
}

/** Executor outcomes commit their wakes first. A transient delivery failure then
 * continues in the wake Queue on the outbox's own backoff, so a project does not
 * pause until the next sweep. If that is refused too, the executor gets the
 * failure and replays its exact command. */
export function createExecutorWakeDelivery(bindings: ApiWorkerBindings) {
  return async (ids: readonly string[]): Promise<void> => {
    try { await deliverExecutionDispatches(ids); }
    catch (failure) {
      if (bindings.DEV_CLOUD) throw failure;
      await enqueueDeliveries(bindings, ids, DELIVERY_RETRY_SECONDS);
      console.warn(JSON.stringify({ level: "warn", message: "executor_wake_delivery_continued", wakes: ids.length }));
    }
  };
}

/** Logs carry a stable code, never a driver's raw message (it can embed a connection string). */
export function failureCode(error: unknown): string {
  if (error instanceof ExecutionDispatchError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^P\d{4}$/.test(code)) return code;
  return error instanceof Error ? error.name : "unknown";
}
/** The watch is optional work inside a driver step: the whole of it gets one bounded wait.
 * Registering and first delivering the check must finish before the last
 * `ACQUISITION_RETRY_RESERVE_MS` of it, which stay for handing a committed check to the wake Queue. */
const ACQUISITION_WATCH_BUDGET_MS = 15_000;
const ACQUISITION_RETRY_RESERVE_MS = 5_000;
class WorkTimeout extends Error {
  override name = "WorkTimeout";
}

/** Stops waiting, never the work: a query still in flight finishes or dies with its invocation. */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new WorkTimeout()), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

export interface AcquisitionWatchPorts {
  /** Commits the acquisition check for a spawned Modal attempt; null when there is nothing to watch. */
  register(reference: ExecutionDispatchReference): Promise<string | null>;
  deliver(id: string): Promise<ExecutionDispatchDeliveryResult>;
}

/** Starts the acquisition watch after a confirmed spawn. The check must arm
 * within the 180 s acquisition window, so an unconfirmed delivery continues in
 * the wake Queue rather than waiting for the next sweep. It never fails
 * the driver step, and holds it at most `ACQUISITION_WATCH_BUDGET_MS`: a lost
 * watch costs detection only. A query still in flight at the budget is not
 * cancelled; the driver simply stops waiting for it. */
export function createAcquisitionWatch(bindings: ApiWorkerBindings, ports: AcquisitionWatchPorts = {
  register: reference => createWorkerModalDispatch().watchAcquisition(reference),
  deliver: id => getExecutionDispatch().deliver(id),
}, budgetMs = ACQUISITION_WATCH_BUDGET_MS, retryReserveMs = ACQUISITION_RETRY_RESERVE_MS) {
  async function watch(dispatchId: string, reference: ExecutionDispatchReference, state: { check: string | null }, reserveAt: number): Promise<void> {
    const untilReserve = () => Math.max(0, reserveAt - Date.now());
    try {
      // A registration still in flight at the reserve may commit later: the next sweep then delivers that row.
      state.check = await withTimeout(ports.register(reference), untilReserve());
      if (!state.check) return;
      const outcome = await withTimeout(ports.deliver(state.check), untilReserve());
      if (outcome.status === "acknowledged") return;
      console.warn(JSON.stringify({ level: "warn", message: "modal_acquisition_watch_unacknowledged", dispatchId, checkId: state.check, status: outcome.status }));
    } catch (error) {
      console.warn(JSON.stringify({ level: "warn", message: "modal_acquisition_watch_deferred", dispatchId, ...(state.check ? { checkId: state.check } : {}), errorCode: failureCode(error) }));
    }
    // A check that never committed has no outbox row, so nothing can redeliver it:
    // this attempt is then watched only by its operation deadline.
    if (!state.check) return;
    // If this also fails, the next sweep delivers the committed check.
    try { await enqueueDeliveries(bindings, [state.check], DELIVERY_RETRY_SECONDS); }
    catch (error) {
      console.warn(JSON.stringify({ level: "warn", message: "modal_acquisition_retry_unregistered", dispatchId, checkId: state.check, errorCode: failureCode(error) }));
    }
  }
  return async (deadline: ExecutionDeadline): Promise<void> => {
    if (deadline.reference.kind !== "modal_execution") return;
    const dispatchId = deadline.reference.dispatchId, state: { check: string | null } = { check: null };
    const started = Date.now();
    try { await withTimeout(watch(dispatchId, deadline.reference, state, started + budgetMs - retryReserveMs), budgetMs); }
    catch (error) {
      console.warn(JSON.stringify({ level: "warn", message: "modal_acquisition_watch_timeout", dispatchId, ...(state.check ? { checkId: state.check } : {}), errorCode: failureCode(error) }));
    }
  };
}

/** Each progress page is a distinct bounded delivery. A parent page
 * acknowledges only after the Queue has accepted all its continuations. */
export async function registerProgressContinuations(bindings: ApiWorkerBindings, ids: readonly string[]): Promise<void> {
  if (ids.length > 100) throw new Error("Progress continuation limit exceeded");
  if (bindings.DEV_CLOUD) return bindings.DEV_CLOUD.progressContinuations(ids);
  await enqueueDeliveries(bindings, ids, 0);
}
