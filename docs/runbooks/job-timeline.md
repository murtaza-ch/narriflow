# Debugging a job

Three IDs that already exist follow one piece of work from the browser to Modal. There is no trace ID.

| ID | What it names | Where it appears |
| --- | --- | --- |
| `requestId` | One HTTP call. The API mints it and returns it in `X-Request-ID` | The `http_request` log line, error responses, the browser `$exception` in PostHog |
| `projectId` | The job | The `http_request` line of the request that created or admitted the Project's work, the timeline below |
| `dispatchId` | One piece of scheduled work | Workflow failure reports (`workflow_command_failed`), `dispatch_lease_lost`, Modal lines |

An `attemptToken` is never logged or printed. An executor presents it to take ownership.

## Job timeline

```sh
bun run job:timeline <projectId>
```

It reads `packages/db/.env` (`DATABASE_URL`). Every query is a SELECT inside a `READ ONLY` transaction that rolls back, so it cannot change anything. It prints, oldest first:

- `WorkflowEvent`: each stage change, with its error code.
- `WorkspaceEvent`: events whose subject names the Project.
- `ExecutionDispatch`: created, acknowledged and dead-lettered times, for every dispatch whose subject belongs to the Project (its runs, ingest jobs, upload sessions, selection windows, preparations, finishing, dubs, thumbnails, render groups, export bundles and workflow events).
- `ExecutionAttempt`: admitted, started, finished and revoked, with the failure code.
- `RenderGroup` and `ClipRender`: created, started and settled.

Then it prints the log filters for those dispatches.

Retention bounds what it can show. Dispatches and Workspace Events are kept 30 days, attempts 90. A deleted Project leaves no rows.

## Finding the logs

- **Workers Logs**, 7 days. Cloudflare dashboard, the API Worker, Logs. Filter `projectId` for the admitting request, then `dispatchId` for each dispatch the timeline printed. A request's line also has `dbStatements`, the SQL statements it sent.
- **Modal**, 1 day on Starter. App `narriflow-media-*`, search for the dispatch ID.
- **PostHog**. A browser `$exception` from an API failure carries `requestId`. A server failure carries `requestId`, or `dispatchId` and `subjectId` for a Workflow.

Modal keeps only one day, so read a failed job's Modal lines the same day.

## Reliability counters

- `dbStatements` on `http_request`: statements per request. Sum it by `route` to rank routes.
- `dispatch_lease_lost`: a dispatch settle found its delivery lease gone. `check` says where: `lease_check` (another delivery holds it, or it expired), `acknowledge` or `defer` (it expired during the write). The dispatch is redelivered. Count the lines per hour.

## API metrics (Workers Analytics Engine)

Each request writes one point to dataset `narriflow_api_dev` through the `API_METRICS` binding: the route pattern, the status class and the duration. The Worker keeps one 2xx response in ten and gives it weight 10. Analytics Engine may sample again and records that in `_sample_interval`, so every query weighs a row by `_sample_interval * double3`. The layout is in `packages/services/src/api-metrics.ts`. Points are kept 3 months.

`readApiMetrics` returns the last hour's requests, 5xx count and p95 per route. It needs the account ID and an API token with Account Analytics Read. The query it sends:

```sql
SELECT blob1 AS route, SUM(_sample_interval * double3) AS requests,
  sumIf(_sample_interval * double3, blob3 = '5xx') AS serverErrors,
  quantileExactWeighted(0.95)(double1, _sample_interval * double3) AS p95Ms
FROM narriflow_api_dev WHERE timestamp > NOW() - INTERVAL '1' HOUR
GROUP BY route ORDER BY requests DESC FORMAT JSON
```

Run it by hand with:

```sh
curl -s "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $CLOUDFLARE_ANALYTICS_TOKEN" --data "<query>"
```

Check a route's p95 against Workers Logs (`durationMs` on its `http_request` lines) before trusting an alert built on it.
