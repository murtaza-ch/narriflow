# Platform metrics

One module, `packages/services/src/platform-metrics.ts`, defines every business and reliability number. It reads Postgres with read-only aggregates, one window at a time, each compared with the window of the same length before it. Two things read it today:

- **The daily Discord summary.** The 00:00 UTC cron posts the last 24 hours against the day before, plus the last 7 days against the week before. It runs even when that night's maintenance fails. It holds counts, rates, durations and failure codes only, never a Workspace or a person. A 7-day figure that the Free Project purge thins is marked `*` and shows no change (see [Retention](#retention)). Setup is in [Alerting](alerting.md).
- **The metrics script.** It prints the full tables.

The hourly alerts in `operational-health.ts` read the same SQL definitions (`sharedMetricSql`), so an alert and a metric never disagree. The admin dashboard's Overview and Revenue pages read it through `admin/metrics.ts`.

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
| First clips share | People whose first 24 hours after signup ended in the window (signed up in `[from − 24h, to − 24h)`), and the share of them whose own Workspace (`Workspace.ownerUserId`) finished a successful generation within those 24 hours. Every signup gets the same follow-up, and a team's work never credits a member who joined it | `User`, `Workspace`, `WorkspaceEvent` |
| First export share | The same, for a completed or partial export | `User`, `Workspace`, `WorkspaceEvent` |
| Active Workspaces | Workspaces with any Workspace Event | `WorkspaceEvent.createdAt` |
| Active users | People who created a Project or acted in a Workspace | `Project.createdByUserId`, `ProgramAnalyticsEvent.actorUserId` |
| Projects created, by tier and source type | Projects created | `Project.createdAt` |
| Imports submitted | Ingest Jobs created | `IngestJob.createdAt` |
| Imports, generations, exports | `operation.finished` outcomes: completed, partial, failed, cancelled, by tier and source type | `WorkspaceEvent` |
| Clips selected | Clips created | `Clip.createdAt` |
| Clips rendered, renders failed, render duration p50/p90 | Clip Renders that finished; duration is start to finish. A render cancelled with `MCP_CANCELLED` is stored as failed but counts as neither | `ClipRender.completedAt` |
| Downloads | `download_opened` events | `ProjectAnalyticsEvent` |
| Social posts, by platform | Scheduled: `social_scheduled` events. Published: one per post, in the window of its first success (inbox delivery, direct post or a post a person confirmed), so a TikTok post delivered to an inbox and later live counts once. To inbox: posts delivered to an inbox in the window, a separate count. Failed and needs attention: `social_post.finished` events by state | `ProjectAnalyticsEvent`, `WorkspaceEvent` |
| Publish delay p95 | Posted minus scheduled, over automated direct posts that went live in the window. TikTok inbox deliveries and posts confirmed by hand (`confirmed_published`) are left out | `social_post.finished` joined to `SocialPost`, `PublicationManualDecision` |
| Dubs | Dubs that reached completed or failed | `ClipDub.updatedAt` |
| Generated images | `generated_asset_settled` outcomes | `ProgramAnalyticsEvent` |
| Success rate, per kind | Successes (completed or partial) over successes plus failures. Cancels count as neither | The rows above |
| Failures by reason | Top 5 codes per kind: Workflow Run stage, Execution Attempt function, render, publish, dub. Cancellation codes are left out. The `social_post.finished` event carries no error code, so a publish failure's reason is the post's current `errorCode`: a retry before the report clears it to `unknown` or replaces it with the retry's code | `WorkflowRun.errorCode`, `ExecutionAttempt.failureCode`, `SocialPost.errorCode`, and the rows above |
| Time to clips p50/p90 | Project created to its first successful generation across the Project's retained history, counted when that first result falls in the window. A rerun never counts again. A Project whose older generation outcome retention already removed may have had an earlier first result, so it is left out and `timeToClips` is listed under `incomplete` | `WorkspaceEvent`, `WorkspaceEventKey`, `Project.createdAt` |
| Queue wait p50/p90, per function | Attempt admitted to process started: Modal's queue and cold start | `ExecutionAttempt` |
| Lost jobs | Dead-lettered dispatches plus expired attempts | `ExecutionDispatch.deadLetteredAt`, `ExecutionAttempt.finishedAt` |
| Subscriptions | Tier changes: new (from Free), upgraded, downgraded, cancelled (to Free), by tier. A complimentary (`trialing`) plan counts as Free | `WorkspaceBillingTransition.effectiveAt` |
| Churn, by plan | Workspaces paid at the window's start that were not paid at its end, over those paid at the start. Paid means a paid tier on an active Workspace, as MRR counts it, so a restricted or suspended Workspace has left paid and a complimentary (`trialing`) one never counts. A Workspace leaves at its `closedAt`: one paid at the start and closed in the window counts in the starting cohort and as churned | `WorkspaceBillingTransition`, `Workspace` |
| Estimated MRR, by plan | Active paid Workspaces now, at list price, annual over twelve, Business seats added. Complimentary (`trialing`) plans are left out. The admin dashboard rebuilds past days from `WorkspaceBillingTransition` at today's interval and seats. Stripe's Billing overview is the true figure | `Workspace`, `WorkspaceBillingAccount`, `pricing.ts` |
| Cost | Modal seconds of attempts that ran on Modal (a `modal_execution` dispatch) times the function's rate, transcribed audio times the Scribe rate, plus shared invoices. A laptop fetch shares `fetch_source` but is not billed | `ExecutionAttempt`, `ExecutionDispatch`, `Transcript`, `operating-cost-rates.ts` |
| Revenue and margin | Revenue is the window's share of list price for each Workspace's plan at the window's start. Margin is all revenue less all cost, unattributed cost included. When a Workspace paid at the start has no billing interval, or a Business one no seat count (deleting the Stripe customer clears both), its price would be a guess: `margin` is listed under `incomplete` and Discord shows it as "est." | The rows above |
| Margin by plan, worst 10 Workspaces | The same, per plan at the window's start and per Workspace. Cost here excludes "no Workspace named" | The rows above |

A plan at the window's start is rebuilt from `WorkspaceBillingTransition`: the state before each Workspace's first transition at or after the start, else its plan now. Transitions record tier and status only, so billing interval and seats are today's. Closing a Workspace writes no transition, so a Workspace is closed from its `closedAt`, and a `closed` status read for a time before it counts as active. Suspension works the same way from `suspendedAt`.

## Retention

Workspace Events and Execution Dispatches are kept 30 days, Execution Attempts 90. A Free Project is deleted 72 hours after it is created, and the delete takes its Clips, Clip Renders, Transcripts, Ingest Jobs, Social Posts, dubs and analytics rows with it. A window that starts earlier than one of those limits lists the sections it cannot fully see under `incomplete`, and the script prints them. There are no rollup tables, by decision.

The purge matters most. The 24-hour window and the day before it both start within 72 hours, so the daily comparison is whole. Every 7-day and 30-day window loses the Free Projects it started with, and the window before loses more, so a change between them shows the purge, not a trend. The Discord summary marks those 7-day figures `*` and drops their change, and always ends with "Free Projects are deleted after 72 h; counts read live rows".

The marks are by window start only. Live-row counts can also miss a recent day: a render or download on a Free Project near its 72nd hour is gone if the Project is purged before the report runs. Likewise, an invoice's scale divides by the month's surviving transcription usage, so purged Projects' audio makes the scale too large. Operations, social outcomes, activation, active Workspaces and generated images read Workspace Events and Program Analytics Events, which a Project purge leaves alone, so their 7-day change stays.

## Cost and margin

`packages/services/src/operating-cost-rates.ts` holds each rate with its source:

- Modal CPU and memory list prices, and each function's billed size from `apps/media/modal_app.py`. Functions outside Modal (`stt`, `clip_selection_window`) cost nothing there.
- Scribe at $0.20 an hour of audio.

Cost per Workspace follows each attempt's dispatch to its subject (render group, clip preparation, ingest job, Workflow Run, social post, generated image or thumbnail frame). Maintenance and outbound delivery work, and attempts whose subject was deleted, have no Workspace; they appear as "no Workspace named". So does a shared invoice in a window with no rendered clip.

**Invoices.** Once a month, add last month's totals to `PROVIDER_INVOICES`:

```ts
{ provider: "modal", month: "2026-11", usd: 41.20 },
{ provider: "neon", month: "2026-11", usd: 19 },
```

- `modal` and `transcription` scale their estimates by invoice over estimate for that month. That month must be inside the 90-day attempt retention.
- `neon`, `r2`, `cloudflare` and `openai` are shared costs. Each is spread over its month and split by rendered clip.

Without invoices the cost is the rates estimate alone. Modal also bills container start and idle time that attempts do not see, so check a week's estimate against Modal's usage page: it should be within 20%.

## Indexes

`20261220010000_platform_metrics_indexes` adds the time-column indexes these queries read, with plain `CREATE INDEX`. A plain build blocks writes to its table while it runs. Before launch the tables are small, and the migration is applied in a quiet window. After launch, once tables are large, a new index migration uses `CREATE INDEX CONCURRENTLY`, one statement per migration file: Postgres refuses a concurrent build inside a transaction block, and a file with several statements runs as one.
