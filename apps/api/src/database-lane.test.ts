import { afterAll, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { createServer, type AddressInfo, type Server } from "node:net";
import { getPrismaClient } from "@narriflow/db/client";
import { executionDispatchIdentity } from "@narriflow/services/execution-dispatch";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { Hono } from "hono";
import { databaseConnectionString } from "./database-lane";
import { declaredRoutes } from "./route-inventory";
import type { ApiWorkerBindings } from "./worker-bindings";
import type { WorkflowHandlerRegistry } from "./workflows/protocol";

mock.module("cloudflare:workers", () => ({ WorkflowEntrypoint: class { constructor(_context: unknown, readonly env: unknown) {} }, DurableObject: class {}, WorkerEntrypoint: class {} }));
mock.module("cloudflare:workflows", () => ({ NonRetryableError: class NonRetryableError extends Error {} }));
const { createApiWorker } = await import("./worker");
const { ScopedDomainWorkflow } = await import("./workflows/scoped-workflow");
const { createMaintenanceScheduledHandler } = await import("./workflows/maintenance-scheduled");
const { createWakeConsumer } = await import("./workflows/wake-consumer");
const { executorWakeDelivery } = await import("./domains/execution/runtime");
const { DevelopmentBindings } = await import("./development-bindings");

/** Not a database: it reads the user from each PostgreSQL startup packet and refuses the connection, so every
 * case below shows the role its real scope logs in with. */
let server: Server;
let users: string[] = [];
let bindings: ApiWorkerBindings;
const REFUSAL = Buffer.from("SFATAL\0C28000\0Mrefused by the test\0\0");

beforeAll(async () => {
  server = createServer(socket => {
    socket.on("error", () => {});
    socket.once("data", packet => {
      const fields = packet.subarray(8).toString().split("\0");
      users.push(fields[fields.indexOf("user") + 1]!);
      const header = Buffer.alloc(5);
      header.write("E");
      header.writeInt32BE(REFUSAL.length + 4, 1);
      socket.end(Buffer.concat([header, REFUSAL]));
    });
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  const lane = (user: string) => ({ connectionString: `postgresql://${user}:unused@127.0.0.1:${(server.address() as AddressInfo).port}/none?sslmode=disable` });
  bindings = { ADMISSION_STATE: "open", APP_ENV: "development", HYPERDRIVE_WEB: lane("web"), HYPERDRIVE_EXEC: lane("exec") } as unknown as ApiWorkerBindings;
  spyOn(console, "warn").mockImplementation(() => {});
  spyOn(console, "error").mockImplementation(() => {});
});
beforeEach(() => { users = []; });
afterAll(() => { mock.restore(); server.close(); });

const context = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const query = async () => { await getPrismaClient()!.$queryRaw`SELECT 1`.catch(() => {}); };
const reference: ExecutionDispatchReference = { dispatchId: crypto.randomUUID(), kind: "operation_driver", subject: { kind: "render_group", id: crypto.randomUUID() }, deploymentEpoch: 1, generation: 1, inputHash: "a".repeat(64) };

test("exactly the routes that verify an executor signature use the exec lane", () => {
  const lanes = { HYPERDRIVE_WEB: { connectionString: "web" }, HYPERDRIVE_EXEC: { connectionString: "exec" } } as unknown as ApiWorkerBindings;
  const routes = [...declaredRoutes()].map(([key, entry]) => ({ key, signed: "trust" in entry && entry.trust === "executor_signature",
    lane: databaseConnectionString(lanes, { path: key.split(" ")[1]! }) }));
  expect(routes.filter(route => route.lane === "exec").map(route => route.key).sort()).toEqual(["POST /api/execution/command", "POST /api/execution/transfer"]);
  expect(routes.filter(route => route.signed !== (route.lane === "exec"))).toEqual([]);
  // The machine surfaces have their own mounts and tables.
  for (const path of ["/mcp", "/api/v1/projects", "/api/execution"]) expect(databaseConnectionString(lanes, { path })).toBe("web");
});

test("a request and the independent invocation inside it log in with the lane of the request's path", async () => {
  const worker = createApiWorker({ createApp: (_environment, runInvocation) => new Hono().all("*", async c => {
    await query();
    await runInvocation(query);
    return c.json({});
  }) });
  const send = async (method: string, path: string) => {
    users = [];
    expect((await worker.fetch(new Request(`https://api.test${path}`, { method }), bindings, context)).status).toBe(200);
    return users;
  };
  expect(await send("GET", "/api/projects")).toEqual(["web", "web"]);
  expect(await send("POST", "/api/webhooks/stripe")).toEqual(["web", "web"]);
  expect(await send("POST", "/api/dev-device/execution/command")).toEqual(["web", "web"]);
  expect(await send("POST", "/api/execution/command")).toEqual(["exec", "exec"]);
  expect(await send("POST", "/api/execution/transfer")).toEqual(["exec", "exec"]);
});

test("a Workflow step logs in with the exec lane", async () => {
  class Probe extends ScopedDomainWorkflow {
    protected readonly workflowKind = "operation_driver" as const;
    protected override registry(): WorkflowHandlerRegistry {
      return { operation_driver: { render_group: async () => { await query(); return { type: "complete", disposition: "terminal" }; } } };
    }
  }
  const step = { do: (_name: string, _options: unknown, work: () => unknown) => work() };
  const workflow = new (Probe as unknown as new (context: unknown, env: unknown) => { run(event: unknown, step: unknown): Promise<unknown> })({}, bindings);
  await workflow.run({ instanceId: (await executionDispatchIdentity(reference)).instanceId, payload: reference }, step);
  expect(users).toEqual(["exec"]);
});

test("Cron logs in with the exec lane", async () => {
  const scheduled = createMaintenanceScheduledHandler({ createRuntime: async () => ({ scheduled: query }) });
  await scheduled({ cron: "0 * * * *", scheduledTime: Date.parse("2026-12-22T02:00:00.000Z") } as ScheduledController, bindings, context);
  expect(users).toEqual(["exec"]);
});

test("a detached executor wake logs in with the exec lane", async () => {
  const work: Promise<unknown>[] = [];
  await executorWakeDelivery(bindings, promise => { work.push(promise); }, { deliver: query })(["a"], "background");
  await Promise.all(work);
  expect(users).toEqual(["exec"]);
});

test("a wake message logs in with the exec lane", async () => {
  const message = (body: unknown) => ({ messages: [{ id: "m", timestamp: new Date(), attempts: 1, body, ack() {}, retry() {} }] }) as unknown as MessageBatch<unknown>;
  for (const body of [{ type: "run", reference }, { type: "deliver", dispatchId: reference.dispatchId }, { type: "sweep" }]) {
    users = [];
    await createWakeConsumer()(message(body), bindings);
    expect({ type: body.type, users: [...new Set(users)] }).toEqual({ type: body.type, users: ["exec"] });
  }
});

test("development dispatch logs in with the exec lane", async () => {
  const rpc = Object.assign(new (DevelopmentBindings as unknown as new () => InstanceType<typeof DevelopmentBindings>)(), { env: bindings });
  await rpc.dispatch(reference).catch(() => {});
  expect(new Set(users)).toEqual(new Set(["exec"]));
});
