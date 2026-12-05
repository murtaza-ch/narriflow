# Round 14 independent review

Round 13b closes the Round 13 regression and preserves the Round 12 exclusion. No qualifying P1/P2 finding remains in this narrow review.

Reviewed `dev`, HEAD `0153342647aa24cfb389c26502de178cb5354c60`, plus the uncommitted working tree. Session source SHA-256 before and after verification: `5b0d140c94aeed48afe5a0875604463aa274b4b69b75b8ea94c15c1a3fdc7767`.

## Findings

None. I found no new regression or concrete P1/P2 bug introduced or materially worsened by the boundary-commit change in the requested scope.

## Round 13 repro is closed

I independently repeated the public-API ordering for both `checkpoint-cloud` and `prepare-cloud-revision`, against the current source and an exact `git show 015334264:<session path>` source copy:

1. Start a revision-3 reader with coordination generation 1.
2. Acquire coordination generation 2, holding the take-over's head request.
3. Deliver `onOwnershipLost`, then make revision 4 available.
4. Resume while the obsolete request remains held. Both versions return `cloud-refreshed` at revision 4 and start a second head request. Both barriers return revision 4 before releasing the obsolete request.
5. Release that old revision-3 head. The obsolete take-over returns `unavailable / invalid-state`, produces no snapshot notification, and leaves the session ready / reader at revision 4. Neither version saves.

Observed independently for each barrier:

```json
{"variant":"current","revision":4,"headLoads":2}
{"variant":"HEAD","revision":4,"headLoads":2}
```

The previously reported Round 13 regression therefore no longer reproduces in the working tree; it also does not reproduce on HEAD `015334264`. The permanent six Round 13 tests passed, covering immediate resume, immediate replacement take-over, and obsolete completion during replacement, at [cloud tests:3516](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3516>), [cloud tests:3538](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3538>), and [cloud tests:3548](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3548>).

Ownership loss advances the session generation at [session:3137](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3137>) and restores a ready reader. `takeOverActive()` compares the captured generation with that current value at [session:750](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:750>), so recovery no longer depends on obsolete I/O settling. The wrapper captures its generation at [session:3409](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3409>) and clears only its own value at [session:3414](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3414>).

I also tested the stronger replacement ordering independently for both barriers: after loss, start resume R1, start replacement take-over while R1 is held, finish R1 so it restores `ready`, then finish the obsolete take-over while replacement coordination is still held. Resume R2 and another take-over remain refused, with no new head load or coordination call. Reset, handoff, and repeated start also return unavailable. Replacement acquisition and its head load then complete, retain writer generation 3, answer the barrier at revision 3, and permit resume again. This exercises the generation exclusion when `status === "ready"`, where the status guard alone cannot protect it.

A separate independent case delivered ownership loss while the original coordination acquisition itself was held. A replacement acquisition was admitted immediately, and the original acquisition's late completion did not clear the replacement exclusion.

## Session-generation audit

There are exactly two writes after the field's initialization at [session:712](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:712>): close increments it at [session:1043](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1043>), and `loseOwnership` increments it at [session:3137](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3137>). No other path assigns, increments, or resets it.

- `runTakeOver` captures the generation at [session:3423](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3423>) and checks it after acquisition, head/draft loading, and reconciliation at [session:3434](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3434>), [session:3482](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3482>), and [session:3524](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3524>). Successful acquisition and final installation invalidate `cloudRefreshGeneration`, a different counter, through [session:1866](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1866>). They do not advance `sessionGeneration`.
- Take-over failure paths can indirectly advance `sessionGeneration` by calling `loseOwnership`, including failed/stale head loading and a stale draft fence at [session:3338](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3338>). Those paths abandon the transition. They do not leave a valid take-over running under a retired exclusion.
- Reset captures and checks the generation at [session:2196](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2196>); it never changes it. Successful reset closes its projection and invalidates the head refresh at [session:2288](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2288>), without changing the session counter. This cannot retire a live take-over's generation exclusion.
- Resume changes the refresh counter, not the session counter. Handoff at [session:3204](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3204>) does not increment the session counter either. Actual ownership loss uses `loseOwnership`.
- Initialization at [session:3168](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3168>) captures and checks the existing generation. `start` re-entry is rejected through `started` at [session:1023](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1023>). Neither initialization nor re-entry increments it.

Thus no continuing reset, resume, handoff, startup, or successful take-over lapses the exclusion early. The implementer's counter choice is valid. The statement that take-over never bumps it should be read as referring to a continuing valid transition; ownership-ending failure paths do call `loseOwnership`.

## Round 12 remains closed

Both permanent second-resume cases at [cloud tests:3456](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3456>) and both no-head-load cases at [cloud tests:3474](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:3474>) passed. R1 may restore ready while coordination is held, but R2 is refused throughout the take-over. After successful coordination, [session:3457](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3457>) forces `starting`; final installation invalidates older refreshes at [session:3528](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3528>). Both barriers complete once at revision 3 with writer generation 2 retained and no save. The independent replacement ordering above also confirms that an obsolete wrapper cannot reopen that admission window.

## Commit invariants

- Exactly one regular `cloud.save(` call exists, at [session:1671](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1671>), inside `startCloudCheckpoint`. Its entry rejects null debt at [session:1624](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1624>). No new cloud write was added.
- Boundary requests enter through `wakeCloudCheckpoint`: explicit retry at [session:1163](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1163>), window change at [session:1296](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1296>), degraded-draft debounce at [session:1360](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1360>), and dirty barrier registration at [session:1436](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1436>). Only `wakeCloudCheckpoint` advances `cloudCommitOwedVersion` to `documentVersion`, at [session:1598](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1598>). Its other assignments initialize or clear debt.
- Recovery enters through `resumeCloudCheckpoint` at [session:1603](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1603>), which requires existing debt and never advances it. Head-refresh recovery uses it at [session:2007](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2007>) and [session:2077](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2077>); online recovery uses it at [session:3191](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3191>). Save tails and scheduled retries still enter the same debt-guarded `startCloudCheckpoint`, including the retry callback at [session:2092](</Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:2092>).

## Pre-existing

The previously reproduced reset/resume admission window remains separate: a reset's checkpoint can receive a revision conflict, merge a disjoint newer head, and restore ready before `cloud.reset` finishes. Round 13 independently reproduced that admission on both HEAD and the working tree and observed correct final closure when reset completed first. This review confirms reset still does not increment `sessionGeneration`; that window does not invalidate the Round 13b generation guard. No new repro or severity claim is added here.

## Verification and residuals

- `bun test "app/(app)/projects/[projectId]"` from `apps/web`: 1,619 passed, one skipped, zero failed across 141 files, 25.44 seconds. Includes seven independent throwaway cases, two exact-HEAD comparison cases, and all permanent Round 12/13 regressions.
- Removed the throwaway test and exact-HEAD source copy, then ran `bun run --cwd apps/web typecheck`: passed.
- `bun run check:web-split`: passed. No build was present, so bundle scanning was not performed.
- No tracked files were edited or committed. No PostgreSQL gate, build, or heavy suite ran.
- A never-settling dependency can still retain its original awaiting operation. It no longer excludes recovery after ownership loss. Deferred-I/O tests verify session ordering, not real browser storage, networking, or bfcache timing.

VERDICT: correct and valid
