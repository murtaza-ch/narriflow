import { expect, test } from "bun:test";
import { DatabaseScope } from "@narriflow/db/client";
import { executionDispatchIdentity, executionDispatchRetryId } from "@narriflow/services/execution-dispatch";
import { withExecutionDispatchScheduler } from "@narriflow/services/execution-dispatch-runtime";
import { withServiceEnvironment } from "@narriflow/services/runtime-environment";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import type { PrismaClient } from "@prisma/client";
import type { ApiWorkerBindings } from "../worker-bindings";
import { dispatchContinuationInstanceId } from "./protocol";
import { createExecutorWakeDelivery, createWorkerExecutionScheduler, deliverLocalFetchReference } from "./scheduler";
import { canRunWhileFenced } from "./execution-fence";
import { EXECUTION_RESTORE_PHASES } from "@narriflow/services/execution-restore";

const reference: ExecutionDispatchReference = { dispatchId: crypto.randomUUID(), kind: "operation_driver", subject: { kind: "native_validation", id: crypto.randomUUID() }, deploymentEpoch: 1, generation: 1, inputHash: "a".repeat(64) };
async function delivery() { return { reference, ...await executionDispatchIdentity(reference), dueAt: new Date(), mode: "wake" as const, wakeKind: "native.completed", deadlineKind: null, observedDeadlineAt: null }; }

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

test("an accepted event still requires a separately confirmed durable command", async () => {
  let events = 0, commands = 0;
  const bindings = { OPERATION_DRIVER: { get: async () => ({ sendEvent: async () => { events++; } }) }, MAINTENANCE: { create: async (input: { id: string; params: unknown }) => { commands++; expect(input.params).toEqual(reference); return { id: input.id }; } } } as unknown as ApiWorkerBindings;
  const result = await createWorkerExecutionScheduler(bindings).deliver(await delivery());
  expect(result).toEqual({ status: "confirmed_notified", destinationId: dispatchContinuationInstanceId(reference) });
  expect([events, commands]).toEqual([1, 1]);
});

test("lost continuation creation acknowledgement confirms the same dispatch identity independently", async () => {
  const identities: string[] = [];
  const bindings = { OPERATION_DRIVER: { get: async () => { throw new Error("Closed"); } }, MAINTENANCE: { create: async (input: { id: string }) => { identities.push(input.id); throw new Error("Lost ACK"); }, get: async (id: string) => ({ id, status: async () => ({ status: "complete" }) }) } } as unknown as ApiWorkerBindings;
  const result = await createWorkerExecutionScheduler(bindings).deliver(await delivery());
  expect(result.destinationId).toBe(dispatchContinuationInstanceId(reference));
  expect(identities).toEqual([dispatchContinuationInstanceId(reference)]);
});

test("an event acknowledgement cannot hide unconfirmed continuation registration", async () => {
  const bindings = { OPERATION_DRIVER: { get: async () => ({ sendEvent: async () => {} }) }, MAINTENANCE: { create: async () => { throw new Error("Unavailable"); }, get: async () => { throw new Error("Absent"); } } } as unknown as ApiWorkerBindings;
  await expect(createWorkerExecutionScheduler(bindings).deliver(await delivery())).rejects.toThrow("Unavailable");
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
  const bindings={ADMISSION_STATE:"fenced",MAINTENANCE:{create:async({id}:{id:string})=>{commands++;return{id};}}} as unknown as ApiWorkerBindings;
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

test("a transient executor wake failure continues in a retry Workflow instead of waiting for the hourly sweep", async () => {
  const created: string[] = [], id = crypto.randomUUID();
  const ledger = { ...reference, dispatchId: id };
  const row = { id, deploymentEpoch: ledger.deploymentEpoch, kind: ledger.kind, subjectKind: ledger.subject.kind, subjectId: ledger.subject.id, generation: ledger.generation, inputHash: ledger.inputHash, deliveryKey: "ed_x", dueAt: new Date(0), nextDeliveryAt: new Date(), deliveryAttempts: 1, acknowledgedAt: null, destinationId: null, wakeKind: "execution_finished", deadlineKind: null, observedDeadlineAt: null, deadLetteredAt: null, errorCode: null };
  const database = { $queryRaw: async () => [row], $transaction: async () => { throw new Error("Scheduler down"); } } as unknown as PrismaClient;
  const bindings = { MAINTENANCE: { create: async (input: { id: string }) => { created.push(input.id); return { id: input.id }; } } } as unknown as ApiWorkerBindings;
  await withExecutionDispatchScheduler({ deliver: async () => { throw new Error("Unreachable"); } }, () => scoped(database).run(() => createExecutorWakeDelivery(bindings)([id])));
  expect(created).toEqual([executionDispatchRetryId({ dispatchId: id })]);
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

test("a stale-preparation wake reaches an errored original instance and still registers an independent continuation", async () => {
  const { stalePreparationWakeKind } = await import("@narriflow/services/clip-preparation-authority");
  const wakeKind = stalePreparationWakeKind("c".repeat(64));
  const preparation: ExecutionDispatchReference = { ...reference, subject: { kind: "clip_preparation", id: crypto.randomUUID() } };
  const identity = await executionDispatchIdentity({ ...preparation, wakeKind });
  const registered: string[] = [];
  const bindings = {
    // P's first driver ran out of retries before any attempt or watchdog existed: the instance is errored and rejects the event.
    OPERATION_DRIVER: { get: async (id: string) => ({ id, status: async () => ({ status: "errored" }), sendEvent: async () => { throw new Error("Instance is errored"); } }) },
    MAINTENANCE: { create: async (input: { id: string; params: unknown }) => { registered.push(input.id); expect(input.params).toEqual(preparation); return { id: input.id }; } },
  } as unknown as ApiWorkerBindings;
  const result = await createWorkerExecutionScheduler(bindings).deliver({ reference: preparation, ...identity, dueAt: new Date(), mode: "wake", wakeKind, deadlineKind: null, observedDeadlineAt: null });
  expect(result).toEqual({ status: "confirmed_notified", destinationId: dispatchContinuationInstanceId(preparation) });
  expect(registered).toEqual([dispatchContinuationInstanceId(preparation)]);
});
