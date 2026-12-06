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
2. After reopening, watch the maintenance Workflow for failed retention pages and the project-not-found rate for at least 30 minutes.

## Backup policy

Customer-accessible PITR is limited to seven days. Neon may retain provider backups for up to 30 days; they are not returned to normal processing and age out according to the provider schedule. Retention tombstones and database deletion receipts are removed after 90 days.

## Workspace closure

- An erasure request is handled by deleting the person's Clerk user. There is no operator close command. The next daily run (up to 24 hours) closes every Workspace whose owner User is deleted: `status = closed`, `closedAt`, no memberships or API keys, the name scrubbed, the subscription set to cancel at period end, open uploads sent to the reconciler, validation jobs cancelled, deliveries expired and cancelled, social and Zoom tokens deleted, and every Project's purge started (up to 32 per page, the daily run's page size, all in the same sweep). Phases are `workspace_closure`, `closed_workspace_purges`, `deleted_user_zoom` and `deleted_user_analytics` in the daily maintenance run.
- Check a closure on dev: the Workspace row is `closed`, `Project.purgeStartedAt` is set for each Project, Stripe shows `cancel_at_period_end` on the subscription, and no `SocialAccount` or `ZoomConnection` keeps a token. A delivery body's cleanup runs about two minutes after its delivery is expired.
- Tell the requester that the social platforms may still list Narriflow as an authorized app: Narriflow does not call the social platforms' revoke endpoints, it destroys its own copy of the tokens. It does ask Zoom to revoke the access token, once, best effort after the commit; a failure is logged as `zoom_provider_revoke_failed` and the tokens are destroyed anyway. Library files and a completion confirmation are not part of this step yet, so do not report the erasure complete.
- Restore: the selections are "owner User is deleted" and "Workspace is closed", so a restored database closes the same Workspaces again on the next daily run without help.
- Migration `20261206040000_workspace_closure` adds the `closed` status, `Workspace.closedAt` and an index on `ProgramAnalyticsEvent.actorUserId`. Apply it before deploying code that uses it.
