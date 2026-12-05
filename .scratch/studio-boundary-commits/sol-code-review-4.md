1. **[P2] Rebase the retained attempt before continuing an owed commit after a changed-head resume.** [studio-editing-session.ts:1770](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1770)

   Start at revision 3, edit B-roll, request `prepare-cloud-revision`, and return a transient failure. Before its retry, let another writer change the caption font size at revision 4, then perform `resume`. The refresh merges correctly and advances `cloudRevision` to 4 at line 1715, but leaves `cloudAttempt` holding the revision-3 envelope. The added continuation at line 1770 calls `resumeCloudCheckpoint`, and `startCloudCheckpoint` reuses that old attempt at line 1409. Its second PUT therefore still has `baseRevision: 3` and the old font size, rather than the merged document based on revision 4.

   That PUT legitimately returns `revision-conflict, currentRevision: 4`: the documents differ and the base is stale, as enforced by `packages/services/src/clip-editor-document-persistence.ts:654` and `:659`. The conflict handler at [studio-editing-session.ts:1578](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1578) then requires `max(cloudRevision + 1, currentRevision)`, which is **5**. The server still holds revision 4. Every subsequent head read is rejected as stale, leaving editing disabled and the export preparation waiter unresolved indefinitely. Export awaits that waiter without a timeout at `studio-shell.tsx:1909`.

   Reproduced from `apps/web` with the existing `ControlledCloud`, `ManualRuntime`, and `makeSession` helpers compiled and imported in memory. No implementation or test files were changed. Observed:

   ```text
   after merged resume:
     save envelopes: [{baseRevision:3,fontSize:84}, {baseRevision:3,fontSize:84}]
     session cloud revision: 4
   after returning revision-conflict/currentRevision:4 and advancing 15 fake minutes:
     saves: 2
     status: starting
     cloud: {state:retrying, revision:4, dirty:true}
     prepare waiter: unresolved
     refresh diagnostic: stale cloud revision 4
   ```

   Preserve the obligation while discarding or rebuilding the obsolete retry envelope when adopting a changed head, so the continuation saves the merged document against revision 4. Add a transient-save → changed-head resume → completed preparation regression test. The existing clean revision-conflict test clears the attempt before refreshing, so it does not cover this sequence.

   Historical comparison: committed `HEAD` also strands this sequence, but differently. The same in-memory reproduction against `git show HEAD:.../studio-editing-session.ts` produces one save, `ready/pending`, revision 4, and an unresolved waiter after 15 fake minutes because the refresh cancels the retry. The newly added continuation attempts recovery but reuses the stale envelope and enters the impossible revision-5 refresh loop. This finding concerns that incomplete changed-head continuation; it does not claim the original stranded waiter began in this change.

The round-3 findings are fixed in their reported sequences. The new regression tests pass. I also reproduced the late-response sequence with both `server` and `offline` transient outcomes: each leaves exactly one save and the later ordinary edit pending. The unchanged-head deferred-refresh test now completes its preparation waiter.

The entry guard preserves the other reviewed callers. Reset creates its checkpoint waiter and owes a version before saving while `resetInProgress` permits the drain. `retry-cloud-save` calls `wakeCloudCheckpoint` after restoring pending/offline state, so both authentication-loss and rejection retries owe a new commit; additional in-memory checks confirmed both reach current. Revert returns to the cloud document and clears the obligation. Take-over and recovered drafts do not save on their own. Unmount checkpoints through a waiter; pagehide keepalive remains independent of the regular-save guard. Leave/unmount timeouts and terminal/close waiter resolution still work. Ordinary edits, online recovery, queued wakes, cleanup awaits, conflict choices, and no-waiter trim acknowledgements yielded no additional established finding.

Verification from `apps/web`:

```text
bun test "app/(app)/projects/[projectId]/clips/[clipId]/studio"
1214 pass
1 skip
0 fail
18019 expect() calls
Ran 1215 tests across 108 files. [16.99s]
```

Scoped `git diff --check` passed. No PostgreSQL gates, build, or heavy suites were run. Only this report was written.

VERDICT: changes required
