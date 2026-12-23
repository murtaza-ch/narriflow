import { Prisma, type PrismaClient } from "@prisma/client";
import { getPrismaClient } from "@narriflow/db/client";
import { readApiMetrics, type ApiMetricsSummary } from "./api-metrics";
import { describeFailure, logFailure } from "./log-failure";
import { countRenders, FINISHED_STATES, publishDelayP95Seconds, sharedMetricSql, sqlBounds, type PublishDelay, type RenderOutcome } from "./platform-metrics";
import { accessibleProjectSql } from "./project-access";
import { readServiceEnvironment, type ServiceEnvironment } from "./runtime-environment";

/** Longer than the hourly cron, because that cron's reconcile is what redelivers a failed dispatch. */
const STUCK_DISPATCH_SECONDS = 75 * 60;
/** The fair queue lets lower tiers wait on a busy day, and the deadline starts at admission. */
const STUCK_RENDER_SECONDS = 60 * 60;
const MIN_EXPIRED_ATTEMPTS = 3;
/** A post takes 30 to 45 seconds, so a clean batch of 10 stays under it. */
const PUBLISH_DELAY_P95_SECONDS = 600;
/** Fewer requests than this in an hour is too few for a rate to mean anything. */
const MIN_API_REQUESTS = 100;
const API_SERVER_ERROR_RATE = 0.01;
/** The `dataset` of the `API_METRICS` binding in `apps/api/wrangler.jsonc`. */
const API_METRICS_DATASET = "narriflow_api_dev";
const HEARTBEAT_TIMEOUT_MS = 10_000;

export interface OperationalSnapshot {
  deadLettered: number;
  oldestUndeliveredSeconds: number;
  oldestRenderWaitSeconds: number;
  expiredAttempts: number;
  failedRenders: number;
  finishedRenders: number;
  /** Intake and generation outcomes in the last hour, one per outcome. Cancels are neither. */
  failedGenerations: number;
  finishedGenerations: number;
  /** AI clip-picking calls that ended failed, with or without retries: the run went on with fewer picks. */
  failedSelectionCalls: number;
  failedExports: number;
  publishFailures: number;
  /** p95 lateness of the last hour's automated direct posts; null with none. */
  publishDelayP95Seconds: number | null;
}
type SnapshotRow = Omit<OperationalSnapshot, "failedRenders" | "finishedRenders" | "publishDelayP95Seconds"> & { renderOutcomes: RenderOutcome[] | null; publishDelays: PublishDelay[] | null };
export interface OperationalAlert { key: string; severity: "critical" | "warning"; summary: string; }

/** Thresholds live here so the runbook has one list to quote. Before launch every failed
 * piece of work alerts (owner decision 2026-12-23). */
export function evaluateOperationalHealth(snapshot: OperationalSnapshot): OperationalAlert[] {
  const alerts: OperationalAlert[] = [];
  if (snapshot.deadLettered > 0) alerts.push({ key: "dispatch_dead_lettered", severity: "critical", summary: `${snapshot.deadLettered} dispatches dead-lettered in the last 2 hours` });
  if (snapshot.oldestUndeliveredSeconds > STUCK_DISPATCH_SECONDS) alerts.push({ key: "dispatch_undelivered", severity: "critical", summary: `A dispatch has waited ${Math.round(snapshot.oldestUndeliveredSeconds / 60)} minutes for delivery` });
  if (snapshot.oldestRenderWaitSeconds > STUCK_RENDER_SECONDS) alerts.push({ key: "render_queue_stuck", severity: "critical", summary: `A render has waited ${Math.round(snapshot.oldestRenderWaitSeconds / 60)} minutes for a slot` });
  if (snapshot.failedRenders > 0) {
    alerts.push({ key: "render_failures", severity: "warning", summary: `${snapshot.failedRenders} of ${snapshot.finishedRenders} renders failed in the last hour` });
  }
  if (snapshot.expiredAttempts >= MIN_EXPIRED_ATTEMPTS) alerts.push({ key: "attempts_expired", severity: "warning", summary: `${snapshot.expiredAttempts} execution attempts expired in the last hour` });
  if (snapshot.failedGenerations > 0) {
    alerts.push({ key: "generation_failures", severity: "warning", summary: `${snapshot.failedGenerations} of ${snapshot.finishedGenerations} intakes and generations failed in the last hour` });
  }
  if (snapshot.failedSelectionCalls > 0) alerts.push({ key: "selection_calls_failed", severity: "warning", summary: `${snapshot.failedSelectionCalls} AI clip-picking calls failed for good in the last hour, so a video may have fewer clips` });
  if (snapshot.failedExports > 0) alerts.push({ key: "export_failures", severity: "warning", summary: `${snapshot.failedExports} exports failed in the last hour` });
  if (snapshot.publishFailures > 0) alerts.push({ key: "publish_failures", severity: "warning", summary: `${snapshot.publishFailures} social posts failed in the last hour` });
  if (snapshot.publishDelayP95Seconds !== null && snapshot.publishDelayP95Seconds > PUBLISH_DELAY_P95_SECONDS) {
    alerts.push({ key: "publish_delay", severity: "warning", summary: `Posts published in the last hour went out ${Math.round(snapshot.publishDelayP95Seconds / 60)} minutes late at p95` });
  }
  return alerts;
}

const count = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** The API's own requests, from Analytics Engine rather than the database. Null when unread. */
export function evaluateApiHealth(api: Pick<ApiMetricsSummary, "requests" | "serverErrors"> | null): OperationalAlert[] {
  if (!api || api.requests < MIN_API_REQUESTS || api.serverErrors / api.requests <= API_SERVER_ERROR_RATE) return [];
  const percent = (api.serverErrors / api.requests * 100).toFixed(1);
  return [{ key: "api_errors", severity: "warning", summary: `${percent}% of API requests failed with a server error in the last hour (${count.format(api.serverErrors)} of ${count.format(api.requests)})` }];
}

/** Optional, like the webhook: without both settings nothing is read. Never rejects, so a
 * failed query costs only this alert. Its hour ends at the query, not at `scheduledAt`:
 * `readApiMetrics` reads `NOW() - 1 hour`. */
async function readApiHealth(environment: ServiceEnvironment, request?: typeof fetch): Promise<ApiMetricsSummary | null> {
  const accountId = environment.CLOUDFLARE_ACCOUNT_ID, apiToken = environment.CLOUDFLARE_ANALYTICS_TOKEN;
  if (!accountId || !apiToken) return null;
  try {
    return await readApiMetrics({ accountId, apiToken, dataset: API_METRICS_DATASET, windowHours: 1, request });
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", message: "api_metrics_read_failed", error: describeFailure(error) }));
    return null;
  }
}

const HOUR_MS = 60 * 60_000;
/** Counted windows close this long before the tick: a row stamped just before it whose
 * transaction commits a moment later is still read, by the next tick. */
export const SETTLEMENT_GRACE_MS = 5 * 60_000;

/** The counted window of `hours` that the tick at `scheduledAt` reads. */
export function countedWindow(scheduledAt: Date, hours: number): { from: Date; to: Date } {
  const to = new Date(scheduledAt.getTime() - SETTLEMENT_GRACE_MS);
  return { from: new Date(to.getTime() - hours * HOUR_MS), to };
}

/** Runs inside the hourly cron, so it never wakes a suspended database by itself.
 * Counted windows end 5 minutes before the tick's `scheduledAt`, not at the query: the
 * next tick starts where this one ended, however late either ran, and a late commit
 * lands in a window not yet read. Stuck-work ages read the
 * database clock. Work from a superseded epoch never leaves these tables as
 * acknowledged, so both stuck-work reads stay on the current epoch or one cutover
 * would alarm forever. Counted alerts read `sharedMetricSql`, so they agree with
 * the platform metrics. */
export async function readOperationalSnapshot(database: Pick<PrismaClient, "$queryRaw">, scheduledAt: Date): Promise<OperationalSnapshot> {
  const hour = sqlBounds(countedWindow(scheduledAt, 1)), twoHours = sqlBounds(countedWindow(scheduledAt, 2));
  const [row] = await database.$queryRaw<SnapshotRow[]>`
    WITH clock AS (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now)
    SELECT
      ${sharedMetricSql.deadLettered(twoHours)} AS "deadLettered",
      COALESCE((SELECT EXTRACT(EPOCH FROM clock.now - MIN("nextDeliveryAt"))::int FROM "ExecutionDispatch"
        WHERE "deploymentEpoch" = (SELECT epoch FROM "ExecutionEpoch" WHERE id = 1)
          AND "acknowledgedAt" IS NULL AND "deadLetteredAt" IS NULL AND "nextDeliveryAt" < clock.now), 0) AS "oldestUndeliveredSeconds",
      COALESCE((SELECT EXTRACT(EPOCH FROM clock.now - MIN(render_group."capacityWaitSince"))::int
        FROM "RenderGroup" render_group
        JOIN "WorkflowRun" run ON run.id = render_group."workflowRunId"
        JOIN "Project" project ON project.id = run."projectId"
        JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
        WHERE render_group."deploymentEpoch" = (SELECT epoch FROM "ExecutionEpoch" WHERE id = 1) AND render_group.status = 'queued'
          AND render_group."capacityWaitSince" IS NOT NULL AND workspace.status = 'active'
          AND ${accessibleProjectSql("project", Prisma.sql`clock.now`)}), 0) AS "oldestRenderWaitSeconds",
      ${sharedMetricSql.expiredAttempts(hour)} AS "expiredAttempts",
      ${sharedMetricSql.renderOutcomes(hour)} AS "renderOutcomes",
      ${sharedMetricSql.generationOutcomes(hour, ["failed"])} AS "failedGenerations",
      ${sharedMetricSql.generationOutcomes(hour, FINISHED_STATES)} AS "finishedGenerations",
      ${sharedMetricSql.failedSelectionCalls(hour)} AS "failedSelectionCalls",
      ${sharedMetricSql.failedExports(hour)} AS "failedExports",
      ${sharedMetricSql.publishFailures(hour)} AS "publishFailures",
      ${sharedMetricSql.publishDelays(hour)} AS "publishDelays"
    FROM clock`;
  if (!row) throw new Error("Operational snapshot unavailable");
  const { renderOutcomes, publishDelays, ...counts } = row;
  const renders = countRenders(renderOutcomes);
  return { ...counts, failedRenders: renders.failed, finishedRenders: renders.finished, publishDelayP95Seconds: publishDelayP95Seconds(publishDelays) };
}

/** A healthy ping proves the Worker, its cron and the database all ran. A failure
 * ping opens an incident now; no ping at all opens one when the grace period ends. */
export async function pingHeartbeat(url: string | undefined, failure: string | null, request: typeof fetch = fetch): Promise<void> {
  if (!url) return;
  try {
    await request(failure === null ? url : `${url}/fail`, { method: failure === null ? "GET" : "POST", body: failure ?? undefined, signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS) });
  } catch (error) { logFailure("heartbeat_ping_failed", error); }
}

/** Discord's `content` limit, https://docs.discord.com/developers/resources/webhook#execute-webhook. */
export const DISCORD_CONTENT_LIMIT = 2000;
/** A 429 asking for a longer wait than this gives up: the cron has other work to finish. */
const DISCORD_MAX_RETRY_WAIT_MS = 30_000;

/** `allowed_mentions` with no types means a message can never ping, so a summary cannot @everyone. */
export function discordPayload(message: string): { content: string; allowed_mentions: { parse: never[] } } {
  const content = message.length > DISCORD_CONTENT_LIMIT ? `${message.slice(0, DISCORD_CONTENT_LIMIT - 1)}…` : message;
  return { content, allowed_mentions: { parse: [] } };
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Seconds, as Discord's rate-limit body documents it: https://docs.discord.com/developers/topics/rate-limits. */
async function retryAfterMs(response: Response): Promise<number | null> {
  const body = await response.json().catch(() => null) as { retry_after?: unknown } | null;
  const seconds = typeof body?.retry_after === "number" ? body.retry_after : Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : null;
}

/** The webhook URL with `wait=true`, so Discord answers with the message it created
 * instead of a bare 204. Other query parameters, such as `thread_id`, are kept. */
export function discordWebhookUrl(url: string): string {
  const target = new URL(url);
  target.searchParams.set("wait", "true");
  return target.toString();
}

/** A 200 that carries the created message's id. A 204 only says the request was queued. */
async function confirmedMessage(response: Response): Promise<boolean> {
  if (response.status !== 200) return false;
  const body = await response.json().catch(() => null) as { id?: unknown } | null;
  return typeof body?.id === "string" && body.id.length > 0;
}

/** Optional, like the heartbeat: with no `ALERT_WEBHOOK_URL` nothing is posted. A 429 is
 * honoured once. Any other failure is logged and never breaks the cron. True only when
 * Discord returned the message it created. */
export async function postToDiscord(url: string | undefined, message: string, options: { request?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): Promise<boolean> {
  if (!url) return false;
  const request = options.request ?? fetch;
  let target: string;
  try { target = discordWebhookUrl(url); } catch (error) { logFailure("discord_post_failed", Object.assign(error as Error, { code: "discord_webhook_invalid" })); return false; }
  const send = () => request(target, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(discordPayload(message)), signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS) });
  try {
    let response = await send();
    if (response.status === 429) {
      const delay = await retryAfterMs(response);
      if (delay === null || delay > DISCORD_MAX_RETRY_WAIT_MS) throw Object.assign(new Error("Discord asked for a longer wait than the cron allows"), { code: "discord_rate_limited" });
      await (options.sleep ?? wait)(delay);
      response = await send();
    }
    if (!response.ok) throw Object.assign(new Error(`Discord webhook answered ${response.status}`), { code: response.status === 429 ? "discord_rate_limited" : "discord_webhook_rejected" });
    if (!await confirmedMessage(response)) throw Object.assign(new Error(`Discord answered ${response.status} without the created message`), { code: "discord_unconfirmed" });
    return true;
  } catch (error) { logFailure("discord_post_failed", error); return false; }
}

export function formatAlertMessage(alerts: OperationalAlert[]): string {
  return alerts.map(alert => `${alert.severity === "critical" ? "🔴 Critical" : "🟠 Warning"} \`${alert.key}\`: ${alert.summary}`).join("\n");
}

/** Criticals reach Discord twice: through the webhook and through the heartbeat's
 * failure ping, which Healthchecks.io posts there. Warnings reach Discord through the
 * webhook only. Every alert also reaches the error feed. */
export async function runOperationalHealthCheck(dependencies: { scheduledAt: Date; database?: Pick<PrismaClient, "$queryRaw">; request?: typeof fetch }): Promise<void> {
  const environment = readServiceEnvironment();
  const heartbeat = environment.HEARTBEAT_URL, discord = environment.ALERT_WEBHOOK_URL;
  const api = readApiHealth(environment, dependencies.request);
  let alerts: OperationalAlert[];
  try {
    const database = dependencies.database ?? getPrismaClient();
    if (!database) throw new Error("Health check requires a database scope");
    alerts = evaluateOperationalHealth(await readOperationalSnapshot(database, dependencies.scheduledAt));
  } catch (error) {
    logFailure("operational_health_check_failed", error);
    alerts = [{ key: "health_check_failed", severity: "critical", summary: "The operational health check could not run" }];
  }
  alerts.push(...evaluateApiHealth(await api));
  for (const alert of alerts) if (alert.key !== "health_check_failed") logFailure(`operational_${alert.severity}`, Object.assign(new Error(alert.summary), { code: alert.key }));
  const critical = alerts.filter(alert => alert.severity === "critical").map(alert => alert.summary);
  await Promise.all([
    pingHeartbeat(heartbeat, critical.length ? critical.join("\n") : null, dependencies.request),
    alerts.length ? postToDiscord(discord, formatAlertMessage(alerts), { request: dependencies.request }) : undefined,
  ]);
}
