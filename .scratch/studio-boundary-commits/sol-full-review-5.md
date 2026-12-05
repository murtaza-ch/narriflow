# Round 5 re-review

Reviewed the uncommitted working tree on `dev`, HEAD `0153342647aa24cfb389c26502de178cb5354c60`, against `round5-fixes.md`, `sol-full-review-4.md`, the boundary-commit spec and audit's Round 5 notes. This was a read-only review of tracked files. I ran my own controlled interleaving tests and real browser coordination adapters with Bun's native BroadcastChannel. No live browser interaction was performed. Temporary tests were removed after running.

There are two remaining issues in the presence/barrier implementation and one related durability defect that already exists on HEAD. The four original reproductions pass, but presence classification still has a quota-dependent hole.

## Findings

### 1. [P2] The shorter presence probe can succeed when the coordinator's probe fails

Evidence: [studio-pending-elsewhere.ts:69](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:69>), [studio-pending-elsewhere.ts:111](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:111>), [studio-pending-elsewhere.ts:132](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:132>). Compare the coordinator's clip-specific probe at [studio-editing-session-browser.ts:270](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:270>) and its degraded grant at [studio-editing-session-browser.ts:195](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:195>).

The two probes perform set/remove operations with different key sizes. The new generic presence key plus its value uses 32 characters. The coordinator's key plus its value uses 110 characters with UUID project and clip IDs. A successful 32-character write does not prove that the coordinator's write could succeed under quota pressure.

Repro with the actual browser coordination adapter and native BroadcastChannel:

1. Provide no Web Locks, readable empty lease storage, and a storage model with a fixed 64-character remaining capacity. Writes exceeding that headroom throw `QuotaExceededError`; removals work. Capacity stays unchanged throughout the test.
2. Start the adapter with a participant whose in-memory dirty answer is true. Its 110-character probe fails, so it acquires degraded ownership.
3. Call the actual `browserEditorPresence()` and `probeOtherWriter`. The 32-character presence probe succeeds. No lease exists, so the result is `absent` and no writer is asked.
4. Confirm separately that the live writer answers dirty over native BroadcastChannel. Run the project guard and a reader's prepare barrier with a readable empty draft store.

Observed:

```json
{"coordinatorProbeChars":110,"coordinatorProbeSucceeded":false,"presenceProbeChars":32,"presenceProbeSucceeded":true,"ownership":"degraded","directWriterAnswer":true,"probe":{"presence":"absent","unsaved":null},"project":{"ok":true},"reader":{"kind":"cloud-prepared","revision":3}}
```

The three uniform-operation-failure cases from round 4 are fixed, but the claimed equivalence with the coordinator is still incomplete. This is a controlled quota model, not a claim that I exhausted a real browser's storage.

Suggested fix: share a clip-specific storage capability probe with the coordinator, including the key's storage cost. Do not infer that the coordinator could register from a smaller generic write. A batch must classify a clip conservatively when its coordinator-sized probe cannot succeed. Add the fixed-headroom test alongside the three uniform-failure tests.

### 2. [P2] A non-writer waiter is detached before its asynchronous check can be cancelled

Evidence: [studio-editing-session.ts:1512](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1512>), [studio-editing-session.ts:1516](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1516>), [studio-editing-session.ts:1427](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1427>). The subsequent draft read is unbounded at [studio-editing-session.ts:1452](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1452>). Close tries to settle waiters at [studio-editing-session.ts:1071](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1071>).

`settleCloudWaiters` removes all waiters before starting `confirmNoPendingElsewhere`. Those waiters are no longer reachable by a later close or terminal-state settlement. The terminal check inside the helper runs only after the external check returns.

Reproduced independently for checkpoint and prepare:

1. Start a degraded owner. Draft load at startup returns null; draft writes and removals complete normally.
2. Edit, request the barrier, and acknowledge its single save at revision 4.
3. Let the other-writer probe return `undetectable` with no answer. Hold the following draft read open.
4. Close with `pagehide`. The close operation itself completes, including its draft checkpoint and coordination cleanup.
5. The original barrier remains unresolved. Release the read, and only then does it return `cloud-blocked / closed`.

Both tests observed:

```json
{"status":"closed","resultBeforeDraftReadReleased":null}
```

This is a new lifetime gap for the settled degraded-owner waiter path. If that read never completes, the waiter remains pending after close. The result does not incorrectly become success after close; it fails to settle at all while the read is held.

Suggested fix: retain a cancellation/terminal-settlement handle for barriers until their final answer, including barriers currently checking another tab. Close and terminal outcomes must resolve those handles without waiting for the external read. Ignore late check completions after cancellation. Cover both operations with a read that remains held while close completes.

### 3. [P2, pre-existing on HEAD] Acknowledgement cleanup still clears protection for a newer pending document

Evidence: a successful acknowledgement calls `removeObsoleteDeviceDraft` at [studio-editing-session.ts:1680](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1680>). That helper unconditionally sets durable/unprotected after its await at [studio-editing-session.ts:3430](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3430>). The actual beforeunload listener trusts the flag at [studio-editing-session-lifecycle-browser.ts:40](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-lifecycle-browser.ts:40>).

The round-5 identity guard fixes `checkpointDeviceDraft`'s removal branch, but acknowledgement cleanup uses a separate helper. I verified that this helper's unconditional assignment also exists on HEAD; this finding is a related residual, not a round-5 regression.

Repro with the session's public API, controlled cloud, deferred draft operations and actual lifecycle listener:

1. Edit and start checkpoint. Its initial Device Draft write completes and one cloud save starts.
2. Acknowledge revision 4. Hold acknowledgement's draft removal open.
3. Make a newer edit, go offline, and advance the 100 ms draft timer. Hold this newer draft's write open too.
4. Complete the old removal while the newer write remains pending. Run `beforeunload` through `createBrowserStudioSessionLifecycle`.

Observed:

```json
{"cloud":{"state":"offline","revision":4,"dirty":true},"durability":{"device":"durable","protectsNavigation":false},"pendingWrites":1,"saves":1,"beforeunloadPrevented":0}
```

The newer edit has neither a cloud copy nor a completed Device Draft, but unloading is no longer protected. This test asserts the pending-write window; it does not claim that IndexedDB's serialized transactions let an older removal delete a newer completed write.

Suggested fix: apply the same document-identity and ownership validation to acknowledgement cleanup before it declares durability. Prefer one shared, ordered cleanup path so both removal branches enforce the same rule. Preserve protection until the newer checkpoint succeeds.

## Status of the four requested fixes

| Round-4 finding | Independent result and evidence |
| --- | --- |
| Storage operations fail | All three original environments now classify as undetectable and block on a real dirty BroadcastChannel reply. The fixed-capacity variant above still bypasses the guard. The classifier is therefore only partially closed. |
| Degraded owner's fast path assumes exclusivity | Closed for the reported cases. [studio-editing-session.ts:1384](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1384>) limits immediate success to a writer; [studio-editing-session.ts:1393](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1393>) checks degraded owners. With two actual degraded adapters, both clean-owner operations and prepare after its own save were blocked by the other dirty owner. The post-save path is at [studio-editing-session.ts:1516](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1516>). Finding 2 concerns that path's cancellation. |
| Reader's stale success after takeover and edit | Closed. [studio-editing-session.ts:1425](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1425>) checks the terminal result and compares the basis after the await. My deferred-probe takeover tests, for both operations, saved the accepted edit exactly once and returned revision 4. |
| Clean fast-path draft removal clears newer protection | Original repro closed. The identity guard at [studio-editing-session.ts:3504](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3504>) preserved protection while the newer write was held and cleared it after that write completed. Finding 3 is the separate acknowledgement-cleanup path. |

## Regression checks and invariants

- Re-entry completed for both operations when a new edit arrived during a degraded owner's post-save check. It performed a second save and returned revision 5 after the second check. I found no self-sustaining re-entry loop in these controlled cases.
- When a pending probe eventually returned after close or semantic rejection, both operations returned the terminal block. The held-read case in finding 2 exposes the missing cancellation.
- `ignoreOwnerId` at [studio-writer-query.ts:104](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-writer-query.ts:104>) ignored the asking adapter's dirty reply while retaining another adapter's clean reply. With that other adapter closed, the result was null. Other dirty replies were also retained in the real-adapter tests. The browser adapter passes its own coordination ID at [studio-editing-session-browser.ts:253](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:253>).
- A normal empty browser, with either no Web Locks or a readable empty lock list, created zero BroadcastChannels. The presence probe left no key after successful removal. The absent branch at [studio-pending-elsewhere.ts:132](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:132>) reaches no query timeout.
- When set succeeded and removal threw, the probe left the fixed key containing `"1"` and classified storage as unwritable. Injecting those storage events into the actual coordinator listener caused neither ownership loss nor handoff. Its exact signal/lease key checks are at [studio-editing-session-browser.ts:288](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:288>). The leftover key is a bounded side effect, not an additional functional finding.
- Exactly one regular `cloud.save(` call remains, at [studio-editing-session.ts:1596](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1596>), inside `startCloudCheckpoint` behind the null-debt guard at [studio-editing-session.ts:1549](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1549>).
- Boundaries use `wakeCloudCheckpoint` at [studio-editing-session.ts:1521](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1521>). It is the only assignment that advances the owed version. Online recovery and refresh convergence use `resumeCloudCheckpoint`, which does not advance it. The retry timer also enters the guarded checkpoint directly. `payOwedCommit` clears paid debt at [studio-editing-session.ts:1637](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1637>).
- The degraded-draft timer remains the only timed source of a new commit obligation, at [studio-editing-session.ts:1324](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1324>). Device Draft debounce, cloud retries and media polling do not independently create debt.

## Verification

- From `apps/web`, `bun test "app/(app)/projects/[projectId]"`: 1542 passed, 1 skipped, 0 failed across 140 files, 27.82 seconds.
- `bun run --cwd apps/web typecheck`: passed.
- `bun run check:web-split`: passed. No build was present, so no bundle scan ran.
- Final independent temporary suite: 16 passed, 4 failed across 20 tests. Failures were the fixed-capacity presence repro, acknowledgement durability repro, and the detached-waiter repro for each operation. The suite and its copied helpers were deleted after recording these results.
- No PostgreSQL gates, builds, heavy suites, tracked-file edits or commits were performed.

VERDICT: changes required
