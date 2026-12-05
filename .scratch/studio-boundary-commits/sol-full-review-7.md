# Round 7 independent re-check

Changes are required. All three Round 6 reproductions are closed, and Round 6b is intact. I reproduced one new regression in the central publication hook and one remaining cancellation gap for regular cloud waiters.

Reviewed the uncommitted `dev` working tree at HEAD `0153342647aa24cfb389c26502de178cb5354c60`, including the Round 6b and Round 7 notes in `audit.md`. SHA-256 of the reviewed `studio-editing-session.ts`: `e6c694437f6a27ed57fe2718df4ee2f2913b1d197643f29ead64e71137a28dec`.

`S` means `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`. All scenarios use the public session API, controlled cloud responses and explicitly deferred draft operations. These are deterministic asynchronous reproductions. I did not stall IndexedDB in a real browser.

## Findings

### 1. [P2] Publication cancels confirming barriers during a recoverable revision conflict

Evidence: [studio-editing-session.ts:2227](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2227>) invokes the new hook on every publication. The hook calls `cloudTerminalResult` at [studio-editing-session.ts:1469](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1469>), which treats `cloud.state === "revision-conflict"` as terminal at [studio-editing-session.ts:1534](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1534>). However, ordinary save-conflict recovery deliberately publishes `status: "starting", cloud.state: "revision-conflict"` before loading and merging the remote head at [studio-editing-session.ts:1829](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1829>) and [studio-editing-session.ts:1841](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1841>). That projection is transient.

Repro, repeated for `checkpoint-cloud` and `prepare-cloud-revision`:

1. Start a clean degraded owner with readable draft storage. Start an older barrier and hold its other-tab draft read.
2. Make an ordinary B-roll edit. Start a second barrier, which requests a save at revision 3.
3. Return `revision-conflict / currentRevision: 4` from that save. Hold the recovery head load.
4. Flush microtasks. The older barrier has already returned `cloud-blocked / revision-conflict` while the session is still `starting`.
5. Release the head load with revision 4 and a disjoint caption-font edit. Recovery merges without conflict, saves the merged document, and receives revision 5. Release the older draft read last.

Observed for checkpoint:

```json
{"during":{"status":"starting","cloud":"revision-conflict"},"older":[{"kind":"cloud-blocked","reason":"revision-conflict"}],"regular":[{"kind":"cloud-current","revision":5}],"saves":2}
```

Prepare has the same early failure, while the regular barrier returns `cloud-prepared / revision: 5`. The older promise cannot recover because its handle has been removed. An export using that older prepare fails even though the session successfully reconciles and saves. Its caller rejects every result other than `cloud-prepared` at [studio-shell.tsx:1957](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:1957>).

To isolate causality, I copied the session module to a throwaway sibling and removed only the new hook invocation. Both conflict reproductions then passed: the older barrier stayed pending during refresh and returned the successful revision-5 result after its read was released. No tracked source was modified.

Fix: distinguish recovery-in-progress from final terminal states before settling confirming barriers. In particular, a save-conflict refresh with `status: "starting"` must not be finalized as a terminal revision conflict. Preserve prompt cancellation for close, ownership loss and actual terminal reset outcomes. Add the two held-confirmation/disjoint-merge cases above.

This needs overlapping operations and ordinary save-conflict recovery. A delayed other-tab probe or draft read creates the overlap. It does not require precise storage quota or an impossible storage response.

### 2. [P2] Close still leaves regular save waiters pending behind draft I/O

Evidence: [studio-editing-session.ts:1052](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1052>) publishes the closed state. The new hook settles only `confirmingBarriers`. Close then awaits the draft checkpoint at [studio-editing-session.ts:1061](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1061>) before settling `cloudWaiters` at [studio-editing-session.ts:1073](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1073>). The draft queue has no timeout; the real transaction promise waits for completion, abort or error at [local-editor-draft.ts:263](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/local-editor-draft.ts:263>).

Repro, repeated for both operations and for both normal `writer` and `degraded` ownership:

1. Start an owner with a writable draft store, but hold its next write.
2. Make an ordinary edit and start the barrier. It becomes a regular `cloudWaiter`; its save is waiting for the held draft write.
3. Start `close / pagehide` and flush microtasks without releasing the write.

Observed:

```json
{"status":"closed","barrierResults":[],"closeFinished":false}
```

The already terminal session has no possible successful save result, but the waiter remains pending. Releasing the draft writes allows close to finish and finally delivers `cloud-blocked / closed`. All four cases delivered exactly one result after release and made zero regular cloud requests. If draft I/O stays pending, so does the waiter.

This is the regular-waiter counterpart of the Round 6 close finding. The confirming-barrier fix works, but terminal cancellation remains incomplete. It is an existing gap, not caused by the new hook.

Fix: settle regular waiters at the closed transition, before awaiting draft persistence. If clearing commit debt must remain separate, separate promise cancellation from debt cleanup. Do not make terminal notification depend on draft cleanup. At this point close has already incremented the session generation and cleared cloud timers, and `startCloudCheckpoint` rejects the closed generation before calling the cloud at [studio-editing-session.ts:1618](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1618>). Add held-write close tests for regular checkpoint and prepare waiters.

This reproduces with a normal exclusive writer and delayed draft I/O. No quota model is involved. A permanently stalled transaction was modeled, not demonstrated in a browser; an ordinary slow transaction still delays terminal notification by its full duration.

## Round 6 reproductions and Round 6b

| Previous finding | Re-check |
| --- | --- |
| Cancelled confirmation re-enters and saves later edits | Closed for both operations. Ownership loss resolves `read-only`; after takeover and a later ordinary edit, releasing the obsolete read causes zero saves and no second result. The handle is checked at [studio-editing-session.ts:1450](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1450>) before basis comparison and re-entry. Final resolution also remains guarded at [studio-editing-session.ts:1436](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1436>). |
| Close awaits a draft checkpoint before cancelling confirming barriers | Closed for confirming barriers, both operations. With the confirmation read and newer draft write held, `closed` arrives before either is released. The first closed publication at line 1052 reaches the hook at line 2227. Finding 2 covers the distinct regular-waiter gap. |
| Terminal reset failure leaves older confirming barriers unsettled | Closed for rejected, authentication-lost, missing and revision-conflict, both operations. The older result arrives while its read is held. The failure publishes at [studio-editing-session.ts:2161](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2161>) and now settles regular waiters at line 2162. |
| Round 6b degraded-store guard | Confirmed. [studio-editing-session.ts:3458](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3458>) refuses to declare durability after storage failed. Both the successful-removal-after-failed-write case and the conflict-cloud-choice case pass. A later offline edit stays degraded/protected; the first case exercises the real `beforeunload` listener and `checkpointBeforeLeaving` returns `confirm`. Clean content can leave without confirmation while retaining the degraded capability for later edits. |

## Publication, ordering and reset debt

- The hook itself invokes only native promise resolvers through self-removing handles. Promise reactions do not run synchronously inside `publish()`. A subscriber can cause nested publication. I exercised that by dispatching playback pause from the ownership-loss notification. Both operations resolved once as `read-only`, and releasing the old read caused no save. The nested call did not duplicate settlement.
- Publishing during an unfinished transition is possible. Finding 1 is a concrete example where the new hook mistakes that transition for a final result. Settling confirming barriers earlier than regular waiters is otherwise safe only when the reported result is actually terminal.
- A confirming barrier can resolve before `close()` finishes its draft checkpoint. That is the intended cancellation behavior and passes the original repro. Regular waiters currently do not get the same guarantee, as finding 2 shows.
- I exercised regular waiters during reset by first returning a transient reset failure, then requesting prepare while the clean cloud projection was `retrying`. Prepare stayed pending and created an obligation. Waking reset and returning each of the four terminal outcomes settled both the regular waiter and the older held confirmation to the reset's terminal result.
- Clearing that reset obligation is correct. The reset's initial checkpoint has already drained preceding edits, reset blocks mutations while it runs, and its terminal result ends the queued request. For all four outcomes, a later ordinary edit plus offline/online recovery and 60 seconds of manual time caused zero saves. A fresh explicit boundary then saved successfully. I found no required commit lost by the added settlement call.
- The starting-state subscription in `waitForCloudCurrent` re-enters when status leaves `starting`, including close. Existing terminal save outcomes, dirty ownership loss, actual merge conflicts and successful reset retain their settlement paths. The unbounded terminal waiter reproduced here is close with regular waiters behind held draft I/O.

## Commit invariants

- One regular `cloud.save(` call remains, in `startCloudCheckpoint` at [studio-editing-session.ts:1631](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1631>), behind the null-debt guard at line 1584.
- Boundaries enter through `wakeCloudCheckpoint`. Its assignment at [studio-editing-session.ts:1558](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1558>) is the only assignment advancing `cloudCommitOwedVersion`; other assignments initialize or clear it.
- Recovery uses [studio-editing-session.ts:1563](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1563>) `resumeCloudCheckpoint`, which requires existing debt and never advances it. Online recovery calls it at line 3100; refresh convergence also retains it.
- The degraded-draft timer remains the only timer creating a commit obligation, at [studio-editing-session.ts:1339](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1339>). Retry timers resume existing work. Draft debounce and media timers do not advance debt.

## Verification and scope

- Project suite from `apps/web`: `bun test "app/(app)/projects/[projectId]"` passed, 1566 passed, 1 skipped, 0 failed across 140 files, 26.43 seconds. This run used the real working-tree module and did not include the throwaway suite.
- `bun run --cwd apps/web typecheck` passed.
- `bun run check:web-split` passed. No build was present, so no bundle scan ran.
- Final throwaway suite against the real module: 20 passed, 6 failed across 26 tests. The failures are finding 1 for both operations and finding 2 for both operations under normal and degraded ownership. Passing cases cover all previous repros, all four reset outcomes with a regular waiter, both Round 6b cases and nested publication.
- Causality check against a copied module with only the central hook invocation removed: both finding-1 tests passed.
- Deleted the throwaway test files, copied module and temporary output. Only this requested report remains from this review. No tracked source was edited or committed. No PostgreSQL gates, builds or heavy suites ran.

VERDICT: changes required
