import { describe, expect, test } from "bun:test";
import { apiMetricsQuery, readApiMetrics, recordApiRequest } from "./api-metrics";

function dataset() {
  const points: Array<{ indexes: string[]; blobs: string[]; doubles: number[] }> = [];
  return { points, writeDataPoint: (point: (typeof points)[number]) => { points.push(point); } };
}

describe("recordApiRequest", () => {
  test("keeps one 2xx in ten with weight 10, and every other status with weight 1", () => {
    const sink = dataset();
    const request = { route: "/api/projects/:id", method: "GET", durationMs: 42 };
    recordApiRequest(sink, { ...request, status: 200 }, () => 0.05);
    recordApiRequest(sink, { ...request, status: 200 }, () => 0.5);
    recordApiRequest(sink, { ...request, status: 404 }, () => 0.99);
    recordApiRequest(sink, { ...request, status: 503 }, () => 0.99);
    expect(sink.points).toEqual([
      { indexes: ["/api/projects/:id"], blobs: ["/api/projects/:id", "GET", "2xx"], doubles: [42, 200, 10] },
      { indexes: ["/api/projects/:id"], blobs: ["/api/projects/:id", "GET", "4xx"], doubles: [42, 404, 1] },
      { indexes: ["/api/projects/:id"], blobs: ["/api/projects/:id", "GET", "5xx"], doubles: [42, 503, 1] },
    ]);
  });

  test("a missing or failing dataset never fails the request", () => {
    const request = { route: "/api/x", method: "POST", status: 500, durationMs: 1 };
    expect(() => recordApiRequest(undefined, request)).not.toThrow();
    expect(() => recordApiRequest({ writeDataPoint: () => { throw new Error("full"); } }, request)).not.toThrow();
  });

  test("an index longer than Analytics Engine accepts is cut to 96 bytes", () => {
    const sink = dataset();
    recordApiRequest(sink, { route: `/${"a".repeat(200)}`, method: "GET", status: 500, durationMs: 1 });
    expect(sink.points[0]?.indexes[0]).toHaveLength(96);
  });
});

describe("readApiMetrics", () => {
  test("weighs rows by both sample intervals and sums the routes", async () => {
    let sent: { url: string; init: RequestInit } | undefined;
    const request = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return Response.json({ data: [
        { route: "/api/projects/:id", requests: "150", serverErrors: "2", p95Ms: 180.5 },
        { route: "/api/home", requests: 40, serverErrors: 0, p95Ms: 90 },
      ] });
    }) as unknown as typeof fetch;
    const summary = await readApiMetrics({ accountId: "acct", apiToken: "token", dataset: "narriflow_api_dev", request });
    expect(summary).toEqual({ windowHours: 1, requests: 190, serverErrors: 2, routes: [
      { route: "/api/projects/:id", requests: 150, serverErrors: 2, p95Ms: 180.5 },
      { route: "/api/home", requests: 40, serverErrors: 0, p95Ms: 90 },
    ] });
    expect(sent?.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct/analytics_engine/sql");
    expect(sent?.init.headers).toEqual({ Authorization: "Bearer token" });
    expect(sent?.init.body).toBe(apiMetricsQuery("narriflow_api_dev", 1));
    expect(String(sent?.init.body)).toContain("SUM(_sample_interval * toUInt32(double3))");
    expect(String(sent?.init.body)).toContain("sumIf(_sample_interval * toUInt32(double3), blob3 = '5xx')");
    expect(String(sent?.init.body)).toContain("quantileExactWeighted(0.95)(double1, _sample_interval * toUInt32(double3))");
    expect(String(sent?.init.body)).not.toMatch(/\* double3\b/);
  });

  test("a refused query throws, and a dataset name cannot carry SQL", async () => {
    const refused = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    await expect(readApiMetrics({ accountId: "a", apiToken: "t", dataset: "narriflow_api_dev", request: refused })).rejects.toThrow("403");
    expect(() => apiMetricsQuery("x; DROP", 1)).toThrow();
    expect(() => apiMetricsQuery("narriflow_api_dev", 0)).toThrow();
  });
});
