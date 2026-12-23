import { NonRetryableError } from "cloudflare:workflows";
import { createDatabaseScope, getPrismaClient } from "@narriflow/db/client";
import { executionDispatchContinuationId } from "@narriflow/services/execution-dispatch";
import { getExecutionDispatch } from "@narriflow/services/execution-dispatch-runtime";
import { maxAdmittedRenderGroups, sweepRenderPermits } from "@narriflow/services/render-capacity";
import { readServiceEnvironment } from "@narriflow/services/runtime-environment";
import { wakeMessageSchema, type WakeMessage } from "@narriflow/validators/execution";
import { databaseConnectionString } from "../database-lane";
import type { ApiWorkerBindings } from "../worker-bindings";
import { workflowDomainRegistry } from "./domain-runtime";
import { canRunWhileFenced } from "./execution-fence";
import { relayWake, type RunWake, type WakeNext } from "./placed-relay";
import { createWorkerExecutionScheduler, failureCode, withTimeout } from "./scheduler";
import { type CommandScope, runScopedCommand, withCommandScope } from "./scoped-command";
import { armSweep, rearmSweep } from "./sweep";

/** The most Cloudflare delays one message. A longer wait is several hops. */
const MAX_DELAY_SECONDS = 86_400;
const FENCED_DELAY_MS = 60_000;
/** The budget and backoff of a Workflow command step: 2 minutes, then 6, 12 ... 60 seconds. */
const HANDLER_TIMEOUT_MS = 120_000;
const retryDelaySeconds = (attempts: number) => Math.min(60, 6 * attempts);
/** `max_retries` in wrangler.jsonc. Cloudflare does not say whether it counts the first delivery, so
 * the last one is attempt 10 or 11. */
const LAST_ATTEMPTS = 10;
/** A sweep message covers what its isolate committed in the first 30 of the 60 seconds before it arrives
 * (`sweep.ts`), so a sweep that started this recently has already covered it. */
const SWEEP_MERGE_MS = 10_000;
/** How often one message runs a handler that keeps naming a time already past. */
const OVERDUE_RUNS = 3;

type RunMessage = Extract<WakeMessage, { type: "run" }>;

/** Runs one message, in its own database scope. */
export function createWakeHandler(command = (env: ApiWorkerBindings): CommandScope => ({
  registry: () => workflowDomainRegistry(env),
  scope: () => createDatabaseScope({ connectionString: databaseConnectionString(env, "wake_message") }),
})): RunWake {
  // Asks again about the fence: while a deploy settles, the consumer can be the version before this one.
  return async (body, env) => defer(body, env, Date.now()) ?? consume(body, env, command(env));
}

/** Settles each message of a batch by itself, all at once; the work runs beside the database
 * (`placed-relay.ts`), one call and one database scope per message. A planned wait is a new message,
 * because retries are finite; `retry` is for failures only. */
export function createWakeConsumer(run: RunWake = relayWake) {
  // After a burst every isolate's sweep arrives at once, and they would hold up the messages of live work.
  // A sweep joins one this isolate started just before. That one keeps its own message until it succeeds.
  let sweptAt = -Infinity;
  return async (batch: MessageBatch<unknown>, env: ApiWorkerBindings): Promise<void> => {
    await Promise.all(batch.messages.map(async message => {
      const startedAt = Date.now(), parsed = wakeMessageSchema.safeParse(message.body);
      if (!parsed.success) {
        log("error", "wake_message_rejected", { attempts: message.attempts, errorCode: "invalid_wake_message" });
        message.ack();
        return;
      }
      const body = parsed.data, context = { ...describe(body), attempts: message.attempts };
      if (body.type === "sweep") {
        if (startedAt < sweptAt + SWEEP_MERGE_MS) { message.ack(); return; }
        sweptAt = startedAt;
      }
      try {
        const deferred = defer(body, env, startedAt);
        const next = deferred ?? await run(body, env);
        if (next) await env.WAKES.send(next.body, { delaySeconds: Math.min(MAX_DELAY_SECONDS, Math.max(1, Math.ceil(next.delayMs / 1_000))) });
        message.ack();
        // A retried message carries its first send time, so only a first attempt measures lag.
        if (!deferred) log("info", "wake_message_handled", { ...context, handlerMs: Date.now() - startedAt,
          ...(body.type === "run" && message.attempts === 1 ? { lagMs: startedAt - Math.max(message.timestamp.getTime(), body.notBefore ? Date.parse(body.notBefore) : 0) } : {}) });
      } catch (failure) {
        if (body.type === "sweep") sweptAt = -Infinity;
        if (failure instanceof NonRetryableError) {
          log("error", "wake_message_rejected", { ...context, errorCode: failure.message.split(":")[0] });
          message.ack();
          return;
        }
        const last = message.attempts >= LAST_ATTEMPTS;
        log(last ? "error" : "warn", last ? "wake_message_dead_lettered" : "wake_message_retried", { ...context, errorCode: failureCode(failure) });
        message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
      }
    }));
  };
}

/** Messages that wait again without opening a database scope: one that arrived before its time, and
 * any product work while a deploy or restore is fenced. After a restore the ledger refuses old references. */
function defer(body: WakeMessage, env: ApiWorkerBindings, now: number): WakeNext {
  if (body.type === "run" && body.notBefore && Date.parse(body.notBefore) > now + 1_000) return { body, delayMs: Date.parse(body.notBefore) - now };
  if (env.ADMISSION_STATE !== "fenced" || body.type === "sweep" || body.type === "run" && canRunWhileFenced(body.reference)) return null;
  return { body, delayMs: FENCED_DELAY_MS };
}

async function consume(body: WakeMessage, env: ApiWorkerBindings, command: CommandScope): Promise<WakeNext> {
  if (body.type === "run") return runReference(body, env, command);
  if (body.type === "sweep") return sweep(env, command);
  await armSweep(env);
  return withTimeout(withCommandScope(env, command.scope, async (): Promise<WakeNext> => {
    const outcome = await wakeDispatch(env).deliver(body.dispatchId);
    if (outcome.status === "pending") return { body, delayMs: outcome.retryAt.getTime() - Date.now() };
    if (outcome.status === "dead_lettered") throw new NonRetryableError("dispatch_dead_lettered");
    if (outcome.status === "unavailable") throw new Error("dispatch_unavailable");
    return null;
  }), HANDLER_TIMEOUT_MS);
}

const wakeDispatch = (env: ApiWorkerBindings) => getExecutionDispatch(createWorkerExecutionScheduler(env, { retryProgress: false }));

/** Delivers what is due, then grants free render permits. Arms a successor only while a row is owed or a waiter
 * could be granted, or an idle chain would never end. A fenced sweep does neither, because every delivery would
 * be refused and spend an attempt; it only keeps the next one coming. */
async function sweep(env: ApiWorkerBindings, command: CommandScope): Promise<null> {
  const owed = env.ADMISSION_STATE === "fenced" || await withTimeout(withCommandScope(env, command.scope, async () => {
    const dispatch = wakeDispatch(env);
    await dispatch.reconcile({ limit: 100 });
    const database = getPrismaClient();
    if (!database) throw new Error("A sweep requires a database scope");
    const waiting = await sweepRenderPermits(database, { max: maxAdmittedRenderGroups(readServiceEnvironment()), deliver: ids => dispatch.confirmAccepted(ids, null) });
    return await dispatch.owesDelivery() || waiting;
  }), HANDLER_TIMEOUT_MS);
  if (owed) await rearmSweep(env, HANDLER_TIMEOUT_MS);
  return null;
}

async function runReference({ reference }: RunMessage, env: ApiWorkerBindings, command: CommandScope): Promise<WakeNext> {
  // The scheduler gives these a Workflow instance: a consumer has no nine-minute budget.
  if (reference.subject.kind === "clip_selection_window") throw new NonRetryableError("wake_subject_refused");
  for (let overdue = 0; overdue <= OVERDUE_RUNS; overdue++) {
    const directive = await withTimeout(runScopedCommand(env, { reference, wake: { type: "start" }, instanceId: executionDispatchContinuationId(reference) }, command), HANDLER_TIMEOUT_MS);
    if (directive.type === "complete") return null;
    const delayMs = Date.parse(directive.until) - Date.now();
    if (delayMs > 0) return { body: { type: "run", reference, notBefore: directive.until }, delayMs };
  }
  throw new Error("wake_overdue");
}

/** Safe fields only: a subject id can be a cursor or carry an attempt token. */
function describe(body: WakeMessage) {
  return { type: body.type, ...(body.type === "run" ? { dispatchId: body.reference.dispatchId, kind: body.reference.kind, subjectKind: body.reference.subject.kind }
    : body.type === "deliver" ? { dispatchId: body.dispatchId } : {}) };
}
function log(level: "info" | "warn" | "error", message: string, context: Record<string, unknown>) {
  console.warn(JSON.stringify({ level, message, ...context }));
}
