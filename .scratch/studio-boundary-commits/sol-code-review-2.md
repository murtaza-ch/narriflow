# Studio boundary commits re-review

1. **[P2] Online resume promotes ordinary edits into a new owed commit.** [studio-editing-session.ts:2831](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2831), [studio-editing-session.ts:1373](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1373)

   Trim to 12–38 without a waiter, let that save fail transiently, make an ordinary B-roll edit during backoff, then go offline and online. The online callback correctly detects an existing obligation, but calls `wakeCloudCheckpoint`, which replaces its version with the latest document version. The retained attempt still contains only the trim. When its retry succeeds, `payOwedCommit` cannot clear the newly advanced obligation, so the tail saves the B-roll edit without another boundary. This violates the specified no-waiter behavior: retry the requested commit, then leave later ordinary edits dirty.

   Reproduced using the existing `ControlledCloud`, `ManualRuntime`, and `makeSession` helpers loaded into an in-memory Bun script, without changing source. The three save bodies had B-roll URLs `[null, null, "https://cdn.example.com/ordinary.mp4"]`, all with window `[12,38]`. After acknowledging the retry at revision 4, the third save immediately entered `saving`. Preserve the existing owed version when resuming transport; only a new boundary should advance it.

2. **[P2] A queued wake bypasses cleared obligations and terminal states.** [studio-editing-session.ts:1446](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1446)

   Start a trim save for 12–38, then trim to 14–36 while its HTTP request is running. The second boundary sets `cloudWakeRequested`. If the first response is `authentication-lost`, `settleCloudWaiters` clears the owed version, but the queued-wake branch unconditionally calls `startCloudCheckpoint`. Its guard at line 1387 checks neither the owed version nor terminal cloud state. A second PUT starts immediately and replaces the authentication error with `saving`, although the contract says retries stop at terminal/blocked states.

   The same bypass leaves the earlier Device Draft cleanup finding only partly fixed. Perform the same 12–38 trim again while its save is running, acknowledge that save, defer `drafts.remove`, then make an ordinary B-roll edit before releasing removal. The saved acknowledgement pays the obligation, but the already queued wake still saves the ordinary edit after cleanup.

   Both sequences were reproduced with the existing fake helpers in an in-memory Bun script. The authentication sequence produced two saves and final state `saving`, revision 3. The cleanup sequence produced two saves with B-roll URLs `[null, "https://cdn.example.com/ordinary.mp4"]` and final state `saving`, revision 4. Consume queued wakes through the same owed/terminal checks as the ordinary continuation; a wake alone must not authorize a save.

## Previous findings

- The newer trim during retry is fixed in the reported sequence. The owed version survives an older acknowledgement at lines 1464–1470, and the added regression test passes. Finding 1 above exposes a different version-advancement path.
- Paying the obligation before the cleanup await fixes the original single-trim cleanup sequence at lines 1486 and 1502. A previously queued wake still reproduces the unwanted save, as finding 2 describes.
- The shortcut propagation finding is fixed by the single window capture listener and matching cleanup at [studio-shell.tsx:2279](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:2279). `takeSaveShortcut` prevents default and ignores repeats; the bubble listener returns on `defaultPrevented`. The other relevant window capture listeners handle input modality, Escape, transcript Delete, and Shift-Cmd/Ctrl-C, not Save. A same-document Dialog portal does not precede window capture. No conflicting Save handler or double-fire path was found in the inspected code. The existing tests cover the helper, not mounted event propagation.
- AI title suggestions now await `beforeServerRead`, check cancellation generation after the await, and stop with an error on checkpoint failure at [clip-actions-menu.tsx:197](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clip-actions-menu.tsx:197). The Studio passes `checkpointCloud` at `top-bar.tsx:379`. This addresses the saved transcript read at `packages/services/src/clip.service.ts:1129`.

## Other checks and verification

Reviewed document-version changes and obligation clearing across reset-to-original, conflict choices, revert-to-cloud, resume merge, ownership loss/take-over, close during save, and revision-conflict convergence. The added clean-merge retry test passes. No additional actionable finding was established in these paths. Ordinary edits and recovered dirty drafts have no automatic save entry point apart from the continuation failures above.

The earlier “Remove it” checkpoint is present at `studio-shell.tsx:2080`. Audit section 3, line 70, still incorrectly says it no longer re-saves by itself; update that description to match the explicit recovery action. Audit row 17 records the title-suggestion barrier.

Ran from `apps/web`:

```text
bun test "app/(app)/projects/[projectId]/clips/[clipId]/studio"
1209 pass
1 skip
0 fail
18005 expect() calls
Ran 1210 tests across 108 files. [16.71s]
```

The targeted interleavings above are not covered by the passing suite. No PostgreSQL gates, build, or other heavy suites were run. Only this report was written; implementation files were not edited.

VERDICT: changes required
