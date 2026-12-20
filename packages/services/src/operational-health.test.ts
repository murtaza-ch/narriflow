import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { installFailureReporter } from "./log-failure";
import { countedWindow, discordPayload, discordWebhookUrl, evaluateApiHealth, evaluateOperationalHealth, pingHeartbeat, postToDiscord, readOperationalSnapshot, runOperationalHealthCheck, type OperationalSnapshot } from "./operational-health";
import { FINISHED_STATES, sharedMetricSql, sqlBounds, type PublishDelay, type RenderOutcome } from "./platform-metrics";
import { withServiceEnvironment } from "./runtime-environment";

const healthy: OperationalSnapshot = { deadLettered: 0, oldestUndeliveredSeconds: 0, oldestRenderWaitSeconds: 0, expiredAttempts: 0, failedRenders: 0, finishedRenders: 40,
  failedGenerations: 0, finishedGenerations: 30, publishFailures: 0, publishDelayP95Seconds: 45 };
const keys = (snapshot: Partial<OperationalSnapshot>) => evaluateOperationalHealth({ ...healthy, ...snapshot }).map(alert => `${alert.severity}:${alert.key}`);

describe("evaluateOperationalHealth", () => {
  test("a healthy system raises nothing", () => expect(keys({})).toEqual([]));
  test("work that stopped moving is critical", () => {
    expect(keys({ deadLettered: 1 })).toEqual(["critical:dispatch_dead_lettered"]);
    expect(keys({ oldestUndeliveredSeconds: 4501 })).toEqual(["critical:dispatch_undelivered"]);
    expect(keys({ oldestRenderWaitSeconds: 3601 })).toEqual(["critical:render_queue_stuck"]);
  });
  test("a dispatch the next reconcile can still repair and a queue on a busy day stay quiet", () => {
    expect(keys({ oldestUndeliveredSeconds: 4500, oldestRenderWaitSeconds: 3600 })).toEqual([]);
  });
  test("render failures need both a count and a rate, so one bad clip stays quiet", () => {
    expect(keys({ failedRenders: 2, finishedRenders: 2 })).toEqual([]);
    expect(keys({ failedRenders: 3, finishedRenders: 100 })).toEqual([]);
    expect(keys({ failedRenders: 3, finishedRenders: 10 })).toEqual(["warning:render_failures"]);
  });
  test("expired attempts warn from three", () => {
    expect(keys({ expiredAttempts: 2 })).toEqual([]);
    expect(keys({ expiredAttempts: 3 })).toEqual(["warning:attempts_expired"]);
  });
  test("generation failures need three and a fifth of the hour's intake and generation outcomes", () => {
    expect(keys({ failedGenerations: 2, finishedGenerations: 2 })).toEqual([]);
    expect(keys({ failedGenerations: 3, finishedGenerations: 16 })).toEqual([]);
    expect(keys({ failedGenerations: 3, finishedGenerations: 15 })).toEqual(["warning:generation_failures"]);
  });
  test("publishing warns from three failures or a p95 delay over ten minutes", () => {
    expect(keys({ publishFailures: 2 })).toEqual([]);
    expect(keys({ publishFailures: 3 })).toEqual(["warning:publish_failures"]);
    expect(keys({ publishDelayP95Seconds: 600 })).toEqual([]);
    expect(keys({ publishDelayP95Seconds: 601 })).toEqual(["warning:publish_delay"]);
    expect(keys({ publishDelayP95Seconds: null })).toEqual([]);
  });
});

describe("evaluateApiHealth", () => {
  test("more than 1% server errors over at least 100 requests warns in plain words", () => {
    expect(evaluateApiHealth({ requests: 2000, serverErrors: 36 })).toEqual([
      { key: "api_errors", severity: "warning", summary: "1.8% of API requests failed with a server error in the last hour (36 of 2,000)" },
    ]);
  });
  test("a quiet hour stays silent however many of its requests failed", () => {
    expect(evaluateApiHealth({ requests: 99, serverErrors: 50 })).toEqual([]);
  });
  test("exactly 1% stays silent", () => {
    expect(evaluateApiHealth({ requests: 1000, serverErrors: 10 })).toEqual([]);
    expect(evaluateApiHealth({ requests: 1000, serverErrors: 11 }).map(alert => alert.key)).toEqual(["api_errors"]);
  });
  test("metrics that were not read raise nothing", () => expect(evaluateApiHealth(null)).toEqual([]));
});

describe("discordPayload", () => {
  test("a message can never ping anyone", () => {
    expect(discordPayload("@everyone hi")).toEqual({ content: "@everyone hi", allowed_mentions: { parse: [] } });
  });
  test("a long message is cut to Discord's 2000 character limit", () => {
    const { content } = discordPayload("a".repeat(5000));
    expect(content).toHaveLength(2000);
    expect(content.endsWith("…")).toBe(true);
  });
});

/** Discord's answer with `wait=true`: 200 and the created message. */
const created = () => Response.json({ id: "1300000000000000000", type: 0, content: "…" });
function recorder(outcome: "ok" | "throw" | "reject" | "queued" = "ok") {
  const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
  const request = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method, body: init?.body });
    if (outcome === "throw") throw new Error("network");
    if (outcome === "queued") return new Response(null, { status: 204 });
    return outcome === "reject" ? new Response("bad", { status: 400 }) : created();
  }) as unknown as typeof fetch;
  return { calls, request };
}
/** The row the snapshot query returns for a snapshot: renders as outcome groups, the delay as one direct post. */
function snapshotRow(snapshot: OperationalSnapshot, extra: { renderOutcomes?: RenderOutcome[]; publishDelays?: PublishDelay[] } = {}) {
  const { failedRenders, finishedRenders, publishDelayP95Seconds, ...counts } = snapshot;
  return { ...counts,
    renderOutcomes: extra.renderOutcomes ?? [{ status: "completed", code: null, count: finishedRenders - failedRenders }, { status: "failed", code: "render_failed", count: failedRenders }],
    publishDelays: extra.publishDelays ?? (publishDelayP95Seconds === null ? [] : [{ seconds: publishDelayP95Seconds, direct: true, manual: false }]) };
}
const database = (row: OperationalSnapshot | Error) => ({ $queryRaw: async () => { if (row instanceof Error) throw row; return [snapshotRow(row)]; } }) as never;
const scheduledAt = new Date("2026-12-20T10:00:00.000Z");
const heartbeat = "https://example.test/heartbeat/token";
const chat = "https://discord.com/api/webhooks/1/token";
const inScope = (run: () => Promise<void>) => withServiceEnvironment({ HEARTBEAT_URL: heartbeat }, run);
const withChat = (run: () => Promise<void>) => withServiceEnvironment({ HEARTBEAT_URL: heartbeat, ALERT_WEBHOOK_URL: chat }, run);
const chatContent = (calls: Array<{ url: string; body?: unknown }>) => calls.filter(call => call.url.startsWith(chat)).map(call => (JSON.parse(String(call.body)) as { content: string }).content);

describe("runOperationalHealthCheck", () => {
  afterEach(() => installFailureReporter(undefined));
  test("healthy pings success", async () => {
    const { calls, request } = recorder();
    await inScope(() => runOperationalHealthCheck({ scheduledAt, database: database(healthy), request }));
    expect(calls).toEqual([{ url: heartbeat, method: "GET", body: undefined }]);
  });
  test("a warning goes to the error feed and does not open an incident", async () => {
    const { calls, request } = recorder();
    const reported: string[] = [];
    installFailureReporter((message, failure) => reported.push(`${message}:${failure.code}`));
    await inScope(() => runOperationalHealthCheck({ scheduledAt, database: database({ ...healthy, expiredAttempts: 5 }), request }));
    expect(calls[0]?.url).toBe(heartbeat);
    expect(reported).toEqual(["operational_warning:attempts_expired"]);
  });
  test("critical opens an incident that says what is wrong", async () => {
    const { calls, request } = recorder();
    await inScope(() => runOperationalHealthCheck({ scheduledAt, database: database({ ...healthy, deadLettered: 2 }), request }));
    expect(calls[0]?.url).toBe(`${heartbeat}/fail`);
    expect(calls[0]?.body).toContain("2 dispatches dead-lettered");
  });
  test("a check that cannot run is an incident, never a silent success", async () => {
    const { calls, request } = recorder();
    await inScope(() => runOperationalHealthCheck({ scheduledAt, database: database(new Error("database down")), request }));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${heartbeat}/fail`);
  });
  test("a warning posts to chat and keeps the heartbeat healthy", async () => {
    const { calls, request } = recorder();
    installFailureReporter(() => undefined);
    await withChat(() => runOperationalHealthCheck({ scheduledAt, database: database({ ...healthy, publishFailures: 4 }), request }));
    expect(calls.find(call => call.url.startsWith(heartbeat))?.url).toBe(heartbeat);
    expect(chatContent(calls)).toEqual(["🟠 Warning `publish_failures`: 4 social posts failed in the last hour"]);
  });
  test("a critical reaches both the heartbeat failure ping and chat", async () => {
    const { calls, request } = recorder();
    installFailureReporter(() => undefined);
    await withChat(() => runOperationalHealthCheck({ scheduledAt, database: database({ ...healthy, deadLettered: 1, expiredAttempts: 3 }), request }));
    expect(calls.find(call => call.url.startsWith(heartbeat))?.url).toBe(`${heartbeat}/fail`);
    expect(chatContent(calls)[0]?.split("\n")).toEqual([
      "🔴 Critical `dispatch_dead_lettered`: 1 dispatches dead-lettered in the last 2 hours",
      "🟠 Warning `attempts_expired`: 3 execution attempts expired in the last hour",
    ]);
  });
  test("a healthy hour posts nothing to chat", async () => {
    const { calls, request } = recorder();
    await withChat(() => runOperationalHealthCheck({ scheduledAt, database: database(healthy), request }));
    expect(chatContent(calls)).toEqual([]);
  });
  test("a check that cannot run also says so in chat", async () => {
    const { calls, request } = recorder();
    installFailureReporter(() => undefined);
    await withChat(() => runOperationalHealthCheck({ scheduledAt, database: database(new Error("database down")), request }));
    expect(chatContent(calls)).toEqual(["🔴 Critical `health_check_failed`: The operational health check could not run"]);
  });
  test("without a heartbeat configured it does nothing and does not throw", async () => {
    const { calls, request } = recorder();
    await withServiceEnvironment({}, () => runOperationalHealthCheck({ scheduledAt, database: database(healthy), request }));
    expect(calls).toEqual([]);
  });
});

describe("api_errors in the hourly check", () => {
  const analytics = "https://api.cloudflare.com/client/v4/accounts/account-1/analytics_engine/sql";
  const token = "cf-analytics-token-value";
  const secrets = { HEARTBEAT_URL: heartbeat, ALERT_WEBHOOK_URL: chat, CLOUDFLARE_ACCOUNT_ID: "account-1", CLOUDFLARE_ANALYTICS_TOKEN: token };
  /** Discord and the heartbeat as `recorder`; Analytics Engine answers with `metrics`, or fails. */
  function withAnalytics(metrics: { requests: number; serverErrors: number } | "fail") {
    const calls: Array<{ url: string; headers?: HeadersInit; body?: unknown }> = [];
    const request = (async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers, body: init?.body });
      if (url !== analytics) return created();
      if (metrics === "fail") return new Response("forbidden", { status: 403 });
      // The SQL API returns 64-bit counts as strings.
      return Response.json({ data: [{ route: "/api/projects", requests: String(metrics.requests), serverErrors: String(metrics.serverErrors), p95Ms: 120 }] });
    }) as unknown as typeof fetch;
    return { calls, request };
  }
  afterEach(() => installFailureReporter(undefined));

  test("a server error rate over 1% posts a warning and keeps the heartbeat healthy", async () => {
    const { calls, request } = withAnalytics({ requests: 2000, serverErrors: 36 });
    installFailureReporter(() => undefined);
    await withServiceEnvironment(secrets, () => runOperationalHealthCheck({ scheduledAt, database: database(healthy), request }));
    const query = calls.find(call => call.url === analytics);
    expect(query?.headers).toEqual({ Authorization: `Bearer ${token}` });
    expect(String(query?.body)).toContain("FROM narriflow_api_dev WHERE timestamp > NOW() - INTERVAL '1' HOUR");
    expect(calls.find(call => call.url.startsWith(heartbeat))?.url).toBe(heartbeat);
    expect(chatContent(calls)).toEqual(["🟠 Warning `api_errors`: 1.8% of API requests failed with a server error in the last hour (36 of 2,000)"]);
  });
  test("a healthy rate posts nothing", async () => {
    const { calls, request } = withAnalytics({ requests: 2000, serverErrors: 20 });
    await withServiceEnvironment(secrets, () => runOperationalHealthCheck({ scheduledAt, database: database(healthy), request }));
    expect(chatContent(calls)).toEqual([]);
  });
  test("without both Cloudflare settings nothing is read and nothing is logged", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      for (const missing of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_ANALYTICS_TOKEN"] as const) {
        const { calls, request } = withAnalytics({ requests: 2000, serverErrors: 500 });
        const { [missing]: _left, ...partial } = secrets;
        await withServiceEnvironment(partial, () => runOperationalHealthCheck({ scheduledAt, database: database(healthy), request }));
        expect(calls.map(call => call.url)).toEqual([heartbeat]);
      }
      expect(warn).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });
  test("a failed query is logged without the token, and the other alerts and the heartbeat still go out", async () => {
    const { calls, request } = withAnalytics("fail");
    installFailureReporter(() => undefined);
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await withServiceEnvironment(secrets, () => runOperationalHealthCheck({ scheduledAt, database: database({ ...healthy, publishFailures: 4 }), request }));
      const lines = warn.mock.calls.map(([line]) => String(line));
      const failure = lines.map(line => JSON.parse(line) as { level: string; message: string }).find(line => line.message === "api_metrics_read_failed");
      expect(failure?.level).toBe("warn");
      expect(lines.join("\n")).not.toContain(token);
    } finally { warn.mockRestore(); }
    expect(calls.find(call => call.url.startsWith(heartbeat))?.url).toBe(heartbeat);
    expect(chatContent(calls)).toEqual(["🟠 Warning `publish_failures`: 4 social posts failed in the last hour"]);
  });
  test("a database failure still reports the API's own errors", async () => {
    const { calls, request } = withAnalytics({ requests: 500, serverErrors: 100 });
    installFailureReporter(() => undefined);
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try { await withServiceEnvironment(secrets, () => runOperationalHealthCheck({ scheduledAt, database: database(new Error("database down")), request })); }
    finally { warn.mockRestore(); }
    expect(chatContent(calls)[0]?.split("\n")).toEqual([
      "🔴 Critical `health_check_failed`: The operational health check could not run",
      "🟠 Warning `api_errors`: 20.0% of API requests failed with a server error in the last hour (100 of 500)",
    ]);
  });
});

test("a heartbeat outage never breaks the cron", async () => {
  const { request } = recorder("throw");
  await expect(pingHeartbeat(heartbeat, null, request)).resolves.toBeUndefined();
});

test("a Discord outage or refusal is reported and never breaks the cron", async () => {
  const reported: string[] = [];
  installFailureReporter((message, failure) => reported.push(`${message}:${failure.code ?? ""}`));
  await expect(postToDiscord(chat, "hi", { request: recorder("throw").request })).resolves.toBe(false);
  await expect(postToDiscord(chat, "hi", { request: recorder("reject").request })).resolves.toBe(false);
  installFailureReporter(undefined);
  expect(reported).toEqual(["discord_post_failed:", "discord_post_failed:discord_webhook_rejected"]);
});

test("only a 200 with the created message counts as delivered; a bare 204 does not", async () => {
  const reported: string[] = [];
  installFailureReporter((message, failure) => reported.push(`${message}:${failure.code ?? ""}`));
  const queued = recorder("queued");
  await expect(postToDiscord(chat, "hi", { request: queued.request })).resolves.toBe(false);
  const ok = recorder();
  await expect(postToDiscord(chat, "hi", { request: ok.request })).resolves.toBe(true);
  installFailureReporter(undefined);
  expect(reported).toEqual(["discord_post_failed:discord_unconfirmed"]);
  expect(ok.calls[0]?.url).toBe(`${chat}?wait=true`);
});

test("wait=true is added beside the webhook's own query parameters", () => {
  expect(discordWebhookUrl(`${chat}?thread_id=42`)).toBe(`${chat}?thread_id=42&wait=true`);
  expect(discordWebhookUrl(`${chat}?wait=false`)).toBe(`${chat}?wait=true`);
});

function rateLimited(replies: Response[]) {
  const sent: string[] = [], urls: string[] = [];
  const request = (async (url: string, init?: RequestInit) => { sent.push(String(init?.body)); urls.push(url); return replies.shift() ?? created(); }) as unknown as typeof fetch;
  return { sent, urls, request };
}
const tooMany = (retryAfter: number) => Response.json({ message: "You are being rate limited.", retry_after: retryAfter, global: false }, { status: 429 });

test("a 429 is honoured once, then the message is sent again", async () => {
  const slept: number[] = [];
  const { sent, urls, request } = rateLimited([tooMany(1.5)]);
  expect(await postToDiscord(chat, "hi", { request, sleep: async ms => { slept.push(ms); } })).toBe(true);
  expect(slept).toEqual([1500]);
  expect(sent).toHaveLength(2);
  expect(urls).toEqual([`${chat}?wait=true`, `${chat}?wait=true`]);
});

test("a second 429, or a wait longer than the cron allows, gives up without throwing", async () => {
  const reported: string[] = [];
  installFailureReporter((message, failure) => reported.push(`${message}:${failure.code ?? ""}`));
  const twice = rateLimited([tooMany(0.1), tooMany(0.1)]);
  await expect(postToDiscord(chat, "hi", { request: twice.request, sleep: async () => {} })).resolves.toBe(false);
  const long = rateLimited([tooMany(120)]);
  await expect(postToDiscord(chat, "hi", { request: long.request, sleep: async () => { throw new Error("must not wait"); } })).resolves.toBe(false);
  installFailureReporter(undefined);
  expect(twice.sent).toHaveLength(2);
  expect(long.sent).toHaveLength(1);
  expect(reported).toEqual(["discord_post_failed:discord_rate_limited", "discord_post_failed:discord_rate_limited"]);
});

/** Every SQL fragment the snapshot query embeds, with its text and values. */
function capturing(row: ReturnType<typeof snapshotRow>) {
  const fragments: Array<{ text: string; values: unknown[] }> = [];
  const db = { $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    for (const value of values) if (value && typeof value === "object" && "text" in value && "values" in value) fragments.push({ text: String(value.text), values: value.values as unknown[] });
    return [row];
  } } as never;
  return { fragments, db };
}

test("the counted alerts read the platform metrics' own definitions", async () => {
  const { fragments, db } = capturing(snapshotRow(healthy));
  await readOperationalSnapshot(db, scheduledAt);
  const hour = sqlBounds({ from: new Date(0), to: new Date(1) });
  for (const shared of [sharedMetricSql.expiredAttempts(hour), sharedMetricSql.renderOutcomes(hour), sharedMetricSql.publishFailures(hour),
    sharedMetricSql.publishDelays(hour), sharedMetricSql.generationOutcomes(hour, FINISHED_STATES)]) {
    expect(fragments.map(fragment => fragment.text)).toContain(shared.text);
  }
});

test("a publish failure is a failed social_post.finished event, the one every failing path emits", () => {
  const text = sharedMetricSql.publishFailures(sqlBounds({ from: new Date(0), to: new Date(1) })).text;
  expect(text).toContain("type = 'social_post.finished' AND subject ->> 'state' = 'failed'");
});

test("an intake that handed off to a generation is counted by that generation only", () => {
  const text = sharedMetricSql.generationOutcomes(sqlBounds({ from: new Date(0), to: new Date(1) }), ["failed"]).text;
  expect(text).toContain(`'generation' OR (event.subject -> 'operation' ->> 'kind' = 'intake' AND NOT EXISTS`);
  expect(text).toContain(`job."generationRunId" IS NOT NULL`);
});

test("consecutive hourly ticks count adjacent windows that close 5 minutes before the tick, however late each query runs", async () => {
  const hourOf = async (tick: Date, queriedAt: Date) => {
    setSystemTime(queriedAt);
    const { fragments, db } = capturing(snapshotRow(healthy));
    await readOperationalSnapshot(db, tick);
    setSystemTime();
    const expired = sharedMetricSql.expiredAttempts(sqlBounds({ from: new Date(0), to: new Date(1) })).text;
    return fragments.find(fragment => fragment.text === expired)!.values.map(value => (value as Date).toISOString());
  };
  const first = await hourOf(new Date("2026-12-20T10:00:00Z"), new Date("2026-12-20T10:00:07Z"));
  const second = await hourOf(new Date("2026-12-20T11:00:00Z"), new Date("2026-12-20T11:04:45Z"));
  expect(first).toEqual(["2026-12-20T08:55:00.000Z", "2026-12-20T09:55:00.000Z"]);
  expect(second).toEqual(["2026-12-20T09:55:00.000Z", "2026-12-20T10:55:00.000Z"]);
});

test("a failure stamped just before a tick but committed just after it is read by the next tick", () => {
  // Stamped 09:59:59 in a transaction that commits at 10:00:01, after the 10:00 tick queried.
  const stamped = new Date("2026-12-20T09:59:59Z").getTime(), committed = new Date("2026-12-20T10:00:01Z").getTime();
  const ticks = ["2026-12-20T10:00:00Z", "2026-12-20T11:00:00Z"].map(tick => ({ queriedAt: new Date(tick).getTime(), window: countedWindow(new Date(tick), 1) }));
  const readers = ticks.filter(tick => tick.window.from.getTime() <= stamped && stamped < tick.window.to.getTime());
  expect(readers).toHaveLength(1);
  expect(readers[0]!.queriedAt).toBeGreaterThan(committed);
  // The 2-hour window has the same shape.
  expect(countedWindow(new Date("2026-12-20T10:00:00Z"), 2)).toEqual({ from: new Date("2026-12-20T07:55:00Z"), to: new Date("2026-12-20T09:55:00Z") });
});

describe("cancelled renders", () => {
  const snapshotOf = async (renderOutcomes: RenderOutcome[]) => {
    const { db } = capturing(snapshotRow(healthy, { renderOutcomes }));
    return evaluateOperationalHealth(await readOperationalSnapshot(db, scheduledAt)).map(alert => alert.summary);
  };
  test("three cancels alone are not render failures", async () => {
    expect(await snapshotOf([{ status: "failed", code: "MCP_CANCELLED", count: 3 }])).toEqual([]);
  });
  test("cancels mixed with real failures count only the real ones", async () => {
    expect(await snapshotOf([{ status: "completed", code: null, count: 7 }, { status: "failed", code: "MCP_CANCELLED", count: 5 }, { status: "failed", code: "render_timeout", count: 3 }]))
      .toEqual(["3 of 10 renders failed in the last hour"]);
  });
});

describe("publish delay", () => {
  const alertsOf = async (publishDelays: PublishDelay[]) => {
    const { db } = capturing(snapshotRow(healthy, { publishDelays }));
    return evaluateOperationalHealth(await readOperationalSnapshot(db, scheduledAt)).map(alert => alert.key);
  };
  test("an inbox post, or one a person confirmed, finished an hour late does not warn", async () => {
    expect(await alertsOf([{ seconds: 3600, direct: false, manual: false }])).toEqual([]);
    expect(await alertsOf([{ seconds: 3600, direct: true, manual: true }])).toEqual([]);
  });
  test("a direct post the publisher put live late warns", async () => {
    expect(await alertsOf([{ seconds: 30, direct: true, manual: false }, { seconds: 3600, direct: true, manual: false }, { seconds: 4000, direct: false, manual: false }])).toEqual(["publish_delay"]);
  });
});
