# 32 - Asking again for a failed export queues it again

**What to build:** When a create-export request matches an existing export for the same clip and fingerprint (same revision, formats, resolution and watermark) whose variants failed, the request re-queues that export's failed variants. It does not return the failed row unchanged.

**Blocked by:** None.

**Status:** done

## Evidence (measured 2026-12-05, dev)
- `ClipExport @@unique([clipId, fingerprint])`. `upsertClipExport` (`packages/services/src/clip-export.service.ts` ~L320) uses `update: {}`, so a repeat request returns the failed row with `reused: true`.
- `findCoveringInFlightExport` only covers queued/rendering exports. So in the Studio, REST and MCP, "Export" on a clip whose identical export failed returns the failure straight away and nothing renders. Only the separate retry route (`retryFailed`) recovers it. REST and MCP have no retry, so integrations can never recover that export.

## Model
- In `create`'s `mutate` (~L816), after `findCoveringInFlightExport ?? upsertClipExport`: if the row came back reused and has at least one `failed` variant and no `pending`/`rendering` variant, re-queue its failed variants in the same transaction.
- Re-queue through the same code path as the manual retry. Extract the body of `WorkflowRunLifecycle.retryFailedClipExport` (`packages/services/src/workflow-run-lifecycle.ts` ~L878) into a `...WithinTransaction(tx, input)` method. The existing method becomes a thin transaction wrapper over it, so there is one reset/admit/dispatch implementation.
  - `create` already took the admission lock (`lockRenderAdmissionWithinTransaction`) and checked admission is open. Do not take a lock twice in a way that breaks lock order. Read both lock helpers and say in a comment why the order is safe.
- The plan and scene checks are already covered: `create`'s `prepare` ran `assertClipExportDocumentAllowed` and `assertSceneExportAvailability` on the current document at this same revision, and the fingerprint includes the revision.
- Do not call `handoffClipExportWithinTransaction` a second time if the retry path already dispatched. Read both and pick the one correct sequence.
- The receipt value is read after the re-queue (`currentExport`), so it records the queued state. `reused` stays `true`.
- A completed export is unchanged (still returned as reused). A partly failed export (some variants ready, some failed) re-queues only the failed ones, as a manual retry does.
- No new routes, MCP tools or schema changes.

## Acceptance
- [x] Unit test (fakes, no PostgreSQL): a create that lands on a failed identical export re-queues it. The retry-count expectation is checked, the failed variants go back to pending, and the snapshot comes back queued with `reused: true`.
- [x] Unit test: a completed identical export is still returned as reused, with no re-queue.
- [x] Unit test: an export that is in flight is still the covering export, with no re-queue.
- [x] The manual retry route behaves as before: existing retry tests stay green.
- [x] Gates: `bun run lint`, `bun run typecheck`, `bun run test`, `bun run --cwd apps/api test:inventory`, `bun run --cwd apps/api openapi:check`, `bun run --cwd apps/api build:worker`. No PostgreSQL gates (owner ban).

## Comments

2026-12-05, implemented (uncommitted, tests in `packages/services/src/clip-export-repeat.test.ts`):
- `WorkflowRunLifecycle.retryFailedClipExport` is now a thin `transaction` wrapper over the new public `retryFailedClipExportWithinTransaction(tx, input)`. The body is unchanged, so there is one reset/admit/dispatch implementation.
- Lock order: `create` takes epoch (FOR SHARE) -> workspace usage -> project advisory lock -> Project row -> Clip row. The retry body re-reads the epoch (a shared lock held by this transaction) and re-takes the project advisory lock (`pg_advisory_xact_lock` is re-entrant for the same session). It takes no Clip, Project or usage lock and nothing in a new order. `handoffClipExportWithinTransaction` already re-enters the same locks after the Clip lock, so this adds no new pattern. The comment sits on `retryFailedClipExportWithinTransaction`.
- Handoff vs dispatch: the retry admits or joins a run, sets `export.workflowRunId` and dispatches it. Calling the handoff after it would adopt the pending renders into the run (retryCount != 0 branch), which a manual retry never does. So `create` runs the retry when the reused row (upsert path only) has a failed variant and no pending/rendering one, and calls the handoff only when the retry did not run or found nothing eligible (returns false).
- `reused` stays `true`; the receipt value is read after the re-queue.
- Gates: see ticket 33 comment (same run).
