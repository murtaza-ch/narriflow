# Round 10 independent review

Both Round 9 findings are closed for checkpoint and prepare. One new P2 remains in the refresh accounting introduced by Round 10/10b.

Reviewed the uncommitted `dev` working tree at HEAD `0153342647aa24cfb389c26502de178cb5354c60`. Source SHA-256: `53ffa8fc8baa0f8bede2ae2ad60be5fafa110d037c0371f98de3209c3ad050f4`.

## Finding

### [P2] A dead refresh is counted as live again after a new generation refresh

The refresh count is global, but its generation is a single mutable field. Starting any refresh increments that count and overwrites the generation at [studio-editing-session.ts:1863](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1863>). `headRefreshInFlight()` then treats the entire count as belonging to that latest generation at [studio-editing-session.ts:1840](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1840>). A dead refresh's held I/O therefore becomes a prerequisite for barriers in a new ownership generation. Completion of the new refresh decrements the count to one, so it never releases the refresh waiters at [studio-editing-session.ts:1865](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1865>).

Concrete public-API repro, independently run for both `checkpoint-cloud` and `prepare-cloud-revision`:

1. Start a clean writer at revision 3. Call `resume` and hold its head load.
2. Invoke the registered participant's `onOwnershipLost`. This bumps the session generation and releases existing refresh waiters at [studio-editing-session.ts:3111](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3111>). The old head load remains held.
3. Call `take-over`. Its separate head load succeeds, and ownership is acquired.
4. Call a new `resume`. Let this head load complete normally at revision 3. It returns `cloud-refreshed`, and the snapshot is `ready`, `current`, and clean.
5. Call either barrier. After 100 microtask turns it is still pending despite that completed current refresh.
6. Release the old generation's head. Only then does the barrier resolve, once, at revision 3.

Observed:

```json
{"type":"checkpoint-cloud","beforeOldHeadReleased":[],"afterOldHeadReleased":[{"kind":"cloud-current","revision":3}]}
{"type":"prepare-cloud-revision","beforeOldHeadReleased":[],"afterOldHeadReleased":[{"kind":"cloud-prepared","revision":3}]}
```

This is a Round 10/10b regression. The new refresh check at [studio-editing-session.ts:1382](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1382>) makes a current session's barrier wait for unrelated cancelled I/O. A hung old load can indefinitely block save confirmation or export preparation after successful take-over and refresh. Account for live refreshes and their waiters by generation, so starting a new generation cannot revive the previous generation's count. A global counter reset alone needs care because each old `finally` still decrements it.

## Round 9 repros

Both exact repros now pass for both operations in the permitted project suite:

- Take-over conflict with an older confirmation's draft read held: the older operation receives `cloud-blocked / unresolved-conflict` before its read is released, and receives only one result. Take-over installs and publishes the reconciled projection, then calls settlement at [studio-editing-session.ts:3485](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3485>). Repro at [studio-editing-session-cloud.test.ts:3118](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3118>).
- Recoverable conflict inside reset's checkpoint: release the older confirmation's read while the head load is held; it stays pending, then returns current/prepared at revision 5 after the merged save. Reset subsequently completes at revision 6. `runConfirmation` waits on the explicit refresh signal at [studio-editing-session.ts:1478](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1478>), including during reset; `waitForCloudCurrent` checks the signal before the reset exception at [studio-editing-session.ts:1382](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1382>). Repro at [studio-editing-session-cloud.test.ts:3156](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3156>).

## Regression trace

- Tracked handles resolve once: `finish` removes its handle before resolving at [studio-editing-session.ts:1460](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1460>), and `isLive` prevents cancelled work from re-entering. Both external confirmations and refresh waits use that helper. No duplicate public result was observed.
- Close wins before the refresh check at [studio-editing-session.ts:1380](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1380>). Close's terminal settlement cancels tracked handles before draft I/O at [studio-editing-session.ts:1056](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1056>). Both operations pass the held-refresh close and post-close tests at [studio-editing-session-cloud.test.ts:3208](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3208>) and [studio-editing-session-cloud.test.ts:3223](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3223>).
- Ownership loss increments the generation and releases refresh waiters before publishing reader state at [studio-editing-session.ts:3111](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3111>). Promise continuations execute after that synchronous publication. Both dirty and clean ownership-loss tests pass. The finding above covers the missing next-generation case.
- The terminal filter at [studio-editing-session.ts:1565](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1565>) suppresses only `revision-conflict` with `status: starting`. A reset's terminal outcome explicitly sets `ready` before projection and settlement at [studio-editing-session.ts:2223](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2223>), so the filter does not hide it. The existing held-read tests for all four terminal reset outcomes pass for both operations, including revision-conflict, at [studio-editing-session-cloud.test.ts:2972](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2972>).
- A refresh decrements in `finally`, and terminal settlement releases queued refresh waiters after cancelling their tracked handles. Released cancelled continuations check liveness before re-entry. No new transient-state result was observed in these paths. The stale cross-generation count can nevertheless strand a fresh tracked handle as described above.

## Terminal assignment audit

The Round 10 list covers every assignment found. Close publishes closed and settles at [studio-editing-session.ts:1051](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1051>); its later reader/closed assignment is still closed. Terminal save outcomes project, publish and settle at [studio-editing-session.ts:1825](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1825>). Refresh conflicts settle at [studio-editing-session.ts:2013](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2013>). Reset terminal failure sets ready and settles at [studio-editing-session.ts:2223](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2223>); reset success closes and settles at [studio-editing-session.ts:2249](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2249>). Ownership loss settles reader/read-only at [studio-editing-session.ts:3111](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3111>). Reconciliation can assign conflict at [studio-editing-session.ts:3346](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3346>) and is consumed by startup or take-over; startup barriers wait for its publication, and take-over now explicitly settles at [studio-editing-session.ts:3488](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3488>). Take-over failure and handoff restoration return to the previous reader/owner state. No missing terminal assignment was found.

## Commit invariants

- Exactly one regular `cloud.save(` call, at [studio-editing-session.ts:1655](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1655>), inside `startCloudCheckpoint`, guarded by `cloudCommitOwedVersion === null` rejection at [studio-editing-session.ts:1608](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1608>).
- Boundaries call `wakeCloudCheckpoint`: explicit retry at line 1145, window change at 1278, degraded-draft timer at 1342, and registered barrier at 1417. The only assignment that advances the owed version is in `wakeCloudCheckpoint` at [studio-editing-session.ts:1582](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1582>); other assignments initialize or clear it.
- Recovery uses `resumeCloudCheckpoint` at [studio-editing-session.ts:1587](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1587>), which requires existing debt and never advances the owed version. Refresh completion calls it at lines 1983 and 2053; online recovery at 3166. Save tails and retry callbacks retain the guarded `startCloudCheckpoint` path.

## Verification

- Original project suite: 1,592 passed, one skipped, zero failed across 140 files, 26.94 seconds. This includes both Round 9 repros, Round 10b cancellation tests, and earlier terminal/reset cases.
- `bun run --cwd apps/web typecheck` passed.
- `bun run check:web-split` passed; no build present for a bundle scan.
- Independent throwaway suite through the same allowed project command: 1,592 passed, one skipped, two failed across 141 files, 26.05 seconds. Both failures are the new finding, one for each operation. Each test releases the stale head and confirms the barrier then completes once.
- Removed the throwaway test. No tracked source file was edited or committed. No PostgreSQL gates, build, or heavy suite ran.

## Residuals

- The stale saving projection restored by a same-head resume after a terminal save response remains the previously recorded residual. Existing in-flight operations still receive the terminal response; this was not raised again.
- Deterministic deferred-I/O tests do not exercise a real stalled browser IndexedDB transaction.

VERDICT: changes required
