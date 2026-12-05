# Round 8 independent re-check

Changes are required. Both exact Round 7 reproductions now pass, but the recoverable-conflict fix still fails when the held read completes during refresh. The new blanket `starting` guard also regresses cancellation when a regular save returns a terminal response during resume.

Reviewed the uncommitted `dev` working tree at HEAD `0153342647aa24cfb389c26502de178cb5354c60`, including `audit.md` Round 8. SHA-256 of `studio-editing-session.ts`: `2e0a56b2986bf51c231071faa7adb57ace37c3bf2492bc98b90b75196e3910a5`.

Reproductions use the public session API with controlled cloud responses and deferred draft I/O. They are deterministic asynchronous tests, not demonstrations of a stalled IndexedDB transaction in a browser. Each new scenario was run for `checkpoint-cloud` and `prepare-cloud-revision`.

## Findings

### 1. [P2] A confirmation completing during refresh still reports a recoverable conflict as terminal

The new publication guard covers only `settleConfirmingBarriersIfTerminal`. After the other-tab check resolves, [studio-editing-session.ts:1454](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1454>) still calls `cloudTerminalResult` and returns its result before basis comparison or `waitForCloudCurrent` can defer through `starting`.

Repro:

1. Start a clean degraded owner. Start an older barrier and hold its other-tab draft read.
2. Make a B-roll edit and start a second barrier. Let its regular save reach the cloud.
3. Return `revision-conflict / currentRevision: 4` and hold the recovery head load. The session publishes `starting / revision-conflict` at [studio-editing-session.ts:1841](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1841>).
4. Release the older draft read now, while the recovery head is still held. The older barrier immediately returns `cloud-blocked / revision-conflict`.
5. Release the head with revision 4 and a disjoint deleted-range edit. The merged save succeeds at revision 5. The second barrier succeeds, but the older barrier has already failed.

Observed for prepare:

```json
{"during":[{"kind":"cloud-blocked","reason":"revision-conflict"}],"older":[{"kind":"cloud-blocked","reason":"revision-conflict"}],"regular":[{"kind":"cloud-prepared","revision":5}]}
```

Checkpoint gives the same early failure, with the second result `cloud-current / revision: 5`. Prepare's failure prevents export at [studio-shell.tsx:1957](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:1957>).

This is a remaining P2 in the same recovery behavior, not a regression caused by the new guard. The exact Round 7 repro released the older read last; that ordering now passes. A slow read that finishes during the network refresh still fails. Apply the recovery-versus-terminal distinction to confirmation completion as well as publication, and add this ordering for both operations.

### 2. [P2] A terminal save response during resume is published only while `starting`, stranding older confirmations

The claim that every real terminal is published with a non-starting status is false for overlapping save and resume. [studio-editing-session.ts:1809](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1809>) projects and publishes terminal save outcomes. `projectTerminalCloudOutcome` preserves the existing status at [studio-editing-session.ts:2031](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2031>). If resume is loading its head, that status is `starting`, so the new guard at [studio-editing-session.ts:1476](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1476>) suppresses cancellation.

Repro:

1. Start a clean degraded owner. Start an older barrier and hold its other-tab draft read.
2. Make an edit, start a second barrier, and hold its cloud save response.
3. Start `resume` and hold its head load. The projection becomes `starting / saving`.
4. Return `rejected / INVALID_EDIT`, `authentication-lost`, or `missing` from the regular save. The second barrier receives the correct terminal result; the older confirmation stays pending.
5. Release resume's head with the unchanged revision-3 baseline. The same-head branch restores `projectionBeforeRefresh` at [studio-editing-session.ts:1916](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1916>), publishing `ready / saving`. The terminal state is never republished with `ready`, and the older confirmation remains pending behind its draft read.

Observed for authentication loss, for both operations:

```json
{"during":{"status":"starting","cloud":"authentication-lost","older":[]},"after":{"status":"ready","cloud":"saving","older":[]},"regular":[{"kind":"cloud-blocked","reason":"authentication-lost"}]}
```

All six combinations reproduce. This does not require an indefinitely held head load: the confirmation remains pending after resume completes. The browser invokes resume on persisted `pageshow` at [studio-editing-session-lifecycle-browser.ts:34](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-lifecycle-browser.ts:34>).

Causality check: copied the session module to an untracked sibling and removed only the new `starting` guard. All six cancellation tests then passed, with the older barrier receiving the same terminal result as the regular waiter while its read remained held. No tracked source was changed.

Distinguish transient refresh projections from actual terminal responses rather than suppressing every terminal while `starting`. Preserve a terminal response across refresh completion, or otherwise ensure it reaches the confirming barriers before that projection is replaced.

## Original reproductions and terminal tracing

| Check | Result and evidence |
| --- | --- |
| Round 7 recoverable conflict, older read released last | Closed for both operations. Both barriers return revision 5. The guard is at session line 1476; the regression tests start at [studio-editing-session-cloud.test.ts:2991](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:2991>). Finding 1 covers the different completion ordering. |
| Round 7 regular waiter behind close-time draft I/O | Closed for both operations under writer and degraded ownership. Results arrive once as `cloud-blocked / closed` before releasing writes, with zero regular saves. Settlement now precedes the draft await at session lines 1056 and 1065. Tests start at [studio-editing-session-cloud.test.ts:3022](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3022>). |
| Close, unresolved merge conflict, ownership loss | Publish `closed` at session line 1051, `conflict` at line 1956, and `ready` at line 3067 respectively. These paths retain prompt confirming-barrier settlement. |
| Failed and successful reset | Failure sets `ready` before projecting its outcome at session lines 2167–2169. Success publishes `closed` at lines 2192–2205. Existing tests for all four failed-reset outcomes pass for both operations. |
| Initialization, takeover and handoff | Initialization and acquired ownership finish with the reconciled `ready` or `conflict` projection; failed takeover publishes `ready` or calls `loseOwnership`. Successful handoff invokes `onOwnershipLost` at [studio-editing-session-browser.ts:348](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-browser.ts:348>); failed handoff restores `ready` at session line 3138. |
| Regular terminal save outcomes | Finding 2 is the exception to the non-starting claim. Save completion does not set status before publishing, and an overlapping resume can erase the terminal projection. |

## Close ordering and commit invariants

Moving regular-waiter settlement earlier in close loses no required work in the reviewed paths. Keepalive is sent at session line 1046, before settlement; it reads the document and revision, not owed debt. The generation increment and cloud timer cleanup precede it at lines 1032–1033. An attempt held on draft I/O rejects the closed generation at lines 1627–1631; an already sent response is rejected by the generation check at line 1647. Neither the remaining draft checkpoint nor coordination close reads `cloudCommitOwedVersion`.

An operation reaching `waitForCloudCurrent` after close gets the terminal result at lines 1389–1390, before the only regular-waiter registration at line 1404. A barrier subscribed during `starting` re-enters that same check on the closed publication. A late confirming read sees its cancelled handle. Removing the later settlement call therefore leaves nothing requiring a second close-time drain.

All requested commit invariants hold:

- Exactly one regular `cloud.save(` call, at [studio-editing-session.ts:1639](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1639>), in `startCloudCheckpoint`, behind its null-owed-version guard at line 1592.
- Boundaries enter through `wakeCloudCheckpoint`. Its assignment at [studio-editing-session.ts:1566](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1566>) is the only assignment advancing the owed version. Other assignments initialize or clear it. The degraded-draft timer uses the same entry.
- Recovery uses [studio-editing-session.ts:1571](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1571>) `resumeCloudCheckpoint`, which requires existing debt and never advances it. Online recovery and refresh convergence retain this path. Retry callbacks also retain the guarded checkpoint path.

## Residuals

- The same-head resume branch restores stale `saving` state even with the Round 8 guard removed. That existing projection race is part of finding 2's trace; it is not counted as a separate regression.
- The comment at session line 1468 still says regular settlement must not move earlier. Close now deliberately does so. This is documentation only.

## Verification

- Unmodified working-tree project suite: `bun test "app/(app)/projects/[projectId]"` from `apps/web`, 1572 passed, 1 skipped, 0 failed across 140 files, 26.47 seconds. This includes all six Round 8 repro tests.
- `bun run --cwd apps/web typecheck` passed.
- `bun run check:web-split` passed; no build was present for a bundle scan.
- Throwaway suite against the real module, run through the allowed project command: 1578 passed, 1 skipped, 8 failed across 141 files. The six copied original repro cases passed; the two read-completion variants and six overlapping-terminal cases failed as described above.
- Causality run against the copied module with only the new guard removed: all six overlapping-terminal cases passed; the complete project invocation had 1578 passed, 1 skipped, 0 failed across 141 files, 28.93 seconds.
- Deleted both throwaway source files and temporary logs. Only this requested report remains from the review. No tracked file was edited or committed. No PostgreSQL gates, builds or heavy suites ran.

VERDICT: changes required
