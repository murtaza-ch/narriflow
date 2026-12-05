# Round 11 independent review

The exact Round 10 stall is fixed for both operations. One further P2 is reproducible: a reader refresh survives a successful direct take-over, blocks barriers, and can subsequently restore the old reader ownership.

Reviewed the uncommitted `dev` tree at HEAD `0153342647aa24cfb389c26502de178cb5354c60`. Source SHA-256: `102d90935acffc7abfc335547550a15c2807fc4e049dd9af3c43b2130e1939bf`.

## Finding

### [P2] Successful take-over does not invalidate a reader's in-flight resume

Take-over is explicitly available to a reader even while its status is `starting` at [studio-editing-session.ts:580](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:580>). `takeOver` accepts that state but neither ends the live refresh token nor changes any of the generations checked by that refresh at [studio-editing-session.ts:3384](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3384>). Its successful reconciliation installs writer ownership and settles ordinary cloud waiters at [studio-editing-session.ts:3482](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3482>), but a barrier arriving afterwards still waits on the old token at [studio-editing-session.ts:1383](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1383>).

Concrete public-API repro, independently run for both `checkpoint-cloud` and `prepare-cloud-revision`:

1. Start a clean reader at revision 3, ownership generation 1.
2. Call `resume`; hold its head load. Take-over remains an advertised capability.
3. Call `take-over`. Let its separate head load return the same revision/document, and let acquisition succeed at generation 2. The operation returns `ownership-acquired`; the snapshot is `ready`, writer generation 2, cloud `current` and clean.
4. Call the barrier. After 100 microtask turns it is still pending.
5. Release the old resume's head at revision 3 with the unchanged document. The barrier completes, but the snapshot is now reader generation 1.

Observed:

```json
{"type":"checkpoint-cloud","beforeOldHead":[],"afterOldHead":[{"kind":"cloud-current","revision":3}],"resumeResult":{"kind":"cloud-refreshed","revision":3,"convergence":"current"},"ownership":{"kind":"reader","generation":1}}
{"type":"prepare-cloud-revision","beforeOldHead":[],"afterOldHead":[{"kind":"cloud-prepared","revision":3}],"resumeResult":{"kind":"cloud-refreshed","revision":3,"convergence":"current"},"ownership":{"kind":"reader","generation":1}}
```

The old refresh passes `refreshIsCurrent` because take-over moved neither session generation, document version nor refresh generation at [studio-editing-session.ts:1905](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1905>). Its same-head resume branch then restores the entire pre-refresh reader projection at [studio-editing-session.ts:1970](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1970>).

A hung reader refresh therefore blocks save/export confirmation after successful ownership acquisition. A late successful refresh also disables editing by overwriting that acquisition. When take-over supersedes a reader refresh, invalidate its execution and end its token together; ending the token alone would leave the late publication possible. Released barriers must re-evaluate after the take-over's intermediate ownership state is installed.

This is a newly reproduced P2 in the requested missing-lifecycle-path audit. It is not claimed to have been introduced by Round 11. It differs from Round 10's repro because no ownership-loss event occurs before take-over, so `loseOwnership` never supplies the invalidation.

## Exact Round 10 repro is closed

The existing parameterized test at [studio-editing-session-cloud.test.ts:3329](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3329>) reproduces the previous sequence exactly: writer resume held, ownership lost, take-over succeeds, new resume completes, then barrier requested while the old head is still held. Both operations now complete once at revision 3 before that old load is released.

`loseOwnership` ends the old token at [studio-editing-session.ts:3118](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3118>). A new refresh installs its own token at [studio-editing-session.ts:1856](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1856>), and its completion clears that token regardless of the dead fetch. There is no counter left to revive.

## Token regression checks

- Independent throwaway tests covered both operations and both old-load outcomes, success and rejection. A save-conflict refresh superseded a held resume; barriers waited on both sides of that replacement. The old resume then completed while the new head remained held. It published nothing, returned transient, and neither barrier answered or escaped into the transient `starting / revision-conflict` projection. Releasing the new head and acknowledging the merged save resolved every barrier once at revision 5.
- Re-evaluation waits on the replacement token at [studio-editing-session.ts:1388](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1388>). Supersession installs it synchronously before promise continuations run. The old `finally` cannot clear it because of the identity check at [studio-editing-session.ts:1864](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1864>). Refresh-generation fencing rejects both late success and late rejection before publication. Ownership loss and close instead invalidate through session generation.
- Close first settles terminal handles and then ends the token at [studio-editing-session.ts:1056](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1056>). Cancelled continuations check liveness before re-entry. The held-refresh close and ownership-loss tests pass for both operations.
- Reset ordinarily starts only from `ready` at line 2162 and waits through `waitForCloudCurrent` at line 2173. A refresh inside its checkpoint owns the same `finally`; reset does not independently invalidate it. Terminal reset outcomes project `ready` before settlement at line 2221; successful reset projects `closed` at line 2246. No reset-specific token leak was found.
- Head-load exceptions are caught and retried without ending a refresh that is still live at line 1930. Any eventual return or rejection executes the wrapper's `finally`. Take-over load failure/stale-head paths call `loseOwnership` at lines 3451 and 3461. The direct successful take-over path is the missing invalidation described above.

## Deleted filter

No reachable normal settlement caller was found with both `status === "starting"` and `cloud.state === "revision-conflict"`. A save-conflict refresh creates that temporary combination, but it runs inside the single save's awaited outcome handler, so another save cannot complete against it. Refresh exits assign `ready` or `conflict` before settlement. Conflict resolution assigns `ready`; undo-to-clean assigns `current`; terminal save outcomes assign their terminal cloud state; close and ownership loss assign `closed` or `ready`; reset exits likewise set their final status; take-over settles only after installing the reconciled projection.

I independently copied the complete cloud test suite to an untracked throwaway test and ran it against an untracked source copy whose `settleCloudWaiters` throws on the deleted filter's exact condition. Every copied cloud test and the four completion-order tests passed. The throw never fired, including in the later reader/take-over repro. No tracked source was instrumented. This supports deletion; the finding above concerns an unended token and a stale projection, not the removed filter.

## Commit invariants

- Exactly one regular `cloud.save(` call remains, inside `startCloudCheckpoint` at [studio-editing-session.ts:1654](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1654>), guarded by rejection of `cloudCommitOwedVersion === null` at line 1607.
- Boundaries use `wakeCloudCheckpoint`: explicit retry at line 1146, window change at 1279, degraded-draft timer at 1343, registered barrier at 1419. Only that method advances the owed version at [studio-editing-session.ts:1581](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1581>); other assignments initialize or clear it.
- Recovery uses `resumeCloudCheckpoint` at [studio-editing-session.ts:1586](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1586>), which requires existing debt and never advances the owed version. Refresh recovery calls it at lines 1980 and 2050; online recovery at 3163. Save tails and retry callbacks retain the guarded save path.

## Verification

- Original allowed project suite: 1,598 passed, one skipped, zero failed across 140 files, 27.68 seconds. This includes both exact Round 10 repros and the six new permanent regression cases.
- `bun run --cwd apps/web typecheck` passed.
- `bun run check:web-split` passed; no build present for bundle scanning.
- Allowed project suite with copied guarded cloud tests and four independent completion-order cases: 1,758 passed, one skipped, zero failed across 141 files, 28.00 seconds.
- Same suite with the two direct reader/take-over cases added: 1,758 passed, one skipped, two failed across 141 files, 26.68 seconds. Both failures are the P2 above. Both tests release the old head and record the resulting ownership regression before asserting, so the observation is not just a test timeout.
- Removed both throwaway files. No tracked source file was edited or committed. No PostgreSQL gates, build or heavy suite ran.

## Residuals

- The previously recorded same-head resume restoring a stale saving projection remains outside this change.
- Deferred-I/O tests do not exercise actual browser IndexedDB stalls.

VERDICT: changes required
