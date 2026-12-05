# Round 6 independent re-check

Changes are required. The three original reproductions pass, but cancellation is incomplete in three additional cases. Each remaining finding was reproduced for both `checkpoint-cloud` and `prepare-cloud-revision` through the public session API.

Reviewed the uncommitted `dev` working tree on HEAD `0153342647aa24cfb389c26502de178cb5354c60`. The session file also acquired Fable's round-6b `deviceDraftAvailable` guard during this review. The final independent run and repeated project suite include that change. Final SHA-256 of `studio-editing-session.ts`: `e4af9d9fcd6508a18937e7ffd0f99464a5b48502b0ffbf6fb0f768ed0d18384f`.

`S` below means `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`. The independent tests used the existing controlled-cloud/manual-runtime fixture with new scenarios, native BroadcastChannel for the quota repro, and the real lifecycle `beforeunload` listener for durability. Slow draft operations were explicitly deferred. These are controlled async reproductions; I did not stall a real browser's IndexedDB or exhaust its storage quota.

## Remaining findings

### 1. [P2] A cancelled confirmation can restart a boundary and save later edits

Evidence: [studio-editing-session.ts:1434](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1434>), [studio-editing-session.ts:1439](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1439>), [studio-editing-session.ts:1445](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1445>), [studio-editing-session.ts:1450](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1450>). Terminal settlement removes the `finish` handle at [studio-editing-session.ts:1530](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1530>), but the ongoing `runConfirmation` does not check whether that handle still exists before re-entering `waitForCloudCurrent`. The membership guard runs only after `runConfirmation` has finished, including any nested barrier and save.

Repro, independently repeated for both operations:

1. Start a clean degraded owner with an empty readable draft store. Start the barrier. The other-writer probe returns `undetectable / null`; hold the following draft read.
2. Make an ordinary B-roll edit, then deliver `onOwnershipLost`. The barrier correctly resolves once as `cloud-blocked / read-only`.
3. Take ownership again using `perform({ type: "take-over" })`. Make another ordinary B-roll edit. No boundary has requested a save of this edit; `cloud.saves.length` is zero.
4. Release the old draft read with null.

Observed for each operation:

```json
{"results":[{"kind":"cloud-blocked","reason":"read-only"}],"saves":1,"document":"https://cdn.example.com/later.mp4"}
```

The cancelled operation still sees a changed basis and calls `waitForCloudCurrent`, which calls `wakeCloudCheckpoint` and saves the later edit. The outer promise does not resolve twice, but its cancelled continuation has a visible side effect and can create another waiter. This violates the requirement that a late cancelled check does nothing and the intended boundary-only save policy.

Fix: give the running confirmation access to its cancellation state. After its async check, check that the same handle is still live before comparing the basis, re-entering a barrier, or doing other work. Ignore a cancelled continuation entirely. Keep the guard on final resolution too. Cover cancellation followed by ownership reacquisition and an ordinary edit, with the old draft read released last.

This needs delayed draft I/O and an ownership transition, not a precise quota or an impossible storage response.

### 2. [P2] Close still waits for a draft write before cancelling confirming barriers

Evidence: close publishes `status: "closed"` at [studio-editing-session.ts:1051](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1051>), then awaits `queueDeviceDraftCheckpoint` at [studio-editing-session.ts:1061](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1061>). It reaches `settleCloudWaiters` only at [studio-editing-session.ts:1073](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1073>). Draft transaction completion has no timeout in [local-editor-draft.ts:263](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/local-editor-draft.ts:263>).

Repro, for both operations:

1. Start a clean degraded owner. Start a barrier, let its probe return `undetectable / null`, and hold its subsequent draft read.
2. Make a newer edit. Advance the 100 ms draft debounce and hold that draft write too.
3. Start `close / pagehide` and flush the microtask queue without releasing either draft operation.

Observed for each operation:

```json
{"status":"closed","results":[]}
```

The confirming barrier is still pending despite the published terminal state. Releasing the draft write lets close finish and only then resolves the barrier as `closed`, even while the original draft read remains held. If the write remains pending, terminal settlement remains pending too. This extends the original cancellation defect from a held read to a held close-time checkpoint.

Fix: settle barriers as soon as close changes the session to its terminal state, before awaiting any draft checkpoint or coordination cleanup. The draft checkpoint can continue on the close path. Test with both the confirmation read and the newer draft write held, asserting the barrier's result before either is released.

This is a slow/uncompleted draft-transaction case. No unusual capacity model is required.

### 3. [P2] A terminal reset failure does not settle older confirming barriers

Evidence: the non-reset outcome branch calls `projectTerminalCloudOutcome`, publishes, and returns at [studio-editing-session.ts:2143](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2143>), [studio-editing-session.ts:2146](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2146>), and [studio-editing-session.ts:2148](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2148>). It never calls `settleCloudWaiters`. The successful reset branch does, at [studio-editing-session.ts:2183](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2183>).

Repro, for both operations:

1. Start a clean degraded owner. Start a barrier, return `undetectable / null` from its probe, and hold its following draft read.
2. Start `reset-to-original`. Allow its separate confirmation to complete using an empty draft read.
3. Return `{ kind: "rejected", code: "INVALID_EDIT" }` from `cloud.reset`.
4. Await reset completion while keeping the first draft read held.

Observed:

```json
{"resetResult":{"kind":"cloud-blocked","reason":"semantic-rejection","code":"INVALID_EDIT"},"cloud":{"state":"rejected","revision":3,"dirty":false,"rejectionCode":"INVALID_EDIT","rejection":{"message":null,"details":null}},"results":[]}
```

The reset caller receives the terminal result, but the older barrier remains pending. Releasing its draft read finally resolves it to the same terminal rejection. A permanently pending read leaves it unresolved. The missing settlement call is also present for the other non-reset terminal outcomes handled by this branch; the independent repro specifically exercised rejection.

Fix: call `settleCloudWaiters` after projecting a terminal reset outcome and before returning. Test an older held confirmation across rejected, authentication-lost, missing, and revision-conflict reset outcomes. Successful reset already settles the held confirmation in my tests.

## Original findings and Fable notes

| Finding | Re-check result |
| --- | --- |
| Quota-sensitive presence probe shorter than coordinator probe | Closed for the reported quota model. [local-editor-draft.ts:68](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/local-editor-draft.ts:68>) runs one exact clip-specific set/remove. Both coordinator [studio-editing-session-browser.ts:272](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:272>) and presence [studio-pending-elsewhere.ts:99](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:99>) call it. With UUID-sized IDs and 64-character headroom, all four recorded probes used the same 110-character key-plus-value cost and failed identically. The real adapter became degraded; native BroadcastChannel returned dirty; both project guard and reader prepare blocked. This was a controlled quota model, not a real browser quota test. |
| Detached waiter after acknowledgement | Original repro closed. [studio-editing-session.ts:1438](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1438>) registers the handle; [studio-editing-session.ts:1530](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1530>) settles it terminally. My direct-reader and post-ack degraded-owner held-read cases, for each operation, returned `closed` before the read was released and produced exactly one result. Findings 1–3 show the remaining cancellation gaps. |
| Acknowledgement cleanup clears newer edit protection | Closed. Acknowledgement calls the shared removal helper at [studio-editing-session.ts:1701](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1701>), and [studio-editing-session.ts:3443](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3443>) checks ownership, authorizing identity, and current cloud content. I held acknowledgement removal, made a newer offline edit, and held its write. Protection and the actual beforeunload prevention remained on; they cleared after the newer write completed. |
| Baseline moves during removal | Closed for the edit/save/undo/ack repro. Undo's removal remained held while the acknowledgement moved the cloud baseline. The content check at [studio-editing-session.ts:3445](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3445>) rejected the obsolete durability declaration. The acknowledgement queued the undone document against the new baseline at [studio-editing-session.ts:1714](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1714>). Protection stayed on until that write completed. |
| Duplicated storage probe | Closed. Both callers use the same exported helper, cited above. |
| Degraded owner offered unavailable Take over copy; Save paused after own save | Closed. [checkpoint-cloud.ts:18](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/checkpoint-cloud.ts:18>) selects the copy using `canTakeOver`; the shell passes `ownership.kind !== "degraded"` at [studio-shell.tsx:1878](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:1878>). Save uses [checkpoint-cloud.ts:79](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/checkpoint-cloud.ts:79>) via [studio-shell.tsx:1895](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:1895>), and both another-tab reasons produce `Changes in another tab` without Take over wording for degraded owners. Independent pure-function checks and the project copy/indicator tests passed. |

## Durability, terminal paths, and probe side effects

- With a writable draft store, neither tested removal race left protection stuck. The queued write completed and set durable/unprotected at [studio-editing-session.ts:3578](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3578>). The ack schedules the write when the baseline moves; a newer ordinary edit schedules its own write.
- When the follow-up write rejected, the session stayed degraded/protected at [studio-editing-session.ts:3584](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3584>), and the degraded timer saved the undone document against revision 4. After acknowledgement at revision 5, cloud was current. With round 6b, device durability intentionally remained degraded, even though removal succeeded. The next offline edit remained protected through the real beforeunload listener. The new guard at [studio-editing-session.ts:3442](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3442>) prevents a successful removal from claiming that a failed draft store can hold future edits. This is degraded capability state, not a content-equality deadlock.
- Dirty ownership loss, convergence to an unresolved conflict, successful reset, and ordinary pagehide with no held checkpoint settled the tracked barrier once in both operations. The failures are the close-time await and terminal reset failure described above. A clean ownership loss does not itself create a terminal `read-only` result under the current rule; the tab becomes a reader and still needs its other-tab check.
- No tested barrier delivered two external results. The set deletion guards final resolution. That alone does not stop cancelled work from running, as finding 1 demonstrates. The pending paths in findings 2 and 3 can remain pending as long as their draft operation does.
- A deduplicated three-clip batch generated six probe storage events, one set and removal per clip. Feeding these events to the actual coordinator listener caused zero ownership losses and zero handoffs. The pre-existing coordinator signal key remained unchanged and no probe key remained. Its listener compares exact signal and lease keys at [studio-editing-session-browser.ts:288](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:288>), so `<signal>:probe` is ignored. When probe removal threw, the fixed per-clip probe key remained with value `"1"`, writability returned false, and the coordinator still ignored that event. This is a bounded storage side effect, not a new functional finding.
- Empty normal-browser batches, with no Web Locks and with a readable empty Web Lock list, both returned success with zero BroadcastChannel constructions and zero query timers. The lock-enabled batch queried locks once. Successful probes left zero keys. The early absent branch is [studio-pending-elsewhere.ts:121](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:121>). These checks do perform synchronous storage probes and ordinary draft reads; they send no coordination query and wait for no query timeout.

## Commit invariants

- Exactly one regular `cloud.save(` call remains, at [studio-editing-session.ts:1617](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1617>), in `startCloudCheckpoint` behind the null-debt guard at [studio-editing-session.ts:1570](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1570>).
- `wakeCloudCheckpoint` is still the only assignment that advances `cloudCommitOwedVersion`, at [studio-editing-session.ts:1544](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1544>). Boundaries enter through it. Finding 1 shows that an already cancelled barrier can incorrectly manufacture a new boundary, despite retaining this structural invariant.
- `resumeCloudCheckpoint` at [studio-editing-session.ts:1549](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1549>) never advances debt. Online recovery and refresh convergence still use it. Other assignments only clear debt.
- The degraded-draft timer at [studio-editing-session.ts:1339](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1339>) is still the only timer that creates a new commit obligation. Draft debounce, cloud retry, and media timers do not independently advance the owed version.

## Verification and scope

- Final project suite from `apps/web`: `bun test "app/(app)/projects/[projectId]"` passed, 1554 passed, 1 skipped, 0 failed across 140 files, 25.91 seconds. This rerun includes the concurrent round-6b changes.
- `bun run --cwd apps/web typecheck` passed after those changes.
- `bun run check:web-split` passed. No build was present, so no bundle scan ran.
- Final independent throwaway suite: 18 passed, 6 failed across 24 tests. The failures are the three cancellation findings above, each tested for checkpoint and prepare. All new failure repros use held draft reads; none relies on a never-returning BroadcastChannel implementation or precise storage quota.
- The throwaway test file, copied helper code, and temporary repo-local results file were deleted. Only this requested report was left by this review. No tracked files were edited or committed. No PostgreSQL gates, builds, or heavy suites ran.

VERDICT: changes required
