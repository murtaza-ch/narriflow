import { expect, spyOn, test } from "bun:test";
import { DatabaseScope } from "@narriflow/db/client";
import { executionDispatchContinuationId, executionDispatchIdentity } from "@narriflow/services/execution-dispatch";
import { withExecutionDispatchScheduler } from "@narriflow/services/execution-dispatch-runtime";
import { withServiceEnvironment } from "@narriflow/services/runtime-environment";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { WakeMessage } from "@narriflow/validators/execution";
import type { PrismaClient } from "@prisma/client";
import type { ApiWorkerBindings } from "../worker-bindings";
import { dispatchContinuationInstanceId, WAKE_BACKUP_DELAY_MS } from "./protocol";
import { createAcquisitionWatch, createExecutorWakeDelivery, createWorkerExecutionScheduler, deliverLocalFetchReference, deliverNativeDispatches, registerProgressContinuations } from "./scheduler";
import { canRunWhileFenced } from "./execution-fence";
import { EXECUTION_RESTORE_PHASES } from "@narriflow/services/execution-restore";

const reference: ExecutionDispatchReference = { dispatchId: crypto.randomUUID(), kind: "operation_driver", subject: { kind: "thumbnail_frame", id: crypto.randomUUID() }, deploymentEpoch: 1, generation: 1, inputHash: "a".repeat(64) };
async function delivery() { return { reference, ...await executionDispatchIdentity(reference), dueAt: new Date(), mode: "wake" as const, wakeKind: "native.completed", deadlineKind: null, observedDeadlineAt: null }; }

/** The wake Queue as the scheduler sees it. */
function wakes(accept: () => Promise<unknown> = async () => ({})) {
  const sent: { body: WakeMessage; delaySeconds: number | undefined }[] = [];
  return { sent, WAKES: {
    send: async (body: WakeMessage, options?: { delaySeconds?: number }) => { await accept(); sent.push({ body, delaySeconds: options?.delaySeconds }); },
    sendBatch: async (messages: { body: WakeMessage }[], options?: { delaySeconds?: number }) => { await accept(); expect(messages.length).toBeLessThanOrEqual(100); for (const { body } of messages) sent.push({ body, delaySeconds: options?.delaySeconds }); },
  } };
}
function scoped(client: PrismaClient) { return new DatabaseScope({ createClient: () => ({ client, dispose: async () => {} }) }); }

test("registration requires creation or an independently confirmed existing instance", async () => {
  let exists = false;
  const bindings = { OPERATION_DRIVER: { create: async ({ id }: { id: string }) => { if (exists) throw new Error("Existing"); exists = true; return { id }; }, get: async (id: string) => ({ id, status: async () => ({ status: exists ? "running" : "unknown" }) }) } } as unknown as ApiWorkerBindings;
  const scheduler = createWorkerExecutionScheduler(bindings);
  const input = { ...await delivery(), mode: "registration" as const, wakeKind: null };
  expect((await scheduler.deliver(input)).status).toBe("confirmed_created");
  expect((await scheduler.deliver(input)).status).toBe("confirmed_existing");
  exists = false;
  bindings.OPERATION_DRIVER = { create: async () => { throw new Error("Transport failed"); }, get: bindings.OPERATION_DRIVER.get } as Workflow;
  await expect(scheduler.deliver(input)).rejects.toThrow("Transport failed");
});

test("an accepted event still requires a separately accepted command", async () => {
  let events = 0;
  const queue = wakes();
  const bindings = { OPERATION_DRIVER: { get: async () => ({ sendEvent: async () => { events++; } }) }, ...queue } as unknown as ApiWorkerBindings;
  const result = await createWorkerExecutionScheduler(bindings).deliver(await delivery());
  expect(result).toEqual({ status: "confirmed_notified", destinationId: `queue:${reference.dispatchId}` });
  expect(events).toBe(1);
  expect(queue.sent).toEqual([{ body: { type: "run", reference }, delaySeconds: 0 }]);
});

test("an event acknowledgement cannot hide a refused command", async () => {
  const bindings = { OPERATION_DRIVER: { get: async () => ({ sendEvent: async () => {} }) }, ...wakes(async () => { throw new Error("Queue unavailable"); }) } as unknown as ApiWorkerBindings;
  await expect(createWorkerExecutionScheduler(bindings).deliver(await delivery())).rejects.toThrow("Queue unavailable");
});

const id32 = "c".repeat(32), at = new Date("2026-12-22T10:00:00.000Z");
type Route = { row: string; kind: ExecutionDispatchReference["kind"]; subject: ExecutionDispatchReference["subject"]; wakeKind?: string; deadline?: boolean; expected: string };
const uuid = crypto.randomUUID(), selection = { kind: "clip_selection_window" as const, id: uuid }, group32 = { kind: "render_group" as const, id: uuid }, page = (id: string) => ({ kind: "maintenance" as const, id });
/** Every row whose destination is the Queue or a Workflow, by how the ledger stores it. */
const routes: Route[] = [
  { row: "import registration", kind: "import_pipeline", subject: { kind: "ingest_job", id: uuid }, expected: "IMPORT_PIPELINE:own" },
  { row: "render registration", kind: "render_run", subject: { kind: "workflow_run", id: uuid }, expected: "RENDER_RUN:own" },
  { row: "operation registration", kind: "operation_driver", subject: group32, expected: "OPERATION_DRIVER:own" },
  { row: "selection window registration", kind: "operation_driver", subject: selection, expected: "OPERATION_DRIVER:own" },
  { row: "maintenance page", kind: "maintenance", subject: page("mt1.h.1766232000000.deadlines"), expected: "queue" },
  { row: "maintenance wake", kind: "maintenance", subject: page(`po1.c.${id32}`), wakeKind: "publication_safety_1766232000000", expected: "queue" },
  { row: "maintenance deadline", kind: "maintenance", subject: { kind: "export_bundle", id: uuid }, deadline: true, expected: "queue" },
  { row: "restore page", kind: "maintenance", subject: page("rs2.3.3.4.1793440800000.attempts"), expected: "OPERATION_DRIVER:own" },
  { row: "watchdog without a wake kind", kind: "operation_driver", subject: group32, deadline: true, expected: "queue" },
  { row: "lease wake", kind: "operation_driver", subject: group32, wakeKind: "execution_acquired", deadline: true, expected: "queue" },
  { row: "import deadline", kind: "import_pipeline", subject: { kind: "ingest_job", id: uuid }, deadline: true, expected: "queue" },
  { row: "source cancellation page", kind: "operation_driver", subject: { kind: "workflow_run", id: uuid }, wakeKind: `cancel_${id32}`, expected: "queue" },
  { row: "transcription capacity release", kind: "operation_driver", subject: { kind: "workflow_run", id: uuid }, wakeKind: `stt_${id32}`, expected: "queue" },
  { row: "selection lease", kind: "operation_driver", subject: selection, wakeKind: "selection_lease", deadline: true, expected: "OPERATION_DRIVER:continuation" },
  { row: "selection deadline", kind: "operation_driver", subject: selection, wakeKind: "selection_deadline", deadline: true, expected: "OPERATION_DRIVER:continuation" },
  { row: "selection wake", kind: "operation_driver", subject: selection, wakeKind: `sel_${id32}`, expected: "event,OPERATION_DRIVER:continuation" },
  { row: "wake with its own work", kind: "operation_driver", subject: { kind: "clip_preparation", id: uuid }, wakeKind: `groups_${id32}`, expected: "event,queue" },
  { row: "wake a live waiter repeats", kind: "operation_driver", subject: group32, wakeKind: "execution_finished", expected: "event,queue+120" },
];
for (const route of routes) test(`routing: ${route.row}`, async () => {
  const target: ExecutionDispatchReference = { ...reference, kind: route.kind, subject: route.subject, deploymentEpoch: 4 };
  const deadlineKind = route.deadline ? "operation" as const : null, observedDeadlineAt = route.deadline ? at : null, wakeKind = route.wakeKind ?? null;
  const identity = await executionDispatchIdentity({ ...target, wakeKind, deadlineKind, observedDeadlineAt });
  // The ledger names a continuation, not the subject's own instance, for these rows (`asRecord`).
  const continuation = route.deadline || /^(?:cancel_|stt_)/.test(wakeKind ?? ""), instanceId = continuation ? executionDispatchContinuationId(target) : identity.instanceId;
  const seen: string[] = [], queue = wakes();
  const workflow = (name: string) => ({ create: async ({ id, params }: { id: string; params: unknown }) => { expect(params).toEqual(target);
    seen.push(`${name}:${id === identity.instanceId ? "own" : id === dispatchContinuationInstanceId(target) ? "continuation" : id}`); return { id }; },
  get: async (id: string) => { expect(id).toBe(identity.instanceId); return { id, sendEvent: async () => { seen.push("event"); }, status: async () => ({ status: "waiting" }) }; } });
  const bindings = { IMPORT_PIPELINE: workflow("IMPORT_PIPELINE"), RENDER_RUN: workflow("RENDER_RUN"), OPERATION_DRIVER: workflow("OPERATION_DRIVER"), ...queue } as unknown as ApiWorkerBindings;
  const before = Date.now();
  const result = await createWorkerExecutionScheduler(bindings).deliver({ reference: target, deliveryKey: identity.deliveryKey, instanceId, dueAt: at, mode: wakeKind === null ? "registration" : "wake", wakeKind, deadlineKind, observedDeadlineAt });
  for (const { body, delaySeconds } of queue.sent) {
    seen.push(`queue${delaySeconds ? `+${delaySeconds}` : ""}`);
    if (body.type !== "run") throw new Error("Only a run may leave the scheduler here");
    expect(body.reference).toEqual(target);
    // A delayed message says when it is due; one without a delay has nothing to wait for.
    if (delaySeconds) expect(Date.parse(body.notBefore!) - before).toBeGreaterThanOrEqual(WAKE_BACKUP_DELAY_MS);
    else expect(body.notBefore).toBeUndefined();
  }
  expect(seen.join()).toBe(route.expected);
  // What the ledger requires before it acknowledges the row.
  expect(result.status).toBe(wakeKind === null ? "confirmed_created" : "confirmed_notified");
  if (wakeKind === null) expect(result.destinationId).toBe(instanceId);
  expect(result.destinationId).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/);
});

test("a refused send confirms nothing, so the row stays owed", async () => {
  for (const route of routes.filter(route => route.expected.includes("queue"))) {
    const target: ExecutionDispatchReference = { ...reference, kind: route.kind, subject: route.subject };
    const bindings = { IMPORT_PIPELINE: {}, OPERATION_DRIVER: { get: async () => { throw new Error("Closed"); } }, ...wakes(async () => { throw new Error("Queue unavailable"); }) } as unknown as ApiWorkerBindings;
    await expect(createWorkerExecutionScheduler(bindings).deliver({ reference: target, ...await executionDispatchIdentity(target), dueAt: at, mode: route.wakeKind ? "wake" : "registration", wakeKind: route.wakeKind ?? null,
      deadlineKind: route.deadline ? "operation" : null, observedDeadlineAt: route.deadline ? at : null })).rejects.toThrow("Queue unavailable");
  }
});

test("a failed progress publish leaves one delivery message, or none when the caller repeats it", async () => {
  const progress = { ...await delivery(), reference: { ...reference, kind: "project_progress" as const, subject: { kind: "workflow_event" as const, id: "unreadable" } } };
  const broken = new Proxy({}, { get: () => { throw new Error("Database down"); } }) as PrismaClient;
  for (const retryProgress of [undefined, false] as const) {
    const queue = wakes();
    await expect(scoped(broken).run(() => createWorkerExecutionScheduler(queue as unknown as ApiWorkerBindings, { retryProgress }).deliver(progress))).rejects.toThrow();
    expect(queue.sent).toEqual(retryProgress === false ? [] : [{ body: { type: "deliver", dispatchId: reference.dispatchId }, delaySeconds: 1 }]);
  }
});

test("progress continuations are delivered at once, and more than a page of them is refused", async () => {
  const queue = wakes(), ids = Array.from({ length: 100 }, () => crypto.randomUUID());
  await registerProgressContinuations(queue as unknown as ApiWorkerBindings, ids);
  expect(queue.sent).toEqual(ids.map(dispatchId => ({ body: { type: "deliver", dispatchId }, delaySeconds: 0 })));
  await expect(registerProgressContinuations(queue as unknown as ApiWorkerBindings, [...ids, crypto.randomUUID()])).rejects.toThrow("limit");
  const forwarded: unknown[] = [];
  await registerProgressContinuations({ DEV_CLOUD: { progressContinuations: async (input: unknown) => { forwarded.push(input); } } } as unknown as ApiWorkerBindings, ids);
  expect(forwarded).toEqual([ids]);
});

test("local development confirms the canonical cloud scheduler instead of creating local instances", async () => {
  let called = 0;
  const bindings = { DEV_CLOUD: { dispatch: async (input: ExecutionDispatchReference) => {
    called++; expect(input).toEqual(reference); return { status: "confirmed_notified" as const, destinationId: dispatchContinuationInstanceId(input) };
  } }, OPERATION_DRIVER: { get() { throw new Error("Local workflow must not be used"); } } } as unknown as ApiWorkerBindings;
  expect((await createWorkerExecutionScheduler(bindings).deliver(await delivery())).destinationId).toBe(dispatchContinuationInstanceId(reference));
  expect(called).toBe(1);
});

test("restore fencing defers every product consumer before local RPC, storage or database work", async () => {
  let remoteCalls = 0;
  const bindings = { ADMISSION_STATE: "fenced", DEV_CLOUD: { dispatch: async () => { remoteCalls++; throw Error("Forbidden delivery"); } } } as unknown as ApiWorkerBindings;
  for (const kind of ["modal_execution", "local_fetch", "operation_driver", "import_pipeline", "render_run", "project_progress"] as const) {
    const input = { ...await delivery(), reference: { ...reference, kind } };
    await expect(createWorkerExecutionScheduler(bindings).deliver(input)).rejects.toMatchObject({ code: "scheduler_unavailable" });
  }
  expect(remoteCalls).toBe(0);
});

test("restore metadata registration remains available while product consumers are fenced", async () => {
  let commands=0;
  const bindings={ADMISSION_STATE:"fenced",OPERATION_DRIVER:{create:async({id}:{id:string})=>{commands++;return{id};}}} as unknown as ApiWorkerBindings;
  const input={...await delivery(),mode:"registration" as const,wakeKind:null,reference:{...reference,deploymentEpoch:4,kind:"maintenance" as const,subject:{kind:"maintenance" as const,id:"rs2.3.3.4.1793440800000.attempts"}}};
  expect((await createWorkerExecutionScheduler(bindings).deliver(input)).status).toBe("confirmed_created");expect(commands).toBe(1);
});

test("the restore metadata boundary refuses every redispatch page before remote registration or SQL-capable execution",async()=>{
 let remoteCalls=0;
 const bindings={ADMISSION_STATE:"fenced",DEV_CLOUD:{dispatch:async()=>{remoteCalls++;throw Error("Redispatch reached remote consumer");}}} as unknown as ApiWorkerBindings;
 for(const phase of EXECUTION_RESTORE_PHASES){
  const ref={...reference,kind:"maintenance" as const,deploymentEpoch:4,subject:{kind:"maintenance" as const,id:`rs2.3.3.4.1793440800000.${phase}`}};
  expect(canRunWhileFenced(ref)).toBe(!phase.startsWith("redispatch"));
  if(phase.startsWith("redispatch"))await expect(createWorkerExecutionScheduler(bindings).deliver({...await delivery(),reference:ref})).rejects.toMatchObject({code:"scheduler_unavailable"});
 }
 expect(remoteCalls).toBe(0);
 for(const id of ["rs2.not-a-page","rs2.3.3.4.1793440800000.unknown","rs2.3.2.4.1793440800000.attempts","rs2.3.3.5.1793440800000.attempts"]){expect(canRunWhileFenced({...reference,deploymentEpoch:4,kind:"maintenance",subject:{kind:"maintenance",id}})).toBe(false);}
});

test("a transient executor wake failure continues in the Queue, even when the database is what failed", async () => {
  const ids = Array.from({ length: 120 }, () => crypto.randomUUID()), queue = wakes();
  const database = { executionDispatch: { findMany: async () => { throw new Error("Database down"); } } } as unknown as PrismaClient;
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await withExecutionDispatchScheduler({ deliver: async () => { throw new Error("Unreachable"); } }, () => scoped(database).run(() => createExecutorWakeDelivery(queue as unknown as ApiWorkerBindings)([...ids, ids[0]!])));
    expect(queue.sent).toEqual(ids.map(dispatchId => ({ body: { type: "deliver", dispatchId }, delaySeconds: 1 })));
    // The executor keeps its command when the Queue refuses too, and replays it.
    await expect(withExecutionDispatchScheduler({ deliver: async () => { throw new Error("Unreachable"); } }, () => scoped(database).run(() =>
      createExecutorWakeDelivery(wakes(async () => { throw new Error("Queue unavailable"); }) as unknown as ApiWorkerBindings)(ids)))).rejects.toThrow("Queue unavailable");
  } finally { warn.mockRestore(); }
});

test("an acquisition check that is not acknowledged continues in the Queue inside the acquisition window", async () => {
  const spawned: ExecutionDispatchReference = { ...reference, kind: "modal_execution", subject: { kind: "render_group", id: crypto.randomUUID() } };
  const deadline = { reference: spawned, attemptToken: crypto.randomUUID(), kind: "operation" as const, observedDeadlineAt: new Date(Date.now() + 45 * 60_000).toISOString() };
  const outcomes = [
    async (id: string) => ({ status: "pending" as const, dispatchId: id, reason: "delivery_failed" as const, retryAt: new Date(Date.now() + 1_000) }),
    async (id: string) => ({ status: "unavailable" as const, dispatchId: id }),
    async () => { throw new Error("Hyperdrive timeout"); },
    async (id: string) => ({ status: "acknowledged" as const, dispatchId: id, destinationId: "nf_check" }),
  ];
  const registered: unknown[][] = [];
  for (const deliver of outcomes) {
    const check = crypto.randomUUID(), queue = wakes();
    const watch = createAcquisitionWatch(queue as unknown as ApiWorkerBindings, { register: async () => check, deliver });
    // The driver step neither fails nor waits on the retry.
    await expect(watch(deadline)).resolves.toBeUndefined();
    registered.push(queue.sent.map(({ body, delaySeconds }) => [body.type === "deliver" && body.dispatchId === check, delaySeconds]));
  }
  expect(registered).toEqual([[[true, 1]], [[true, 1]], [[true, 1]], []]);
});

test("a stalled acquisition watch is abandoned at its budget; logs carry codes, never raw messages", async () => {
  const spawned: ExecutionDispatchReference = { ...reference, kind: "modal_execution" };
  const deadline = { reference: spawned, attemptToken: crypto.randomUUID(), kind: "operation" as const, observedDeadlineAt: new Date().toISOString() };
  const check = crypto.randomUUID();
  const stalled = wakes(() => new Promise(() => {})) as unknown as ApiWorkerBindings;
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    // The first delivery stalls.
    await expect(createAcquisitionWatch(stalled, { register: async () => check, deliver: () => new Promise(() => {}) }, 5, 2)(deadline)).resolves.toBeUndefined();
    // The first delivery fails with a credential in its message, then the retry registration stalls.
    const leaky = Object.assign(new Error("connect postgres://user:secret@host/db"), { code: "P2010" });
    await expect(createAcquisitionWatch(stalled, { register: async () => check, deliver: async () => { throw leaky; } }, 5, 2)(deadline)).resolves.toBeUndefined();
    const lines = warn.mock.calls.map(call => String(call[0]));
    expect(lines.join("\n")).not.toContain("secret");
    expect(lines.filter(line => line.includes("modal_acquisition_watch_timeout") && line.includes("WorkTimeout"))).toHaveLength(2);
    expect(lines.some(line => line.includes("modal_acquisition_watch_deferred") && line.includes("P2010"))).toBe(true);
  } finally {
    warn.mockRestore();
  }
});

test("a stalled first delivery still hands the committed check to the Queue within the budget", async () => {
  const spawned: ExecutionDispatchReference = { ...reference, kind: "modal_execution" };
  const deadline = { reference: spawned, attemptToken: crypto.randomUUID(), kind: "operation" as const, observedDeadlineAt: new Date().toISOString() };
  const check = crypto.randomUUID(), queue = wakes(), bindings = queue as unknown as ApiWorkerBindings;
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    // Fast registration, stalled delivery.
    const fast = createAcquisitionWatch(bindings, { register: async () => check, deliver: () => new Promise(() => {}) }, 1200, 400);
    await expect(fast(deadline)).resolves.toBeUndefined();
    // Registration that uses most of the time before the reserve (7.5 s of a 15 s budget, scaled), then a stalled delivery.
    const slow = createAcquisitionWatch(bindings, { register: () => new Promise(resolve => setTimeout(() => resolve(check), 600)), deliver: () => new Promise(() => {}) }, 1200, 400);
    await expect(slow(deadline)).resolves.toBeUndefined();
    expect(queue.sent.map(({ body }) => body)).toEqual([{ type: "deliver", dispatchId: check }, { type: "deliver", dispatchId: check }]);
  } finally {
    warn.mockRestore();
  }
});

test("a refused retry message for an acquisition check never fails the driver step", async () => {
  const spawned: ExecutionDispatchReference = { ...reference, kind: "modal_execution" };
  const deadline = { reference: spawned, attemptToken: crypto.randomUUID(), kind: "operation" as const, observedDeadlineAt: new Date().toISOString() };
  const watch = createAcquisitionWatch({} as ApiWorkerBindings, { register: async () => crypto.randomUUID(), deliver: async () => { throw new Error("Database down"); } });
  await expect(watch(deadline)).resolves.toBeUndefined();
});

/** Real ledger deliveries of Modal starts over a scope whose clients refuse any use after they close. */
async function deliverStarts(count: number) {
  const events: string[] = [], now = new Date();
  const rows = new Map(Array.from({ length: count }, () => {
    const id = crypto.randomUUID();
    return [id, { id, kind: "modal_execution", subjectKind: "render_group", subjectId: crypto.randomUUID(), generation: 1, deploymentEpoch: 1, inputHash: "a".repeat(64), deliveryKey: id, dueAt: now,
      nextDeliveryAt: now, deliveryToken: null as unknown, deliveryLeaseExpiresAt: null as Date | null, deliveryAttempts: 0, acknowledgedAt: null, destinationId: null, wakeKind: null, deadlineKind: null,
      observedDeadlineAt: null, deadLetteredAt: null, errorCode: null }] as const;
  }));
  let made = 0;
  const scope = new DatabaseScope({ createClient: () => {
    const name = `client-${++made}`;
    let open = true;
    const use = () => { if (!open) throw new Error(`${name} is closed`); };
    const $queryRaw = async (sql: TemplateStringsArray, ...values: unknown[]) => {
      use();
      const text = sql.join("?");
      if (text.includes('"ExecutionEpoch"')) return [{ epoch: 1 }];
      if (text.includes("FOR UPDATE")) return [rows.get(String(values[0]))];
      if (!text.includes("UPDATE")) return [{ now }];
      const row = rows.get(String(values.at(-1)))!;
      Object.assign(row, { deliveryToken: values[0], deliveryLeaseExpiresAt: new Date(now.getTime() + 30_000), deliveryAttempts: 1 });
      return [row];
    };
    const client = { $transaction: async (work: (tx: unknown) => unknown) => { use(); return work({ $queryRaw, $executeRaw: async () => { use(); events.push(`${name} acknowledges`); return 1; } }); },
      executionAttempt: { findMany: async () => { use(); return [{ attemptToken: crypto.randomUUID(), functionName: "render_group" }]; } } } as unknown as PrismaClient;
    return { client, dispose: async () => { open = false; events.push(`${name} closed`); } };
  } });
  const bridge = spyOn(globalThis, "fetch").mockImplementation((async () => { events.push("modal"); return Response.json({ disposition: "spawned", callId: "fc-test" }); }) as unknown as typeof fetch);
  const environment = { MODAL_BRIDGE_ORIGIN: "https://bridge.modal.run", MODAL_BRIDGE_KEY_ID: "test", MODAL_BRIDGE_KEYS_JSON: JSON.stringify({ test: Buffer.alloc(32, 1).toString("base64") }) };
  try {
    const results = await scope.run(() => withServiceEnvironment(environment, () => deliverNativeDispatches({} as ApiWorkerBindings, [...rows.keys()])));
    return { events, statuses: results.map(result => result.status) };
  } finally { bridge.mockRestore(); }
}

test("a Modal start on its own gives its client back until Modal answers", async () => {
  expect(await deliverStarts(1)).toEqual({ events: ["client-1 closed", "modal", "client-2 acknowledges", "client-2 closed"], statuses: ["acknowledged"] });
});

test("Modal starts delivered together keep the client they share", async () => {
  const { events, statuses } = await deliverStarts(2);
  expect(statuses).toEqual(["acknowledged", "acknowledged"]);
  expect(events.filter(event => event.startsWith("client"))).toEqual(["client-1 acknowledges", "client-1 acknowledges", "client-1 closed"]);
});

test("a local fetch spawn is acknowledged as a registration", async () => {
  const id = crypto.randomUUID(), jobId = crypto.randomUUID(), workspaceId = crypto.randomUUID(), attemptToken = crypto.randomUUID();
  const local = { ...reference, dispatchId: id, kind: "local_fetch" as const, subject: { kind: "ingest_job" as const, id: jobId } };
  const database = { ingestJob: { findUnique: async () => ({ deploymentEpoch: local.deploymentEpoch, generation: local.generation, status: "queued", jobType: "link_import", payload: { provider: "youtube" }, project: { workspaceId } }) },
    executionAttempt: { findMany: async () => [{ attemptToken, inputHash: local.inputHash, functionName: "fetch_source" }] } } as unknown as PrismaClient;
  const bindings = { LOCAL_FETCH_MAILBOX: { getByName: () => ({ deliver: async () => ({ destinationId: `local-fetch:${workspaceId}` }) }) } } as unknown as ApiWorkerBindings;
  const confirmed = await scoped(database).run(() => withServiceEnvironment({ APP_ENV: "development", YOUTUBE_FETCH_MODE: "local", LOCAL_FETCH_WORKSPACE_IDS_JSON: JSON.stringify([workspaceId]) }, () => deliverLocalFetchReference(local, bindings)));
  expect(confirmed.status).toBe("confirmed_created");
});

test("a stale-preparation wake reaches an errored original instance and still gets its own command", async () => {
  const { stalePreparationWakeKind } = await import("@narriflow/services/clip-preparation-authority");
  const wakeKind = stalePreparationWakeKind("c".repeat(64));
  const preparation: ExecutionDispatchReference = { ...reference, subject: { kind: "clip_preparation", id: crypto.randomUUID() } };
  const identity = await executionDispatchIdentity({ ...preparation, wakeKind });
  const queue = wakes();
  const bindings = {
    // P's first driver ran out of retries before any attempt or watchdog existed: the instance is errored and rejects the event.
    OPERATION_DRIVER: { get: async (id: string) => ({ id, status: async () => ({ status: "errored" }), sendEvent: async () => { throw new Error("Instance is errored"); } }) },
    ...queue,
  } as unknown as ApiWorkerBindings;
  const result = await createWorkerExecutionScheduler(bindings).deliver({ reference: preparation, ...identity, dueAt: new Date(), mode: "wake", wakeKind, deadlineKind: null, observedDeadlineAt: null });
  expect(result).toEqual({ status: "confirmed_notified", destinationId: `queue:${preparation.dispatchId}` });
  expect(queue.sent).toEqual([{ body: { type: "run", reference: preparation }, delaySeconds: 0 }]);
});

/** A wake whose original instance answers with this status after it accepted the event. */
async function wakeWith(input: { kind?: "operation_driver" | "render_run"; subject: ExecutionDispatchReference["subject"]; wakeKind: string; status?: string; refuses?: boolean }) {
  const target: ExecutionDispatchReference = { ...reference, kind: input.kind ?? "operation_driver", subject: input.subject };
  const queue = wakes();
  let events = 0;
  const waiter = { get: async (id: string) => ({ id, sendEvent: async () => { if (input.refuses) throw new Error("Closed"); events++; },
    status: async () => { if (!input.status) throw new Error("Unavailable"); return { status: input.status }; } }) };
  const bindings = { OPERATION_DRIVER: waiter, RENDER_RUN: waiter, ...queue } as unknown as ApiWorkerBindings;
  await createWorkerExecutionScheduler(bindings).deliver({ reference: target, ...await executionDispatchIdentity({ ...target, wakeKind: input.wakeKind }), dueAt: new Date(), mode: "wake",
    wakeKind: input.wakeKind, deadlineKind: null, observedDeadlineAt: null });
  expect(queue.sent).toHaveLength(1);
  return { events, delaySeconds: queue.sent[0]!.delaySeconds };
}
const hex = "c".repeat(32), group = { kind: "render_group" as const, id: crypto.randomUUID() }, run = { kind: "workflow_run" as const, id: crypto.randomUUID() };

test("a wake a live waiter accepted still sends a guarantee, but one that lets the waiter go first", async () => {
  for (const wake of [{ subject: group, wakeKind: "execution_finished" }, { subject: group, wakeKind: "preparation_outcome" }, { subject: group, wakeKind: "capacity_granted" }, { subject: run, wakeKind: `sel_${hex}` },
    { kind: "render_run" as const, subject: run, wakeKind: `group_${hex}` }]) {
    for (const status of ["queued", "running", "waiting"]) expect(await wakeWith({ ...wake, status })).toEqual({ events: 1, delaySeconds: WAKE_BACKUP_DELAY_MS / 1_000 });
  }
});

test("the guarantee runs at once when the waiter refused, closed, stopped or cannot be read", async () => {
  for (const wakeKind of ["execution_finished", "capacity_granted"]) {
    const wake = { subject: group, wakeKind };
    expect(await wakeWith({ ...wake, refuses: true, status: "waiting" })).toEqual({ events: 0, delaySeconds: 0 });
    for (const status of ["complete", "errored", "terminated", "paused", "waitingForPause", "unknown", undefined]) expect(await wakeWith({ ...wake, status })).toEqual({ events: 1, delaySeconds: 0 });
  }
});

test("a wake that carries its own work never waits behind another instance", async () => {
  for (const wake of [{ subject: { kind: "clip_preparation" as const, id: crypto.randomUUID() }, wakeKind: `groups_${hex}` }, { subject: run, wakeKind: "capacity_granted" },
    { subject: run, wakeKind: "execution_finished" }]) {
    expect(await wakeWith({ ...wake, status: "waiting" })).toMatchObject({ delaySeconds: 0 });
  }
});
