# Re-review of whole-change fixes for 015334264

Reviewed the uncommitted fixes on `dev`, HEAD `0153342647aa24cfb389c26502de178cb5354c60`, against `sol-full-review.md`, `full-review-fixes.md`, section 6 of `audit.md`, and the relevant working-tree diff. No implementation or repository test files were changed. The only repository file written by this review is this report.

## Findings

### 1. [P2] A failed draft write still lets both barriers consume stale cloud state

Reproduced using the existing session helpers with a readable draft store returning `null`, a draft writer throwing `QuotaExceededError`, and a live writer-presence seam. After editing, allowing the 100 ms draft checkpoint to fail, going offline, and advancing 60 seconds:

```json
{"writerCloud":{"state":"offline","revision":3,"dirty":true},"durability":{"device":"degraded","protectsNavigation":true},"prepared":{"kind":"cloud-prepared","revision":3},"projectCheck":{"ok":true},"presenceChecks":0,"saves":0}
```

The writer correctly detects failed writes and degrades at [studio-editing-session.ts:3459](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3459). Reads need not fail when writes fail. But the Studio reader consults `otherWriterPresent` only inside its load exception at [studio-editing-session.ts:1406](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1406), and the project helper does the same at [studio-pending-elsewhere.ts:97](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:97). A successful read of an empty store bypasses the live writer entirely. Both barriers therefore admit the saved revision while the writer has memory-only edits.

This is the residual of original findings 2 and 3, already acknowledged in `audit.md` section 6. The implementation follows the ticket's narrower rule that a readable empty store allows the action; that rule does not close the original degraded-writer finding. A writer's dirty/degraded state must be established independently of whether a reader can read IndexedDB. A successful empty read is not proof of cleanliness. This need not block clean writers or people with no writer present.

### 2. [P2] An ordinary undo during a save leaves no recovery draft after the acknowledgement

Reproduced with fully healthy, shared in-memory draft storage and the existing controlled cloud/runtime:

1. At revision 3, change B-roll from `null` to a URL and start `checkpoint-cloud`.
2. Leave the save unanswered, undo the edit, then advance the draft debounce. The working document equals revision 3, the draft is removed, and the checkpoint resolves current.
3. Acknowledge the outstanding save at revision 4, then advance ten minutes.

Observed:

```json
{"stored":null,"cloud":{"state":"pending","revision":4,"dirty":true},"durability":{"device":"durable","protectsNavigation":false},"workingBroll":null,"serverBroll":"https://cdn.example.com/first.mp4","prepared":{"kind":"cloud-prepared","revision":4},"projectCheck":{"ok":true},"saves":1}
```

The reader in this reproduction was freshly seeded with the actual revision 4 document, so its prepared revision passes the server revision fence.

Undo removes the draft through [studio-editing-session.ts:3416](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:3416). The late acknowledgement then installs the saved document and marks the working document dirty at [studio-editing-session.ts:1607](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1607) and [studio-editing-session.ts:1626](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1626). The new `commitWindowChange()` at [studio-editing-session.ts:1638](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1638) correctly adds no cloud save because this edit did not change the window, but this branch never schedules a replacement Device Draft or updates durability. The working undo remains unrecorded indefinitely, while the header/navigation protection treats the device as durable. Both other-tab barriers see no draft and admit the superseded saved document.

Persist the working document against the newly acknowledged baseline when the acknowledgement leaves it dirty, and report pending/degraded durability until that checkpoint succeeds. Preserve the one-save behavior for an ordinary undo; another cloud save is not required to repair this.

### 3. [P2] Cloud convergence leaves an obsolete draft that permanently blocks project actions until another lifecycle event

Reproduced a successful save whose response is lost:

1. Persist a B-roll edit locally and start its explicit checkpoint.
2. Use `ControlledCloud.commitButLoseResponse(0, 4)` to commit it while returning a transient response.
3. Perform `resume`. It discovers revision 4 containing exactly the working document and reports `convergence: "current"`.
4. Perform another `checkpoint-cloud`, then check the project-page guard.

Observed:

```json
{"resumed":{"kind":"cloud-refreshed","revision":4,"convergence":"current"},"saveAgain":{"kind":"cloud-current","revision":4},"cloud":{"state":"current","revision":4,"dirty":false},"draftExists":true,"draftEqualsWorking":true,"projectCheck":{"ok":false,"message":"This clip has unsaved edits in the Studio. Open it and save, then try again."},"saves":1}
```

The refresh marks the document current but only schedules draft work when dirty at [studio-editing-session.ts:1874](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1874) and [studio-editing-session.ts:1889](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1889). It leaves the old draft, whose `document` is now saved but still differs from its old `baseDocument`. The newly added project helper treats that comparison as unsaved at [studio-pending-elsewhere.ts:105](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:105). Render, Duplicate, title ideas, dubbing and batch actions are consequently refused even though no edits remain unsaved. The prescribed Save does not fix it: the already-current shortcut returns before draft cleanup at [studio-editing-session.ts:1374](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1374).

Remove or reconcile obsolete drafts when an owned refresh converges to current, with the existing ownership fencing. The audit's claim that a clean Studio cannot leave `document !== baseDocument` except after failed removal is disproved by this successful-storage path. No extra cloud save is needed.

## Status of the six original findings

| Original finding | Re-review result |
| --- | --- |
| 1. Undo trim during its save | Closed for the reported case. Reproduction now makes exactly two saves, restores 10–40, reaches revision 5/current, and makes no further save over ten minutes. An ordinary edit during an in-flight trim save still makes exactly one save and remains pending. |
| 2. Degraded writer vs Studio reader | Partial. An unreadable reader store plus a live writer now blocks; finding 1 above remains. Finding 2 above also bypasses protection with healthy storage. |
| 3. Project-page bypass | All named action entry points are wired, including batch render/retry and clip-length editing. Findings 1–3 above prevent full closure. |
| 4. Degraded in-app leave | Closed for the reported Back-to-project case. `checkpointBeforeLeaving` returns `confirm` while dirty/degraded; [studio-shell.tsx:1916](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:1916) opens the dialog and returns before navigation. Stay only dismisses the dialog and leaves retries active. Leave without saving calls `goTo` at [studio-shell.tsx:2615](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shell.tsx:2615), marks navigation, and closes through the existing navigation lifecycle without another waited save. |
| 5. False degraded header copy | Closed for the reported degraded states. Offline dirty shows Not saved; online pending has memory-only copy, with healthy wording retained. |
| 6. Shortcut focus seeks | Closed. [studio-shortcut-target.ts:102](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-shortcut-target.ts:102) brackets synchronous focus restoration in `try/finally`; normal subsequent focus still seeks, including after a thrown focus call. |

## Invariants and additional requested checks

- Exactly one regular `cloud.save` remains, at [studio-editing-session.ts:1545](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1545), behind the owed-version guard at [studio-editing-session.ts:1498](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1498). The new acknowledgement call only owes a commit when working/cloud window fingerprints differ. No additional unrequested save was reproduced. The suite passes the merge/conflict, recovered-draft, takeover, online-resume, retry and queued-boundary count checks.
- `liveEditorPresent` ignores expired storage leases, checks only the matching clip's held Web Lock, and catches missing/throwing `query()` calls ([studio-pending-elsewhere.ts:55](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-pending-elsewhere.ts:55)). A Studio writer bypasses the other-writer barrier at [studio-editing-session.ts:1379](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1379); the coordinator only grants a lock to a writer, not a reader. Thus the ordinary writer's own lock does not block its checkpoint, and a reader holds no lock to count as itself.
- The lease/lock key is deliberately per clip across users (`local-editor-draft.ts:50`); it indicates ownership of that shared clip, not whose draft should be read. Draft reads remain user-scoped. All added project callers pass `api.scope.userId` or `scope.userId`; no new code reads another user's draft.
- The project helper runs on actions/mutations, not component renders. The batch helper deduplicates clip IDs and blocks the whole request if any selected clip is pending. All three current `RenderClipsButton` callers supply explicit clip IDs. For a blocked check, each named mutation returns/throws before its saved-editor-consuming request. Sharing may first look up an existing export, which does not create an export from saved edits.
- Browser interaction was not run; dialog and focus integration conclusions above come from the inspected synchronous paths and passing component/helper tests.

## Verification

Ran from `apps/web`:

```text
bun test "app/(app)/projects/[projectId]"
1489 pass
1 skip
0 fail
18860 expect() calls
Ran 1490 tests across 139 files. [24.47s]
```

Standalone reproductions used the existing `ControlledCloud`, `ManualRuntime`, `makeSession` and document helpers copied into [/tmp/narriflow-studio-re-review.ts](/tmp/narriflow-studio-re-review.ts), with absolute import rewrites. No repository test files were edited. No PostgreSQL gates, builds, paid requests or heavy suites ran.

VERDICT: changes required
