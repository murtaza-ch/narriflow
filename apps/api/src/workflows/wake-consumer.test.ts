import { afterEach, beforeEach, expect, jest, mock, setSystemTime, spyOn, test } from "bun:test";
import { DatabaseScope } from "@narriflow/db/client";
import { ExecutionDispatchPendingError } from "@narriflow/services/execution-dispatch";
import type { ExecutionDispatchReference, WakeMessage } from "@narriflow/validators/execution";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { ApiWorkerBindings } from "../worker-bindings";
import { nextArmingWindow } from "./arming-window";
import type { WorkflowCommand, WorkflowDirective } from "./protocol";

mock.module("cloudflare:workers", () => ({ WorkflowEntrypoint: class {}, DurableObject: class {}, WorkerEntrypoint: class {} }));
mock.module("cloudflare:workflows", () => ({ NonRetryableError: class NonRetryableError extends Error {} }));
const { NonRetryableError } = await import("cloudflare:workflows");
const { createWakeConsumer, createWakeHandler } = await import("./wake-consumer");
const { createRelay } = await import("./placed-relay");

const now = Date.parse("2026-12-22T10:00:00.000Z"), iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
const reference: ExecutionDispatchReference = { dispatchId: crypto.randomUUID(), kind: "operation_driver", subject: { kind: "render_group", id: crypto.randomUUID() }, deploymentEpoch: 4, generation: 1, inputHash: "a".repeat(64) };
const restorePage: ExecutionDispatchReference = { ...reference, kind: "maintenance", subject: { kind: "maintenance", id: "rs2.3.3.4.1793440800000.attempts" } };
const run: WakeMessage = { type: "run", reference }, deliver: WakeMessage = { type: "deliver", dispatchId: reference.dispatchId };
const complete: WorkflowDirective = { type: "complete", disposition: "terminal" };

let warn: ReturnType<typeof spyOn>;
beforeEach(() => { setSystemTime(now); warn = spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { setSystemTime(); warn.mockRestore(); });
const lines = (message: string) => warn.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0]))).filter((line: { message: string }) => line.message === message);

const relayKeys = { PROGRESS_CONNECT_KEY_ID: "k", PROGRESS_CONNECT_KEYS_JSON: JSON.stringify({ k: Buffer.alloc(32, 7).toString("base64url") }) };

/** Consumes one message, through the relay as deployed. Sweeps this isolate arms are its own business and are left out of `sent`. */
async function consume(body: unknown, options: { handler?: (command: WorkflowCommand) => Promise<unknown>; attempts?: number; timestamp?: number; state?: string; refuse?: boolean; refuseSweep?: boolean; client?: unknown; kinds?: object } = {}) {
  const sent: { body: WakeMessage; delaySeconds?: number }[] = [], sweeps: unknown[] = [], outcome: unknown[] = [], commands: WorkflowCommand[] = [], order: string[] = [];
  let scopes = 0;
  const handler = async (command: WorkflowCommand) => { commands.push(command); return (options.handler ?? (async () => complete))(command); };
  const relay = createRelay({ command: async () => { throw new Error("not a command"); }, wake: createWakeHandler(() => ({
    registry: () => ({ operation_driver: { render_group: handler, clip_selection_window: handler }, maintenance: { maintenance: handler } } as never),
    scope: () => { scopes++; order.push("scope"); return new DatabaseScope({ createClient: () => ({ client: (options.client ?? {}) as PrismaClient, dispose: async () => {} }) }); },
  })) });
  const env = { ...relayKeys, PLACED_SELF: { fetch: (request: Request) => relay(request, env) }, ADMISSION_STATE: options.state ?? "open", RENDER_MAX_ADMITTED_GROUPS: "20", WAKES: { send: async (message: WakeMessage, given: { delaySeconds: number }) => {
    if (message.type === "sweep") {
      order.push("sweep");
      if (options.refuseSweep) throw new Error("Queue unavailable");
      sweeps.push(given);
      return;
    }
    if (options.refuse) throw new Error("Queue unavailable");
    expect(outcome).toEqual([]); // The current message is acknowledged only after its successor is accepted.
    sent.push({ body: message, delaySeconds: given.delaySeconds });
  } } } as unknown as ApiWorkerBindings;
  await createWakeConsumer()({ messages: [{ id: "m", body, attempts: options.attempts ?? 1, timestamp: new Date(options.timestamp ?? now),
    ack: () => { outcome.push("ack"); }, retry: (given: { delaySeconds: number }) => { outcome.push(`retry:${given.delaySeconds}`); } }] } as unknown as MessageBatch<unknown>, env);
  expect(outcome).toHaveLength(1);
  return { sent, sweeps, outcome: outcome[0], commands, scopes, order };
}

test("a completed command acknowledges its message, under the dispatch's continuation identity", async () => {
  const result = await consume(run, { timestamp: now - 400 });
  expect(result).toMatchObject({ outcome: "ack", sent: [], scopes: 1 });
  expect(result.commands).toEqual([{ reference, wake: { type: "start" }, instanceId: `nf_dispatch_${reference.dispatchId}` }]);
  expect(lines("wake_message_handled")).toEqual([{ level: "info", message: "wake_message_handled", type: "run", dispatchId: reference.dispatchId, kind: "operation_driver", subjectKind: "render_group", attempts: 1, handlerMs: 0, lagMs: 400 }]);
});

test("a planned wait becomes a new message at its own time", async () => {
  for (const directive of [{ type: "sleep", until: iso(90_500) }, { type: "wait", until: iso(90_500), deliveryId: reference.dispatchId }]) {
    expect(await consume(run, { handler: async () => directive })).toMatchObject({ outcome: "ack", sent: [{ body: { type: "run", reference, notBefore: iso(90_500) }, delaySeconds: 91 }] });
  }
});

test("a wait past the longest delay hops, and a hop opens no database scope", async () => {
  const notBefore = iso(3 * 86_400_000), body = { type: "run" as const, reference, notBefore };
  expect(await consume(run, { handler: async () => ({ type: "sleep", until: notBefore }) })).toMatchObject({ outcome: "ack", sent: [{ body, delaySeconds: 86_400 }] });
  setSystemTime(now + 86_400_000);
  expect(await consume(body)).toMatchObject({ outcome: "ack", sent: [{ body, delaySeconds: 86_400 }], scopes: 0, commands: [] });
  setSystemTime(now + 3 * 86_400_000 - 10_000);
  expect(await consume(body)).toMatchObject({ outcome: "ack", sent: [{ body, delaySeconds: 10 }], scopes: 0, commands: [] });
  setSystemTime(now + 3 * 86_400_000 - 900);
  expect(await consume(body)).toMatchObject({ outcome: "ack", sent: [], scopes: 1 });
});

test("lag counts from the later of the send and the due time, on a first attempt only", async () => {
  await consume({ ...run, notBefore: iso(-300) }, { timestamp: now - 120_000 });
  await consume(run, { timestamp: now - 120_000, attempts: 2 });
  expect(lines("wake_message_handled").map((line: { lagMs?: number }) => line.lagMs)).toEqual([300, undefined]);
});

test("a delivery still pending inside the command waits for the ledger's own retry time", async () => {
  expect(await consume(run, { handler: async () => { throw new ExecutionDispatchPendingError(new Date(now + 8_000)); } })).toMatchObject({ outcome: "ack", sent: [{ body: { type: "run", notBefore: iso(8_000) }, delaySeconds: 8 }] });
});

test("a time already past runs the command again, then falls back to a retry", async () => {
  let calls = 0;
  const settles = await consume(run, { handler: async () => ++calls < 3 ? { type: calls === 1 ? "wait" : "sleep", until: iso(-1), ...(calls === 1 ? { deliveryId: reference.dispatchId } : {}) } : complete });
  expect(settles).toMatchObject({ outcome: "ack", sent: [] });
  expect(settles.commands).toHaveLength(3);
  const stuck = await consume(run, { handler: async () => ({ type: "sleep", until: iso(-1) }) });
  expect(stuck).toMatchObject({ outcome: "retry:6", sent: [] });
  expect(stuck.commands).toHaveLength(4);
});

test("a failure retries after 6, 12 ... 60 seconds and is a dead letter from attempt ten", async () => {
  const handler = async () => { throw new Error("database_unavailable"); };
  for (const [attempts, delay] of [[1, 6], [2, 12], [9, 54], [10, 60], [11, 60]] as const) expect(await consume(run, { handler, attempts })).toMatchObject({ outcome: `retry:${delay}`, sent: [] });
  expect(lines("wake_message_retried").map((line: { attempts: number }) => line.attempts)).toEqual([1, 2, 9]);
  expect(lines("wake_message_dead_lettered")).toMatchObject([{ level: "error", attempts: 10, kind: "operation_driver" }, { level: "error", attempts: 11 }]);
});

test("a command that outlasts a Workflow step's two minutes is retried", async () => {
  jest.useFakeTimers({ now });
  try {
    const work = consume(run, { handler: () => new Promise(() => {}) });
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    jest.advanceTimersByTime(119_999);
    for (let turn = 0; turn < 50; turn++) await Promise.resolve();
    expect(lines("wake_message_retried")).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(await work).toMatchObject({ outcome: "retry:6", sent: [] });
    expect(lines("wake_message_retried")).toMatchObject([{ errorCode: "WorkTimeout" }]);
  } finally { jest.useRealTimers(); }
});

test("a refused successor keeps the message, on the same backoff", async () => {
  const handler = async () => ({ type: "sleep", until: iso(5_000) });
  expect(await consume(run, { handler, refuse: true, attempts: 3 })).toMatchObject({ outcome: "retry:18" });
  expect(await consume({ ...run, notBefore: iso(60_000) }, { refuse: true })).toMatchObject({ outcome: "retry:6", scopes: 0 });
});

test("an answer that can never change is acknowledged and logged", async () => {
  expect(await consume(run, { handler: async () => { throw new NonRetryableError("missing_native_deadline"); } })).toMatchObject({ outcome: "ack", sent: [] });
  expect(await consume(run, { handler: async () => ({ type: "unknown" }) })).toMatchObject({ outcome: "ack", sent: [] });
  expect(await consume({ type: "run", reference: { ...reference, subject: { kind: "library_index", id: "x" } } })).toMatchObject({ outcome: "ack", sent: [] });
  expect(lines("wake_message_rejected").map((line: { errorCode: string }) => line.errorCode)).toEqual(["missing_native_deadline", "invalid_workflow_directive", "unsupported_workflow_subject"]);
});

test("a body that is not a wake message is acknowledged without a database scope", async () => {
  for (const body of [null, "run", { type: "run" }, { type: "run", reference, extra: 1 }, { type: "deliver", dispatchId: "x" }]) expect(await consume(body)).toMatchObject({ outcome: "ack", sent: [], scopes: 0 });
  expect(lines("wake_message_rejected")).toHaveLength(5);
});

test("a selection window never runs in the Queue", async () => {
  expect(await consume({ type: "run", reference: { ...reference, subject: { kind: "clip_selection_window", id: reference.subject.id } } })).toMatchObject({ outcome: "ack", sent: [], commands: [], scopes: 0 });
  expect(lines("wake_message_rejected")).toHaveLength(1);
});

test("a duplicate runs the command again and leaves one successor each", async () => {
  const handler = async () => ({ type: "sleep", until: iso(5_000) });
  const results = [await consume(run, { handler }), await consume(run, { handler })];
  expect(results.map(result => [result.commands.length, result.sent.length, result.outcome])).toEqual([[1, 1, "ack"], [1, 1, "ack"]]);
});

test("a fence holds product work unchanged for a minute, without a database scope", async () => {
  for (const body of [run, { ...run, notBefore: iso(-5_000) }, deliver]) {
    expect(await consume(body, { state: "fenced" })).toEqual({ outcome: "ack", sent: [{ body, delaySeconds: 60 }], scopes: 0, commands: [], sweeps: [], order: [] });
    expect(await consume(body, { state: "fenced", refuse: true, attempts: 2 })).toMatchObject({ outcome: "retry:12", scopes: 0 });
  }
});

test("a fenced early message keeps its own time", async () => {
  expect(await consume({ ...run, notBefore: iso(600_000) }, { state: "fenced" })).toMatchObject({ outcome: "ack", sent: [{ delaySeconds: 600 }], scopes: 0 });
});

test("a restore page runs while fenced, and product work runs while closed", async () => {
  expect((await consume({ type: "run", reference: restorePage }, { state: "fenced" })).commands).toHaveLength(1);
  expect((await consume(run, { state: "closed" })).commands).toHaveLength(1);
});

const row = (values: object = {}) => ({ id: reference.dispatchId, deploymentEpoch: 4, kind: "operation_driver", subjectKind: "render_group", subjectId: reference.subject.id, generation: 1, inputHash: reference.inputHash, deliveryKey: "ed_x", dueAt: new Date(now),
  nextDeliveryAt: new Date(now), deliveryToken: null, deliveryLeaseExpiresAt: null, deliveryAttempts: 1, acknowledgedAt: null, destinationId: null, wakeKind: null, deadlineKind: null, observedDeadlineAt: null, deadLetteredAt: null, errorCode: null, ...values });
/** Answers the ledger's reads by their text. */
function ledger(rows: object[], undelivered = false, due: { id: string; subjectId: string }[] = [], renders: { waiting: boolean; permits?: number } = { waiting: false }) {
  const statements: string[] = [];
  const client = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = Prisma.sql(strings, ...values).sql; statements.push(sql);
    // Every due row, less the restore pages when the statement leaves them out.
    const owed = due.filter(({ subjectId }) => !(sql.includes(`AND NOT ("kind" = 'maintenance' AND "subjectId" LIKE 'rs2.%')`) && subjectId.startsWith("rs2.")));
    if (sql.includes('AS "waiting"')) return [{ waiting: renders.waiting }];
    if (sql.includes('AS "kept"')) return [{ kept: renders.permits ?? 20, extra: 0 }];
    if (sql.includes('AS "free"')) return [{ free: 0 }];
    if (sql.includes("EXISTS")) return [{ undelivered: undelivered || owed.length > 0 }];
    if (sql.includes('"ExecutionEpoch"')) return [{ epoch: 4 }];
    if (sql.includes('SELECT "id" FROM "ExecutionDispatch"')) return owed;
    if (sql.includes('FROM "ExecutionDispatch"')) return rows;
    return [{ now: new Date(now) }];
  } } as unknown as PrismaClient;
  (client as { $transaction: unknown }).$transaction = (work: (tx: unknown) => unknown) => work(client);
  return { client, statements };
}

test("a delivery message ends with its row, and follows a pending row's own backoff", async () => {
  for (const rows of [[], [row({ acknowledgedAt: new Date(now), destinationId: "nf_x" })], [row({ deploymentEpoch: 3 })]]) expect(await consume(deliver, { client: ledger(rows).client })).toMatchObject({ outcome: "ack", sent: [], scopes: 1 });
  expect(await consume(deliver, { client: ledger([row({ nextDeliveryAt: new Date(now + 4_000) })]).client })).toMatchObject({ outcome: "ack", sent: [{ body: deliver, delaySeconds: 4 }] });
  expect(lines("wake_message_rejected")).toEqual([]);
  expect(await consume(deliver, { client: ledger([row({ deadLetteredAt: new Date(now) })]).client })).toMatchObject({ outcome: "ack", sent: [] });
  expect(lines("wake_message_rejected")).toMatchObject([{ errorCode: "dispatch_dead_lettered", dispatchId: reference.dispatchId }]);
  expect(await consume(deliver, { client: { $transaction: async () => { throw new Error("Database down"); } } })).toMatchObject({ outcome: "retry:6", sent: [] });
});

const freshWindow = () => { setSystemTime(nextArmingWindow()); };

test("a sweep reconciles, and only an owed row brings the next one", async () => {
  freshWindow();
  const idle = ledger([]);
  expect(await consume({ type: "sweep" }, { client: idle.client })).toMatchObject({ outcome: "ack", sweeps: [], scopes: 1 });
  expect(idle.statements.some(sql => sql.includes("LIMIT"))).toBe(true);
  expect(await consume({ type: "sweep" }, { client: ledger([], true).client })).toMatchObject({ outcome: "ack", sweeps: [{ delaySeconds: 60 }] });
  // The same window: a sweep less than 30 seconds old is still ahead.
  let sweeps = 0;
  for (let index = 0; index < 100; index++) sweeps += (await consume({ type: "sweep" }, { client: ledger([], true).client })).sweeps.length;
  expect(sweeps).toBe(0);
});

test("a sweep grants render permits after it delivers, and a grantable waiter alone brings the next one", async () => {
  freshWindow();
  const { client, statements } = ledger([], false, [], { waiting: true });
  expect(await consume({ type: "sweep" }, { client })).toMatchObject({ outcome: "ack", sweeps: [{ delaySeconds: 60 }] });
  const at = (text: string) => statements.findIndex(sql => sql.includes(text));
  expect(at('SELECT "id" FROM "ExecutionDispatch"')).toBeGreaterThanOrEqual(0);
  expect(at('AS "kept"')).toBeGreaterThan(at('SELECT "id" FROM "ExecutionDispatch"'));
  expect(at('AS "free"')).toBeGreaterThan(at('AS "waiting"'));
  // The limit is the deployed setting.
  const { client: resized, statements: resizing } = ledger([], false, [], { waiting: false, permits: 12 });
  (resized as unknown as { $executeRaw: unknown }).$executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => { expect(values).toEqual([20]); resizing.push(strings.join("?")); return 8; };
  freshWindow();
  expect(await consume({ type: "sweep" }, { client: resized })).toMatchObject({ outcome: "ack", sweeps: [] });
  expect(resizing.some(sql => sql.includes('INSERT INTO "RenderPermit"'))).toBe(true);
});

test("a fenced sweep keeps the next one coming and reads nothing", async () => {
  freshWindow();
  expect(await consume({ type: "sweep" }, { state: "fenced" })).toMatchObject({ outcome: "ack", sweeps: [{ delaySeconds: 60 }], scopes: 0 });
});

test("a sweep whose successor is refused keeps its own message, open or fenced", async () => {
  for (const state of ["open", "fenced"]) {
    freshWindow();
    const refused = () => consume({ type: "sweep" }, { state, refuseSweep: true, attempts: 2, client: ledger([], true).client });
    expect(await refused()).toMatchObject({ outcome: "retry:12", sweeps: [] });
    // Again at once, inside the cooldown the first refusal began.
    expect(await refused()).toMatchObject({ outcome: "retry:12", order: state === "open" ? ["scope", "sweep"] : ["sweep"] });
    expect(await consume({ type: "sweep" }, { state, client: ledger([], true).client })).toMatchObject({ outcome: "ack", sweeps: [{ delaySeconds: 60 }] });
    // One is ahead now, so a further sweep needs nothing from the Queue.
    expect(await consume({ type: "sweep" }, { state, refuseSweep: true, client: ledger([], true).client })).toMatchObject({ outcome: "ack" });
  }
  freshWindow();
  expect(await consume({ type: "sweep" }, { refuseSweep: true, client: ledger([]).client })).toMatchObject({ outcome: "ack" });
});

test("a closed-mode sweep leaves an unregistered restore page to its operator", async () => {
  const sweep = async (subjectId: string) => {
    freshWindow();
    const { client, statements } = ledger([], false, [{ id: crypto.randomUUID(), subjectId }]);
    const result = await consume({ type: "sweep" }, { state: "closed", client });
    return { outcome: result.outcome, successors: result.sweeps.length, claims: statements.filter(sql => sql.includes("FOR UPDATE")).length };
  };
  expect(await sweep("rs2.3.3.4.1793440800000.redispatch")).toEqual({ outcome: "ack", successors: 0, claims: 0 });
  expect(await sweep(`ma1.${reference.dispatchId}`)).toEqual({ outcome: "ack", successors: 1, claims: 1 });
});

test("a run and a delivery arm the sweep before they open a scope", async () => {
  for (const body of [run, deliver]) {
    freshWindow();
    const notYet = await consume(body, { client: ledger([]).client });
    expect(notYet).toMatchObject({ outcome: "ack", sweeps: [{ delaySeconds: 60 }], order: ["sweep", "scope"] });
  }
});

test("a batch runs together, and each message settles by itself", async () => {
  let running = 0, most = 0;
  const outcome: Record<string, string> = {}, sent: unknown[] = [];
  const consumer = createWakeConsumer(async body => {
    most = Math.max(most, ++running); await Promise.resolve(); running--;
    if (body.type === "sweep") throw new Error("database_unavailable");
    return body.type === "deliver" ? { body, delayMs: 4_000 } : null;
  });
  const message = (id: string, body: unknown) => ({ id, body, attempts: 1, timestamp: new Date(now), ack: () => { outcome[id] = "ack"; }, retry: (given: { delaySeconds: number }) => { outcome[id] = `retry:${given.delaySeconds}`; } });
  await consumer({ messages: [message("bad", null), message("fails", { type: "sweep" }), message("waits", deliver), message("done", run)] } as unknown as MessageBatch<unknown>,
    { ADMISSION_STATE: "open", WAKES: { send: async (body: unknown, given: object) => { sent.push([body, given]); } } } as unknown as ApiWorkerBindings);
  expect(outcome).toEqual({ bad: "ack", fails: "retry:6", waits: "ack", done: "ack" });
  expect(sent).toEqual([[deliver, { delaySeconds: 4 }]]);
  expect(most).toBe(3);
});

test("sweeps that arrive together run once, and a failed one lets the next try", async () => {
  let ran = 0, fail = false;
  const settled: string[] = [];
  const consumer = createWakeConsumer(async () => { ran++; if (fail) throw new Error("database_unavailable"); return null; });
  const send = (count: number) => consumer({ messages: Array.from({ length: count }, () => ({ body: { type: "sweep" }, attempts: 1, timestamp: new Date(now),
    ack: () => { settled.push("ack"); }, retry: () => { settled.push("retry"); } })) } as unknown as MessageBatch<unknown>, {} as ApiWorkerBindings);
  await send(5);
  await send(5);
  expect([ran, settled.splice(0)]).toEqual([1, Array(10).fill("ack")]);
  // Ten seconds on, a sweep can cover rows the last one could not.
  setSystemTime(now + 10_000);
  await send(2);
  expect([ran, settled.splice(0)]).toEqual([2, ["ack", "ack"]]);
  // The failed sweep keeps its message, and the next one does not wait for it.
  setSystemTime(now + 20_000);
  fail = true;
  await send(1);
  fail = false;
  await send(1);
  expect([ran, settled.splice(0)]).toEqual([4, ["retry", "ack"]]);
});
