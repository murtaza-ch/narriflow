import { afterEach, describe, expect, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { parseMetricsReportArgs } from "../scripts/metrics-report";
import { installFailureReporter } from "./log-failure";
import { readPlatformMetrics } from "./platform-metrics";
import { formatDailySummary, formatDuration, formatMetricsTables, formatTable, runDailySummary } from "./platform-metrics-report";
import { withServiceEnvironment } from "./runtime-environment";

const end = new Date("2026-12-20T00:00:00.000Z");
/** Answers each query by its `metric:` marker. */
const fakeMetricsDatabase = (byMarker: Record<string, unknown[]>) => ({ database: { $queryRaw: async (sql: Prisma.Sql) => byMarker[/metric:([a-z_]+)/.exec(sql.text)?.[1] ?? ""] ?? [] } as never });
const rows = {
  operations: [
    { kind: "generation", state: "completed", tier: "pro", sourceType: "youtube", count: 18 },
    { kind: "generation", state: "failed", tier: "free", sourceType: "upload", count: 2 },
  ],
  people: [{ signups: 12, activeWorkspaces: 30, activeUsers: 31 }],
  renders: [{ tier: "pro", completed: 300, failed: 3 }],
  timing: [{ count: 300, p50: 30, p90: 72, deadLettered: 0, publishDelays: [{ seconds: 125, direct: true, manual: false }] }],
  time_to_clips: [{ count: 20, p50: 420, p90: 840, uncertain: 0 }],
  activation: [{ signups: 12, firstClips: 3, firstExport: 1 }],
  creations: [{ source: "project", sourceType: "youtube", tier: "pro", count: 9 }],
  plans: [
    { startTier: "creator", startStatus: "active", endTier: "creator", endStatus: "active", interval: "monthly", workspaces: 3, seats: 0, unknownSeats: 0 },
    { startTier: "creator", startStatus: "active", endTier: "free", endStatus: "active", interval: "monthly", workspaces: 1, seats: 0, unknownSeats: 0 },
  ],
  ledger: [{ type: "social_failed", platform: "tiktok", count: 1 }],
  social_successes: Array.from({ length: 20 }, (_, index) => ({ post: `p${index}`, platform: "youtube", inbox: false, earlier: false })),
  failures: [{ kind: "render", code: "render_timeout", count: 2 }, { kind: "publish", code: "token_expired", count: 1 }],
  cost: [{ workspaceId: "5a8f3c1e-0000-4000-8000-000000000001", tier: "free", status: "active", interval: null, seats: 0, item: "render_group", amount: 90_000 },
    { workspaceId: "5a8f3c1e-0000-4000-8000-000000000001", tier: "free", status: "active", interval: null, seats: 0, item: "clip", amount: 300 }],
  mrr: [{ tier: "creator", interval: "monthly", workspaces: 2, seats: 0, unknownSeats: 0 }, { tier: "pro", interval: "monthly", workspaces: 1, seats: 0, unknownSeats: 0 }],
};
const metrics = async (window: "24h" | "7d") => readPlatformMetrics(fakeMetricsDatabase(rows).database, { window, end, invoices: [] });

describe("formatting", () => {
  test("durations read as people say them", () => {
    expect([formatDuration(null), formatDuration(42), formatDuration(60), formatDuration(125), formatDuration(3600), formatDuration(5400)]).toEqual(["–", "42s", "1m", "2m 5s", "1h", "1h 30m"]);
  });
  test("a table pads its columns", () => {
    expect(formatTable(["kind", "count"], [["render", 2], ["publish", 10]])).toBe("kind     count\n-------  -----\nrender       2\npublish     10");
  });
});

describe("formatDailySummary", () => {
  test("gives the day and the week, fits Discord and names no customer", async () => {
    const summary = formatDailySummary(await metrics("24h"), await metrics("7d"));
    const lines = summary.split("\n");
    expect(lines[0]).toBe("**Narriflow daily summary** · 24h to 2026-12-20 00:00 UTC");
    expect(lines).toContain("Signups: 12 (±0) · 7d 12 (±0)");
    expect(lines).toContain("First clips: 3 of 12 signups (25.0%) · 7d 3 of 12 signups (25.0%)");
    expect(lines).toContain("First export: 1 of 12 signups (8.3%) · 7d 1 of 12 signups (8.3%)");
    expect(lines).toContain("Churn 7d: 1 of 4 paid Workspaces (25.0%) left paid · creator 1/4");
    expect(lines).toContain("Generations: 18 done, 2 failed, 90.0% (±0 pt) · 7d 90.0% (±0 pt)");
    expect(lines).toContain("Posts: 20 published, 1 failed · p95 delay 2m 5s · 7d 20 published, 1 failed");
    expect(lines).toContain("Top failures 24h: render `render_timeout` ×2 · publish `token_expired` ×1");
    expect(lines).toContain("Estimated MRR: $59.00 (creator $30.00 · pro $29.00)");
    expect(lines.find(line => line.startsWith("Cost 7d"))).toContain(`margin $${(15 * 4 * 7 / 30.4375 - 90_000 * 4.32 * 0.0000131 - 90_000 * 8.64 * 0.00000222).toFixed(2)}`);
    expect(summary.length).toBeLessThanOrEqual(2000);
    expect(summary).not.toContain("5a8f3c1e");
  });
});

test("the 7-day trend marks figures the Free Project purge thins, and keeps the day's change", async () => {
  const lines = formatDailySummary(await metrics("24h"), await metrics("7d")).split("\n");
  expect(lines).toContain("Projects: 9 (±0) · 7d 9*");
  expect(lines).toContain("Downloads: 0 (±0) · 7d 0*");
  expect(lines.find(line => line.startsWith("Renders:"))).toEndWith("· 7d 99.0%*");
  expect(lines.find(line => line.startsWith("Cost 7d"))).toStartWith("Cost 7d*:");
  expect(lines).toContain("_Free Projects are deleted after 72 h; counts read live rows. A 7-day figure marked * misses them and shows no change._");
  // Operations read events a purge leaves alone, so their 7-day change stays.
  expect(lines).toContain("Generations: 18 done, 2 failed, 90.0% (±0 pt) · 7d 90.0% (±0 pt)");
});

test("a margin priced without billing inputs reads as an estimate", async () => {
  const unpriced = { ...rows, plans: [{ startTier: "creator", startStatus: "active", endTier: "creator", endStatus: "active", interval: null, workspaces: 1, seats: 0, unknownSeats: 1 }] };
  const read = (window: "24h" | "7d") => readPlatformMetrics(fakeMetricsDatabase(unpriced).database, { window, end, invoices: [] });
  const cost = formatDailySummary(await read("24h"), await read("7d")).split("\n").find(line => line.startsWith("Cost 7d"));
  expect(cost).toContain("margin est. $");
});

describe("formatMetricsTables", () => {
  test("prints every section, including the Workspaces with the worst margin", async () => {
    const tables = formatMetricsTables(await metrics("7d"));
    for (const heading of ["Activity", "Activation", "Churn", "Created, by tier and source", "Clip generations", "Success rate", "Social posts, by platform", "Timing", "Failures by reason", "Subscriptions", "Estimated MRR", "Cost, estimated from rates", "Margin by plan", "Worst margin, 10 Workspaces"]) {
      expect(tables).toContain(heading);
    }
    expect(tables).toContain("5a8f3c1e-0000-4000-8000-000000000001");
  });
});

/** Discord with `wait=true` answers 200 and the message; a heartbeat answers 200. */
function recorder(status = 200) {
  const calls: Array<{ url: string; body?: string }> = [];
  const request = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? String(init.body) : undefined });
    return status === 200 && url.startsWith(discord) ? Response.json({ id: "1300000000000000000" }) : new Response(null, { status });
  }) as unknown as typeof fetch;
  return { calls, request };
}
const discord = "https://discord.com/api/webhooks/1/token", heartbeat = "https://hc-ping.example/summary";

describe("runDailySummary", () => {
  afterEach(() => installFailureReporter(undefined));
  test("without a webhook it reads nothing", async () => {
    const database = { $queryRaw: async () => { throw new Error("must not read"); } } as never;
    const { calls, request } = recorder();
    await withServiceEnvironment({ SUMMARY_HEARTBEAT_URL: heartbeat }, () => runDailySummary({ scheduledAt: end, database, request }));
    expect(calls).toEqual([]);
  });
  test("posts the summary, then pings its heartbeat healthy", async () => {
    const { calls, request } = recorder();
    await withServiceEnvironment({ ALERT_WEBHOOK_URL: discord, SUMMARY_HEARTBEAT_URL: heartbeat }, () => runDailySummary({ scheduledAt: end, database: fakeMetricsDatabase(rows).database, request }));
    expect(calls.map(call => call.url)).toEqual([`${discord}?wait=true`, heartbeat]);
    expect(JSON.parse(calls[0]!.body!).content).toStartWith("**Narriflow daily summary**");
  });
  test("a summary Discord refused, or one that could not be built, pings failure", async () => {
    installFailureReporter(() => undefined);
    const refused = recorder(400);
    await withServiceEnvironment({ ALERT_WEBHOOK_URL: discord, SUMMARY_HEARTBEAT_URL: heartbeat }, () => runDailySummary({ scheduledAt: end, database: fakeMetricsDatabase(rows).database, request: refused.request }));
    expect(refused.calls.at(-1)?.url).toBe(`${heartbeat}/fail`);
    // A bare 204 only says Discord queued the request, so it is not a delivered summary.
    const queued = recorder(204);
    await withServiceEnvironment({ ALERT_WEBHOOK_URL: discord, SUMMARY_HEARTBEAT_URL: heartbeat }, () => runDailySummary({ scheduledAt: end, database: fakeMetricsDatabase(rows).database, request: queued.request }));
    expect(queued.calls.at(-1)?.url).toBe(`${heartbeat}/fail`);
    const broken = recorder();
    const database = { $queryRaw: async () => { throw new Error("database down"); } } as never;
    await withServiceEnvironment({ ALERT_WEBHOOK_URL: discord, SUMMARY_HEARTBEAT_URL: heartbeat }, () => runDailySummary({ scheduledAt: end, database, request: broken.request }));
    expect(broken.calls.map(call => call.url)).toEqual([`${heartbeat}/fail`]);
  });
});

test("metrics:report takes a window, an end and --json, and refuses anything else", () => {
  expect(parseMetricsReportArgs(["--window", "30d", "--end", "2026-12-01T00:00:00Z", "--json"])).toEqual({ window: "30d", end: new Date("2026-12-01T00:00:00Z"), json: true });
  expect(parseMetricsReportArgs([]).window).toBe("24h");
  expect(() => parseMetricsReportArgs(["--window", "2d"])).toThrow("Usage");
});
