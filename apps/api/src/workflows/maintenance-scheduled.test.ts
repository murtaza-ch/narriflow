import { expect, setSystemTime, spyOn, test } from "bun:test";
import { createDatabaseScope, IsolateSlots, getPrismaClient } from "@narriflow/db/client";
import { emptyPgAdapter } from "@narriflow/db/testing";
import { installFailureReporter } from "@narriflow/services/log-failure";
import { readServiceEnvironment } from "@narriflow/services/runtime-environment";
import type { ApiWorkerBindings } from "../worker-bindings";
import { nextArmingWindow } from "./arming-window";
import { createMaintenanceScheduledHandler } from "./maintenance-scheduled";

const context = { waitUntil() { throw Error("Registration must be awaited"); } } as unknown as ExecutionContext;
const event = (cron: string, scheduledTime = Date.parse("2026-10-31T02:00:00.000Z")) => ({ cron, scheduledTime }) as ScheduledController;

test("fenced Cron delivery stops before settings, runtime or database access", async () => {
  const scheduled = createMaintenanceScheduledHandler({
    createRuntime: async () => { throw Error("Fenced runtime must not be constructed"); },
    createScope: () => { throw Error("Fenced database must not be constructed"); },
  });
  const bindings = new Proxy({ ADMISSION_STATE: "fenced" }, { get(target, key) {
    if (key === "ADMISSION_STATE") return target.ADMISSION_STATE;
    throw Error(`Fenced binding read: ${String(key)}`);
  } }) as unknown as ApiWorkerBindings;
  await scheduled(event("0 * * * *"), bindings, context);
  expect(getPrismaClient()).toBeNull();
});

test("hourly and daily Cron delivery use their original UTC time, invocation settings and a closed database scope", async () => {
  const closed: string[] = [];
  const observed: { cadence: string; scheduledAt: string; admissionState: string; key: string }[] = [];
  let allowRegistration!: () => void;
  const confirmed = new Promise<void>(resolve => { allowRegistration = resolve; });
  const scheduled = createMaintenanceScheduledHandler({
    createScope: key => createDatabaseScope({ createClient: () => ({ client: { key } as unknown as NonNullable<ReturnType<typeof getPrismaClient>>, dispose: async () => { closed.push(key); } }) }),
    createRuntime: async () => ({ scheduled: async input => {
      const database = getPrismaClient();
      expect(database).not.toBeNull();
      const key = readServiceEnvironment().SYNTHETIC_KEY!;
      observed.push({ ...input, scheduledAt: input.scheduledAt.toISOString(), key });
      if (key === "hourly") await confirmed;
      expect(getPrismaClient()).toBe(database);
    } }),
  });
  const bindings = (key: string) => ({ ADMISSION_STATE: "closed", SYNTHETIC_KEY: key, HYPERDRIVE_EXEC: { connectionString: key } }) as unknown as ApiWorkerBindings;
  let finished = false;
  const hourly = scheduled(event("0 * * * *"), bindings("hourly"), context).then(() => { finished = true; });
  await scheduled(event("0 0 * * *", Date.parse("2026-10-31T00:00:00.000Z")), bindings("daily"), context);
  expect(finished).toBe(false);
  expect(closed).toEqual(["daily"]);
  allowRegistration();
  await hourly;
  expect(observed).toEqual([
    { cadence: "hourly", scheduledAt: "2026-10-31T02:00:00.000Z", admissionState: "closed", key: "hourly" },
    { cadence: "daily", scheduledAt: "2026-10-31T00:00:00.000Z", admissionState: "closed", key: "daily" },
  ]);
  expect(closed).toEqual(["daily", "hourly"]);
  expect(getPrismaClient()).toBeNull();
  expect(readServiceEnvironment).toThrow("unavailable");
});

test("unconfirmed registration fails the scheduled invocation and still releases its connection", async () => {
  let closed = false;
  const scheduled = createMaintenanceScheduledHandler({
    createScope: () => createDatabaseScope({ createClient: () => ({ client: {} as unknown as NonNullable<ReturnType<typeof getPrismaClient>>, dispose: async () => { closed = true; } }) }),
    createRuntime: async () => ({ scheduled: async () => { getPrismaClient(); throw Error("scheduler_unavailable"); } }),
  });
  await expect(scheduled(event("0 * * * *"), { ADMISSION_STATE: "open", HYPERDRIVE_EXEC: { connectionString: "synthetic" } } as ApiWorkerBindings, context)).rejects.toThrow("scheduler_unavailable");
  expect(closed).toBe(true);
});

function monitored(run: () => Promise<void>) {
  const order: string[] = [];
  const scheduled = createMaintenanceScheduledHandler({
    createScope: () => createDatabaseScope({ createClient: () => ({ client: {} as unknown as NonNullable<ReturnType<typeof getPrismaClient>>, dispose: async () => {} }) }),
    createRuntime: async () => ({ scheduled: async () => { order.push("maintenance"); await run(); } }),
    checkHealth: async scheduledAt => { order.push(`health:${scheduledAt.toISOString()}`); },
    forwardEvents: async () => { order.push("events"); },
    summarizeDay: async scheduledAt => { order.push(`summary:${scheduledAt.toISOString()}`); },
  });
  return { order, invoke: (cron: string) => scheduled(event(cron), { ADMISSION_STATE: "open", HYPERDRIVE_EXEC: { connectionString: "synthetic" } } as ApiWorkerBindings, context) };
}

test("the hourly run checks health only after maintenance is confirmed, and only the daily run posts the summary", async () => {
  const hourly = monitored(async () => {});
  await hourly.invoke("0 * * * *");
  expect(hourly.order).toEqual(["maintenance", "health:2026-10-31T02:00:00.000Z", "events"]);
  const daily = monitored(async () => {});
  await daily.invoke("0 0 * * *");
  expect(daily.order).toEqual(["maintenance", "summary:2026-10-31T02:00:00.000Z"]);
});

test("Cron arms the sweep before it opens a database scope", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  setSystemTime(nextArmingWindow());
  try {
    const order: string[] = [];
    const scheduled = createMaintenanceScheduledHandler({
      createScope: () => { order.push("scope"); return createDatabaseScope({ createClient: () => ({ client: {} as unknown as NonNullable<ReturnType<typeof getPrismaClient>>, dispose: async () => {} }) }); },
      createRuntime: async () => ({ scheduled: async () => {} }),
    });
    await scheduled(event("0 * * * *"), { ADMISSION_STATE: "open", HYPERDRIVE_EXEC: { connectionString: "synthetic" }, WAKES: { send: async (body: unknown) => { order.push(JSON.stringify(body)); } } } as unknown as ApiWorkerBindings, context);
    expect(order).toEqual(['{"type":"sweep"}', "scope"]);
  } finally { setSystemTime(); warn.mockRestore(); }
});

test("a failed daily run still posts the summary, and is reported", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  const { order, invoke } = monitored(async () => { throw Error("scheduler_unavailable"); });
  await expect(invoke("0 0 * * *")).rejects.toThrow("scheduler_unavailable");
  warn.mockRestore();
  expect(order).toEqual(["maintenance", "summary:2026-10-31T02:00:00.000Z"]);
});

test("a failed run sends no healthy ping, is reported, and still forwards its event window", async () => {
  const reported: string[] = [];
  installFailureReporter(message => reported.push(message));
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  const { order, invoke } = monitored(async () => { throw Error("scheduler_unavailable"); });
  await expect(invoke("0 * * * *")).rejects.toThrow("scheduler_unavailable");
  warn.mockRestore();
  installFailureReporter(undefined);
  expect(order).toEqual(["maintenance", "events"]);
  expect(reported).toEqual(["maintenance_cron_failed"]);
});

test("an unknown schedule or missing admission configuration cannot start maintenance", async () => {
  let constructions = 0;
  const scheduled = createMaintenanceScheduledHandler({
    createScope: () => { constructions++; throw Error("Unexpected database scope"); },
    createRuntime: async () => { constructions++; throw Error("Unexpected runtime"); },
  });
  await expect(scheduled(event("* * * * *"), { ADMISSION_STATE: "open" } as ApiWorkerBindings, context)).rejects.toThrow("maintenance_schedule_invalid");
  await expect(scheduled(event("0 * * * *"), {} as ApiWorkerBindings, context)).rejects.toThrow("maintenance_admission_configuration_invalid");
  expect(constructions).toBe(0);
});

test("Cron takes a Database Slot without waiting when the gate is full", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const slots = new IsolateSlots({ capacity: 0, waitMs: { request: 1, background: 1 } });
    const priorities: string[] = [];
    let ran = false;
    const scheduled = createMaintenanceScheduledHandler({
      createScope: (_connectionString, priority) => { priorities.push(priority); return createDatabaseScope({ adapter: emptyPgAdapter(), slots, priority }); },
      createRuntime: async () => ({ scheduled: async () => { await getPrismaClient()!.$queryRaw`SELECT 1`; ran = true; } }),
    });
    await scheduled(event("0 0 * * *", Date.parse("2026-10-31T00:00:00.000Z")), { ADMISSION_STATE: "open", HYPERDRIVE_EXEC: { connectionString: "unused" } } as unknown as ApiWorkerBindings, context);
    expect(priorities).toEqual(["cron"]);
    expect(ran).toBe(true);
    expect(slots.live).toBe(0);
    expect(warn.mock.calls.some(([line]) => String(line).includes('"reason":"cron"'))).toBe(true);
  } finally { warn.mockRestore(); }
});
