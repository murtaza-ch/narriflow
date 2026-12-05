# Studio boundary commits review, round 6

No findings. The previously reproduced overtaken-save stall is fixed. I reviewed the current working tree against `spec.md`, the Round 5 audit note, and `sol-code-review-5.md`. I performed this review directly and changed no implementation or test files.

## Standards

No documented-standard violations or actionable design findings in this fix. It changes the existing conflict refresh and preserves the single save path and owed-version model.

## Spec and reproduced behavior

The conflict minimum now follows the failed request's base at [studio-editing-session.ts:1581](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1581). A base-3 conflict requires at least revision 4, including when `currentRevision` is omitted. A reported revision 5 still requires 5. The candidate check also prevents adopting a revision older than the refresh baseline at [studio-editing-session.ts:1665](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1665).

Using the existing test helpers compiled in memory, I reran the base-3 save, concurrent resume adopting revision 4, then late conflict sequence. I exercised reported revisions 4 and omitted, with the server remaining at 4 or advancing to 5, plus reported revision 5 with the server at 5. Every dirty case made exactly two saves. The second used base 4 or 5, retained local B-roll and the newest remote caption change, and completed preparation at revision 5 or 6. Fifteen fake minutes caused no extra save. An in-memory control restoring the old minimum reproduced one save, status `starting`, and unresolved preparation with server head 4. The committed regression at [studio-editing-session-cloud.test.ts:1840](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:1840) also passed.

I repeated the head/response variants with a clean overtaken document. Resume had already observed the submitted document at revision 4. The late conflict left the session ready/current, made no second save, and adopted revision 5 when present. The original preparation had correctly completed at revision 4. In both dirty and clean cases I deferred the conflict head read and added another checkpoint waiter during `starting`; it completed at the resulting current revision. The unchanged-head branch explicitly restores pending/current and settles waiters at [studio-editing-session.ts:1698](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1698). Resume still restores its previous projection through its separate branch at line 1712.

The other requested paths remain valid:

- Ordinary disjoint revision-conflict merge and ordered-array blocking passed their existing regressions at [studio-editing-session-cloud.test.ts:969](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:969) and [studio-editing-session-cloud.test.ts:998](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:998). For an ordinary conflict, the attempt base equals the cloud revision, so the minimum is unchanged.
- The lost-response/idempotent-envelope regression at [studio-editing-session-cloud.test.ts:363](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-cloud.test.ts:363) passed. An extra in-memory run committed revision 4 but lost the response, advanced another writer to revision 5, then delivered a conflict to the base-3 retry. It converged cleanly at 5 with two saves total. Another run delivered a prior session's pagehide keepalive before a new session's conflicting edit; the new checkpoint blocked with `unresolved-conflict` and `brollUrl`, without overwriting either choice.
- Reset drain/retry/reconnect, authentication and rejection retry, waiter follow-up saves, and trim-only no-chain regressions all passed. Reset still waits for cloud current at [studio-editing-session.ts:1912](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1912); explicit retry still enters the boundary wake at [studio-editing-session.ts:1116](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1116).
- Leave timeout, unmount checkpoint, pagehide keepalive, and closed-generation tests passed. Unmount still waits at [studio-editing-session.ts:1286](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1286); pagehide retains its separate guarded keepalive at [studio-editing-session.ts:1006](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1006). Export still prepares the revision before its request at [studio-shell.tsx:1909](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:1909).

No save outside the five boundaries was introduced. The only regular save call remains [studio-editing-session.ts:1446](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1446), guarded by an owed commit at line 1399. Boundary wakes occur only for window trim, explicit retry, and checkpoint waiters at lines 1066, 1116, and 1314. Refresh and online recovery call `resumeCloudCheckpoint`, which cannot create an obligation at line 1380. The save tail continues only an outstanding, dirty, unblocked commit at line 1464. Ordinary edits, undo/redo, startup recovery, takeover, device-choice resolution, and online/resume without an obligation retain their zero-save tests.

## Verification

Run from `apps/web`:

```text
bun test "app/(app)/projects/[projectId]/clips/[clipId]/studio"
1216 pass
1 skip
0 fail
18028 expect() calls
Ran 1217 tests across 108 files. [17.16s]
```

Scoped `git diff --check` passed for the session and cloud tests. Additional reproductions used in-memory compilation only. No PostgreSQL gates, builds, or heavy suites ran. Only this report was written.

VERDICT: correct and valid
