import { getPrismaClient } from "@narriflow/db/client";
import { deliverExecutionDispatches, getExecutionDispatch } from "@narriflow/services/execution-dispatch-runtime";
import { ExecutionDispatchError, executionDispatchRetryId, type ExecutionDispatchConfirmation, type ExecutionDispatchDeliveryResult, type ExecutionDispatchScheduler } from "@narriflow/services/execution-dispatch";
import { deliverProgressDispatch } from "@narriflow/services/progress-outbox";
import { createModalDispatch } from "@narriflow/services/modal-dispatch";
import { createModalBridgeClient } from "@narriflow/services/modal-bridge";
import { readServiceEnvironment } from "@narriflow/services/runtime-environment";
import { requireLocalFetchDevelopment } from "@narriflow/services/local-fetch-device";
import { executionKeyRing } from "../execution-keys";
import { executionDispatchReferenceSchema, type ExecutionDeadline, type ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { ApiWorkerBindings } from "../worker-bindings";
import { assertMetadataBound, dispatchBackupInstanceId, dispatchContinuationInstanceId, wakeRepeatsWaiter, workflowDispatchEventSchema, WORKFLOW_DISPATCH_EVENT } from "./protocol";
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
export function createWorkerModalDispatch() {
  const database = getPrismaClient(), environment = readServiceEnvironment();
  const keyId = environment.MODAL_BRIDGE_KEY_ID, origin = environment.MODAL_BRIDGE_ORIGIN;
  if (!database || !keyId || !origin) throw new ExecutionDispatchError("scheduler_unavailable");
  const key = executionKeyRing(environment.MODAL_BRIDGE_KEYS_JSON).get(keyId);
  if (!key) throw new ExecutionDispatchError("scheduler_unavailable");
  return createModalDispatch(database, createModalBridgeClient({ origin, keyId, key }));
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

/** Called in a request/command step's fresh scope. Only text settings and
 * bindings are captured; each SQL lookup resolves that invocation's client. */
export function createWorkerExecutionScheduler(bindings: ApiWorkerBindings): ExecutionDispatchScheduler {
  const scheduler = createDestinationScheduler(bindings);
  return {
    // A request's log line reports how long its destinations took to confirm.
    async deliver(delivery) {
      const startedAt = performance.now();
      try { return await scheduler.deliver(delivery); }
      finally { recordSchedulerCall(performance.now() - startedAt); }
    },
  };
}

function createDestinationScheduler(bindings: ApiWorkerBindings): ExecutionDispatchScheduler {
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
          // A known delivery failure registers its bounded retry immediately;
          // hourly safety reconciliation is recovery for abandoned gaps only.
          await registerProgressContinuations(bindings, [reference.dispatchId]);
          throw cause;
        }
      }
      if (reference.kind === "modal_execution") {
        if (delivery.mode !== "registration") throw new ExecutionDispatchError("invalid_dispatch");
        return createWorkerModalDispatch().spawn(reference);
      }
      if (reference.kind === "local_fetch") return deliverLocalFetchReference(reference, bindings);
      const binding = reference.kind === "import_pipeline" ? bindings.IMPORT_PIPELINE
        : reference.kind === "render_run" ? bindings.RENDER_RUN
        : reference.kind === "operation_driver" ? bindings.OPERATION_DRIVER
        : reference.kind === "maintenance" ? bindings.MAINTENANCE : null;
      if (!binding) throw new ExecutionDispatchError("scheduler_unavailable");
      const independent = () => createConfirmed(bindings.MAINTENANCE, dispatchContinuationInstanceId(reference), reference);
      if (delivery.deadlineKind !== null || /^(?:cancel_|stt_)[a-f0-9]{32}$/.test(delivery.wakeKind ?? "")) {
        const confirmed = await independent();
        return { ...confirmed, status: delivery.mode === "wake" ? "confirmed_notified" : confirmed.status };
      }
      if (delivery.mode === "registration") return createConfirmed(binding, delivery.instanceId, reference);
      const payload = workflowDispatchEventSchema.parse({ reference, wakeKind: delivery.wakeKind, deadlineKind: delivery.deadlineKind, observedDeadlineAt: delivery.observedDeadlineAt?.toISOString() ?? null });
      assertMetadataBound(payload);
      let waiterTold = false;
      try {
        const instance = await binding.get(delivery.instanceId);
        await instance.sendEvent({ type: WORKFLOW_DISPATCH_EVENT, payload });
        waiterTold = wakeRepeatsWaiter(reference, delivery.wakeKind) && LIVE.has((await instance.status()).status);
      } catch { /* The independently registered command owns delivery. */ }
      // sendEvent can acknowledge an event after the instance has closed. It
      // accelerates the original waiter, but only an independently confirmed
      // command guarantees that this committed obligation will be re-read. A
      // live waiter acts within a second, so its backup reads later instead of
      // competing with it for the same locks.
      const confirmed = waiterTold ? await createConfirmed(bindings.MAINTENANCE, dispatchBackupInstanceId(reference), reference) : await independent();
      return { status: "confirmed_notified", destinationId: confirmed.destinationId };
    },
  };
}

/** Executor outcomes commit their wakes first. A transient delivery failure then
 * continues in a retry Workflow on the outbox's own backoff, so a project does
 * not pause until the hourly sweep. If that cannot register either, the executor
 * gets the failure and replays its exact command. */
export function createExecutorWakeDelivery(bindings: ApiWorkerBindings) {
  return async (ids: readonly string[]): Promise<void> => {
    try { await deliverExecutionDispatches(ids); }
    catch (failure) {
      if (bindings.DEV_CLOUD) throw failure;
      await continueDispatchDelivery(bindings, ids);
      console.warn(JSON.stringify({ level: "warn", message: "executor_wake_delivery_continued", wakes: ids.length }));
    }
  };
}

/** Each still-open dispatch gets its retry Workflow, which redelivers on the
 * outbox's own backoff (a second for the first retry). */
async function continueDispatchDelivery(bindings: ApiWorkerBindings, ids: readonly string[]): Promise<void> {
  const dispatch = getExecutionDispatch(createWorkerExecutionScheduler(bindings));
  for (const id of new Set(ids)) {
    const record = await dispatch.read(id);
    if (!record || record.acknowledgedAt || record.deadLetteredAt) continue;
    await createConfirmed(bindings.MAINTENANCE, executionDispatchRetryId(record.reference), record.reference);
  }
}

/** Logs carry a stable code, never a driver's raw message (it can embed a connection string). */
function failureCode(error: unknown): string {
  if (error instanceof ExecutionDispatchError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^P\d{4}$/.test(code)) return code;
  return error instanceof Error ? error.name : "unknown";
}
/** The watch is optional work inside a driver step: the whole of it gets one bounded wait.
 * Registering and first delivering the check must finish before the last
 * `ACQUISITION_RETRY_RESERVE_MS` of it, which stay for handing a committed check to its retry Workflow. */
const ACQUISITION_WATCH_BUDGET_MS = 15_000;
const ACQUISITION_RETRY_RESERVE_MS = 5_000;
class AcquisitionWatchTimeout extends Error {
  override name = "AcquisitionWatchTimeout";
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new AcquisitionWatchTimeout()), ms); })]);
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
 * its retry Workflow rather than waiting for the hourly sweep. It never fails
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
      // A registration still in flight at the reserve may commit later: the hourly sweep then redelivers that row.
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
    // If this also fails, the hourly sweep redelivers the committed check, as before the retry existed.
    try { await continueDispatchDelivery(bindings, [state.check]); }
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

/** Each progress page is a distinct bounded Maintenance invocation. A parent
 * page acknowledges only after all continuation instances are confirmed. */
export async function registerProgressContinuations(bindings: ApiWorkerBindings, ids: readonly string[]): Promise<void> {
  if (ids.length > 100) throw new Error("Progress continuation limit exceeded");
  if (bindings.DEV_CLOUD) return bindings.DEV_CLOUD.progressContinuations(ids);
  const dispatch = getExecutionDispatch(createWorkerExecutionScheduler(bindings));
  for (const id of new Set(ids)) {
    const record = await dispatch.read(id);
    if (!record || record.reference.kind !== "project_progress") throw new Error("Progress continuation unavailable");
    await createConfirmed(bindings.MAINTENANCE, record.instanceId, record.reference);
  }
}
