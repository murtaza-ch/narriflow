# Round 9 independent re-check

Changes are required. Both exact Round 8 reproductions now pass for checkpoint and prepare. The Round 6/7 cancellation tests also pass. Two concrete P2 cases remain: removing the publish hook regresses cancellation when takeover discovers a conflict, and the reset exception still lets a confirmation report a recoverable conflict as terminal.

Reviewed the uncommitted `dev` working tree at HEAD `0153342647aa24cfb389c26502de178cb5354c60`, including `audit.md` Round 9. SHA-256 of `studio-editing-session.ts`: `ac29f4db96cef92bcc04ca2d87dde761b9793714eba0e62451dd00dce2a4ca1b`.

The independent reproductions use the public session API, controlled cloud responses and deferred draft I/O. Both findings reproduce for `checkpoint-cloud` and `prepare-cloud-revision`.

## Findings

### 1. [P2] Takeover can publish an unresolved conflict without cancelling an older confirmation

The removed hook covered a terminal publication that does not call `settleCloudWaiters`. Successful takeover assigns the result of `reconcileOwnedDraft`, publishes it and returns at [studio-editing-session.ts:3417](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3417>). Reconciliation can return `status: "conflict"` at [studio-editing-session.ts:3273](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3273>). There is no settlement call after that terminal projection.

Repro for each operation:

1. Start a clean reader at revision 3. Start the operation and hold the draft read in its other-tab confirmation.
2. Let another writer leave a draft based on revision 3 with a B-roll URL change. Move the cloud to revision 4 with a different B-roll URL change.
3. Call `take-over`. Its separate draft read returns the retained draft, and its head load returns revision 4. Reconciliation finds the B-roll conflict and publishes `status: "conflict"`.
4. Keep the older read held. The older operation remains pending despite the settled unresolved conflict.
5. Release the older read. Only now does the operation return `cloud-blocked / unresolved-conflict`.

Observed for both operations:

```json
{"takeover":"ownership-acquired","status":"conflict","during":[],"after":[{"kind":"cloud-blocked","reason":"unresolved-conflict"}]}
```

This is a Round 9 regression. In an untracked copy of the module, I restored only the removed publish-time terminal settlement with its Round 8 `starting` guard. Both takeover reproductions then passed: the older operation received `unresolved-conflict` while its draft read remained held. The actual tracked source was unchanged.

Add explicit settlement after takeover installs its final projection, including the conflict result. The refresh conflict path already does this at [studio-editing-session.ts:1957](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1957>).

### 2. [P2] The reset exception exposes a recoverable checkpoint conflict to non-reset confirmations

The new guard at [studio-editing-session.ts:1457](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1457>) skips waiting whenever `resetInProgress` is true. Reset sets that flag before its initial checkpoint at [studio-editing-session.ts:2105](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2105>). That checkpoint can itself enter a recoverable save-conflict refresh. The exception applies to every older confirmation, so those confirmations still reach `cloudTerminalResult` against the transient `starting / revision-conflict` projection.

Repro for each operation:

1. Start a clean degraded owner. Start an older operation and hold its other-tab draft read.
2. Make a B-roll edit and call `reset-to-original`. Reset starts its required checkpoint save.
3. Return `revision-conflict / currentRevision: 4` from that save. Hold the recovery head load. The remote document has only a disjoint deleted-range edit.
4. Release the older draft read while that head is held. The older operation immediately returns `cloud-blocked / revision-conflict`.
5. Release the head at revision 4. The disjoint merge succeeds, the merged checkpoint saves at revision 5, and the reset succeeds at revision 6. The older operation has already failed.

Observed for both operations:

```json
{"during":[{"kind":"cloud-blocked","reason":"revision-conflict"}],"after":[{"kind":"cloud-blocked","reason":"revision-conflict"}],"resetResult":"reset-complete"}
```

This is a remaining concrete P2 in the recovery behavior, rather than a new regression from removing the publish hook. It also fails with the old hook restored. Matching the existing exception in `waitForCloudCurrent` avoids the reset's self-loop, but it does not distinguish a reset's own clean checkpoint from an actual cloud-head refresh during that checkpoint. Confirmations must wait through the latter, including older non-reset confirmations, without making the clean reset barrier re-enter itself.

## Requested reproduction checks

All rows below passed for both operations against the real working-tree module.

| Reproduction | Result and evidence |
| --- | --- |
| Round 8: read finishes during a recoverable conflict refresh | Closed in the exact non-reset repro. The operation stays pending during refresh and both operations return revision 5 after the merged save. Guard at session line 1457; tests at [studio-editing-session-cloud.test.ts:3060](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3060>). Finding 2 covers the reset overlap. |
| Round 8: terminal save response during resume | Closed for rejected, authentication-lost and missing, six combinations. The older held confirmation receives the same terminal result as the regular waiter while resume still holds its head. Explicit event settlement is at session line 1802; tests at [studio-editing-session-cloud.test.ts:3093](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3093>). |
| Round 6: close with held degraded draft read or reader probe | Closed promptly, once, before releasing the held operation. Tests at [studio-editing-session-cloud.test.ts:2737](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2737>) and line 2777. |
| Round 6/7: cancelled confirmation, ownership reacquired, ordinary edit, old read released last | Closed. One read-only result and zero saves. The liveness check at session line 1453 runs before re-entry. Tests at [studio-editing-session-cloud.test.ts:2923](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2923>). |
| Round 6/7: confirming read and close-time draft write both held | Closed before either I/O operation finishes. Tests at [studio-editing-session-cloud.test.ts:2942](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2942>). |
| Round 6/7: failed reset while an older confirming read is held | Closed for all four terminal outcomes, eight combinations. Tests at [studio-editing-session-cloud.test.ts:2972](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2972>). |
| Round 7: recoverable conflict, older read released after merged save | Closed. Both barriers succeed at revision 5. Tests at [studio-editing-session-cloud.test.ts:2991](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2991>). |
| Round 7/8: regular waiter behind close-time draft I/O | Closed for writer and degraded ownership. One closed result, zero regular saves. Tests at [studio-editing-session-cloud.test.ts:3022](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3022>). |

## Terminal-event trace

Terminal settlement now drains confirming handles at [studio-editing-session.ts:1543](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1543>), before draining regular waiters. These are the event paths:

| Event | Projection, publication and settlement |
| --- | --- |
| Close | `closed` at session line 1051, publish at 1052, settle at 1056, before draft I/O at 1065. Generation and timers change before this. |
| Unresolved conflict during cloud refresh | `conflict` at 1947, publish at 1956, settle at 1957. |
| Unresolved conflict discovered by takeover | Reconciliation returns `conflict` at 3278; takeover installs and publishes it at 3417–3418, then returns without settlement. Finding 1. |
| Ownership loss with unsaved local edits | Reader/ready projection at 3055, publish at 3063, settle at 3064, producing read-only. Clean ownership loss is not terminal under `cloudTerminalResult`. |
| Save rejected, authentication-lost or missing | Project at 1800, publish at 1801, settle at 1802, including while resume has status `starting`. Rejection of an obsolete document is intentionally nonterminal at 1786–1798. |
| Save revision-conflict | Refresh starts at 1774 and publishes its transient projection at 1840. A real merge conflict settles at 1957; a successful merge publishes ready and settles at 1983–1984. An already-adopted head publishes ready at 1908 and settles at 1909. The transient conflict deliberately has no terminal settlement. |
| Reset terminal failure | Set ready at 2158, project the terminal outcome at 2159, publish at 2160, settle at 2161. Covers rejected, authentication-lost, missing and revision-conflict. |
| Successful reset | Install closed at 2183, clear the reset flag at 2195, publish at 2196, settle at 2197. Independent tests confirmed the older held-read operation receives closed before releasing its read, for both operations. |

The reset exception has no microtask loop in the tested clean degraded reset or successful-reset cancellation paths. A clean reset's own confirmation can return current directly while starting. A confirmation observing a transient retrying/offline reset registers a regular waiter, since dirty is false and state is not current; the checkpoint guard refuses a save and the reset's final event settles it. This does not resolve the separate transient-conflict misclassification in finding 2.

## Commit invariants

- Exactly one regular `cloud.save(` remains, in `startCloudCheckpoint` at [studio-editing-session.ts:1630](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1630>), behind `cloudCommitOwedVersion === null` rejection at line 1583.
- Boundaries go through `wakeCloudCheckpoint`: explicit retry at line 1145, window change at 1278, degraded-draft timer at 1342, and a registered barrier at 1405. Its assignment at [studio-editing-session.ts:1557](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1557>) is the only assignment advancing the owed version. Other assignments initialize or clear it.
- Recovery enters `resumeCloudCheckpoint` at [studio-editing-session.ts:1562](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1562>). It requires existing debt and never advances the version. Refresh completion uses it at lines 1917 and 1987; online recovery uses it at 3098. Retry callbacks and serialized save tails retain the guarded `startCloudCheckpoint` path.

## Residuals

- The same-head resume branch still restores a stale saving projection after a terminal save response. This was recorded in Round 8. Round 9 now delivers that response to the already-confirming operations, so it is not a new finding here.
- Deferred I/O tests exercise deterministic async orderings, not a stalled real-browser IndexedDB transaction.

## Verification

- Unmodified project suite: `bun test "app/(app)/projects/[projectId]"` from `apps/web`, 1,580 passed, one skipped, zero failed across 140 files, 25.77 seconds. This re-runs the exact Round 8 tests and Round 6/7 cancellation tests above.
- `bun run --cwd apps/web typecheck` passed.
- `bun run check:web-split` passed. No build was present for a bundle scan.
- Independent throwaway suite against the real module, through the allowed project command: 1,582 passed, one skipped, four failed across 141 files, 25.69 seconds. The failures are the two findings for both operations. Both new successful-reset cancellation tests passed.
- Causality run with only the old publish hook restored in a copied module: 1,584 passed, one skipped, two failed, 26.12 seconds. Both takeover cases changed to passing; both reset-refresh cases still failed.
- Deleted the throwaway test, copied module and temporary logs. No tracked file was edited or committed. No PostgreSQL gates, builds or heavy suites ran.

VERDICT: changes required
