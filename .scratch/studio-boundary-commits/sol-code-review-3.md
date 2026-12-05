# Studio boundary commits, third review

1. **[P2] A stale transient response can save ordinary edits after its obligation was cleared.** [studio-editing-session.ts:1547](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1547), [studio-editing-session.ts:1754](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1754)

   Trim to 12–38 and let its PUT remain in flight. Undo back to the cloud document, then make an ordinary B-roll edit. Undo clears `cloudAttempt` at line 1242 and the owed version through `settleCloudWaiters` at line 1358. If the original PUT now returns a transient server failure, `handleCloudOutcome` still schedules a retry unconditionally. The new tail guard correctly returns because nothing is owed, but the timer calls `startCloudCheckpoint` directly. Its entry guard at lines 1394–1400 does not check the owed version. Because Undo cleared the retained attempt, it constructs a fresh attempt containing the ordinary edit and saves it without another boundary.

   Reproduced from `apps/web` using the existing `ControlledCloud`, `ManualRuntime`, and `makeSession` helpers compiled and imported in memory. No source or test file was modified. After advancing the fake clock 1,000 ms, the save bodies were:

   ```json
   [
     { "window": [12, 38], "broll": null },
     { "window": [10, 40], "broll": "https://cdn.example.com/ordinary.mp4" }
   ]
   ```

   Acknowledging the second request leaves `current`, revision 4, dirty false. The same sequence also reproduced with a transient `offline` outcome. The server-failure sequence alone establishes the defect. This violates the new contract that ordinary edits and Undo do not commit, and that retries require an outstanding obligation. Fence the stale outcome or gate the timer/start path on an owed commit, then add this interleaving as a regression test.

Both round-2 findings are fixed in their reported sequences. Online recovery and clean-merge recovery use `resumeCloudCheckpoint`, which preserves the owed version. The save tail now checks the obligation, dirty state, and terminal result before consuming a queued wake. The three new regression tests pass, including the queued authentication failure and the already-paid queued trim during Device Draft cleanup.

The requested stranded-commit check also found an **existing issue, reproduced on both this working tree and committed `HEAD`**. It is not counted as a regression or the reason for this verdict. Start a checkpoint, return a transient failure, begin `resume` with a deferred head load, and advance the retry timer while status is `starting`. `startCloudCheckpoint` returns at line 1398, consuming the timer. Resolve the head load with the unchanged revision/document. The early return at [studio-editing-session.ts:1672](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1672) restores `ready`/`retrying` without restarting the obligation. After ten fake minutes, both versions had one save, zero timers, dirty true, and an unresolved checkpoint waiter. A prepare waiter can therefore remain pending until another external wake; the export handler awaits that waiter without a timeout. In-app leave and unmount have their existing five-second timeout, so they do not trap navigation indefinitely. This answers the waiter question but predates this change.

Reviewed the remaining boundary and lifecycle paths: leave/unmount, pagehide keepalive, export preparation, checkpoint waiters, window trim, Cmd/Ctrl-S capture, retry-cloud-save, Remove it, transient backoff, online recovery, revision-conflict convergence, recovered drafts, take-over, reset, revert, conflict choices, and close during save. No additional actionable regression was established. The audit still describes the old boolean flag and incorrectly says Remove it does not re-save; the shell explicitly checkpoints after removal at line 2080.

Verification from `apps/web`:

```text
bun test "app/(app)/projects/[projectId]/clips/[clipId]/studio"
1212 pass
1 skip
0 fail
18014 expect() calls
Ran 1213 tests across 108 files. [16.93s]
```

Scoped `git diff --check` passed. No PostgreSQL gates, build, or heavy suites were run. Only this report was written.

VERDICT: changes required
