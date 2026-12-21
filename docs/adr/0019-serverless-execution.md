# Postgres owns execution; Workflows schedules it

**Status:** accepted design, 2026-10-31. Deployment requires the single integrated cutover in [the specification](../../.scratch/serverless-cutover/spec.md). Contract acceptance does not authorize an incomplete runtime cutover.

Narriflow replaces always-on API and worker processes with a Cloudflare Worker, durable Workflows and short-lived Modal media functions. Postgres remains the only authority for admission, credits, domain attempts, ownership, publication and settlement. The browser remains an API client. The laptop can execute development YouTube acquisition through an outbound connection; it has the same narrow executor authority as Modal and no database credential.

## Scheduling and domain authority

A domain transition inserts its Execution Dispatch obligations in the same transaction. A dispatch records destination kind, subject kind and ID, subject generation, deployment epoch, immutable input hash, deterministic delivery key, due and next-delivery times, delivery ownership, acknowledgement and bounded failure facts. It contains references only. Workflow Event remains Project progress/history; Workspace Event remains the integration feed. Neither event log is repurposed as a scheduler ledger.

Destination kinds are `import_pipeline`, `render_run`, `operation_driver`, `maintenance`, `project_progress`, `local_fetch` and `modal_execution`. The destination is separate from the domain subject and the command action. Worker entrypoints and Workflow steps resolve a fresh scoped Prisma client through uncached Hyperdrive, inject it, then close it in `finally`. No connection, transaction or claim crosses a durable sleep. Static health and Durable Object keepalives open no database connection.

After commit, delivery confirms registration using an instance ID derived from epoch, kind, subject and generation, hashed to at most 100 characters. Confirmed creation or confirmed existence acknowledges registration. Ambiguous delivery remains unacknowledged and replays the same key. Acceptance returns only after registration is confirmed; a retryable response retains the same Operation Receipt or Upload Session identity. `waitUntil` accelerates delivery but is not its guarantee. Before child dispatch, persist its parent wake and deadline obligations. Result, wake and event publication obligations commit together. A wake always registers an independent Maintenance instance beside the event it sends to the original waiter, because an accepted event can be lost. When the wake only asks that waiter to read the ledger again and the waiter is live after accepting the event, the instance sleeps 120 s first, so both do not run the same locked command together. A wake that carries its own work, or whose waiter refused, closed or cannot be read, runs at once. A command that finds a dispatch still unconfirmed waits for its retry time and not asleep, so a wake interrupts it; a dispatch another command is confirming is checked again after 2 s. An hourly bounded indexed scan repairs abandoned delivery gaps; an hour of recovery is an availability failure.

A Workflow orchestrates dispatch, waits and deadlines. Every step rereads the domain ledger. A completed step, external call result or Workflow instance is never mutation authority and never creates another charged attempt. Selection windows persist results by reference, with one global finalization; frozen Render Work Set membership still determines parent settlement. The parent has no lease while awaiting children; child commits never settle the parent.

Cleanup safety observations use due-intent pages and cutoff-specific hourly wakes. A base dispatch may already be acknowledged while its Workflow has errored; replaying that acknowledgement cannot repair execution. The wake registers an independent Maintenance continuation that rereads the same epoch, generation, immutable input and cleanup holds. Daily cleanup pages continue to register missing base obligations. Neither path resets ownership, attempts or deadlines.

## Fencing and lock order

An admission transaction first locks the singleton Execution Epoch `FOR SHARE`.
Closing `admissionOpen` waits for earlier admissions to finish. Exact authorized
durable replay returns while closed; fresh root work and new Finishing
suboperations fail with retryable `execution_admission_closed` before their work
is committed. Already-admitted pipeline transitions, completion, expiry and
receipt recovery remain allowed. There is no environment override or HTTP-wide
database gate. Synchronous provider features make the admission decision in a
short transaction before HTTP, without retaining a database lock during HTTP.

Workspace usage advisory lock follows the epoch and precedes Project admission lock. When required, domain rows follow in deterministic order: parent Workflow Run, Render Group, member, variant. Domain-specific locks retain their existing ordering. Event sequence counter locks remain last, as in ADR 0014. Observe database time after locks with `clock_timestamp() AT TIME ZONE 'UTC'`, never transaction-start or process time.

Every external mutation compares current deployment epoch, subject generation, immutable input hash, existing domain attempt token, executor owner, live lease and allowed action. Domain cancellation or supersession revokes this authority in Postgres before best-effort external cancellation. A restore increments the deployment epoch before redispatch, fencing all earlier executors and device sessions.

Execution Attempt stores executor ownership for an already admitted domain token; it is not a new domain attempt or retry budget. Atomically acquiring one owner is mandatory before expensive work. Two owners cannot both acquire the same token. A duplicate invocation gets the recorded disposition and starts nothing. The owner records process start only after successful real process startup and cannot proceed if recording start fails. Domain start accounting is idempotent. Acquisition and pre-start rejection are uncharged. Existing Ingest Claim and Render Group history, membership and charge ledgers remain authoritative and are not replaced by transport delivery counters.

A renewable lease, absolute operation deadline, provider-submission deadline, provider-result deadline and retry `dueAt` are distinct facts. A heartbeat renews only active work and cannot extend the absolute deadline. The Workflow watchdog wakes at its prior due time with epoch, generation, token and observed deadline, locks, reads DB time and either no-ops, sleeps to a renewed deadline or invokes the same domain expiry transition used by the hourly safety scan. Renewal does not schedule another timer. Ownership loss kills the executor process group.

An active TS execution budget is fixed within its generation (STT control uses ten minutes). Entering provider wait closes/revokes that generic TS execution and clears its domain lease; the domain attempt token remains provider lineage only. Scribe's explicit submission and two-hour result deadlines own this wait, without a generic native watchdog over it. An authorized queued/unowned provider retry advances the Workflow Run generation and may clear/rebind the next active TS execution deadline, while the charged attempt cap remains in force. Ingest and Render Group absolute operation deadlines remain fixed across their retries.

Scribe admission serializes the provider's measured duration weights, `min(4, ceil(SourceAudio.durationSeconds / 480))`, with a PostgreSQL advisory lock after ordinary run locks. The concurrency cap is required configuration (`SCRIBE_MAX_CONCURRENT_UNITS`), with no code default. Only current source-bound runs with live TS leases or live provider deadlines consume units. Capacity denial keeps an unowned, uncharged queued run and records the nearest known release deadline. Completion, failure, expiry and source cancellation append bounded waiter wakes. Each wake requires a fresh capacity count; it is never a permit. Full UUID cursors in persisted `stt_` and `cancel_` continuation wakes bound delivery pages without queue polling.

## Render admission

Render capacity is admitted before the Render Group deadline exists, under one advisory lock after the group's own locks. `RENDER_MAX_ADMITTED_GROUPS` is required configuration with no code default. It must leave room for publication and lean functions inside the Modal plan's container limit, and for `max_containers` on the function that prepares and renders clips, or admitted work queues in Modal with its deadline running. It is sized to the database, not to that limit, which is only its ceiling: every admitted group's commands take the Workspace lock ([ADR 0034](0034-database-slots.md)). A group holds a slot from admission until it settles or its deadline passes, across preparation and render, because each uses one container at a time.

A group without a slot stays queued with `capacityWaitSince` set and no deadline, owner or charge. Waiting therefore cannot fail it: overload delays work and never expires it. The absolute 45-minute deadline starts at admission and remains fixed across that group's retries. This replaces freezing every group's deadline when the parent prepares, so an accepted export no longer bounds its queue wait. Restore reads group inputs without writing a deadline, so it cannot admit a waiting group.

Waiters are ranked by fair queuing: how much of the Workspace's work is ahead, divided by the plan's `renderQueueWeight`, less one place per ten minutes waited. A release wakes the next waiters as a hint and takes no capacity lock. Each waiter's Workflow also rechecks on a five-minute timer, which is the guarantee. A waiter whose timer lapsed fifteen minutes ago has lost its Workflow, so it holds no place in line and cannot block anyone; the hourly render wake restores it. A group in a restricted Workspace or an inaccessible Project also holds no place, and it waits without a deadline until reactivation or retention settles it.

That ranking decides only which Workspace gets each place. Inside a Workspace, runs take turns: the place goes to the waiting run served longest ago, by its last grant or, before its first grant, by its first waiter's arrival, with ties to the earlier arrival and first come, first served within a run. A large batch therefore cannot hold a later run in the same Workspace behind it. A run's last grant is its latest Render Group deadline less the 45-minute operation time, so it needs no column. A group the driver finds already settled gets a deadline and settles in the same transaction without a slot; its settlement is no later than that grant, so it does not count. Turns are read only when one Workspace has waiters from more than one run.

The parent keeps no deadline for an unadmitted group. If none of its groups has a deadline, it rechecks on a bounded timer and a group outcome wakes it sooner.

## Executor control and immutable artifacts

[The strict schemas](../../packages/validators/src/execution.ts) define `acquire`, `renew`, `process-start`, `read-disposition`, `commit-artifact`, `fail`, `release` and `progress`. The 64 KiB command and reference envelope limit is enforced before parsing by adapters. No transcript, caption text, credentials, signed URLs or media goes into Workflow state, dispatch rows or diagnostics. A reference is `{dispatchId, deploymentEpoch, kind, subject: {kind, id}, generation, inputHash}`. A fence adds the existing domain `attemptToken` and invocation `owner`.

Sign HMAC-SHA256 version 1 using 32 to 64 raw key bytes and a distinct key ring per direction: Worker to Modal, executor to Worker, and development device. The signed message is the UTF-8 encoding of these fields joined by a single LF, with no trailing LF: `version`, `keyId`, `audience`, uppercase method, canonical target, lowercase body SHA-256 hex, Unix-seconds timestamp, delivery UUID. Canonical target is pathname plus query, with query pairs sorted by decoded name then decoded value in UTF-8 byte order, preserving duplicate pairs and empty values, and encoded using RFC 3986 unreserved bytes only. Spaces encode as `%20`; percent escapes use uppercase hex. Paths must already use the RFC 3986 encoding of each decoded segment, with no dot segments, repeated slash, encoded unreserved aliases, backslash, control byte, double-encoded escape or percent-encoded slash. Verification compares exact request method and target, hashes the raw body, validates the expected audience and active key ID, and compares signatures in constant time. Reject timestamps beyond the 300-second absolute clock window before mutation. An exact durable inbox receipt replays the committed disposition; the same audience/delivery ID with another canonical request digest is a conflict. The inbox digest uses the LF-joined version, audience, method, canonical target, body digest and delivery UUID. It excludes key ID and timestamp so a freshly authenticated retry can recover a committed response after key rotation or the clock window. Verification always precedes receipt lookup. A replayed acquired or renewed disposition retains its original absolute lease expiry and cannot issue fresh upload grants. Executors compare that expiry against the fresh TLS response's `X-Execution-Server-Time` and a conservative request round-trip margin; after suspension or uncertainty they obtain new authority. Signature validity alone grants nothing.

The authenticated Python Modal bridge accepts a reference-only spawn/status/cancel command. A lost spawn acknowledgement can cause another container, so `.spawn()` and `retries=0` cannot replace executor acquisition. Artifact grants name server-assigned, invocation- and attempt-unique private destinations. A commit supplies an assigned artifact ID, role, measured content type, byte length, SHA-256, ETag and binding hash. The service resolves the assigned namespace and HEADs the object before publishing through all fences. It never accepts a callback-selected key, URL or Workflow ID. An ambiguous commit is resolved through `read-disposition`; the executor cannot infer that the object is unreferenced and delete it. A job that ends on a confirmed render-group commit skips that trailing read: when the last command of the job was a `commit-artifact` answered `committed` with a group outcome, the executor maps the outcome directly (`completed` and `partial` to completed, `failed` to failed, `superseded` to superseded). The outcome counts only while that commit is still the session's latest exchange: a later command, transfer, renewal or authority check, or a commit reply that lands after a newer call began, leaves nothing. `queued`, a status the executor does not know, a missing outcome, a failure after the commit, or any reply that stopped the session (a renewal answered `superseded`, for one) still read the disposition.

## Source Audio and media ownership

Source Audio is immutable whole-source audio evidence bound to Project, source revision, normalized upstream media identity, selected track, exact private object identity, byte length and hash, whole-source probed duration, probe version and toolchain fingerprint. Verified audio may admit Scribe before full video completes; it never marks `ingestStatus=ready`. Admission locks Workspace usage, validates the current binding, compares the exact duration with the plan cap before whole-credit rounding, settles usage once and admits STT plus dispatch together. The language probe runs only after this admission.

Full video must match media identity, source revision, selected audio track, offsets and duration within `max(1 second, 2 frames)`. The debit reads the audio's duration, so this agreement is the billing bind; that tolerance cannot change a credit debit or admit an over-cap source. Audio extracted from an uploaded or linked file is padded with silence to its container's duration, because devices and editors often end the audio stream before the picture; audio from the YouTube download service is not padded. Mismatch fails `source_audio_video_mismatch`; unsettled usage releases, settled usage stays and records operator-refund-needed evidence. Whole-source audio, audio-only inputs, supplied captions and no-STT paths keep the current product contract. No SourceRange model or range-only acquisition is introduced.

The TypeScript renderer, composition plan, caption cue derivation and normalized ffprobe parser remain single implementations. They move to `apps/media`; Python owns only downloading, detectors and Modal glue. Source identity and complete-window evidence bind preparation reuse. Native processes, file transfer and arbitrary guarded URLs run in lean or render Modal images. Worker code performs only storage signing/HEAD/multipart control and known-origin provider requests. R2's 10 GiB source cap uses multipart beyond single-PUT capacity. Large pinning uses conditional ranged GET into unique multipart output, aborts on any identity failure, and publishes only after target verification. Grantable originals remain held until grants expire.

Clip Preparation is deduplicated by Clip, committed source object and revision, probe, padded window, the transcript speech inside it, engine and deployment epoch, with the audio-only highlight colour when the proxy bakes one in (ADR 0027): it is bound to source, window and engine, not to an editor revision or document. Its input capsule binds the committed source-video artifact, full normalized probe and toolchain. Admission requires video-ready source evidence; a provisional upload key cannot authorize preparation. Source observations are prepared once, including typed unavailable outcomes, while the existing render-time policy gates Screen/Split application against actual downloaded B-roll. Preparation never guesses B-roll availability from credentials or selected URLs. Render Groups wait without ownership and consume committed preparation references. A group adopts a preparation whose window strictly contains its effective window and whose live key still holds; a finished preparation publishes its proxy to the live Clip only by the same containment, so a frozen export never overwrites a newer Clip.

Server-side capsule writes have an exact-key cleanup obligation before PUT. Tentative writes use unique keys, so a later admission cannot revive a key already granted to a cleanup owner. Only one immutable input tuple is adopted by the deduplicated preparation row; losing writes remain known cleanup work. Referenced inputs retain their cleanup obligation for a future check, rather than completing the obligation while the reference exists. Cleanup scheduling and grant-aware deletion remain separate domain work.

Selection inputs and results also use unique nonce destinations. Their adoption
locks the planned exact-key cleanup row; a claimed or completed deletion target
cannot become a visible reference. Successful sibling results stay held by their
immutable row references. Object cleanup runs in TypeScript on the Worker through
fixed-origin R2 DeleteObject, with no database lock across HTTP. It needs no native
process, so there is no additional Modal function or executor signature action.
Only an actual deletion acknowledgement completes an obligation; a reference hold
reschedules a future check. This replaces the earlier lean-Modal cleanup destination.

## Progress and external delivery

ProjectProgress uses hibernating WebSockets with a one-use 30-second connect ticket. An authorization delivers data for at most 60 seconds, but its expiry does not close the socket. Scope, Origin, actor, audience, connect nonce, expiry and cursor are persisted in the socket attachment. The DO consumes the nonce before upgrade and receives immediate membership/restriction/deletion revocations. When it has an event for a socket whose authorization is past its 60 seconds, it sends no data frame: the event waits in its log and the DO sends one `renew` frame. The browser POSTs the same ticket route and sends `{type: "ticket", ticket}` over the open socket. The DO verifies that ticket without SQL (signature, Origin, audience, Project, Workspace, actor, revocation cutoff, single-use nonce, expiry), extends the authorization and flushes the held events in order. A missing answer within 10 seconds, a refused ticket or more held events than one flush allows closes the socket, and the browser reconnects with replay from its cursor. The 60-second bound therefore does not depend on revocation delivery. A socket awaiting its replay (within the 30-second connect ticket) or a renewal answer carries a deadline that the alarm and every later event enforce; that is the only alarm. An idle socket costs no alarm, HTTP request or SQL, and an active one costs one ticket POST a minute with no reconnect or replay. The browser bounds its own renewal at 10 seconds and keeps handling closes and revocations while the POST is in flight. Subscribe-buffer-replay merges committed events through a high-water mark, deduplicates sequence numbers, catches gaps and resets beyond retention. A healthy stream and idle local-agent socket perform zero SQL polling. While the stream is open, reads it covers refresh on its events, a reset or a real reconnect, and poll only as a slow safety net (30 s for render states, 60 s for an active export), because an event can join a read already in flight, a refresh can fail after its event is consumed, and a clip save writes no Project event.

Executor `progress` is a cosmetic, best-effort signal with a fixed write budget. The executor sends a percent only when it rose 10 points at least 5 s after the last send, one at a time, in one HTTP attempt, and at most 6 per execution (3 per clip attempt); neither a failure nor any reply cancels the work. The render bridge routes progress to its own path before reading the body, so no transport, parse or reply failure there reaches the command path. Ingest writes a fenced event only when the download percent advances the job's latest one. Render stores the attempt's encoded share on its own group row (`attemptProgress`) and appends an event only when the run's percent, decided under the Project event lock, rises. A parent wake appends its `groups_progress` event under the same lock, and only when it raises the latest render percent or changes its status. A source costs at most about 6 progress transactions and a clip attempt at most 3. A start or progress acknowledgement never waits on its event drains: they run after the response in a detached database scope that borrows no slot, never waits and always leaves one slot free. With no spare slot the fast delivery is skipped, and the outbox and maintenance catch-up deliver the committed obligation.

An event names what it changed, so a viewer re-reads only that (amended 2026-12-21). Its optional `changes` list holds at most 32 items: `render` (a clip's own render: render, clip, format, status, and the stored finish time of a completed one), `export` (one format of an export: export, clip and that format's status) and `project` (re-read the Project once: a new run, work an active render run absorbs, an import's state change, or anything past the cap). Items carry identities, status and that time only, never a URL, caption, error reason or artifact. The transition that appends the event builds the list from rows it already holds and stores it in the event's payload, from which the frame copies it; it adds no statement or lock. The one added event is the `project` marker when an active render run absorbs a user's render, export, export retry or watermark clearance: the same append a new run's admission makes, under the Project row the admission already serializes on. The browser's progress hub hands percent and stage to its subscribers without a request. It writes a render's state into the cached Project screen, keeping the read's age, and re-reads the Project instead when the patch could disagree with it: the read is in flight, its `lastSeq` (read before its clips) is at or above the event's, it lacks the render, or the render failed (the reason decides what the row offers). A read already marked stale is left for its next use. An export item re-reads that export and the render states; `project` re-reads the Project screen, its clip list and its export reads. A read invalidated while its first fetch was in flight is read again after that fetch, since the client joins rather than restarts it. Preview grants a list shows are re-read by that list's readiness watcher when a clip's proxy or finish time moves; the hub only marks the others stale. A burst's reads are made once when it ends, and a terminal outcome or a log reset refreshes everything the run produced once. There is no time-based refresh of the Project on events. A download percent names nothing; a clip save still appends no event.

Publication wakeups bind the exact post schedule revision. Waking rechecks frozen export, editor, account, grant, cancellation and same-attempt provider identity. Pending or unknown acceptance reconciles that operation; unrecoverable unknown becomes Needs attention. It never blindly creates another post. Completion Callback and Webhook Subscription dispatches use the guarded `outbound_delivery` function. Each subscription advances its own cursor only after 2xx. Terminal transitions, Finishing, quota effects and follow-up admission remain transaction-owned.

Dubbing records a paid provider intent before its one provider POST. An intent
without a sealed result has status `unknown`, shown as "Dubbing outcome needs
review". Its quota reservation stays counted. The same frozen tuple cannot
automatically create another paid request. A deliberately repeated known failed
request receives a new Clip Dub and reservation, preserving prior accounting and
attempt history. The accepted Workflow Run remains the only execution owner.

## Failure state diagrams

```mermaid
stateDiagram-v2
    [*] --> Admitted: domain plus dispatch commit
    Admitted --> RegistrationUnknown: create or acknowledgement lost
    RegistrationUnknown --> Registered: retry deterministic identity confirms existence
    Registered --> Waiting: persist child wake and deadline before dispatch
    Waiting --> Waiting: duplicate callback replays inbox receipt
    Waiting --> Settled: result plus wake commits, parent rereads ledger
    Waiting --> Expired: locked due handler observes expired authority
    Waiting --> Cancelled: revoke in Postgres before external cancel
    Waiting --> Superseded: restore increments epoch or source generation changes
```

```mermaid
stateDiagram-v2
    [*] --> Checkpointed: persist provider submission intent
    Checkpointed --> Accepted: correlated provider result
    Checkpointed --> AcceptanceUnknown: response lost
    AcceptanceUnknown --> ReconcileSameAttempt: targeted wake or verified webhook
    ReconcileSameAttempt --> Accepted: receipt confirmed
    ReconcileSameAttempt --> NeedsAttention: no safe proof
    ReconcileSameAttempt --> DefinitivelyRejected: provider proves no acceptance
    DefinitivelyRejected --> RetryDue: domain admits bounded linked retry
```

```mermaid
stateDiagram-v2
    [*] --> CheckDevice: development link admission
    CheckDevice --> UploadAvailable: allowlisted device offline
    CheckDevice --> WaitingForLocalFetch: device present, fetch dispatch committed
    WaitingForLocalFetch --> Acquired: exact-id owner acquisition
    Acquired --> AudioReady: verified audio commit plus wake
    AudioReady --> VideoReady: bound full-video commit plus wake
    Acquired --> RetryableFailure: lease or absolute deadline expires
    AudioReady --> RetryableFailure: laptop sleeps, stale owner fenced
    RetryableFailure --> WaitingForLocalFetch: domain admits retry
```

## Alternatives and source patterns

The [Cloudflare Workflows starter](https://github.com/cloudflare/workflows-starter) provides durable step scheduling; the [hibernation example](https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/durable-objects/examples/websocket-hibernation-server.mdx) provides incoming-socket lifecycle and attachments. [Modal's examples](https://github.com/modal-labs/modal-examples/blob/main/07_web/discord_bot.py) show a small web function spawning longer work. [yt-dlp](https://github.com/yt-dlp/yt-dlp) provides shared extraction, config isolation and proxy support. These are platform examples, not Narriflow domain authority; the database fences and receipts above supply that authority.

We reject a generic SQL tunnel to executors, database polling inside Workflows, one timer per heartbeat, a parent lease spanning waits, platform retries as domain retries, signed URLs in durable messages, a second renderer, dual runtime cutover, legacy passcode readers and concurrent schedulers against one database. The [complete loop inventory and deletion map](../serverless-execution-inventory.md) assigns every old loop a trigger, retry and expiry owner. The deletion-inclusive candidate passes all real-platform and crash gates before the single routing switch; failed gates keep admission closed and old credentials fenced.

## Measured passcode implementation, 2026-10-31

The deployed Workers runtime rejected PBKDF2 at 600,000 iterations through both WebCrypto and node:crypto. The native limit is 100,000. Keep PBKDF2-HMAC-SHA256 at exactly 600,000 iterations, a random 16-byte salt and a 32-byte result; use the pinned @noble/hashes 2.4.0 implementation for derivation, WebCrypto for salt randomness and the runtime timing-safe comparison. This replaces the spec's choice of native WebCrypto derivation, with the same algorithm and security parameters. It is the only current passcode implementation, with no legacy verifier. The deployed implementation matched the independent Python hashlib vector. [Raw gate evidence](../../.scratch/serverless-cutover/evidence/platform-crypto-20261031.json) records the exact failure and successful replacement; its frozen Worker clock values are not latency measurements. Rate admission must succeed before any expensive derivation.


Internal watchdog commands use the same bounded inbox table under an internal-only `watchdog` audience. It is absent from the external signature schema. Domain expiry, generic attempt revocation and wake IDs commit together, so a lost scheduler acknowledgement can replay delivery. A non-mutating sleep observation is never persisted as a reusable permission or receipt; its next invocation reads the current lease and database clock again.

Multipart transport stores a compact immutable plan of up to640part tuples in the existing assigned artifact row. A native command grants at most16parts and identifies outputs by their assigned ID. Initialization may carry the checksums of a file of at most four parts and then returns their grants, so a small output needs no separate grant command; signed addresses are never recorded. Initialization and completion record their inbox receipt in the same transactions that hold the executor's authority. Completion sends the full measured SHA256 and byte length; server-side ListParts supplies the provider receipts. Abort and completion have exclusive persisted intent. An uncertain completion checks HEAD and never aborts the same upload. A replay returns the original grant expiry, while a new delivery requires fresh lease and absolute-deadline authority. Provider I/O happens outside SQL transactions and publication still requires the domain artifact commit.

An output of at most 16 MiB (one part) that is not a source pin skips multipart: `upload-initialize` refuses it and `upload-put` grants one create-only PUT instead. The grant signs `Content-Length`, `Content-Type`, `If-None-Match: *`, the SHA-256 checksum and the artifact metadata as headers, so storage stores only those exact bytes at the assigned key and never replaces an object already there. The first grant records the length, type and checksum on the assigned row; a replay re-signs and a later grant for other bytes is refused. When the retries run out after a PUT that got no definite answer (none, 408 or any 5xx; 403 and 429 are retried but stored nothing), the executor makes the same read-back once while it still holds authority, since that PUT may have landed. An exact object is success. The API answers an empty key with 404 (`storage_object_missing`), and only after rechecking the owner's authority and the assignment; that leaves the original, retryable storage failure and does not stop the session. Any other refusal, such as a different object (409), lost authority or an invalid assignment, fails and stops it. A 412 is never trusted alone: the executor calls `upload-complete`, which HEADs the object with checksum mode and accepts only the exact length, type, SHA-256 and metadata, and anything else fails as `storage_object_mismatch`. `commit-artifact` for such a row requires the stored SHA-256 to match the planned one. `upload-abort` refuses a planned single PUT: there is no multipart upload to abort, its object may already be stored, and its key stays under the assigned artifact's cleanup obligation. Completion also refuses if an abort intent appeared while storage was read. A generated image whose commit was lost is recovered from either a finished multipart upload or a planned single PUT; recovery HEADs the exact key and, for a single PUT, requires the stored SHA-256. When a committed probe already named the image, the candidate must have the probe's SHA-256 and byte length, as a commit would require. The unsettled job holds that key from cleanup under the same rule. Source pins keep multipart at every size, because each part is a ranged read of the frozen source. Larger outputs keep the multipart path above unchanged. Expected effect, not yet measured: about 6 control commands per small-output execution instead of about 12, and an upload median under 8 s instead of 19 s.

Object work packages bind a separate raw-byte SHA256 alongside their exact storage key, ETag and byte length. This digest is independent of the semantic execution inputHash. The tuple is bounded to16MiB and becomes immutable before acquisition; native loading verifies the raw bytes before JSON parsing. Generic attempt identity and its absolute deadline cannot be rewritten. Small validated command inputs remain inline.

Internal maintenance and restore pages use separate `maintenance-page` and
`restore-page` inbox audiences. The exact dispatch ID, epoch and frozen cursor
bind their request hash. Page mutations, the outcome and all wake IDs commit
in the same transaction; a lost acknowledgement replays those IDs rather than
consuming another page. These receipts retain seven days. After that window an
operator starts a fresh bounded pass or an explicit restore heal. Signed executor
audiences cannot write these internal receipts.


Restore supports only a quiesced, fenced snapshot. Before capture, the operator
fences HTTP (health only), stops maintenance/cleanup and old consumers, advances
the epoch without issuing new permissions, and drains issued storage mutations.
The private proof binds the exact snapshot bytes, completed migration checksums,
closed source epoch/fence time, schema, configured account/Worker version and
stop/drain evidence. Capture and attestation happen before overwriting the live
database; the restored database alone cannot reveal erased execution history.
A higher live epoch than the attested source is a typed refusal. Arbitrary PITR
with an execution tail requires future live-facts tooling and is not supported.

A fresh restore validates that proof and fresh fenced health, then atomically
closes/advances once and records its proof-bound `rs2` initial dispatch. Exact
proof replay recovers that obligation; it never advances twice or reopens intake.
Recovery keeps charged budgets, provider permissions/unknown outcomes, immutable
history and absolute deadlines. Operator resume names one exact current dispatch,
rechecks its registered lineage, captures Workflow descriptions before/after an
explicit restart, and uses the committed page receipt for completed-instance heal.
The [operator runbook](../runbooks/execution-restore.md) records the required
quiescence steps and the still-open domain/platform acceptance boundary.
