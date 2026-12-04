# 33 - An export whose project has no source is refused at once

**What to build:** Creating or retrying an export for a project with no usable source video fails at once with `source_unavailable` and the message "Import this video again to export it." It no longer queues a render that waits 45 minutes for its deadline.

**Blocked by:** None. (Touches the same `create` method as 32. Land them in sequence.)

**Status:** done

## Evidence (measured 2026-12-05, dev)
- 8 of 14 ready projects (created 2026-10-04..10-27, before the cutover) have no committed `source_video` ExecutionArtifact.
- The Xiaomi export on one of them was admitted, then failed at 22:56:19 with `operation_deadline_exceeded`, 45 minutes after admission.
- Cause: `ClipPreparationService.inputForGroupIdentity` (`packages/services/src/clip-preparation.ts` ~L243) throws the generic retryable `clip_preparation_input_invalid` when `liveSourceOf` returns null. The Workflow step retries until the group deadline watchdog fails it.

## Model
- One predicate decides whether a source is live. Export a small read from `clip-preparation.ts`, e.g. `projectHasLiveSource(db, projectId): Promise<boolean>`. It loads the project's source fields and the `ExecutionArtifact` row for its `sourceStorageKey`, then returns `liveSourceOf(...) !== null`. Do not copy the rule.
  - Check that importing it into `clip-export.service.ts` keeps the Worker bundle narrow (`build:worker`).
- `ClipExportService.create` `prepare`: if the project's source is not live, throw `new ClipExportError("source_unavailable", "Import this video again to export it.")`. No row and no receipt are written.
- `retryFailedExport`: the same check before re-queueing.
- Add `source_unavailable: "unprocessable"` to `clipExportFailureCatalog`. Confirm the API maps it like the other `unprocessable` codes, and update the OpenAPI document if the error enum is listed there (`openapi:check`).
- The Studio export UI shows the error message. Confirm the message reaches the user. No new UI.
- Out of scope, on purpose:
  - Failing an already-queued group early in the render driver. With the admission check in place, the only remaining path is a source removed in the milliseconds between admission and preparation. The group deadline still settles that case.
  - The captioned-video admission path. It runs right after ingest, when the source exists.

## Acceptance
- [x] Unit tests for `projectHasLiveSource`: committed `source_video` matching size, binding and probe → true. Each of these → false: missing artifact, wrong role, uncommitted, size mismatch, binding project or revision mismatch.
- [x] Unit test: `create` on a sourceless project throws `source_unavailable` and writes nothing.
- [x] Unit test: `retryFailed` on a sourceless project throws `source_unavailable`.
- [x] Gates as in ticket 32.

## Comments

2026-12-05, implemented (uncommitted; tests in `packages/services/src/clip-preparation-live-source.test.ts` and `clip-export-repeat.test.ts`):
- `projectHasLiveSource(db, projectId)` in `clip-preparation.ts` reads the project's source fields and the artifact for its `sourceStorageKey`, and returns `liveSourceOf(...) !== null`. The rule is not copied.
- `ClipExportService.create` `prepare` and `retryFailedExport` (before re-queueing, after the "nothing failed" re-handoff branch) throw `ClipExportError("source_unavailable", "Import this video again to export it.")`. `create` throws before any transaction, so no row and no receipt is written.
- `source_unavailable: "unprocessable"` is in `clipExportFailureCatalog`, so REST and the Studio route answer 422 with `error: "source_unavailable"` and the message. Error codes are not enumerated in the OpenAPI document (`openapi:check` passes unchanged).
- Studio: `source_unavailable` added to `STUDIO_EXPORT_REFUSAL_CODES` in `studio-shell.tsx`, so the toast shows the server message instead of "The render couldn't be queued".
- Worker bundle: `build:worker` import audit passed (`passed: true`, no forbidden packages).
- Gates: lint (only `.scratch/**` and landing/home CSS diagnostics from files not touched here; none in changed files), typecheck 18/18, inventory 0 problems, openapi:check matches 32 operations, build:worker passed. `bun run test` result recorded in the final report.
