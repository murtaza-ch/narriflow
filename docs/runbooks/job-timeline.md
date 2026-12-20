# Debugging a job

Three IDs that already exist follow one piece of work from the browser to Modal. There is no trace ID.

| ID | What it names | Where it appears |
| --- | --- | --- |
| `requestId` | One HTTP call. The API mints a UUID for it at ingress and returns it in `X-Request-ID` on ordinary responses (a handler's raw `Response`, such as the `/mcp` 403 or the progress socket's 426, goes out without it, but its log line still has the ID); an inbound `X-Request-ID` is ignored | The `http_request` log line, error responses, the browser `$exception` in PostHog |
| `projectId` | The job | The `http_request` line of the request that created or admitted the Project's work, the timeline below |
| `dispatchId` | One piece of scheduled work | Workflow failure reports (`workflow_command_failed`), `dispatch_lease_lost`, Modal lines |

An `attemptToken` is never logged or printed. An executor presents it to take ownership. Some subject IDs and wake kinds carry one: a maintenance continuation's cursor, or a transcription wake `cap_<token>`. So log lines built from a dispatch (`dispatchLogContext` in `packages/services/src/execution-log-context.ts`) always carry `dispatchId` and `subjectKind`, but `subjectId` only for subjects that name a database row by UUID, such as an ingest job or a render group. A maintenance or retention dispatch has no `subjectId` on its lines; find it by `dispatchId`.

## Job timeline

```sh
bun run job:timeline <projectId>
```

It reads `packages/db/.env` (`DATABASE_URL`). Every query is a SELECT inside a `READ ONLY` transaction that rolls back, so it cannot change anything. It prints, oldest first:

- `WorkflowEvent`: each stage change, with its error code.
- `WorkspaceEvent`: events whose subject names the Project.
- `ExecutionDispatch`: created, acknowledged and dead-lettered times, for every dispatch whose subject belongs to the Project (its runs, ingest jobs, upload sessions, selection windows, preparations, finishing, dubs, thumbnails, generated media, render groups, export bundles, social publications, workflow events and workspace events). The wake kind is printed as its category only, the text before the first `_` or `.` (`cap`, `stt`), because the rest can carry a token. The subject list follows Project retention (`packages/services/src/project-retention-execution.ts`); a test fails when they differ.
- `ExecutionAttempt`: admitted, started, finished and revoked, with the failure code.
- `RenderGroup` and `ClipRender`: created, started and settled.

Then it prints the log filters for those dispatches.

Limits:

- Retention bounds what it can show. Dispatches and Workspace Events are kept 30 days, attempts 90. A deleted Project leaves no rows.
- An RSS import admits several Projects in one request, and its `http_request` line names none of them. Find its Projects in the workspace, then run the timeline for each.
- An upload whose Project was reserved but never created (compensation after the workspace closed) is refused as an unknown Project. Read its `UploadSession` by `preallocatedProjectId` and filter its dispatches by the session ID.

## Finding the logs

- **Workers Logs**, 7 days. Cloudflare dashboard, the API Worker, Logs. Filter `projectId` for the admitting request, then `dispatchId` for each dispatch the timeline printed. A request's line also has `dbStatements`, the SQL statements it sent.

  The Worker writes the `http_request` line once, after the whole response is settled, so its `status` is the one the client got. A request that registered work but whose dispatch registration failed logs 503, not the route's 202. The `route` is the registered pattern of the endpoint that answered (`/api/execution/command`, `/api/v1/projects/:id`), never the URL. A request refused by middleware before its handler ran keeps its endpoint's pattern. A request that matched no endpoint logs `route: "(unmatched)"`, and one that failed before routing logs `route: "(worker)"`.
- **Modal**, 1 day on Starter. App `narriflow-media-*`, search for the dispatch ID.
- **PostHog**. A browser `$exception` from an API failure carries `requestId`. A server failure carries `requestId`, or `dispatchId` and `subjectId` for a Workflow.

Modal keeps only one day, so read a failed job's Modal lines the same day.

## Reliability counters

- `dbStatements` on `http_request`: statements per request. Sum it by `route` to rank routes. It counts what each connection actually sent to PostgreSQL: queries, `BEGIN`, `COMMIT`, `ROLLBACK`, `SET TRANSACTION` and savepoints. A transaction whose connection could not be checked out counts nothing. Work done through a client the request scope does not own is not counted.
- `dispatch_lease_lost`: a dispatch settle found its delivery lease gone. `check` says where: `lease_check` (another delivery holds it, or it expired), `acknowledge` or `defer` (it expired during the write). The dispatch is redelivered. Count the lines per hour.

## API metrics (Workers Analytics Engine)

Each request writes one point, at the same moment as its `http_request` line and with the same status, to dataset `narriflow_api_dev` through the `API_METRICS` binding: the route pattern, the status class and the duration. The Worker keeps one 2xx response in ten and gives it weight 10. Analytics Engine may sample again and records that in `_sample_interval`, so every query weighs a row by `_sample_interval * toUInt32(double3)`. The weighted quantile needs an unsigned integer weight, and doubles are Float64, hence the conversion. The layout is in `packages/services/src/api-metrics.ts`. Points are kept 3 months.

`readApiMetrics` returns the last hour's requests, 5xx count and p95 per route. It needs the account ID and an API token with Account Analytics Read. The query it sends:

```sql
SELECT blob1 AS route, SUM(_sample_interval * toUInt32(double3)) AS requests,
  sumIf(_sample_interval * toUInt32(double3), blob3 = '5xx') AS serverErrors,
  quantileExactWeighted(0.95)(double1, _sample_interval * toUInt32(double3)) AS p95Ms
FROM narriflow_api_dev WHERE timestamp > NOW() - INTERVAL '1' HOUR
GROUP BY route ORDER BY requests DESC FORMAT JSON
```

Run it by hand with:

```sh
curl -s "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/analytics_engine/sql" \
  -H "Authorization: Bearer $CLOUDFLARE_ANALYTICS_TOKEN" --data "<query>"
```

This query has not yet run against a live dataset. Run it once on dev with both 2xx and 5xx points before an alert depends on it. Check a route's p95 against Workers Logs (`durationMs` on its `http_request` lines) before trusting an alert built on it.
