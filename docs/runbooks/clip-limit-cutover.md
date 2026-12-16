# Clip limit and clip lengths cutover

Migration `20261215010000_clip_limit_and_length_ranges` replaces the clip count, the length preset and the five duration fields with `maxClips` (null is Auto) and `clipLengthRanges`. The old columns are dropped in the same migration, so the old Worker cannot read a Content Pack after it, and the new Worker cannot read one before it. Migrate and deploy inside one fence.

Migration `20261215020000_workflow_run_selection_summary` goes out in the same fence. It adds the nullable `WorkflowRun.selectionSummary` column, which the new Worker writes when a run finishes, and converts nothing: earlier runs have no summary.

Migration `20261215030000_spare_moments` goes out in the same fence too. It adds the empty `SpareMoment` table and converts nothing. The new Worker writes it when a run installs its clips and reads it when clips are listed, so apply it before the API opens.

Migration `20261215040000_project_purge_inventory` goes out in the same fence as well. It adds the nullable `Project.purgeInventoryCompletedAt` column and converts nothing. The new Worker deletes a Project only after its purge has set it. A purge that started before the migration has no such proof and might never finish, so none may be running: see "Running project purges".

Operation Status, completion callbacks and Finishing now read a generation's clips from its summary. A generation that found its clips before the cutover therefore reports no clip IDs, and its project shows no result notes. Its clips, renders and exports stay as they are. Finishing that has not picked its clips yet would skip such a generation: see "Finishing that has not picked its clips".

## What the migration converts

| Stored copy | Handling |
|---|---|
| `ContentPack` columns (drafts, committed and run-bound packs) | Converted |
| `Recipe.contentPack` | Converted. `revision`, `contentRevision` and Standing Grants do not change |
| `UploadSession.generationSettings.contentPack` | Converted |
| `OperationReceipt.result.contentPack` for `create_recipe` and `duplicate_recipe` | Converted |
| `AutopilotRule.executionInput`, `ZoomWebhookJob.executionTarget` | Not converted: immutable and hashed. Drained below |
| Selection capsules and results in R2 | Not converted. Capsule version 4 refuses every older one. Drained below |
| `OperationReceipt.fingerprint`, `UploadSession.immutableInputFingerprint` | Not converted. See "Old request keys" |
| Signed MCP upload intents | Not stored. They expire within 10 minutes |
| Browser caches in `sessionStorage` | New version key. An old entry is dropped, and the server's converted draft is used |

`under_30s` stays `under_30s`, `30_to_60s` becomes `30_to_59s`, `60_to_120s` becomes `60_to_89s` and `90s_to_3m`, and `120_to_180s` becomes `90s_to_3m`. Everything else, including durations moved by hand, becomes `auto`. Every `maxClips` starts as Auto.

## Query: must return zero rows

Read only. Run it against the confirmed shared database after the fence is in place, and again just before migrating. The migration repeats the same checks under the execution lock and fails without changing anything if a row appeared in between. A Recipe save or upload the old Worker accepted before the fence either lands before the conversion and is converted, or is refused by a constraint the migration adds.

```sql
SELECT CASE WHEN "errorCode" = 'execution_restore_selection_pending' THEN 'restore_pending_selection' ELSE 'selection_run' END AS "blocker",
       "id"::text AS "id", "status"::text AS "status", "createdAt"
FROM "WorkflowRun"
WHERE "stage" = 'moment_detection' AND "status" NOT IN ('completed', 'partial', 'failed', 'cancelled')
UNION ALL
SELECT 'selection_window', "id"::text, "status"::text, "createdAt"
FROM "ClipSelectionWindow"
WHERE "status" IN ('queued', 'running')
UNION ALL
SELECT 'upload_session', "id"::text, "status"::text, "createdAt"
FROM "UploadSession"
WHERE "status" IN ('initiating', 'uploading', 'finalizing', 'reconciling', 'compensating')
UNION ALL
SELECT 'autopilot_cycle', "id"::text, "status"::text, "createdAt"
FROM "AutopilotRule"
WHERE "executionInput" IS NOT NULL
UNION ALL
SELECT 'zoom_recording', "id"::text, "status"::text, "createdAt"
FROM "ZoomWebhookJob"
WHERE "status" IN ('queued', 'running') AND "executionTarget" ->> 'kind' = 'recording'
ORDER BY "blocker", "createdAt";
```

To clear a row, reopen the old Worker and let the work finish:

- **Selection run or window:** let it finish. The product has no way to cancel a run.
- **Restore-pending selection:** finish the restore on the old code ([execution restore](execution-restore.md)).
- **Upload session:** finish or cancel the upload. An abandoned one ends at its expiry.
- **Autopilot cycle:** pause the rule. That clears the frozen cycle. Resume it after the cutover.
- **Zoom recording:** let it import. A recording waiting on a paused rule needs the rule resumed first, or the rule deleted.

## Running project purges: must return zero rows

The migration does not check these rows. Run the query with the first one, after the fence and again just before migrating.

```sql
SELECT "id"::text AS "id", "purgeStartedAt" FROM "Project" WHERE "purgeStartedAt" IS NOT NULL ORDER BY "purgeStartedAt";
```

Any row stops the rollout. Let the old Worker finish the purge. If one does not finish, find the file it waits for (an open `MediaCleanupObligation` of that project) and fix that first. The shared database had none on 2026-12-15.

## Finishing that has not picked its clips

These rows do not block the migration, and the migration does not check them. On the new Worker each one that reaches clip selection ends as `skipped` with the reason `no_clips`. Run the query before the migration: after it, newer runs match too. Let them finish on the old Worker before the fence, or accept the skip.

```sql
SELECT finishing."id"::text AS "id", finishing."state", finishing."createdAt"
FROM "GenerationFinishing" finishing
JOIN "WorkflowRun" origin ON origin."id" = finishing."originRunId"
JOIN "WorkflowRun" detection ON detection."projectId" = origin."projectId"
  AND detection."stage" = 'moment_detection'
  AND detection."idempotencyKey" = origin."idempotencyKey" || '__moment_detection'
  AND detection."contentPackId" IS NOT DISTINCT FROM origin."contentPackId"
WHERE finishing."state" IN ('waiting', 'due', 'running') AND finishing."picks" IS NULL AND detection."status" = 'completed'
ORDER BY finishing."createdAt";
```

## Steps

1. Stop new work, local APIs and scripts that use the shared database. Let running work finish. Wait 10 minutes after the last MCP upload tool call.
2. Fence the deployed revision and check `GET ${API_ORIGIN}/api/health`, as in steps 2 to 4 of the [transcript selection hash rollout](transcript-selection-hash-rollout.md).
3. Run both queries that must return zero rows. Any row stops the rollout: redeploy the old revision `open`, clear it, and start again.
4. Apply the four migrations: `bun run --cwd packages/db prisma:migrate:deploy`. If the first one stops on a blocker, or with `could not obtain lock`, it changed nothing. Let the save or the work end, mark it with `bunx prisma migrate resolve --rolled-back 20261215010000_clip_limit_and_length_ranges` in `packages/db`, and run the command again.
5. Deploy the new revision fenced. Deploy web from the same revision, then open the API. The API refuses the old fields from an open tab or an old MCP upload card, and saves nothing: reload the tab, or ask the assistant for a new upload card.
6. Update the published Zapier and Make apps and any running copy of the n8n template. They send the old fields until then, and the API refuses them.
7. Smoke test: open a Recipe that had a length preset and check its lengths, then run one import to finished clips. Give a long video a clip limit of 1: `GET /api/projects/:id/spare-moments` should list the moments past the limit.

A database restored from a snapshot taken before these migrations needs the same query and migrations before the new Worker opens on it.

## Old request keys

Request fingerprints keep the old body. A retry of a pre-cutover idempotency key with a new-shape body gets a conflict and starts nothing. That is intended. Use a new key for new work. Known upload sessions still resume by their session ID, and requests that name only a Recipe ID still replay.

## Capsule version 7 (a search for each chapter length)

This release has no migration, but the new Worker refuses a version 6 capsule, so a run left in the middle cannot go on. The same steps fit any release that raises the capsule version without a migration. A fenced Worker answers executors and Workflows with a refusal, so work cannot finish behind the fence: settle it first.

1. Stop new work and other writers, local APIs included. Let the old revision finish everything while it is open: imports, transcription, selection (caption-only runs too), renders and publication attempts. Never send an uncertain post again to test it.
2. Run the query below. Any row means work is left: wait, or let the old revision finish it, and run it again.
3. Fence the old revision and confirm `/api/health`. Run the query again. If a row appeared, reopen the old revision and go back to step 1. Scan the Workflows as in step 4 of the [transcript selection hash rollout](transcript-selection-hash-rollout.md).
4. If the release changes the Modal media app, deploy it now. If an image was rebuilt, set the fingerprint secrets (`apps/media/README.md`, "Image verification").
5. Deploy the new Worker and its Workflows fenced. Through the API origin, check that `/api/health` shows the new version and `fenced` on every request. Deploy web from the same revision and check that its live build is that commit and calls this API origin. Then open the API, and check the health again. Reload open tabs.
6. If the release offers a new length, update the published Zapier and Make apps. They only lack it until then.

```sql
SELECT 'ingest_job' AS "blocker", "id"::text AS "id", "status"::text AS "status", "createdAt" FROM "IngestJob" WHERE "status" IN ('queued', 'running')
UNION ALL
SELECT 'workflow_run ' || "stage"::text, "id"::text, "status"::text, "createdAt" FROM "WorkflowRun" WHERE "status" NOT IN ('completed', 'partial', 'failed', 'cancelled')
UNION ALL
SELECT 'selection_window', "id"::text, "status"::text, "createdAt" FROM "ClipSelectionWindow" WHERE "status" IN ('queued', 'running')
UNION ALL
SELECT 'upload_session', "id"::text, "status"::text, "createdAt" FROM "UploadSession" WHERE "status" IN ('initiating', 'uploading', 'finalizing', 'reconciling', 'compensating')
UNION ALL
SELECT 'social_post', "id"::text, "status"::text, "createdAt" FROM "SocialPost" WHERE "status" IN ('preparing_video', 'publishing', 'processing', 'reconciling')
UNION ALL
SELECT 'dispatch', "id"::text, 'undelivered', "createdAt" FROM "ExecutionDispatch" WHERE "acknowledgedAt" IS NULL AND "deadLetteredAt" IS NULL
ORDER BY "blocker", "createdAt";
```

Summaries written by the new Worker carry `emptyLengths`, which the version 6 Worker refuses to read: after a step back, the project page and Operation Status fail for runs that finished on version 7. Going back needs the same steps, and those summaries need the key removed (`"selectionSummary" - 'emptyLengths'`).
