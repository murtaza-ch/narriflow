import { afterEach, describe, expect, test } from "bun:test";
import { installFailureReporter } from "./log-failure";
import { Prisma } from "@prisma/client";
import { discordPayload, evaluateOperationalHealth, pingHeartbeat, postToDiscord, readOperationalSnapshot, runOperationalHealthCheck, type OperationalSnapshot } from "./operational-health";
import { FINISHED_STATES, sharedMetricSql } from "./platform-metrics";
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

function recorder(outcome: "ok" | "throw" | "reject" = "ok") {
  const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
  const request = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method, body: init?.body });
    if (outcome === "throw") throw new Error("network");
    return new Response("ok", { status: outcome === "reject" ? 400 : 200 });
  }) as unknown as typeof fetch;
  return { calls, request };
}
const database = (row: OperationalSnapshot | Error) => ({ $queryRaw: async () => { if (row instanceof Error) throw row; return [row]; } }) as never;
const heartbeat = "https://example.test/heartbeat/token";
const chat = "https://discord.com/api/webhooks/1/token";
const inScope = (run: () => Promise<void>) => withServiceEnvironment({ HEARTBEAT_URL: heartbeat }, run);
const withChat = (run: () => Promise<void>) => withServiceEnvironment({ HEARTBEAT_URL: heartbeat, ALERT_WEBHOOK_URL: chat }, run);
const chatContent = (calls: Array<{ url: string; body?: unknown }>) => calls.filter(call => call.url === chat).map(call => (JSON.parse(String(call.body)) as { content: string }).content);

describe("runOperationalHealthCheck", () => {
  afterEach(() => installFailureReporter(undefined));
  test("healthy pings success", async () => {
    const { calls, request } = recorder();
    await inScope(() => runOperationalHealthCheck({ database: database(healthy), request }));
    expect(calls).toEqual([{ url: heartbeat, method: "GET", body: undefined }]);
  });
  test("a warning goes to the error feed and does not open an incident", async () => {
    const { calls, request } = recorder();
    const reported: string[] = [];
    installFailureReporter((message, failure) => reported.push(`${message}:${failure.code}`));
    await inScope(() => runOperationalHealthCheck({ database: database({ ...healthy, expiredAttempts: 5 }), request }));
    expect(calls[0]?.url).toBe(heartbeat);
    expect(reported).toEqual(["operational_warning:attempts_expired"]);
  });
  test("critical opens an incident that says what is wrong", async () => {
    const { calls, request } = recorder();
    await inScope(() => runOperationalHealthCheck({ database: database({ ...healthy, deadLettered: 2 }), request }));
    expect(calls[0]?.url).toBe(`${heartbeat}/fail`);
    expect(calls[0]?.body).toContain("2 dispatches dead-lettered");
  });
  test("a check that cannot run is an incident, never a silent success", async () => {
    const { calls, request } = recorder();
    await inScope(() => runOperationalHealthCheck({ database: database(new Error("database down")), request }));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${heartbeat}/fail`);
  });
  test("a warning posts to chat and keeps the heartbeat healthy", async () => {
    const { calls, request } = recorder();
    installFailureReporter(() => undefined);
    await withChat(() => runOperationalHealthCheck({ database: database({ ...healthy, publishFailures: 4 }), request }));
    expect(calls.find(call => call.url.startsWith(heartbeat))?.url).toBe(heartbeat);
    expect(chatContent(calls)).toEqual(["🟠 Warning `publish_failures`: 4 social posts failed in the last hour"]);
  });
  test("a critical reaches both the heartbeat failure ping and chat", async () => {
    const { calls, request } = recorder();
    installFailureReporter(() => undefined);
    await withChat(() => runOperationalHealthCheck({ database: database({ ...healthy, deadLettered: 1, expiredAttempts: 3 }), request }));
    expect(calls.find(call => call.url.startsWith(heartbeat))?.url).toBe(`${heartbeat}/fail`);
    expect(chatContent(calls)[0]?.split("\n")).toEqual([
      "🔴 Critical `dispatch_dead_lettered`: 1 dispatches dead-lettered in the last 2 hours",
      "🟠 Warning `attempts_expired`: 3 execution attempts expired in the last hour",
    ]);
  });
  test("a healthy hour posts nothing to chat", async () => {
    const { calls, request } = recorder();
    await withChat(() => runOperationalHealthCheck({ database: database(healthy), request }));
    expect(chatContent(calls)).toEqual([]);
  });
  test("a check that cannot run also says so in chat", async () => {
    const { calls, request } = recorder();
    installFailureReporter(() => undefined);
    await withChat(() => runOperationalHealthCheck({ database: database(new Error("database down")), request }));
    expect(chatContent(calls)).toEqual(["🔴 Critical `health_check_failed`: The operational health check could not run"]);
  });
  test("without a heartbeat configured it does nothing and does not throw", async () => {
    const { calls, request } = recorder();
    await withServiceEnvironment({}, () => runOperationalHealthCheck({ database: database(healthy), request }));
    expect(calls).toEqual([]);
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

function rateLimited(replies: Response[]) {
  const sent: string[] = [];
  const request = (async (_url: string, init?: RequestInit) => { sent.push(String(init?.body)); return replies.shift() ?? new Response(null, { status: 204 }); }) as unknown as typeof fetch;
  return { sent, request };
}
const tooMany = (retryAfter: number) => Response.json({ message: "You are being rate limited.", retry_after: retryAfter, global: false }, { status: 429 });

test("a 429 is honoured once, then the message is sent again", async () => {
  const slept: number[] = [];
  const { sent, request } = rateLimited([tooMany(1.5)]);
  expect(await postToDiscord(chat, "hi", { request, sleep: async ms => { slept.push(ms); } })).toBe(true);
  expect(slept).toEqual([1500]);
  expect(sent).toHaveLength(2);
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

test("the counted alerts read the platform metrics' own definitions", async () => {
  const fragments: string[] = [];
  const capturing = { $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    for (const value of values) if (value && typeof value === "object" && "text" in value) fragments.push(String(value.text));
    return [healthy];
  } } as never;
  await readOperationalSnapshot(capturing);
  const hour = { from: Prisma.sql`clock.now - interval '1 hour'`, to: Prisma.sql`clock.now` };
  for (const shared of [sharedMetricSql.expiredAttempts(hour), sharedMetricSql.failedRenders(hour), sharedMetricSql.publishFailures(hour),
    sharedMetricSql.publishDelayP95Seconds(hour), sharedMetricSql.generationOutcomes(hour, FINISHED_STATES)]) {
    expect(fragments).toContain(shared.text);
  }
});
