# Platform metrics

One module, `packages/services/src/platform-metrics.ts`, defines every business and reliability number. It reads Postgres with read-only aggregates, one window at a time, each compared with the window of the same length before it. Two things read it today:

- **The daily Discord summary.** The 00:00 UTC cron posts the last 24 hours against the day before, plus the last 7 days against the week before. It runs even when that night's maintenance fails. It holds counts, rates, durations and failure codes only, never a Workspace or a person. Setup is in [Alerting](alerting.md).
- **The metrics script.** It prints the full tables.

The hourly alerts in `operational-health.ts` read the same SQL definitions (`sharedMetricSql`), so an alert and a metric never disagree. A future admin page can return `readPlatformMetrics` unchanged: the result is plain JSON.

## Running the script

```sh
bun run metrics:report -- --window 24h
bun run metrics:report -- --window 7d --json
bun run metrics:report -- --window 30d --end 2026-12-01T00:00:00Z
```

`--window` is `1h`, `24h`, `7d` or `30d` (default `24h`). `--end` closes the window (default now). `--json` prints the raw result.

The script reads `DIRECT_URL` or `DATABASE_URL` from `packages/db/.env`, which points at the shared development database. It only reads, but each run wakes Neon Free and spends compute. It prints Workspace IDs in the worst-margin table, so keep its output out of shared channels.

## Definitions

Windows use the row's own time column, `from <= time < to`, in UTC. Each source is read through an index on that column.

| Metric | Definition | Source |
| --- | --- | --- |
| Signups | Users created, not deleted | `User.createdAt` |
| Active Workspaces | Workspaces with any Workspace Event | `WorkspaceEvent.createdAt` |
| Active users | People who created a Project or acted in a Workspace | `Project.createdByUserId`, `ProgramAnalyticsEvent.actorUserId` |
| Projects created, by tier and source type | Projects created | `Project.createdAt` |
| Imports submitted | Ingest Jobs created | `IngestJob.createdAt` |
| Imports, generations, exports | `operation.finished` outcomes: completed, partial, failed, cancelled, by tier and source type | `WorkspaceEvent` |
| Clips selected | Clips created | `Clip.createdAt` |
| Clips rendered, renders failed, render duration p50/p90 | Clip Renders that finished; duration is start to finish | `ClipRender.completedAt` |
| Downloads | `download_opened` events | `ProjectAnalyticsEvent` |
| Social posts, by platform | `social_scheduled` and `social_posted` events, and `social_failed` publication intents | `ProjectAnalyticsEvent`, `PublicationAnalyticsIntent` |
| Publish delay p95 | Posted minus scheduled, for posts published in the window | `social_posted` events joined to `SocialPost` |
| Dubs | Dubs that reached completed or failed | `ClipDub.updatedAt` |
| Generated images | `generated_asset_settled` outcomes | `ProgramAnalyticsEvent` |
| Success rate, per kind | Successes (completed or partial) over successes plus failures. Cancels count as neither | The rows above |
| Failures by reason | Top 5 codes per kind: Workflow Run stage, Execution Attempt function, render, publish, dub | `WorkflowRun.errorCode`, `ExecutionAttempt.failureCode`, and the rows above |
| Time to clips p50/p90 | Project created to its first finished generation, for Projects created from the day before the window | `WorkspaceEvent`, `Project.createdAt` |
| Queue wait p50/p90, per function | Attempt admitted to process started: Modal's queue and cold start | `ExecutionAttempt` |
| Lost jobs | Dead-lettered dispatches plus expired attempts | `ExecutionDispatch.deadLetteredAt`, `ExecutionAttempt.finishedAt` |
| Subscriptions | Tier changes: new (from Free), upgraded, downgraded, cancelled (to Free), by tier | `WorkspaceBillingTransition.effectiveAt` |
| Estimated MRR, by plan | Active paid Workspaces at list price, annual over twelve, Business seats added. Stripe's Billing overview is the true figure | `Workspace`, `WorkspaceBillingAccount`, `pricing.ts` |
| Cost | Modal seconds times the function's rate, transcribed audio times the Scribe rate, plus shared invoices | `ExecutionAttempt`, `Transcript`, `operating-cost-rates.ts` |
| Margin by plan, worst 10 Workspaces | The window's share of list price minus cost | The rows above |

## Retention

Workspace Events and Execution Dispatches are kept 30 days, Execution Attempts 90. A window that starts earlier, such as the previous window of `30d`, lists the sections it cannot fully see under `incomplete`, and the script prints them. There are no rollup tables, by decision.

## Cost and margin

`packages/services/src/operating-cost-rates.ts` holds each rate with its source:

- Modal CPU and memory list prices, and each function's billed size from `apps/media/modal_app.py`. Functions outside Modal (`stt`, `clip_selection_window`) cost nothing there.
- Scribe at $0.20 an hour of audio.

Cost per Workspace follows each attempt's dispatch to its subject (render group, clip preparation, ingest job, Workflow Run, social post or generated image). Maintenance work and attempts whose dispatch was pruned have no Workspace; they appear as "no Workspace named".

**Invoices.** Once a month, add last month's totals to `PROVIDER_INVOICES`:

```ts
{ provider: "modal", month: "2026-11", usd: 41.20 },
{ provider: "neon", month: "2026-11", usd: 19 },
```

- `modal` and `transcription` scale their estimates by invoice over estimate for that month. That month must be inside the 90-day attempt retention.
- `neon`, `r2`, `cloudflare` and `openai` are shared costs. Each is spread over its month and split by rendered clip.

Without invoices the cost is the rates estimate alone. Modal also bills container start and idle time that attempts do not see, so check a week's estimate against Modal's usage page: it should be within 20%.
