# Shared development environment

The serverless code uses local Next.js, a local Cloudflare API through Wrangler, one deployed Worker, Workflows and wake Queue environment, and Modal Functions. The browser calls the API origin directly. Human links use the web origin. See [ADR0019](../adr/0019-serverless-execution.md).

Shared development switched to the owner's Neon account on 2026-11-23. The selected `deployed-dev/neondb` database has all 170 migrations applied, with its existing 4 Users, 5 Workspaces, 10 Projects and 10 Clips preserved. The candidate remains on the previous project, isolated and closed. Full performance and end-to-end acceptance is deferred to owner testing; see [the cutover record](serverless-cutover.md).

## Resource selections

| Resource | Shared development | Isolated candidate |
| --- | --- | --- |
| Neon project | `narriflow-dev`, `fragrant-sun-47011044`, organization `org-restless-morning-74661191` | Previous project `ancient-violet-37185608` |
| Branch | `deployed-dev`, `br-fragrant-lab-aim9z0dg` | `br-little-tooth-b5mlaj9i` |
| Database | `neondb` | `serverless_pipeline_gates` |
| Direct endpoint | `ep-floral-dream-aiy6m4jd.c-4.us-east-1.aws.neon.tech` | `ep-wispy-field-b5wyn9o3.c-7.us-east-2.aws.neon.tech` |
| API | `https://narriflow-api-dev.murtazach275.workers.dev` | `https://narriflow-api-candidate.murtazach275.workers.dev` |
| Hyperdrive, web lane | `narriflow-dev-web` (id in `apps/api/wrangler.jsonc`), role `narriflow_web`, caching off, origin limit 30 | `89ce779c45464717afa3398590d531c5`, caching off. One config: a redeployed candidate must bind both lanes |
| Hyperdrive, exec lane | `narriflow-dev-exec` (id in `apps/api/wrangler.jsonc`), role `narriflow_exec`, caching off, origin limit 30 | Same |
| Hyperdrive before the split | `52c739ac003143d8b1fc07d2603b68ad`, role `neondb_owner`. Kept only to go back, see [Database lanes](#database-lanes) | None |
| Wake queue | `narriflow-wakes-dev`, dead letters in `narriflow-wakes-dlq-dev`. See [Wake queue](#wake-queue) | None. A redeployed candidate needs its own pair |
| Modal | Workspace `murtazach275`, environment `main`, app `narriflow-media-dev` | Workspace `murtazach275`, environment `main`, app `narriflow-media-gates` |
| Storage | Private R2 `narriflow-dev` | Same bucket, exact owned fixture namespaces |
| Web | `https://narriflow-dev.vercel.app` | Local web or explicit candidate origin |

Cloudflare account `5359f28d385b8632c3abee12d1f5b011` belongs to `murtazach275@gmail.com`. Use that account for Wrangler, bindings and R2. The candidate has admission closed. Shared Workflows are `narriflow-import-dev`, `narriflow-render-dev` and `narriflow-operation-dev`. Its bridge is `https://murtazach275--narriflow-media-dev-bridge.us-east.modal.run`. Shared HTTP and PostgreSQL admission are open. Worker placement is `aws:us-east-1`, matching the selected database. Close admission during future migration and deployment wiring. Do not use a shared-database local API with the isolated candidate's scheduler binding.

The retiring infrastructure is Railway project `3dbc2617-db01-4c86-a3f7-2d5b2ae5bc00`, environment `a7248225-c37b-4054-80a3-045424c006a0`, API `ba6b549f-56b3-4df3-9c24-91f5dfa4ee3b` and worker `194b54c2-54c8-41ff-ac1f-1d496e1611b7`. The prior API origin is `https://narriflowapi-dev.up.railway.app`. Upstash `narriflow-dev-live` has ID `af538fa1-440d-47ed-896e-c78ae9a6a409`. These identifiers are retained for the explicit stop/revoke/delete procedure, not for starting old consumers.

## Local configuration

Keep secrets only in `apps/api/.dev.vars`, `apps/web/.env.local` and `packages/db/.env`, plus the optional `apps/mcp/.env` containing bridge credentials. Root dotenv files are forbidden because Bun can autoload them into unrelated native children. Do not generate a root `.env.local` through Neon CLI deployment.

Web holds public configuration and the Clerk secret needed by its proxy. The API owns database, storage control, provider and encryption settings. Deployed API requests, Workflow steps and wake messages receive the database through Hyperdrive. The launcher reads local `DATABASE_URL`/`DIRECT_URL` only to configure local Hyperdrive and removes them before creating Worker bindings. Media and the laptop never receive a database URL.

`apps/api/scripts/dev.ts` derives a temporary local Wrangler configuration from the versioned configuration. A `remote: true` Service binding calls the deployed Worker's `DevelopmentBindings` entrypoint for cloud Workflows, the wake Queue and Durable Objects. The local configuration has no queue, so a local process neither sends nor consumes wake messages. Dashboard bindings are possible for deployed Workers; record every persistent binding in Wrangler before deploying. Verify local DB identity, deployed Hyperdrive target, storage, epoch and signing keys agree before starting development.

Keep `NEXT_PUBLIC_APP_URL=http://localhost:3000`, `NEXT_PUBLIC_API_URL=http://localhost:4000`, corresponding API origins, `NODE_ENV=development` and local allowed origins when syncing shared secrets. Check the selected resource settings selectively; do not replace the whole local file with a deployed environment.

```sh
bun run env:check
bun run dev
```

The environment check compares local database identities, origins, Clerk, obsolete runtime settings, the Wrangler R2 account/bucket and the two Hyperdrive bindings. It never prints values. Deployed bindings and secret stores require separate verification.

## Database lanes

The deployed Worker reaches Postgres through two Hyperdrive pools ([ADR 0019](../adr/0019-serverless-execution.md)): `HYPERDRIVE_EXEC` for execution work, `HYPERDRIVE_WEB` for everything else. `apps/api/scripts/database-roles.ts` creates or repairs both roles, their grants and both configs. It connects as the owner through `DIRECT_URL` in `packages/db/.env` and uses the Wrangler login. Without `--apply` it only reads the state and prints the plan. Running it again keeps the passwords. Locally both bindings use the direct URL and its role.

Roll out:

1. As `neondb_owner`, run `SELECT setconfig FROM pg_db_role_setting WHERE setrole = 'neondb_owner'::regrole`. The new roles do not inherit these settings, so stop if it returns any.
2. Run `bun run --cwd apps/api database:roles`, read the plan, then run it with `-- --apply`. The deployed Worker still uses the old config and is not affected.
3. Put the two printed ids in `apps/api/wrangler.jsonc`, run `bun run env:check` and commit.
4. Apply pending migrations as the owner, then deploy the Worker. Both lanes reach the same database, so admission can stay open.
5. Check `/api/ready`, then one page load and one render. `SELECT usename, count(*) FROM pg_stat_activity GROUP BY 1` must show both roles. `pg_stat_statements` joined to `pg_roles` on `userid` splits statements by lane. Look in the Worker logs for `permission denied`.
6. Delete config `52c739ac003143d8b1fc07d2603b68ad` only when the split is accepted.

Go back: revert the split commit and deploy it from a clean tree. The reverted Worker binds the old config again and needs no database change. Do not use `wrangler rollback`: it also takes the Worker's secrets back to that version. Leave the new roles and configs in place; they are unused. A missing grant does not need a rollback: run the script again with `-- --apply`.

`-- --apply --rotate=web` (or `exec`) sets a new password for one lane. New connections on that lane fail between the Postgres commit and the Hyperdrive update a moment later. Hyperdrive keeps its open connections. If Cloudflare refuses the update, the script says so and the same command finishes the job.

## Wake queue

Wakes, deadline checks and delivery retries are messages on `narriflow-wakes-dev` ([ADR 0019](../adr/0019-serverless-execution.md)). The Worker is its only producer and consumer. Settings live in the `queues` block of `apps/api/wrangler.jsonc`. Default message retention (4 days) is enough, because no message is delayed more than a day.

Roll out:

1. Check that no execution restore is in progress. Its pages on the old Maintenance Workflow would lose their code.
2. Create both queues, on the account above:

   ```sh
   bunx wrangler queues create narriflow-wakes-dev
   bunx wrangler queues create narriflow-wakes-dlq-dev
   ```

3. List the rows whose old Maintenance instance may still be asleep past the next day:

   ```sql
   SELECT COALESCE("deadlineKind", split_part("subjectId", '.', 1)) AS family, count(*), max("dueAt")
   FROM "ExecutionDispatch"
   WHERE ("kind" = 'maintenance' OR "deadlineKind" IS NOT NULL) AND "acknowledgedAt" IS NOT NULL
     AND "dueAt" > clock_timestamp() AT TIME ZONE 'UTC'
   GROUP BY 1 ORDER BY 1;
   ```

   The deploy stops those instances. Recovery pages repeat them after their due time: hourly for most families, daily for grants (`pub1.x`) and guidance (`po1.g`).
4. Deploy from a clean tree at about half past the hour, so the next hourly recovery run is close. There is no migration.
5. Import one short video and render one clip. In the Worker logs, `wake_message_handled` and `sweep_armed` appear, and `wake_message_rejected`, `wake_message_dead_lettered` and `sweep_arm_failed` do not. `narriflow-wakes-dlq-dev` stays empty.
6. A few minutes after the work ends, this returns 0. Do not count an unregistered restore page (`rs2.`), which waits for its operator:

   ```sql
   SELECT count(*) FROM "ExecutionDispatch"
   WHERE "deploymentEpoch" = (SELECT "epoch" FROM "ExecutionEpoch" WHERE "id" = 1)
     AND "acknowledgedAt" IS NULL AND "deadLetteredAt" IS NULL
     AND NOT ("kind" = 'maintenance' AND "subjectId" LIKE 'rs2.%');
   ```

7. After one day without trouble, delete the old Workflow: `bunx wrangler workflows delete narriflow-maintenance-dev`.

Go back:

1. Check that no execution restore is in progress. An acknowledged restore page is an instance of `narriflow-operation-dev`, and the reverted operator looks for it on `narriflow-maintenance-dev`. Finish the restore first.
2. Remove the consumer: `bunx wrangler queues consumer remove narriflow-wakes-dev narriflow-api-dev`. The reverted Worker has no queue handler.
3. Revert the Queue commit, and the review fixes on top of it, and deploy from a clean tree. Keep the commit before them (safety wakes for grants, receipts, captures and guidance): it does not depend on the Queue. Never use `wrangler rollback`, which also takes the Worker's secrets back.
4. Messages left in the queue are not read again. The next hourly and daily recovery runs repeat their rows. Delete both queues when the revert is final.

A message in the dead-letter queue failed for at least 5 minutes in a row. Its log line has the dispatch ID. The row's recovery page wakes it again, except for the accepted gaps in [ADR 0019](../adr/0019-serverless-execution.md). Fix the cause first and do not replay the message.

## Render permits

`RenderPermit` holds one row per render slot ([ADR 0019](../adr/0019-serverless-execution.md)). The sweep makes the rows match `RENDER_MAX_ADMITTED_GROUPS` in `apps/api/wrangler.jsonc`, so change that value and deploy. More slots appear with the next sweep. Slots above a lowered value go within 45 minutes, when their groups are done.

Roll out with nothing live, because the old Worker admits groups without a permit. Run Wrangler in `apps/api`, from a clean tree of the commit it deploys:

1. Stop new work on the old Worker: `bunx wrangler deploy --var ADMISSION_STATE:closed`. Running renders still finish. Wait until no group is live:

   ```sql
   SELECT count(*) FROM "RenderGroup"
   WHERE "status" IN ('queued', 'running') AND "operationDeadlineAt" > (clock_timestamp() AT TIME ZONE 'UTC');
   ```

   Then deploy the same commit with `ADMISSION_STATE:fenced` and check the count again. Never fence first: a fenced Worker refuses the reports of running renders.
2. Apply the migration with the others pending. It adds one table and one index and changes no column.
3. Deploy the new code with admission open. I1 below returns no row.
4. Groups already in line need nothing. Their old five-minute timer fires once more and finds the new code.
5. Render one clip. The Worker logs show `render_capacity_granted`, and no `render_waiter_unregistered`. Then run I1 to I8.

Go back:

1. Revert the render permit commits and deploy from a clean tree. The reverted Worker counts live groups and ignores permits. Never use `wrangler rollback`, which also takes the Worker's secrets back.
2. Groups that joined the line under the new code have no `nextAttemptAt`, so the old ranking skips them until their driver's 60-minute timer or the hourly `render_wakes` page. Wait for that page.
3. Leave the table and the index in place. A second roll out follows the same steps. With nothing live, every permit reads as free.

Invariants. Run them before, during and after a load test. `:n` is `RENDER_MAX_ADMITTED_GROUPS`.

```sql
-- I1: a live admitted group without a permit. Expect 0 rows.
SELECT g."id" FROM "RenderGroup" g LEFT JOIN "RenderPermit" p ON p."groupId" = g."id"
WHERE g."status" IN ('queued','running') AND g."operationDeadlineAt" > (clock_timestamp() AT TIME ZONE 'UTC') AND p."slot" IS NULL;

-- I2: bound never exceeds N. Expect bound <= :n and above_n = 0 unless N was just lowered.
SELECT count(*) FILTER (WHERE g."status" IN ('queued','running') AND g."operationDeadlineAt" > (clock_timestamp() AT TIME ZONE 'UTC')) AS bound,
       count(*) AS permits, count(*) FILTER (WHERE p."slot" > :n) AS above_n
FROM "RenderPermit" p LEFT JOIN "RenderGroup" g ON g."id" = p."groupId";

-- I3: a waiter that already has a deadline. Expect 0.
SELECT count(*) FROM "RenderGroup" WHERE "status" = 'queued' AND "capacityWaitSince" IS NOT NULL AND "operationDeadlineAt" IS NOT NULL;

-- I4: a live admitted group without its watchdog. Expect 0 rows.
SELECT g."id" FROM "RenderGroup" g
WHERE g."status" IN ('queued','running') AND g."operationDeadlineAt" > (clock_timestamp() AT TIME ZONE 'UTC')
  AND NOT EXISTS (SELECT 1 FROM "ExecutionDispatch" d WHERE d."subjectKind" = 'render_group' AND d."subjectId" = g."id"::text
    AND d."generation" = g."generation" AND d."deadlineKind" = 'operation' AND d."observedDeadlineAt" = g."operationDeadlineAt");

-- I5: a free permit while an eligible waiter has waited over 90 s. Expect 0 rows.
SELECT f.free, w.oldest_wait_s FROM
 (SELECT count(*) FILTER (WHERE p."slot" <= :n AND p.free) - count(*) FILTER (WHERE p."slot" > :n AND NOT p.free) AS free FROM
   (SELECT p."slot", (g."id" IS NULL OR g."status" NOT IN ('queued','running') OR g."operationDeadlineAt" IS NULL
      OR g."operationDeadlineAt" <= (clock_timestamp() AT TIME ZONE 'UTC')) AS free
    FROM "RenderPermit" p LEFT JOIN "RenderGroup" g ON g."id" = p."groupId") p) f,
 (SELECT EXTRACT(EPOCH FROM (clock_timestamp() AT TIME ZONE 'UTC') - min(g."capacityWaitSince")) AS oldest_wait_s
   FROM "RenderGroup" g JOIN "WorkflowRun" r ON r."id" = g."workflowRunId" JOIN "Project" pr ON pr."id" = r."projectId" JOIN "Workspace" ws ON ws."id" = pr."workspaceId"
   WHERE g."status" = 'queued' AND g."operationDeadlineAt" IS NULL AND g."capacityWaitSince" IS NOT NULL AND ws."status" = 'active'
     AND g."deploymentEpoch" = (SELECT epoch FROM "ExecutionEpoch" WHERE id = 1)) w
WHERE f.free > 0 AND w.oldest_wait_s > 90;

-- I6: a capacity wake left undelivered over 2 minutes. Expect 0.
SELECT count(*) FROM "ExecutionDispatch" WHERE "wakeKind" = 'capacity_granted' AND "acknowledgedAt" IS NULL AND "deadLetteredAt" IS NULL
  AND "createdAt" < (clock_timestamp() AT TIME ZONE 'UTC') - interval '2 minutes';

-- I7: deadlocks. Expect the same number before and after the load run.
SELECT deadlocks FROM pg_stat_database WHERE datname = current_database();

-- I8: a queued group nobody can wake: no deadline and no driver registration for its generation. Expect 0 rows.
SELECT g."id" FROM "RenderGroup" g
WHERE g."status" = 'queued' AND g."operationDeadlineAt" IS NULL
  AND g."deploymentEpoch" = (SELECT epoch FROM "ExecutionEpoch" WHERE id = 1)
  AND g."createdAt" < (clock_timestamp() AT TIME ZONE 'UTC') - interval '1 minute'
  AND NOT EXISTS (SELECT 1 FROM "ExecutionDispatch" d WHERE d."kind" = 'operation_driver' AND d."subjectKind" = 'render_group'
    AND d."subjectId" = g."id"::text AND d."generation" = g."generation" AND d."deploymentEpoch" = g."deploymentEpoch"
    AND d."wakeKind" IS NULL AND d."deadlineKind" IS NULL);
```

I5 does not check Project access, so a waiter in an inaccessible Project can show a false row. I8 also shows a group whose video is still being imported, which gets its driver when the video is ready. I8 is also the follow-up to a `render_waiter_unregistered` log line. During a closed-mode restore both can show rows until the redispatch pages are done.

## Migrations and tests

Prisma reads `packages/db/.env` and prefers `DIRECT_URL`. Verify both connection variables before migrations. Apply the committed chain once before running dependent code. Do not connect an old consumer to a migrated database or point two schedulers at the same database.

```sh
bun run --cwd packages/db prisma:migrate:deploy
bun run --cwd packages/db prisma:generate
```

Every root `test:*:db` command must use an isolated database. Test runners reject shared development before opening a pool. Accepted targets are a local database named `narriflow_serverless_gates_*`, or the exact isolated candidate database above. They create and remove disposable schemas. Use explicit environment variables rather than relying on app-local files.

CI supplies `narriflow_serverless_gates_ci` on PostgreSQL17 with pgvector, separately per domain job. Local gates use the same naming contract. Never run a test reset against `neondb`.

Run the test server in UTC (`timezone = 'UTC'`, as on Neon). Application SQL doesn't depend on the session time zone, but older migrations seed rows from the session clock. In another zone the seeded `ExecutionEpoch.changedAt` lands hours away, and export admission refuses with `render_admission_epoch_superseded`.

Library search requires `vector` in the `public` schema. Its cosine HNSW index lives in the migration because Prisma cannot express its index type. Keep the applied migration history and the extension while disposable schemas exist.

## Providers and media

Scribe uses `ELEVENLABS_API_KEY` and `ELEVENLABS_WEBHOOK_ID` in the API control steps, plus `ELEVENLABS_WEBHOOK_SECRET` for signed callbacks. The callback URL is `${API_ORIGIN}/api/webhooks/elevenlabs`. Update the provider's configured URL at cutover and verify both callbacks and correlated durable recovery. A waiting transcription owns no media container or database connection.

Social OAuth callbacks use `${API_ORIGIN}/api/social/oauth/callback`. Clerk, Stripe, Scribe, Zoom, MCP audience and integration clients must all use the selected API origin. Vercel builds with that same `NEXT_PUBLIC_API_URL` and the matching WebSocket CSP.

Social provider applications for the development API (set up 2026-11-05). Local and deployed development share these credentials. Changing the API origin means updating every redirect below, plus the TikTok webhook.

| Provider | Application | Access today | Registered redirects |
| --- | --- | --- | --- |
| TikTok | App `7683396282354599957`, sandbox "Local development" | Sandbox target user only. The production app is an unsubmitted draft. | Deployed API only; TikTok has no localhost redirect here. Webhook: `${API_ORIGIN}/api/webhooks/tiktok/publication`. |
| YouTube | Google Cloud `narrifllow-dev`, client `narriflow-dev` | Testing mode, listed test users only. | Deployed API and `http://localhost:4000`. |
| LinkedIn | App `265076568`, Company Page `145410479` | Share on LinkedIn and OpenID Connect are live. | Deployed API and `http://localhost:4000`. |
| X | App `33611538`, pay-per-use project | Prepaid credits; posts fail at $0 balance. | Deployed API and `http://localhost:4000`. |
| Meta | App `1420111250164816`, Facebook Login for Business | Unpublished. People with an app role only. No business portfolio yet. | Deployed API only. |

Worker secrets belong to a version. `wrangler rollback` to a version older than a secret change removes that secret from the live Worker, while `wrangler secret list` still shows it, because the list reads the latest version. After a rollback, check the active version with `wrangler versions view <id> --json`. To recover, run a normal `wrangler deploy` from a clean tree: it keeps the rolled-back code and inherits secrets from the latest version. Do not use `wrangler secret put` after a rollback, because it starts from the latest version.

Meta's Instagram and Pages use cases do not enable permissions on their own: each permission Narriflow requests must be added under Use cases → Customize, or the login dialog reports it as an invalid scope. Instagram uses the Facebook-login permissions (`instagram_basic`, `instagram_content_publish`), not `instagram_business_*`.

Native binaries, fonts and models are pinned by `apps/media/runtime-lock.json` and checked at build/start. Use `apps/media/images/Dockerfile` with the appropriate profile ignore file. Deploy from an immutable tracked archive; a live checkout changing during Modal upload invalidates that build. [Native CI](../../apps/media/scripts/gates/native-ci.md) runs without host environment files or external network.

YouTube imports run on Modal through the Apify download service (since 2026-11-18): the Worker has `YOUTUBE_FETCH_MODE=proxy` and `YOUTUBE_PROXY_ACCEPTED=true`, and the Modal Secret `narriflow-dev-youtube-fetch` holds `YOUTUBE_FETCH_MODE=proxy` and `APIFY_API_TOKEN` (Apify token "Narriflow dev - YouTube imports (Modal)", expires 2027-02-16; Apify Free plan, $5 monthly credit). See [the YouTube import runbook](youtube-import.md). The laptop fetch agent remains available by switching both settings back to `local` with an allowlisted device session (`bun run fetch:local --session /absolute/private/device-session.json`). Production routes cannot use device execution.

R2 CORS admits the local and deployed web origins, direct PUT and readable ETags. Keep a verified enabled seven-day incomplete-MPU rule, and a rule that expires objects under `pending-uploads/` after 1 day (`PENDING_UPLOADS_PREFIX` in `packages/services/src/brand-ownership.ts`): presigned Brand Profile logos wait there until attached. Application cleanup uses exact admitted keys, reference/hold rechecks and current authority. Never list a bucket and infer unreferenced media from an old execution alone.

The curated music and sound-effect library has its own public bucket, `narriflow-library-dev`, served from `https://pub-2d1f824c186146b8ade40a818acfee53.r2.dev` for development only (r2.dev is rate-limited). Keys match the private copy in `narriflow-dev` (`audio-library/<kind>/<sha256-16>.mp3`); previews play from the public origin and renders still read the private copy. The API reads the origin from `AUDIO_LIBRARY_PUBLIC_ORIGIN` (a plain URL in Wrangler `vars` and `.dev.vars`); without it curated rows fall back to presigned URLs. Production must attach a custom domain to the library bucket and set `AUDIO_LIBRARY_PUBLIC_ORIGIN` to it.

## Restore

Use [the execution restore procedure](execution-restore.md). Only the proved quiesced snapshot can authorize restore. A pre-retirement fixture backup is not that proof. Metadata recovery admits no external deliveries until the explicit redispatch stage. The epoch bump must fence every prior execution before reopening admission.
