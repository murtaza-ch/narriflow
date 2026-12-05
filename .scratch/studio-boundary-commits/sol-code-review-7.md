# Round-7 review

Reviewed the working-tree boundary-commit diff against `spec.md`, `fable-fixes.md`, and `audit.md`, including its top note and section 5. No implementation or test files were changed.

`S` below means `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`. Line numbers refer to the current working tree.

## Findings

### 1. [P2] A cleanup failure can disable Device Drafts without arming the fallback

Evidence: `S/studio-editing-session.ts:3341` disables draft storage after obsolete-draft removal fails, but its catch does not arm the degraded timer. The save acknowledgment clears that timer before awaiting removal at lines 1612–1613. An edit during this await runs `markCloudDirty` while `deviceDraftAvailable` is still true, so `armDegradedCommit` returns at line 1300. After removal rejects, draft writes are disabled at line 3357 and nothing schedules the cloud fallback. For a trim commit, `payOwedCommit` has already paid the obligation at line 1596, so the save tail correctly refuses to chain at line 1552.

Reproduced with the existing ManualRuntime and ControlledCloud helpers, copied into a standalone temporary script:

1. Start with healthy draft storage; trim to 12–38 and acknowledge its save at revision 4.
2. Hold the obsolete-draft `remove` promise pending.
3. Apply an ordinary B-roll edit while removal is pending.
4. Reject removal and advance the clock 60 seconds, draining microtasks.

Observed output:

```json
{"saves":1,"cloud":{"state":"pending","revision":4,"dirty":true,"rejectionCode":null},"durability":{"device":"degraded","protectsNavigation":true},"broll":"https://cdn.example.com/later.mp4"}
```

The newer edit has neither a successful draft checkpoint nor a cloud commit. It remains exposed indefinitely unless another edit or boundary occurs. Arm the degraded fallback when this failure leaves an editable, dirty session, and cover this asynchronous cleanup race with a regression.

### 2. [P2] Resolving a conflict after the degraded timer expires loses the fallback

Evidence: the timer clears both its handle and first-edit timestamp at `S/studio-editing-session.ts:1313`, then returns for an unresolved conflict at line 1318. Choosing the device later returns the session to ready/dirty at lines 1190–1205 but only calls `scheduleDeviceDraftWrite` at line 1215. That method returns immediately when draft storage is unavailable at line 3357. No timer or obligation remains.

Independent reproduction:

1. Make draft loading fail; edit the B-roll URL locally.
2. Resume against revision 4 with a different remote B-roll URL, producing a conflict.
3. Advance 6 seconds while the conflict is open, consuming the degraded timer.
4. Resolve with `choice: "device"`, then advance 60 seconds and drain microtasks.

Observed output:

```json
{"case":"degraded conflict resolution","saves":0,"status":"ready","cloud":{"state":"pending","revision":4,"dirty":true,"rejectionCode":null},"durability":{"device":"degraded","protectsNavigation":true}}
```

The accepted device document now exists only in memory and the advertised fallback never runs. Re-arm the degraded timer when device-choice resolution restores an editable dirty session without draft storage. Healthy Device Draft sessions must retain their zero-save behavior.

## Other requested checks

- **Save invariants.** There is one regular `cloud.save` call, `S/studio-editing-session.ts:1533`. The owed-version guard remains at line 1486; ownership and ready/reset guards remain at lines 1488–1490. `wakeCloudCheckpoint` owes the current version at line 1460; `resumeCloudCheckpoint` at line 1465 never advances it. `payOwedCommit`, lines 1574–1580, preserves a newer obligation or a live waiter. The tail at lines 1551–1569 only continues an owed dirty unblocked commit. The timer uses this same entry point. No extra regular save entry point was introduced.
- **Timer lifecycle and readers.** `markCloudDirty` arms only without draft storage, with trailing 5 seconds and a maximum of 30 seconds at lines 1298–1323. Close clears it at line 1020; ownership loss clears it at line 2936; equality with cloud clears it at line 1266; acknowledged current clears it at line 1612. The callback refuses a dirty reader through `cloudTerminalResult`, lines 1412–1419, and the save entry point independently fences ownership. Online recovery still resumes only an owed commit at lines 2981–2987. Offline/transient attempts retain existing retry behavior. Reset continues to drain the checkpoint before resetting; its closed state prevents a leftover timer from saving. The missing re-arming cases above are the material lifecycle defects found.
- **Reader comparison.** The shared draft key includes user, project, and clip, without a tab-specific writer ID, at lines 2909–2911. Browser loading validates this identity and parses documents through `editorDocumentSchema` in `S/local-editor-draft.ts:158–207,251–264`; comparison uses `editorDocumentsEqual`. A clean reader performs one draft read and does not register a save waiter, lines 1371–1384. Writers retain their immediate clean result at line 1376. A differing draft blocks regardless of its base revision or writer ID, including an old draft or this tab's former draft. That is conservative and matches the ticket's explicit differing-document rule; it does not prove another writer is currently dirty. Failed reads deliberately return false at line 1401, so this barrier cannot establish writer cleanliness when storage is unreadable. No new deadlock was found; export still relies on its existing revision admission in that case.
- **Focused field.** `S/studio-shell.tsx:2294–2299` blurs, starts `handleSave`, then restores focus. `RowTextField` commits directly during blur through `finish(true)` at `S/transcript/row-text-field.tsx:135–143,178`; session dispatch updates the document synchronously. Word correction also calls its commit directly on blur at `S/transcript/word-utterance.tsx:153–176,195`. Text timing fields synchronously commit on blur at `S/tool-panels/text-panel.tsx:289–324`. Sliders dispatch on value changes; their end callback closes coalescing rather than holding the value, for example `S/tool-panels/caption-controls.tsx:129–130`. No rendered contenteditable field was found. The helper recognizes editable content but only preserves native input/textarea selection offsets. Restoring a transcript field invokes `beginEdit` again and seeks to its row start through `caption-rows.tsx:73` and `paragraph-rows.tsx:41`, as the audit records. This is an observed focus side effect, not an uncommitted-document path.
- **Six-second barrier.** `S/checkpoint-cloud.ts:20–33` settles the caller once and clears its timeout. A late successful save cannot rerun Duplicate, title ideas, Create clip, image generation, or emoji suggestion: each caller returns on the false result before issuing the request. The underlying session waiter intentionally remains until current or terminal; the save continues and can include subsequent edits while that waiter exists. `clip-actions-menu.tsx:197,282`, `S/transcript/word-view.tsx:384`, `S/tool-panels/generated-images-panel.tsx:253`, and `S/emoji/studio-caption-emojis.tsx:57` use the shared barrier. The redundant emoji race is removed. Explicit Save, export preparation, and leave retain their separate handling. No double action was found.
- **Undo/redo window commits.** Dispatch compares the before/after window fingerprints at `S/studio-editing-session.ts:983–989`; `commitWindowChange` at line 1256 additionally compares against cloud. Ordinary undo/redo does not commit, restoring the cloud window does not commit, and undo/redo of a saved trim commits the changed window. The new regressions at `S/studio-editing-session-cloud.test.ts:2010,2031,2044` passed.
- **Header and copy.** `displayedSaveState` at `S/top-bar.tsx:107` preserves `local`, exposing Unsaved changes and Save. The degraded toast has its own once-only effect at `S/studio-shell.tsx:1303`. `saveFailureCopy` distinguishes degraded draft storage at `S/checkpoint-cloud.ts:37–45`. Reader-block copy is propagated through the shared checkpoint result and explicit Save/export mappings; emoji intentionally reduces it to its existing boolean save failure.

## Verification

From `apps/web`:

```text
bun test "app/(app)/projects/[projectId]/clips/[clipId]/studio"
1239 pass
1 skip
0 fail
18079 expect() calls
Ran 1240 tests across 109 files. [17.50s]
```

Scoped `git diff --check` passed. Two additional standalone reproductions used the existing session helpers and ManualRuntime in `/tmp/sol-review-7-repro.ts`; both produced the outputs above. No PostgreSQL gates, builds, or heavy suites ran. Only this report was written in the repository.

VERDICT: changes required
