import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { ApiEnv } from "./env";
import { createInventoryApp } from "../test-app";
import { apiRequestId, noteRequestProject, observeRequest, recordRequest, recordSchedulerCall, requestObserver, type RequestObservation, UNMATCHED_ROUTE, WORKER_ROUTE } from "./logging";

async function observed(app: Hono<ApiEnv>, path: string, init?: RequestInit) {
  const observation: RequestObservation = {};
  const response = await observeRequest(observation, () => app.request(path, init));
  return { observation, response };
}

describe("request observation", () => {
  test("records the route pattern, never the URL, token or query", async () => {
    const app = new Hono<ApiEnv>();
    app.use("*", apiRequestId());
    app.use("*", requestObserver({ skipRoutes: ["/api/health"] }));
    app.get("/api/review/:token/comments", (c) => c.json({}));
    app.get("/api/health", (c) => c.json({}));

    const { observation } = await observed(app, "/api/review/secret-signed-token/comments?code=oauth-code", {
      headers: { authorization: "Bearer eyJ.secret.jwt" },
    });
    expect(observation).toEqual({ route: "/api/review/:token/comments", requestId: expect.any(String), projectId: undefined, skip: false });
    expect(JSON.stringify(observation)).not.toContain("secret");
    expect((await observed(app, "/api/health")).observation.skip).toBe(true);
  });

  test("labels each request with the endpoint that answered in the composed app, never wildcard middleware", async () => {
    const app = createInventoryApp();
    const secret = "11111111-2222-4333-8444-555555555555";
    const cases: [string, RequestInit | undefined, string][] = [
      ["/api/execution/command", { method: "POST" }, "/api/execution/command"],
      ["/api/execution/transfer", { method: "POST" }, "/api/execution/transfer"],
      ["/api/webhooks/clerk", { method: "POST", body: "{}" }, "/api/webhooks/clerk"],
      [`/api/v1/projects/${secret}?api_key=nf_secret`, undefined, "/api/v1/projects/:id"],
      [`/api/progress/${secret}?ticket=secret-ticket`, undefined, "/api/progress/:projectId"],
      [`/api/projects/${secret}`, undefined, "/api/projects/:id"],
      ["/api/projects", undefined, "/api/projects"],
      [`/api/no-such-route/${secret}?token=secret`, undefined, UNMATCHED_ROUTE],
    ];
    for (const [path, init, route] of cases) {
      const { observation, response } = await observed(app, `http://api.test${path}`, init);
      expect({ path, route: observation.route }).toEqual({ path, route });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(observation.route).not.toContain(secret);
      expect(observation.route).not.toContain("secret");
    }
  });

  test("mints the request ID and ignores an inbound X-Request-ID", async () => {
    const app = createInventoryApp();
    const credential = `nf_${"A".repeat(43)}`;
    const { observation, response } = await observed(app, "http://api.test/api/projects", { headers: { "X-Request-ID": credential } });
    const minted = response.headers.get("X-Request-ID");
    expect(minted).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(observation.requestId).toBe(minted!);
    const body = await response.text();
    expect(body).toContain(minted!);
    expect(`${body}${JSON.stringify(observation)}`).not.toContain(credential);
  });

  test("names the Project a route created or admitted", async () => {
    const app = new Hono<ApiEnv>();
    app.use("*", apiRequestId());
    app.use("*", requestObserver());
    app.post("/api/ingest/link", (c) => { noteRequestProject(c, "project-1"); return c.json({}, 202); });
    app.get("/api/projects/:id", (c) => { c.set("project", { projectId: c.req.param("id") }); return c.json({}); });
    expect((await observed(app, "/api/ingest/link", { method: "POST" })).observation.projectId).toBe("project-1");
    expect((await observed(app, "/api/projects/project-2")).observation.projectId).toBe("project-2");
  });
});

describe("recordRequest", () => {
  test("writes one line and one Analytics Engine point with the final status", () => {
    const lines: string[] = [];
    const points: unknown[] = [];
    recordRequest({ observation: { route: "/api/ingest/link", requestId: "req-2", projectId: "project-1" }, method: "POST", status: 503, durationMs: 12,
      dbStatements: 9, dataset: { writeDataPoint: (point) => { points.push(point); } } }, { write: (line) => lines.push(line), random: () => 0.99 });
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ level: "error", message: "http_request", requestId: "req-2", method: "POST",
      route: "/api/ingest/link", status: 503, durationMs: 12, projectId: "project-1", dbStatements: 9 }]);
    expect(points).toEqual([{ indexes: ["/api/ingest/link"], blobs: ["/api/ingest/link", "POST", "5xx"], doubles: [12, 503, 1] }]);
  });

  test("the line carries the request's measured phases in whole milliseconds, and only those", () => {
    const lines: string[] = [];
    const observation: RequestObservation = { route: "/api/projects/:id/clips/render", requestId: "req-4",
      phases: { handlerMs: 412.6, transactions: 2, transactionMs: 301.2, flushMs: 640.4, slotWaitMs: 0 } };
    observeRequest(observation, () => { recordSchedulerCall(520.4); recordSchedulerCall(80.3); });
    recordSchedulerCall(999); // Outside a request: a Workflow step's call is not this request's.
    recordRequest({ observation, method: "POST", status: 202, durationMs: 1100, dbStatements: 48 }, { write: (line) => lines.push(line) });
    expect(lines.map((line) => JSON.parse(line))).toEqual([{ level: "info", message: "http_request", requestId: "req-4", method: "POST",
      route: "/api/projects/:id/clips/render", status: 202, durationMs: 1100, dbStatements: 48,
      handlerMs: 413, transactions: 2, transactionMs: 301, flushMs: 640, slotWaitMs: 0, schedulerCalls: 2, schedulerMs: 601 }]);
  });

  test("a request Hono never matched gets a fixed label, and a probe writes nothing", () => {
    const lines: string[] = [];
    recordRequest({ observation: { requestId: "req-3" }, method: "GET", status: 500, durationMs: 1 }, { write: (line) => lines.push(line) });
    recordRequest({ observation: { route: "/api/ready", skip: true }, method: "GET", status: 200, durationMs: 1 }, { write: (line) => lines.push(line) });
    expect(lines.map((line) => JSON.parse(line).route)).toEqual([WORKER_ROUTE]);
  });
});
