import { expect, setSystemTime, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { getPrismaClient, createDatabaseScope, DatabaseBusyError, IsolateSlots } from "@narriflow/db/client";
import { emptyPgAdapter } from "@narriflow/db/testing";
import { readServiceEnvironment } from "@narriflow/services/runtime-environment";
import { createApiWorker } from "./worker";
import type { ApiWorkerBindings } from "./worker-bindings";
import { nextArmingWindow } from "./workflows/arming-window";
import { createExecutionRoutes } from "./domains/execution/routes";
import { apiErrorHandler } from "./http/errors";
import type { ApiEnv } from "./http/env";

const bindings = (key: string) => ({ HYPERDRIVE_WEB: { connectionString: key }, HYPERDRIVE_EXEC: { connectionString: key }, OPENAI_API_KEY: key }) as unknown as ApiWorkerBindings;
const context = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

test("static liveness needs neither configuration nor a database", async () => {
  const worker = createApiWorker({ createApp: () => { throw new Error("Liveness must not construct the runtime"); } });
  const response = await worker.fetch(new Request("https://api.test/api/health"), {} as ApiWorkerBindings, context);
  expect(await response.json()).toMatchObject({ ok: true, service: "narriflow-api" });
  expect(getPrismaClient()).toBeNull();
});

test("fenced restore reports its deployed version without runtime work and blocks every callback", async () => {
  let constructed = 0;
  const worker = createApiWorker({ createApp: () => { constructed++; throw Error("Fenced runtime must stay closed"); },
    createScope: () => { constructed++; throw Error("Fenced database must stay closed"); } });
  const fenced = { ADMISSION_STATE: "fenced", CF_VERSION_METADATA: { id: "fenced-version" } } as ApiWorkerBindings;
  const response = await worker.fetch(new Request("https://api.test/api/health"), fenced, context);
  expect(await response.json()).toEqual({ ok: true, service: "narriflow-api", version: "fenced-version", admissionState: "fenced" });
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  for (const [method, path] of [["GET", "/api/ready"], ["POST", "/api/execution/command"], ["POST", "/api/execution/transfer"],
    ["POST", "/api/webhooks/stripe"], ["POST", "/api/webhooks/elevenlabs"], ["POST", "/api/dev-device/reconcile"],
    ["GET", "/api/progress/00000000-0000-4000-8000-000000000000"], ["POST", "/api/ingest/link"]]) {
    expect((await worker.fetch(new Request(`https://api.test${path}`, { method }), fenced, context)).status).toBe(503);
  }
  expect(constructed).toBe(0);
});

test("closed cutover admission refuses requests before runtime or database construction", async () => {
  const worker = createApiWorker({ createApp: () => { throw new Error("Closed admission must not construct the runtime"); } });
  const closed = { ADMISSION_STATE: "closed" } as ApiWorkerBindings;
  const response = await worker.fetch(new Request("https://api.test/api/ingest/link", { method: "POST" }), closed, context);
  expect(response.status).toBe(503);
  expect(response.headers.get("Retry-After")).toBe("5");
  expect((await worker.fetch(new Request("https://api.test/api/health"), closed, context)).status).toBe(200);
});

test("a closed Worker lets the browser read its typed refusal without constructing the runtime", async () => {
  const web = "https://web.test";
  let constructed = 0;
  const worker = createApiWorker({
    createApp: () => { constructed++; throw Error("Closed runtime must stay unavailable"); },
    createScope: () => { constructed++; throw Error("Closed database must stay unavailable"); },
  });
  const closed = { ADMISSION_STATE: "closed", CORS_ALLOWED_ORIGINS: web } as unknown as ApiWorkerBindings;
  const preflight = await worker.fetch(new Request("https://api.test/api/session/bootstrap", {
    method: "OPTIONS",
    headers: { Origin: web, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,x-workspace-id" },
  }), closed, context);
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(preflight.headers.get("Access-Control-Allow-Methods")).toContain("POST");
  expect(preflight.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("authorization");
  const response = await worker.fetch(new Request("https://api.test/api/session/bootstrap", {
    method: "POST", headers: { Origin: web },
  }), closed, context);
  expect(response.status).toBe(503);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(response.headers.get("Access-Control-Expose-Headers")).toContain("Retry-After");
  expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  expect(await response.json()).toMatchObject({ error: "server_draining" });
  expect(constructed).toBe(0);
});

test("closed preflight stays scoped to exact first-party origins and fenced mode stays health-only", async () => {
  const worker = createApiWorker({ createApp: () => { throw Error("No refused request may construct a runtime"); } });
  const web = "https://web.test";
  const closed = { ADMISSION_STATE: "closed", CORS_ALLOWED_ORIGINS: web } as unknown as ApiWorkerBindings;
  for (const [origin, path, settings] of [
    ["https://web.test.evil.test", "/api/session/bootstrap", closed],
    [web, "/api/v1/projects", closed],
    [web, "/mcp", closed],
    [web, "/api/webhooks/example", closed],
    [web, "/api/session/bootstrap", { ...closed, ADMISSION_STATE: "fenced" }],
    [web, "/api/session/bootstrap", { ...closed, CORS_ALLOWED_ORIGINS: "https://*.test", WEB_ORIGIN: web }],
  ] as const) {
    const response = await worker.fetch(new Request(`https://api.test${path}`, {
      method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
    }), settings as ApiWorkerBindings, context);
    expect(response.status).toBe(503);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  }
  const fallback = await worker.fetch(new Request("https://api.test/api/session/bootstrap", {
    method: "OPTIONS", headers: { Origin: web, "Access-Control-Request-Method": "POST" },
  }), { ADMISSION_STATE: "closed", WEB_ORIGIN: web } as unknown as ApiWorkerBindings, context);
  expect(fallback.status).toBe(204);
  expect(fallback.headers.get("Access-Control-Allow-Origin")).toBe(web);
});

test("paused intake keeps accepted signed control and provider callbacks reachable without changing their bytes", async () => {
  const worker = createApiWorker({ createApp: () => new Hono().post("*", async c => c.text(await c.req.text())) });
  const closed = { ...bindings("postgresql://unused.test/db"), ADMISSION_STATE: "closed" } as ApiWorkerBindings;
  for (const path of ["/api/execution/command", "/api/execution/transfer", "/api/webhooks/elevenlabs", "/api/webhooks/stripe", "/api/dev-device/execution/command"]) {
    const raw = '{ "signed" : true }\n';
    const response = await worker.fetch(new Request(`https://api.test${path}`, { method: "POST", body: raw }), closed, context);
    expect(response.status).toBe(200); expect(await response.text()).toBe(raw);
  }
  expect((await worker.fetch(new Request("https://api.test/api/execution/arbitrary", { method: "POST" }), closed,context)).status).toBe(503);
  expect(getPrismaClient()).toBeNull();
});

test("the paused continuation exception still rejects unsigned execution before constructing database work", async () => {
  const unreachable = async (): Promise<never> => { throw Error("Unsigned work must not execute"); };
  const worker = createApiWorker({ createApp: () => new Hono().route("/api",createExecutionRoutes({ keyRing: () => new Map(), nowSeconds: () => 0, execute: unreachable, transfer: unreachable })),
    createScope: () => createDatabaseScope({ createClient: () => { throw Error("Unsigned work must not construct a client"); } }) });
  const response = await worker.fetch(new Request("https://api.test/api/execution/command", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
    { ...bindings("unused"), ADMISSION_STATE: "closed" } as ApiWorkerBindings, context);
  expect(response.status).toBe(401); expect((await response.json()).error).toBe("execution_signature_invalid");
});

test("a DO-only invocation with no committed notification keeps the database resource lazy", async () => {
  let clients = 0;
  const worker = createApiWorker({
    createScope: () => createDatabaseScope({ createClient: () => { clients++; throw new Error("DO-only traffic must not construct Prisma"); } }),
    createApp: () => new Hono().get("/device-presence", c => c.json({ available: false })),
  });
  expect((await worker.fetch(new Request("https://api.test/device-presence"), bindings("unused"), context)).status).toBe(200);
  expect(clients).toBe(0);
});

test("overlapping requests use only their own settings and database scope", async () => {
  let resumeFirst!: () => void;
  const firstMayFinish = new Promise<void>((resolve) => { resumeFirst = resolve; });
  const closed: string[] = [];
  const worker = createApiWorker({
    createScope: (key) => createDatabaseScope({ createClient: () => ({ client: { key } as unknown as NonNullable<ReturnType<typeof getPrismaClient>>, dispose: async () => { closed.push(key); } }) }),
    createApp: () => new Hono().get("/settings", async (c) => {
      const before = getPrismaClient();
      if (readServiceEnvironment().OPENAI_API_KEY === "first") await firstMayFinish;
      const key = readServiceEnvironment().OPENAI_API_KEY;
      expect(getPrismaClient()).toBe(before);
      return c.json({ key });
    }),
  });
  const first = worker.fetch(new Request("https://api.test/settings"), bindings("first"), context);
  const second = await worker.fetch(new Request("https://api.test/settings"), bindings("second"), context);
  expect(await second.json()).toEqual({ key: "second" });
  expect(closed).toEqual(["second"]);
  resumeFirst();
  expect(await (await first).json()).toEqual({ key: "first" });
  expect(closed).toEqual(["second", "first"]);
  expect(readServiceEnvironment).toThrow("unavailable");
  expect(getPrismaClient()).toBeNull();
});

test("the original signed webhook bytes reach Hono without reserialization", async () => {
  const bytes = '{ "event" : "example", "value": "\\u0061" }\n';
  const worker = createApiWorker({
    createApp: () => new Hono().post("/api/webhooks/example", async (c) => c.text(await c.req.text())),
  });
  const request = new Request("https://api.test/api/webhooks/example", { method: "POST", headers: { "content-type": "application/json", "webhook-signature": "fixture-signature" }, body: bytes });
  const response = await worker.fetch(request, bindings("postgresql://unused.test/db"), context);
  expect(await response.text()).toBe(bytes);
  expect(getPrismaClient()).toBeNull();
});

test("a crash while building or running the app is logged and answered as a generic JSON 500 with a request ID", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const web = "https://web.test";
    const worker = createApiWorker({ createApp: () => { throw new Error("config exploded", { cause: Object.assign(new Error("db down"), { code: "ECONNREFUSED" }) }); } });
    const response = await worker.fetch(new Request("https://api.test/api/session/bootstrap", { method: "POST", headers: { Origin: web } }),
      { ...bindings("unused"), CORS_ALLOWED_ORIGINS: web } as unknown as ApiWorkerBindings, context);
    expect(response.status).toBe(500);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(web);
    const body = await response.json();
    expect(body).toMatchObject({ error: "internal_error" });
    expect(JSON.stringify(body)).not.toContain("exploded");
    expect(response.headers.get("X-Request-ID")).toBe(body.requestId);
    const line = warn.mock.calls.map(([text]) => JSON.parse(String(text))).find((entry) => entry.message === "worker_unhandled_failure");
    expect(line).toMatchObject({ requestId: body.requestId, error: { message: "config exploded", causes: [{ code: "ECONNREFUSED" }] } });
  } finally { warn.mockRestore(); }
});

test("a fetch waits as a request for a Database Slot, and a full gate answers 503 database_busy with Retry-After", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    const slots = new IsolateSlots({ capacity: 0, waitMs: { request: 20, background: 20 } });
    const priorities: string[] = [];
    const worker = createApiWorker({
      createScope: (_connectionString, priority) => { priorities.push(priority); return createDatabaseScope({ adapter: emptyPgAdapter(), slots, priority }); },
      createApp: () => new Hono<ApiEnv>().onError(apiErrorHandler).get("/api/projects", async (c) => {
        await getPrismaClient()!.$queryRaw`SELECT 1`;
        return c.json({ ok: true });
      }),
    });
    const response = await worker.fetch(new Request("https://api.test/api/projects"), bindings("unused"), context);
    expect(priorities).toEqual(["request"]);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("2");
    expect(await response.json()).toMatchObject({ error: "database_busy" });
    expect(slots.live).toBe(0);
  } finally { warn.mockRestore(); error.mockRestore(); }
});

test("a busy failure outside Hono is a 503 with refusal headers, and a preflight never needs a slot", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const web = "https://web.test";
    const slots = new IsolateSlots({ capacity: 0, waitMs: { request: 20, background: 20 } });
    const busy = createApiWorker({ createApp: () => { throw new DatabaseBusyError("request", 4_000); } });
    const response = await busy.fetch(new Request("https://api.test/api/session/bootstrap", { method: "POST", headers: { Origin: web } }),
      { ...bindings("unused"), CORS_ALLOWED_ORIGINS: web } as unknown as ApiWorkerBindings, context);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("2");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(web);
    expect((await response.json()).error).toBe("database_busy");
    expect(warn.mock.calls.some(([line]) => String(line).includes("worker_unhandled_failure"))).toBe(false);

    const preflight = createApiWorker({
      createScope: (_connectionString, priority) => createDatabaseScope({ adapter: emptyPgAdapter(), slots, priority }),
      createApp: () => new Hono().options("*", (c) => c.body(null, 204)),
    });
    expect((await preflight.fetch(new Request("https://api.test/api/session/bootstrap", { method: "OPTIONS" }), bindings("unused"), context)).status).toBe(204);
    expect(slots.live).toBe(0);
  } finally { warn.mockRestore(); }
});

test("a 202 that dispatch registration turns into a 503 is logged and measured as the 503 the client gets", async () => {
  const { collectExecutionDispatch } = await import("@narriflow/services/execution-dispatch-runtime");
  const { apiRequestId, noteRequestProject, requestObserver } = await import("./http/logging");
  const points: Array<{ blobs: string[]; doubles: number[] }> = [];
  const failing = { executionDispatch: { findMany: async () => { throw new Error("dispatch lookup failed"); } } };
  const worker = createApiWorker({
    createScope: () => createDatabaseScope({ createClient: () => ({ client: failing as unknown as NonNullable<ReturnType<typeof getPrismaClient>>, dispose: async () => {} }) }),
    createApp: () => {
      const app = new Hono<ApiEnv>();
      app.use("*", apiRequestId());
      app.use("*", requestObserver());
      app.post("/api/ingest/link", (c) => {
        collectExecutionDispatch({} as never, crypto.randomUUID());
        noteRequestProject(c, "project-9");
        return c.json({ project: { id: "project-9" } }, 202);
      });
      return app;
    },
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const metrics = { ...bindings("k"), API_METRICS: { writeDataPoint: (point: { blobs: string[]; doubles: number[] }) => { points.push(point); } } } as unknown as ApiWorkerBindings;
    const response = await worker.fetch(new Request("https://api.test/api/ingest/link", { method: "POST" }), metrics, context);
    expect(response.status).toBe(503);
    expect(response.headers.get("X-Request-ID")).toMatch(/^[0-9a-f-]{36}$/);
    const lines = warn.mock.calls.map(([line]) => { try { return JSON.parse(String(line)); } catch { return {}; } }).filter((line) => line.message === "http_request");
    expect(lines).toEqual([{ level: "error", message: "http_request", requestId: response.headers.get("X-Request-ID"), method: "POST", route: "/api/ingest/link", status: 503,
      durationMs: expect.any(Number), projectId: "project-9", dbStatements: 0,
      handlerMs: expect.any(Number), transactions: 0, transactionMs: 0, flushMs: expect.any(Number), slotWaitMs: 0 }]);
    expect(points).toHaveLength(1);
    expect(points[0]?.blobs).toEqual(["/api/ingest/link", "POST", "5xx"]);
    expect(points[0]?.doubles.slice(1)).toEqual([503, 1]);
  } finally { warn.mockRestore(); }
});

test("a progress drain that cannot be delivered never turns an accepted request into a 503", async () => {
  const { collectExecutionDispatch } = await import("@narriflow/services/execution-dispatch-runtime");
  const drain = { id: crypto.randomUUID(), kind: "project_progress", subjectKind: "maintenance", subjectId: "pe1.project.0.1" };
  const client = { executionDispatch: { findMany: async () => [drain] } };
  const worker = createApiWorker({
    createScope: () => createDatabaseScope({ createClient: () => ({ client: client as unknown as NonNullable<ReturnType<typeof getPrismaClient>>, dispose: async () => {} }) }),
    createApp: () => new Hono().post("/api/clips/render", c => { collectExecutionDispatch({} as never, drain.id); return c.json({ accepted: true }, 202); }),
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const submitted: Promise<unknown>[] = [];
    // No scheduler is bound and the lane has no database, so the delivery itself fails.
    const response = await worker.fetch(new Request("https://api.test/api/clips/render", { method: "POST" }), bindings("k"),
      { waitUntil: (work: Promise<unknown>) => { submitted.push(work); } } as unknown as ExecutionContext);
    expect(response.status).toBe(202);
    expect(submitted).toHaveLength(1);
    expect(await submitted[0]).toBeUndefined();
  } finally { warn.mockRestore(); }
});

test("an upload opens while its clean-up timer cannot be registered", async () => {
  const { collectExecutionDispatch } = await import("@narriflow/services/execution-dispatch-runtime");
  const timer = { id: crypto.randomUUID(), kind: "operation_driver", subjectKind: "upload_session", subjectId: crypto.randomUUID() };
  const client = { executionDispatch: { findMany: async () => [timer] } };
  const worker = createApiWorker({
    createScope: () => createDatabaseScope({ createClient: () => ({ client: client as unknown as NonNullable<ReturnType<typeof getPrismaClient>>, dispose: async () => {} }) }),
    createApp: () => new Hono().post("/api/upload-sessions/open", c => { collectExecutionDispatch({} as never, timer.id); return c.json({ outcome: "ready" }); }),
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const submitted: Promise<unknown>[] = [];
    // No scheduler is bound, so the timer's own registration fails.
    const response = await worker.fetch(new Request("https://api.test/api/upload-sessions/open", { method: "POST" }), bindings("k"),
      { waitUntil: (work: Promise<unknown>) => { submitted.push(work); } } as unknown as ExecutionContext);
    expect(response.status).toBe(200);
    expect(submitted).toHaveLength(1);
    expect(await submitted[0]).toBeUndefined();
  } finally { warn.mockRestore(); }
});

test("a failure before Hono answered is logged under the fixed Worker route", async () => {
  const worker = createApiWorker({ createApp: () => { throw new Error("config exploded"); } });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const response = await worker.fetch(new Request("https://api.test/api/projects/secret-id"), bindings("k"), context);
    expect(response.status).toBe(500);
    const line = warn.mock.calls.map(([text]) => { try { return JSON.parse(String(text)); } catch { return {}; } }).find((entry) => entry.message === "http_request");
    expect(line).toMatchObject({ route: "(worker)", status: 500, method: "GET", requestId: response.headers.get("X-Request-ID") ?? expect.any(String) });
    expect(JSON.stringify(line)).not.toContain("secret-id");
  } finally { warn.mockRestore(); }
});

test("a request that may commit arms the sweep before its scope opens; a read never does", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const observed: Record<string, string[]> = {};
    for (const method of ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"]) {
      setSystemTime(nextArmingWindow());
      const order: string[] = [];
      observed[method] = order;
      const worker = createApiWorker({ createApp: () => ({ fetch: async () => { order.push("handler"); return new Response(null, { status: 204 }); } }),
        createScope: () => { order.push("scope"); return createDatabaseScope({ adapter: emptyPgAdapter() }); } });
      const env = { ...bindings("unused"), WAKES: { send: async () => { order.push("sweep"); } } } as unknown as ApiWorkerBindings;
      expect((await worker.fetch(new Request("https://api.test/api/projects", { method }), env, context)).status).toBe(204);
    }
    const read = ["scope", "handler"], write = ["sweep", ...read];
    expect(observed).toEqual({ GET: read, HEAD: read, OPTIONS: read, POST: write, PUT: write, PATCH: write, DELETE: write });
  } finally { setSystemTime(); warn.mockRestore(); }
});

test("a request is answered while the Queue is down", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  setSystemTime(nextArmingWindow());
  try {
    const worker = createApiWorker({ createApp: () => ({ fetch: async () => new Response(null, { status: 204 }) }), createScope: () => createDatabaseScope({ adapter: emptyPgAdapter() }) });
    const env = { ...bindings("unused"), WAKES: { send: async () => { throw new Error("Queue unavailable"); } } } as unknown as ApiWorkerBindings;
    expect((await worker.fetch(new Request("https://api.test/api/projects", { method: "POST" }), env, context)).status).toBe(204);
    expect(warn.mock.calls.some(([line]) => String(line).includes("sweep_arm_failed"))).toBe(true);
  } finally { setSystemTime(); warn.mockRestore(); }
});
