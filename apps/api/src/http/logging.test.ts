import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { ApiEnv } from "./env";
import { apiRequestId, noteRequestProject, requestLogger } from "./logging";

describe("request logging", () => {
  test("logs the route pattern, never the URL, token or query", async () => {
    const lines: string[] = [];
    let tick = 100;
    const app = new Hono<ApiEnv>();
    app.use("*", apiRequestId());
    app.use("*", requestLogger({ write: (line) => lines.push(line), now: () => (tick += 5), skipRoutes: ["/api/health"] }));
    app.get("/api/review/:token/comments", (c) => c.json({}));
    app.get("/api/health", (c) => c.json({}));

    await app.request("/api/review/secret-signed-token/comments?code=oauth-code", {
      headers: { authorization: "Bearer eyJ.secret.jwt", "x-request-id": "req-1" },
    });
    await app.request("/api/health");

    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] as string);
    expect(entry).toEqual({
      level: "info",
      message: "http_request",
      requestId: "req-1",
      method: "GET",
      route: "/api/review/:token/comments",
      status: 200,
      durationMs: 5,
    });
    expect(lines[0]).not.toContain("secret");
    expect(lines[0]).not.toContain("oauth-code");
  });

  test("adds the Project, the statement count and one Analytics Engine point", async () => {
    const lines: string[] = [];
    const points: unknown[] = [];
    const app = new Hono<ApiEnv>();
    app.use("*", apiRequestId());
    app.use("*", requestLogger({ write: (line) => lines.push(line), now: () => 10, statements: () => 6, random: () => 0 }));
    app.post("/api/ingest/link", (c) => { noteRequestProject(c, "project-1"); return c.json({}, 202); });
    app.get("/api/projects/:id", (c) => { c.set("project", { projectId: c.req.param("id") }); return c.json({}); });

    const env = { API_METRICS: { writeDataPoint: (point: unknown) => { points.push(point); } } };
    await app.request("/api/ingest/link", { method: "POST", headers: { "x-request-id": "req-2" } }, env);
    await app.request("/api/projects/project-2", { headers: { "x-request-id": "req-3" } }, env);

    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { requestId: "req-2", route: "/api/ingest/link", status: 202, projectId: "project-1", dbStatements: 6 },
      { requestId: "req-3", route: "/api/projects/:id", status: 200, projectId: "project-2", dbStatements: 6 },
    ]);
    expect(points).toEqual([
      { indexes: ["/api/ingest/link"], blobs: ["/api/ingest/link", "POST", "2xx"], doubles: [0, 202, 10] },
      { indexes: ["/api/projects/:id"], blobs: ["/api/projects/:id", "GET", "2xx"], doubles: [0, 200, 10] },
    ]);
  });
});
