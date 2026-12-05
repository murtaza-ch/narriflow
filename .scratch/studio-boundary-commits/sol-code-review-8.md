# Round-8 review

No findings requiring changes. Reviewed the two round-7 fixes, all assignments that disable Device Draft storage, and the session save entry points against `spec.md`, `fable-fixes.md`, `audit.md`, and the prior reports. No implementation or test files were changed.

`S` means `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`. References below use current working-tree line numbers.

## Round-7 reproductions

Reran the original standalone reproductions in `/tmp/sol-review-7-repro.ts`, using the existing ManualRuntime and ControlledCloud helpers against the current session implementation.

- Cleanup failure after the trim save, with an ordinary edit during pending removal: now makes **2 saves**, with the second containing `https://cdn.example.com/later.mp4`. The first save paid its trim obligation; the removal catch now arms the degraded timer at `S/studio-editing-session.ts:3352`.
- Device-choice resolution after the degraded timer expired during a conflict: now makes **1 save**, using base revision 4 and the accepted local document. Conflict resolution sets ready/dirty before scheduling at `S/studio-editing-session.ts:1190` and `S/studio-editing-session.ts:1215`; unavailable draft storage now arms the timer at `S/studio-editing-session.ts:3363`.

Both committed regressions passed, at `S/studio-editing-session-cloud.test.ts:2059` and `S/studio-editing-session-cloud.test.ts:2084`.

## Arming guards and save serialization

- Healthy Device Draft storage cannot arm this timer. `armDegradedCommit` returns when `deviceDraftAvailable` is true at `S/studio-editing-session.ts:1300`. The new schedule branch is itself inside the unavailable-storage condition at `S/studio-editing-session.ts:3360`; the removal catch disables storage before arming at `S/studio-editing-session.ts:3341`. The healthy-draft zero-save regression passed at `S/studio-editing-session-cloud.test.ts:1962`.
- A reader cannot turn a timer into a save. The callback checks `cloudTerminalResult` at `S/studio-editing-session.ts:1318`; dirty readers are blocked at `S/studio-editing-session.ts:1412`. The save entry point separately fences ownership at `S/studio-editing-session.ts:1489`. Ownership loss clears the timer and changes session generation at `S/studio-editing-session.ts:2934`. A late cleanup rejection can allocate another timer after ownership loss, but its callback is blocked as a reader. An additional standalone reproduction held cleanup pending, edited, lost ownership, then rejected cleanup and advanced 60 seconds: **1 save total**, the original trim save only.
- Close clears the timer at `S/studio-editing-session.ts:1020`; both arming and callback reject closed sessions at `S/studio-editing-session.ts:1301` and `S/studio-editing-session.ts:1316`. Repeated the late-cleanup failure after pagehide and navigation close, then advanced 60 seconds: each retained **1 save total**. The existing pagehide regression also passed at `S/studio-editing-session-cloud.test.ts:1944`.
- An unresolved conflict blocks the callback through `cloudTerminalResult` at `S/studio-editing-session.ts:1409`. The new regression advances six seconds in conflict and asserts **0 saves** before resolution at `S/studio-editing-session-cloud.test.ts:2093`.
- The timer enters the existing `wakeCloudCheckpoint` at `S/studio-editing-session.ts:1322`. A running save queues a wake at `S/studio-editing-session.ts:1475`, and the save entry guard rejects parallel attempts at `S/studio-editing-session.ts:1483`. Additional standalone checks forced draft checkpoint failure during a trim save, then expired the timer while its cloud response was pending. With no newer edit, acknowledgment left **1 save**, current. With a newer edit, there was **1 save before acknowledgment**, then exactly **1 serialized follow-up**, current after acknowledgment. Advancing another minute added no saves. The owed-version payment and tail checks at `S/studio-editing-session.ts:1574` and `S/studio-editing-session.ts:1551` preserve this distinction.

## Every storage-disable path

- Reader initialization assigns availability from the load result at `S/studio-editing-session.ts:3051`; it installs a clean cloud document at `S/studio-editing-session.ts:3066`. No dirty local document needs a timer there, and readers cannot save.
- Owned initialization/takeover assigns availability from the load result at `S/studio-editing-session.ts:3111`. A failed load recovers no draft and starts from the cloud document. A loaded draft whose fence write fails disables future draft writes at `S/studio-editing-session.ts:3136`, but the recovered edits already exist in the loaded Device Draft. Recovery itself introduces no accepted in-memory-only edit. Startup and takeover intentionally do not request a cloud commit at `S/studio-editing-session.ts:3088` and `S/studio-editing-session.ts:3304`. Subsequent edits call `markCloudDirty`, which arms the unavailable-storage exception at `S/studio-editing-session.ts:1290`.
- Obsolete-draft removal failure disables storage at `S/studio-editing-session.ts:3341` and now arms when dirty at `S/studio-editing-session.ts:3352`. Closed, reader, conflict, and terminal states cannot save through that timer.
- Draft checkpoint failure disables storage at `S/studio-editing-session.ts:3445` and arms when dirty at `S/studio-editing-session.ts:3452`.
- Later dirty documents restored by conflict resolution or a resume merge reach the new unavailable-storage scheduling branch through `S/studio-editing-session.ts:1215` or `S/studio-editing-session.ts:1874`. This covers the paths where a previous timer was consumed while saving was blocked.

## Session invariants

There remains one regular `cloud.save` call at `S/studio-editing-session.ts:1533`. It requires an owed commit, a dirty document, an editable session state, and writer/degraded ownership at `S/studio-editing-session.ts:1481`. Close or ownership loss during the draft checkpoint invalidates the generation before that call at `S/studio-editing-session.ts:1521`.

Obligations originate only from explicit retry at `S/studio-editing-session.ts:1128`, window changes at `S/studio-editing-session.ts:1258`, checkpoint/prepare waiters at `S/studio-editing-session.ts:1388`, and the degraded exception at `S/studio-editing-session.ts:1322`. Close/unmount uses the checkpoint waiter; pagehide retains its guarded keepalive at `S/studio-editing-session.ts:1025`. Refresh and online recovery call `resumeCloudCheckpoint`, which requires an existing obligation at `S/studio-editing-session.ts:1467`. The tail continues only an owed, dirty, unblocked commit at `S/studio-editing-session.ts:1551`. No other save boundary was introduced.

The complete Studio suite reran the prior conflict refresh, retained retry envelope, reset, ownership, closed-generation, reader barrier, focused-field shortcut, six-second checkpoint timeout, ordinary-edit zero-save, and trim undo/redo regressions. They passed. The new arming points do not change their entry points or guards.

## Verification

From `apps/web`:

```text
bun test "app/(app)/projects/[projectId]/clips/[clipId]/studio"
1241 pass
1 skip
0 fail
18083 expect() calls
Ran 1242 tests across 109 files. [17.52s]
```

Scoped `git diff --check` passed for the session implementation and cloud tests. Additional standalone guard checks used `/tmp/sol-review-8-guards.ts`. No PostgreSQL gates, builds, or heavy suites ran. Only this report was written in the repository.

VERDICT: correct and valid
