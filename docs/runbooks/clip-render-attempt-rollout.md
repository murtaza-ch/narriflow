# Clip Render Attempt deployment and recovery

Clip Render Attempt is the render execution path. It runs in the Modal `clip_media` Function (`apps/media/modal_app.py`), which also prepares clips so a render can take over the warm container, reached through a signed executor-control acquisition. The Render Run Workflow waits without a lease or a container; there is no worker pool to start or drain.

Narriflow is pre-production. Deploy the API Worker, services and media image from the same revision after applying migrations.

## Deployment

1. Close admission (`ADMISSION_STATE`) and wait for active render attempts to settle or lose their leases.
2. Apply the complete migration chain with `bun --cwd packages/db run prisma:migrate:deploy`, then regenerate the client with `bun --cwd packages/db run prisma:generate`.
3. Verify the adapters and Workflow Run lifecycle:

   ```sh
   bun test apps/media/src/render-config.test.ts apps/media/src/worker-process.test.ts apps/media/src/render-runtime-adapters.test.ts apps/media/src/render-diagnostic-adapter.test.ts apps/media/src/composition-ffmpeg-adapter.test.ts packages/services/src/r2-storage.test.ts
   bun run test:workflow:db
   ```

   For the R2 contract test, configure R2 credentials and an isolated prefix:

   ```sh
   R2_CONTRACT_TEST_PREFIX=tests/narriflow-render bun --env-file=apps/api/.dev.vars test packages/services/src/r2-storage.test.ts
   ```

   This creates and removes UUID-scoped objects below the test prefix.
4. Deploy the media image from an immutable tracked archive and run `verify_render_runtime` (see [the media README](../../apps/media/README.md)). Compare golden output with the [render verification runbook](render-hardening.md); local macOS parity does not establish Linux parity.
5. Reopen admission. `render-config.ts` validates render settings at start; `WORKER_STORAGE_TIMEOUT_MS` bounds each render storage operation.
6. Verify optional assets present, absent, corrupt, expired, and unavailable. Cover vertical and horizontal talking-head footage, Screen/PiP, Split, Fit, and audio-only inputs with fresh and unavailable analysis. Use the [composition operations guide](clip-composition-plan-rollout.md) for shared preview/export checks.
7. Observe representative `completed`, `partial`, `requeued`, and `failed` runs. Workflow Events with `notificationRequired = true AND notificationDeliveredAt IS NULL` must drain independently of render state. Inspect `workflow_attempt_lost`, cleanup, follow-up, and reconciliation diagnostics.

## Pause and recovery

1. Close admission and let active leases settle or expire before replacing the media image or Worker.
2. Keep admission closed while diagnosing render failures.
3. Preserve Render Work Sets, attempt-unique objects, and committed Workflow Events. Keep the event dispatcher available until notification-required events have delivery acknowledgements.
4. Fix and verify the current implementation, then reopen. Do not restore obsolete render helpers, compatibility readers, or a second renderer. If a local fixture uses an obsolete shape, reset that fixture with processes stopped.

## Modal logs and container retirement

Every line an executor writes (`apps/media/python/narriflow_media/log_context.py`) carries `dispatchId`, `subjectKind`, `subjectId` (the render group or preparation ID) and `functionName`. Search Modal logs for a `dispatchId` to find a job's lines. A storage request or a loopback helper that finishes after its invocation ended keeps the IDs of the invocation that started it. Lines never carry the attempt token, because executors present it to take ownership.

`native_execution_cancelled` is written when a command reply or a failed exchange stops live work. `action` names the command (`renew`, `process-start`, `authority`, `commit-artifact`, `progress`, `source-read`, `transfer` or `permission`), and `replyDisposition` gives the API's reply, such as `superseded` or `completed`. `authority` is the check a running render or dubbing child makes before each step. Its retries follow the current lease, so a renewal that lands while the check is on the wire keeps the work going. The first local cause gets one line. Every reply that ends the work gets its own line, and `late: true` marks one that arrived after something else had already stopped the work, such as a `renew` answered while the invocation was closing. The suspected cause of most cancellations is a race at the end of a job: a `renew` that is answered `completed` or `superseded` just after the job's last commit. Before calling a cancellation harmless, check that its time matches that commit.

A `clip_media` container takes no further input only when its result carries `transportFault: true`. Replies with status 400 or above are judged by their status alone, so an error body cut short is still an answer. A storage body still arriving when its request deadline passes counts as a network failure and is retried on a new connection. The place that saw the failure records it: the session, for a control command that got no HTTP answer on any attempt, and the storage operation, for a part, single PUT, ranged read or work-package read that got no HTTP answer on any attempt. An error code alone never retires a container. A refusal (403, 429), a 5xx from a busy API or storage, an expired grant, a lost lease and an ordinary failure all keep the warm container. The flag is read after the renewal thread has joined, so a renewal that fails during teardown still counts.

Executors reuse kept-alive HTTPS connections per container (`http_pool.py`). A connection goes back to the pool only after a complete reply below status 400. Every retry after a failure opens a new connection instead of taking another idle one. Storage error replies are returned by status without reading their body, so a short range that gets a 403 still refreshes its grant. A scoped read that gets only busy replies (408, 429, 5xx) on every attempt fails that read with `execution_source_unavailable`. It does not cancel the other reads of the same job; only a proven source change does.

An output of 16 MiB or less goes up as one create-only PUT (`upload-put`); larger outputs and source pins use multipart. A 412 on that PUT means an object is already at the key, usually our own after a lost reply. The executor then calls `upload-complete`, and the API HEADs the object and accepts it only with the planned length, type and SHA-256. A mismatch is answered `storage_object_mismatch` and the job ends unconfirmed. When every PUT attempt failed and one of them got no definite answer (none, 408 or any 5xx), the executor makes the same read-back once. An exact object completes the upload. An empty key (`storage_object_missing`, 404, sent only after the API rechecked authority) leaves the original storage failure and keeps the session running; any other refusal, such as another object (409) or lost authority, stops it. A job whose last exchange was a `commit-artifact` answered with a terminal render-group outcome (`completed`, `partial`, `failed`, `superseded`) skips the trailing `read-disposition`; `queued`, anything else, any later exchange including a renewal still on the wire, or a session a later reply stopped (such as a renewal answered `superseded`) still reads it. `upload-abort` on a single PUT is refused with `storage_completion_unconfirmed`; the key stays under its cleanup obligation. Before the first deploy with this path, check once on the shared bucket that a small output commits: commit needs the R2 binding's `head()` to return the SHA-256 that the S3 PUT stored. If every small output fails `commit-artifact` as `artifact_invalid`, that checksum is missing. The expected effect, about 6 control commands per small-output execution instead of about 12 and an upload median under 8 s instead of 19 s, is not measured yet.

## Recovery drills

- **Abandoned attempt:** stop one `clip_media` render call after claim, let the
  Workflow Run lease expire, and confirm the maintenance chain
  (`redispatch_groups`) or the Workflow's own wake starts a new Workflow Attempt
  that resumes only retryable/interrupted variants.
- **Notification handoff:** fail the notification handoff after terminal event
  commit, run the Workflow Event dispatcher again, and confirm the send-once
  ledger is reused before `notificationDeliveredAt` is recorded.
- **Follow-up replay:** create a late pending variant, replay terminal
  settlement, and confirm only the `drain-<completed-run-id>` Workflow Run
  exists.
- **Orphaned objects:** attempt-unique render objects are removed through exact-key
  Media Cleanup obligations, with reference and hold rechecks. Never list a
  bucket and infer unreferenced media. Inspect the `MediaCleanupObligation`
  rows for the project; leave referenced and young objects alone.
