# Project-retention restore runbook

Use this after restoring the application Postgres database to an earlier point in time. The general restore order (fence, attest, begin, redispatch, resume) is [the execution restore procedure](execution-restore.md); this page covers only what project retention adds. Do not reopen intake until the redispatch receipts and platform checks in that procedure pass.

## What survives a restore

- Project purge is a durable, Workflow-driven page chain (`packages/services/src/project-retention-execution.ts`). A restored Project whose `expiresAt` has passed is purged again by the `redispatch_retention` restore phase and the daily retention schedule.
- When a Project is purged, a content-free deletion receipt is written to R2 at `retention-receipts/v1/<sha256(projectId)>.json` and recorded in `ProjectDeletionReceipt`. These tombstones are the only record of a deletion that happened after the restored snapshot.

## Known gap

The earlier `retention:replay-tombstones` command belonged to the retired worker and has no replacement in this repository. Nothing reads the R2 tombstones back into a restored database. A Project deleted after the snapshot reappears until a person deletes it again. Until a replay exists, treat this as a manual check before reopening intake:

1. List the R2 `retention-receipts/v1/` prefix (read only; never alter it).
2. Hash each restored Project ID with SHA-256 and compare against the listed receipt names.
3. For any match that still exists in `Project`, delete it through the normal user-delete path so storage and rows are purged again.

## Verification

1. Confirm no Project whose SHA-256 ID hash appears in an unexpired tombstone exists in `Project`.
2. After reopening, watch the Worker logs for failed retention pages (`workflow_command_failed`, `wake_message_dead_lettered`) and the project-not-found rate for at least 30 minutes.

## Backup policy

Customer-accessible PITR is limited to seven days. Neon may retain provider backups for up to 30 days; they are not returned to normal processing and age out according to the provider schedule. Retention tombstones and database deletion receipts are removed after 90 days.

## Workspace closure

- An erasure request is handled by deleting the person's Clerk user. There is no operator close command. The next daily run (up to 24 hours) closes every Workspace whose owner User is deleted: `status = closed`, `closedAt`, no memberships or API keys, the name scrubbed, the subscription set to cancel at period end, open uploads sent to the reconciler, validation jobs cancelled, deliveries expired and cancelled, social and Zoom tokens deleted, and every Project's purge started (up to 32 per page, the daily run's page size, all in the same sweep). Phases are `workspace_closure`, `closed_workspace_purges`, `closure_inventory`, `deleted_user_zoom` and `deleted_user_analytics` in the daily maintenance run.
- Check a closure on dev: the Workspace row is `closed`, `Project.purgeStartedAt` is set for each Project, Stripe shows `cancel_at_period_end` on the subscription, and no `SocialAccount` or `ZoomConnection` keeps a token. A delivery body's cleanup runs about two minutes after its delivery is expired.
- Tell the requester that the social platforms may still list Narriflow as an authorized app: Narriflow does not call the social platforms' revoke endpoints, it destroys its own copy of the tokens. It does ask Zoom to revoke the access token, once, best effort after the commit; a failure is logged as `zoom_provider_revoke_failed` and the tokens are destroyed anyway.
- Completion is automatic. Once the Workspace has no Projects and `closedAt` is at least two hours old, the daily `closure_inventory` phase starts one run per closed Workspace. Each run deletes the keyless rows, makes sure every key an upload session, font, visual asset, audio row, validation job, RSS probe, delivery or the avatar names has a cleanup obligation (waking an open one), deletes each row once all its keys are confirmed deleted, lists the owner's prefixes (`workspaces/<id>/`, `notifications/<id>/`, the owner's pending-logo prefix, and for a personal Workspace `visual-assets/`, `brand-fonts/` and `brand-logos/` of the owner) one page per maintenance step, with its progress in `WorkspaceClosureListing`, and admits an obligation for every object found, then sets `Workspace.closureCompletedAt` when nothing is left, a fresh listing of every prefix is empty and the subscription will not renew. Nothing is deleted by hand. Expect about 3 daily runs after the Clerk deletion when nothing is stuck.
- Answer "is it done" only from the database. An erasure is done when every Workspace the person owned has `closureCompletedAt`, no `ZoomConnection` row has their `userId`, and no `ProgramAnalyticsEvent` row has them as `actorUserId`. Record that in the request log before telling the person.
- If `closureCompletedAt` stays empty, read the `workspace_closure_waiting` log for the Workspace: `remaining` names the inventory kinds still holding rows. A `reason` comes from the listing: `listing_failed` (the run stopped; the next one starts again), `prefix_not_empty` (the check still found objects, usually ones whose obligations are still running) or `listed_key_already_deleted` (see `workspace_closure_listed_key_already_deleted`: an object listed after its delete was confirmed, which an operator deletes by hand). A row that keeps waiting has an obligation that storage will not confirm; it retries by itself (find it by the row's key in `MediaCleanupObligation`).
- Three cases need an operator. `workspace_closure_past_due_subscription`: void the open Stripe invoice, because the cancel flag stops only the next renewal. A renewal charged in the hour before reconciliation set the flag: refund it by hand. `workspace_closure_listed_key_already_deleted`: an object was written again after its delete was confirmed, and a completed obligation is never reopened, so delete the listed object by hand in R2; the Workspace finishes on the next run.
- Until a Workspace finishes, the 30-day retirement pages (`validation_rows`, `probe_rows`, `retention_deliveries`, `retention_uploads`) skip the rows of any Workspace whose owner is deleted, so a failing delete keeps its row and blocks completion instead of disappearing.
- Restore: the selections are "owner User is deleted" and "Workspace is closed", so a restored database closes the same Workspaces again on the next daily run. A User whom Clerk deleted after the snapshot comes back live, though. Before reopening intake, run `DIRECT_URL=… CLERK_SECRET_KEY=… CLERK_PUBLISHABLE_KEY=… bun run --cwd packages/auth clerk:replay-deletions` to list the live Users Clerk no longer has, then again with `-- --apply` to repeat the identity erasure for each. The daily pages then close their Workspaces again.
- Migration `20261206040000_workspace_closure` adds the `closed` status, `Workspace.closedAt` and an index on `ProgramAnalyticsEvent.actorUserId`. Migration `20261207010000_workspace_closure_completion` adds `Workspace.closureCompletedAt`. Apply each before deploying code that uses it.
