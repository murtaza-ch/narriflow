# Alerting

Every part is optional and does nothing until its secret is set. Nothing here reaches a person until the setup below is done.

Alerts and the daily summary go to one Discord channel. Email is not an alert route.

| Signal | Where it goes |
| --- | --- |
| Hourly alerts from code, critical and warning | Discord, through `ALERT_WEBHOOK_URL` |
| A video upload request that ends in a server error, at once | Discord, through `ALERT_WEBHOOK_URL` |
| Critical alerts and a missed hourly run | Healthchecks.io heartbeat, which posts to Discord |
| API and web down | UptimeRobot, which posts to Discord |
| New or reopened server and browser errors | PostHog error tracking, which posts to Discord |
| Daily summary at 00:00 UTC | Discord, through `ALERT_WEBHOOK_URL`. A second Healthchecks.io check notices when it is missing |
| PostHog at 80% of its free tier | PostHog emails the owner. It is a billing notice, not an alert |

Every failure also reaches PostHog error tracking through `logFailure`. Product analytics reach PostHog through the `/ingest` rewrite.

## Alerts

The hourly check lives in `packages/services/src/operational-health.ts`, which holds the thresholds. Its counted alerts read the same definitions as the [platform metrics](platform-metrics.md), so an alert and the metrics never disagree.

"The last hour" is the hour that ends 5 minutes before the tick's scheduled time, `[scheduledAt − 1h − 5m, scheduledAt − 5m)`, not at the moment the query runs. The 2-hour window has the same end. The 5-minute lag is a settlement grace: a row is stamped before its transaction commits, so a failure stamped 09:59:59 that commits a second after the 10:00 query is still read, by the 11:00 tick. The next tick starts where this one ended, so a late run neither skips nor recounts anything. Counted alerts therefore report up to 5 minutes later than they could. Stuck-work ages use the database clock.

| Alert | Severity | Fires when |
| --- | --- | --- |
| `dispatch_dead_lettered` | Critical | Any dispatch dead-lettered in the last 2 hours |
| `dispatch_undelivered` | Critical | A current-epoch dispatch waits over 75 minutes for delivery. The limit is longer than the cron because the hourly reconcile redelivers a failed dispatch. |
| `render_queue_stuck` | Critical | A current-epoch render in an active Workspace waits over 60 minutes for a slot. Shorter waits are normal for lower tiers on a busy day. |
| `health_check_failed` | Critical | The check itself could not run |
| `render_failures` | Warning | Any render failed in the last hour. A cancelled render is stored as failed with `MCP_CANCELLED` and counts as neither. |
| `attempts_expired` | Warning | At least 3 attempts expired in the last hour |
| `selection_calls_failed` | Warning | Any AI clip-picking call failed for good in the last hour: its attempts or its time ran out, or its input was refused. The run still finishes, but its video may have fewer clips. |
| `export_failures` | Warning | Any export failed in the last hour. A cancelled export does not count; one still queued when its Project expires does. |
| `generation_failures` | Warning | Any intake or generation failed in the last hour, one vote per outcome. An intake that handed off to a generation finishes with it and is counted only as that generation. An intake that failed before handing off, including an upload that never became a Project, counts as the intake. Cancels count as neither. The handoff is read from the Ingest Job, so if a Free Project is purged in the same hour its generation failed, that failure counts twice. Purge comes 72 hours after creation, so this is rare. |
| `publish_failures` | Warning | Any `social_post.finished` event with state `failed` in the last hour. Every path that fails a post emits one: an attempt's settlement, a provider webhook, the publisher's own stops, an export that failed before any attempt, and recovery. |
| `api_errors` | Warning | More than 1% of the API's requests in the last hour answered 5xx, over at least 100 requests. It reads the [API metrics](job-timeline.md#api-metrics-workers-analytics-engine) in Analytics Engine, not the database, and stays off until `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_ANALYTICS_TOKEN` are both set. Its hour ends when the query runs, not 5 minutes before the tick, so it can overlap the next tick's hour by a few minutes. A failed query is logged as `api_metrics_read_failed` and costs only this alert. A failed database read still lets it fire. |
| `publish_delay` | Warning | Automated direct posts that went live in the last hour did so more than 600 seconds after their scheduled time at p95. A TikTok inbox delivery and a post a person confirmed by hand end when that person acts, so they are left out. A post takes 30 to 45 seconds, so a clean batch of 10 stays under it. |

One failure is enough to alert (owner decision, 2026-12-23). Give the counted alerts a minimum count and rate again when real traffic makes single failures routine.

Each hour with an alert posts one Discord message that lists them all. A healthy hour posts nothing. Critical alerts also send a failure signal to Healthchecks.io, which posts to the same channel. A missed heartbeat means the Worker cron, maintenance or the database did not run.

Discord messages are capped at 2000 characters and can never ping anyone. The API adds `wait=true` to the webhook URL, keeping any other query parameter, so Discord answers `200` with the message it created. Only that answer counts as delivered. A bare `204` is logged as `discord_unconfirmed`. A `429` from Discord is retried once after its `retry_after`. Any failure is logged as `discord_post_failed` and the cron carries on.

**Planned fences look like an outage.** While `ADMISSION_STATE` is `fenced` the cron stops before the check, so no heartbeat arrives and Healthchecks.io reports the check down after 1 hour 15 minutes. Pause both checks in Healthchecks.io for the length of a cutover.

The check runs inside the hourly cron on purpose. On Neon Free a tighter schedule would keep the database awake and exhaust its compute allowance. Move it to every 5 minutes after moving to Neon Scale.

### Upload request failures

`upload_request_failed` does not wait for the hourly check. When an Upload Session request (`/api/upload-sessions/*`, `/api/v1/uploads*` or an MCP client's `/mcp/integrations/:workspaceId/upload-sessions/*`) answers 5xx, the API posts one message with the step, the status and the request ID (`apps/api/src/http/upload-alert.ts`). Find the cause in Workers Logs by that request ID. The upload may have been retried and finished. An upload that ends as failed is counted by `generation_failures`.

A planned drain posts nothing. The API cannot see an upload that breaks between the browser and storage.

### Publishing alerts moved into code

`publish_failures` and `publish_delay` replace the two PostHog insight alerts, "Publishing failures" and "Publish delay over 10 minutes". They now alert within the hour instead of up to 3 hours later. **The owner deletes those two PostHog alerts by hand.** That frees two of the five insight alerts PostHog Free allows.

The product-events forwarder no longer sends `social_post_fail` or `social_post_cancel` to PostHog (see `docs/tracking-plan.md`); publish failures are read from `SocialPost` and alerted on here.

## Setup

1. **Discord.** Create a channel for alerts, for example `#alerts`.
   - In the channel's settings, open Integrations, then Webhooks, and create a webhook for each sender: the API, Healthchecks.io, UptimeRobot and PostHog. All four post to the same channel. A separate webhook per sender can be revoked on its own.
   - Run `bunx wrangler secret put ALERT_WEBHOOK_URL` from `apps/api`, using the API's webhook URL. The URL holds the webhook token, so it is a secret.
2. **Healthchecks.io.** Add the Discord integration with its webhook. Leave email off for these checks.
   - Hourly check: 1-hour period, 15-minute grace. Run `bunx wrangler secret put HEARTBEAT_URL` with its ping URL.
   - Daily summary check: 1-day period, 1-hour grace. Run `bunx wrangler secret put SUMMARY_HEARTBEAT_URL` with its ping URL. It is pinged healthy only once Discord returns the created message. It fails when Discord refuses or does not confirm the summary, or the summary cannot be built, and goes down when no summary arrives.
3. **Cloudflare Analytics Engine**, for `api_errors`.
   - In the Cloudflare dashboard, create an account API token with the single permission Account → Account Analytics → Read, scoped to the Narriflow account.
   - Run `bunx wrangler secret put CLOUDFLARE_ACCOUNT_ID` and then `bunx wrangler secret put CLOUDFLARE_ANALYTICS_TOKEN` from `apps/api`. The account ID is the `account_id` in `apps/api/wrangler.jsonc`.
   - Before relying on the alert, run the query in the [job timeline runbook](job-timeline.md#api-metrics-workers-analytics-engine) once by hand against dev and check its counts against Workers Logs.
4. **UptimeRobot.** On the free plan, add two HTTP monitors at a 5-minute interval: the web origin and `${API_ORIGIN}/api/health`. Do not probe `/api/ready`: it queries Postgres and would keep Neon Free awake. Add the Discord integration with its webhook.
5. **PostHog.** Create a US Cloud project.
   - Set `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` in Vercel and redeploy web.
   - Run `bunx wrangler secret put POSTHOG_PROJECT_TOKEN` from `apps/api`. Use the same value.
   - In Error tracking, add an alert for new and reopened issues, sent to the Discord webhook. PostHog's issue alerts post to Slack, Discord, Teams or a webhook. They cannot send email.

The rewrites assume PostHog US Cloud. An EU project needs the `eu` hosts in `apps/web/next.config.ts`, `apps/web/instrumentation-client.ts` and `apps/api/src/failure-reporter-runtime.ts`.

To check the route end to end, open the hourly check in Healthchecks.io and send a failure ping. The message should reach the Discord channel.

## Before launch

- Add the consent the launch markets require. Analytics runs by default today.
- Review session replay masking before enabling it. It is off, and PostHog does not mask page text by default.
- Modal executors do not report to PostHog. A failed render reaches Postgres, and these alerts see it. A crash that never reports back appears once its deadline passes.

## What leaves the product

- **Worker errors:** the failure label, error name, code, redacted stack frames and an allowlist of context. The error's own message stays in the Worker log; the event's `requestId` finds that line.
- **Discord:** alert summaries, upload request failures and the daily summary. They hold counts, rates, durations, statuses, failure codes and request IDs only. No Workspace, person, title or link reaches the channel.
- **Browser:** the `/ingest` proxy strips cookies, so Clerk's session never reaches PostHog. URL properties lose query strings and tokens. Review, share and invite pages do not load analytics at all.

## Later: phone alerts with PagerDuty

Deferred on 2026-11-05, because PagerDuty sign-up needs a business email. Until then alerts reach Discord only, so nothing can wake someone.

When a business email exists:

1. Create a PagerDuty service with the Events API v2 integration.
2. Point the PostHog issue alert's HTTP webhook and a Healthchecks.io integration at it. PagerDuty receives events at `https://events.pagerduty.com/v2/enqueue`.
3. Page only on Critical alerts and a missed heartbeat. Leave warnings in Discord.
