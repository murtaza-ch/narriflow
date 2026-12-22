# Transcript selection hash rollout

Migration `20261211200000_transcript_selection_content_hash` adds the generated column `Transcript.selectionContentHash`. From this migration on, clip selection compares that column and no longer hashes the whole transcript in the Worker. Selection windows frozen by an older Worker carry a JavaScript digest the new code never reproduces. A parent run would then wait forever, holding Workspace processing capacity, or execution restore would halt on it.

The migration protects against that in two parts:

- **Drain check.** Under an EXCLUSIVE lock on `ExecutionEpoch`, it refuses to apply while any dispatch is undelivered, any ingest job or Workflow Run is unfinished, or any selection window is live. That excludes old-digest windows that already exist.
- **Insert trigger.** `ClipSelectionWindow_transcript_current` refuses any later window whose `transcriptContentHash` is not the transcript's current `selectionContentHash`. An old invocation that outlives the fence therefore fails its own insert instead of freezing an old digest. It does not depend on timing.

The remaining overlap risk is narrow. An old invocation still running after the new Worker opens could compare a new window with its JavaScript digest and cancel it as superseded. That run then fails cleanly, and the user can generate again. Workspace capacity is released when the new finalizer commits the parent as failed. If the wake that would do so runs on the old revision, the next hourly recovery sweep on the new revision wakes the parent again. A parent whose old proposer insert was refused is handled the same way: it stages fresh windows on the new revision. Either case can delay a run by up to an hour during the rollout. Fencing the old revision first keeps that window short.

Run every Wrangler command from `apps/api` in a clean archive of the revision being deployed, so it uses that `wrangler.jsonc` (Worker `narriflow-api-dev`).

## Steps

1. **Settle work while still open.** Let in-flight imports, selections, renders and provider callbacks finish, or cancel them in the product. Start nothing new. Do not run execution restore or Workflow restarts during the rollout.
2. **Stop other writers.** Stop local APIs (`apps/api` dev servers have their own database connection), scripts and operator tools that use the shared database. Pause the Healthchecks.io cron check, because a fenced Cron sends no heartbeat (see [alerting](alerting.md)).
3. **Fence the old revision.** Redeploy the currently deployed revision with `bunx wrangler deploy --var ADMISSION_STATE:fenced`. Repeat uncached `GET ${API_ORIGIN}/api/health` until it returns `admissionState: "fenced"` with that version.
4. **Scan Workflows.** For each of `narriflow-import-dev`, `narriflow-render-dev` and `narriflow-operation-dev`, read `bunx wrangler workflows instances list <name> --json`, raising `--page` until the listing is exhausted. A failed listing stops the rollout. Import and render instances must all be `errored`, `terminated` or `complete`. The operation Workflow always holds long-lived event waiters: `waiting` or `running` instances whose only step after `command-0-1` is `wait-0-1`, with a wait `until` up to 30 days out (on 2026-12-12 there were about 1,170 of them). These are normal, and the scan cannot clear them. They act only on a wake, and wakes come from dispatch delivery, which the fence stops and the drain check requires to be empty. If one wakes on old code, the insert trigger refuses its window. Stop only on an instance that is mid-step on anything other than `wait-0-1`.
5. **Migrate with the fence in place:** `bun run --cwd packages/db prisma:migrate:deploy`, against the same confirmed database as every check here.
   - **If the drain check raises:** confirm that neither the column nor the functions `narriflow_utf8_sha256` and `protect_clip_selection_window_transcript` exist. Then run `bunx prisma migrate resolve --rolled-back 20261211200000_transcript_selection_content_hash` from `packages/db`. Redeploy the old revision `open`, settle the reported work, and start again from step 1.
6. **Deploy the new revision** from its clean archive: first with `--var ADMISSION_STATE:fenced`, then as committed (`open`). Confirm each through `/api/health`. Resume the Healthchecks.io check. Restart local APIs only on the new revision.
7. **Smoke test.** Run one fresh import. Its `moment_detection` Workflow Run must complete and create the `clip_rendering` run. Its selection windows' `transcriptContentHash` must equal the transcript's `selectionContentHash`.
