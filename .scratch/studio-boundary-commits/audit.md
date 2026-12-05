# Studio boundary commits: audit

> **Updated after three Sol review rounds (2026-12-05).** The boolean `cloudCommitRequested` was replaced by `cloudCommitOwedVersion: number | null` (the newest document version a boundary asked the cloud to hold). `wakeCloudCheckpoint()` (boundaries) sets it; `resumeCloudCheckpoint()` (back online, merge after a revision conflict, an unchanged resume refresh) continues an owed commit without advancing it; `payOwedCommit()` clears it when a save of that version or newer is acknowledged and no waiter remains; `startCloudCheckpoint()` refuses to start when nothing is owed; a late transient failure with nothing owed does not retry. Line numbers below predate these changes. "Remove it" in the save-issue popover now commits (`checkpoint-cloud`), as Retry does. Round 4: `startCloudCheckpoint()` reuses a retained retry envelope only when its `baseRevision` equals the session's `cloudRevision`; after a resume adopts a newer head, the next save is rebuilt from the merged document on that revision (regression test "an owed commit retried after a changed-head resume…"). Round 5 (pre-existing stall Sol reproduced on HEAD): a revision conflict now asks for a head past the conflicting save's own `baseRevision`, not past `cloudRevision`; when a resume during that save already adopted the head, the refresh returns the session to pending and the save tail rebuilds the commit on it (regression test "a revision conflict for a save that a resume already overtook…").


Date 2026-12-05. Spec: `spec.md`. Every row below was read in code; the evidence is a `file:line`. Paths are relative to the repo root; `STUDIO` is `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio`, `SESSION` is `STUDIO/_components/studio-editing-session.ts`.

## 1. What commits the cloud now

Only `startCloudCheckpoint()` (the one `cloud.save` caller, `SESSION:1479`; the call is at `SESSION:1533`) saves, and only while `cloudCommitOwedVersion !== null`. Boundaries owe a commit through `wakeCloudCheckpoint()` (`SESSION:1458`), which sets `cloudCommitOwedVersion` to the current document version and calls `resumeCloudCheckpoint()`. Transport recovery calls `resumeCloudCheckpoint()` directly, which continues the commit already owed and never advances it. `payOwedCommit()` (`SESSION:1596`, `1680`) clears the obligation when a save of that version or newer is acknowledged and no waiter remains. `wakeCloudCheckpoint()` is called from exactly these places (grep of `wakeCloudCheckpoint()`):

| Caller | Line | Boundary |
| --- | --- | --- |
| `commitWindowChange()` (the `trim` operation, and undo or redo of a trim), only when `fingerprintOf(working doc) !== fingerprintOf(cloud doc)` | `SESSION:1258` | 4. window trim |
| `retry-cloud-save` operation | `SESSION:1128` | user retry from the save-issue popover |
| `waitForCloudCurrent()` (used by `checkpoint-cloud`, `prepare-cloud-revision`, unmount `close`, reset) | `SESSION:1322` | 1, 3, 5 (leave, export, server reads, Save) |
| `armDegradedCommit()` timer, only while the Device Draft is unavailable | `SESSION:1388` | the one sanctioned exception (see "Fable fixes") |

`resumeCloudCheckpoint()` is called from: the online handler (`SESSION:2986`, only while a commit is owed and the state is offline/retrying), the end of `refreshCloudHeadAndConverge` (`SESSION:1879`, only when a commit is owed, the document is dirty and no save is running) and the unchanged-resume refresh (`SESSION:1810`).

Page hide: `close` with `reason: "pagehide"` sends the keepalive (`SESSION` close branch, unchanged). In-app leave: `checkpointBeforeLeaving` (`STUDIO/_components/studio-leave.ts:10`, used at `studio-shell.tsx:1886`), unchanged.

Removed (grep `autosave|cloudDirtySince|cloudAutosaveTimer` in `studio-editing-session.ts` returns nothing): `scheduleCloudAutosave`, `cloudAutosaveTimer`, `cloudDirtySince`, `autosaveMergedDocument`, and the six automatic calls (device-choice conflict resolution, resume merge, `markCloudDirty`, session start, take-over, refresh merge).

`cloudDirtySince` was not kept. Proof: its only read was the delay arithmetic inside `scheduleCloudAutosave` (`Math.min(1_500, Math.max(0, 5_000 - dirtyFor))`); every other occurrence was an assignment (conflict resolution, `markCloudDirty`, `handleCloudOutcome` saved, refresh converge, reset).

`cloudCommitOwedVersion` lifecycle:
- set: `wakeCloudCheckpoint` (all rows above).
- cleared: `payOwedCommit()` when a save of the owed version or newer is acknowledged and no waiter is left (the "no chained save" rule); `settleCloudWaiters()` when the cloud is current or terminal/blocked (rejected, authentication-lost, missing, revision-conflict, conflict status, closed, read-only dirty).
- gates: `startCloudCheckpoint` refuses to start when nothing is owed and its tail re-saves only while owed; the online-resume and post-refresh resumes. Retry timers exist only after a save started, which needs an owed commit.
- a revision conflict that merges cleanly keeps the obligation, so the owed commit saves the merged document (test: "a commit a window trim owes survives a revision conflict").

Online without an owed commit: the offline projection (`markCloudDirty` marks dirty edits `offline` when `isOnline()` is false) is reset to `pending` on reconnect so the header does not stay "offline" with nothing queued (`SESSION` online handler).

## 2. Every API call the Studio makes

Method of listing: grep of `useStudioApi|requireStudioApi|studioClientFor|create*Client(|brandClientFor|queryClient|$post|$put|$get|$patch|$delete` under `STUDIO` and `apps/web/app/(app)/projects/[projectId]/clip-actions-menu.tsx` (mounted by `top-bar.tsx`), plus `packages/api-client/src/studio/queries.ts`. Question for each: does the server read the clip's saved editor document / `studioEdits` / window / `editorRevision`, and can the call run while the Studio holds unsaved edits?

| # | Web call site | Route (apps/api) | Server reads saved clip state? | Decision |
| --- | --- | --- | --- | --- |
| 1 | `studio-cloud-http.ts:125-134` `GET editor`, `PUT editor`, `POST editor/reset` | `studio/routes.ts:219, 231, 260` | They are the save protocol itself (`mutateDocument`, revision fence). | Is the commit. |
| 2 | `page.tsx:67` `studioQueries.bootstrap` (+ refetch `page.tsx:80` after a completed reset) | `studio/routes.ts:114` (`loadStudioBootstrap`, `studio/bootstrap.ts:260`) | Reads the doc, but only to seed a session (queries.ts: `staleTime: Infinity`, never refetched in the background; the one refetch follows `reset-complete`). | No barrier: reset already waits for `waitForCloudCurrent` (`SESSION` `resetToOriginal`, first step). |
| 3 | `page.tsx:74` `studioPollers.fetchPreviewStatus` → `GET preview-source` | `studio/routes.ts:124` → `clip.service.ts:2507` | Selects only `previewStorageKey/StartSec/DurationSec` (`clip.service.ts:2527`): render artifact columns, not the document. The session itself gates adoption on `target === cloudTarget` (`SESSION` `reconcileProxyPolling`). | No barrier. |
| 4 | `studio-api.ts` `fetchLayout` (also `use-layout-evidence-refresh.ts`) → `GET layout` | `studio/routes.ts:136` → `clip.service.ts:2625` | Selects `layoutEvidence` and an in-flight-render flag only. | No barrier. |
| 5 | `studio-api.ts` `fetchPreviewPeaks` → `GET preview-peaks` | `clips/routes.ts:67` → `clip.service.ts:2568` | Selects `previewStorageKey` only. | No barrier. |
| 6 | `studio-api.ts` `fetchSourceUrl` → project `source-url` | `projects/routes.ts:168` | Project media grant; no clip document. | No barrier. |
| 7 | `studio-api.ts` `fetchProjectUtterances` → `GET projects/:id/transcript/utterances` (Trim/Extend) | `projects/routes.ts:249` | The raw project transcript (`utterancesJson`), not the clip document. | No barrier. |
| 8 | `project-brand-title.ts:15` → `GET brand-snapshot` | `studio/routes.ts:184` | Project's frozen brand snapshot. | No barrier. |
| 9 | `page.tsx:75-76,175-176` workspace censor words (replace/reset mutations) | brand/workspace domain | Workspace word list. | No barrier. |
| 10 | `page.tsx:174` `replaceProjectCensorTerms` → `PUT projects/:id/censor-terms` | `studio/routes.ts:155` | `autoCensorService.replaceProjectTerms`: project terms. | No barrier. |
| 11 | `page.tsx:177` `recordCensorEvent` → `POST censor-events` | `studio/routes.ts:170` → `auto-censor.service.ts:139-158` | Only checks the clip row exists (`select: { id: true }`), then records analytics. | No barrier. |
| 12 | `studio-shell.tsx:1909-1918` Export (`createStudioExport`) → `POST exports` | `exports/routes.ts:254` → `clip-export.service.ts:755, 839` | Yes: compares `editorRevision` to `expectedRevision`, then exports the saved document. | Barrier already there: `prepare-cloud-revision` (`studio-shell.tsx:1909`) supplies `expectedRevision`. Kept. |
| 13 | `emoji/studio-caption-emojis.tsx:66,74` → `POST emojis/suggest` | `clips/routes.ts:99` → `clip.service.ts:1274` (`decodeClipEditorDocumentFromStorage`) | Yes: tags the saved document's Word Keys. | Barrier already there (`checkpointCloud`, 6 s cap). Kept. |
| 14 | `transcript/word-view.tsx:383` `createClipFromStudioSelection` → `POST create-from-selection` | `clips/routes.ts:144` → `clip.service.ts:1670, 1719` | **Yes**: builds the new clip's `captionPreset`, `studioEdits`, `brollUrl` and emojis from the source clip's saved document (`look`, `clip.service.ts:1719-1737`). With no autosave the saved copy can be arbitrarily stale, so the new clip would miss the user's current look. | **Barrier added**: `word-view.tsx:384` `checkpointCloud()`; on failure a toast and no request. |
| 15 | `top-bar.tsx:379` → `ClipActionsMenu` Duplicate → `POST duplicate` | `clips/routes.ts:121` → `clip.service.ts:1353, 1374` | **Yes**: duplicates the saved document and renders ("The copy keeps this clip's edits"). The Studio then navigates into the copy, so a stale copy loses edits. | **Barrier added**: optional `beforeServerRead` prop (renamed from `beforeDuplicate`) on the shared menu (`clip-actions-menu.tsx:58,274`), passed `checkpointCloud` only from the Studio top bar (`top-bar.tsx:379`). The project page's rows pass nothing. |
| 16 | `top-bar.tsx` → `ClipActionsMenu` Rename → `PATCH clips/:clipId` `{title}` | `studio/routes.ts` patch → `updateClipTitle` (`clip.service.ts:1034-1059`) | Writes `title` only; no `editorRevision` bump, no document read. | No barrier. |
| 17 | `top-bar.tsx` → `ClipActionsMenu` Rename title (AI) → `POST title-suggestions` | `clips/routes.ts:84` → `clip.service.ts:1074, 1129` | Reads the saved transcript slice for the prompt. Advisory text only; the picked title is saved through the title-only rename (row 16), not the document. A stale slice changes the wording of suggestions, never the clip. | **Barrier added after Sol review (2026-12-05)**: the suggestions are written from the saved transcript, so caption fixes made in the Studio would be missed. `loadSuggestions` now awaits `beforeServerRead` (the Studio passes `checkpointCloud`) and shows an error instead of stale ideas if the save cannot complete. |
| 18 | `top-bar.tsx` → `ClipActionsMenu` Delete → `DELETE clip` | `clips/routes.ts:189` | Deletes the clip. | No barrier (unsaved edits die with the clip by intent). |
| 19 | `studio-text-layers.tsx:341` "apply title to all" → `POST apply-studio-edits` with `excludeClipId: clipInfo.id` | `clips/routes.ts:462` → `mutateProjectSelection` | Reads every project clip **except** this one: `clip-editor-document-persistence.ts:1346` (`id: { not: excludeClipId }`) and `:1385-1386` (`AND "id" <> excludeClipId`). | No barrier: the patch comes from the working document in the request body, and this clip is excluded server-side. |
| 20 | `tool-panels/transitions-panel.tsx:303` "apply to all" → `POST apply-studio-edits` (`excludeClipId`) | same | same | No barrier. |
| 21 | `tool-panels/captions-panel.tsx:257` "apply to all" → `POST apply-caption-preset` (`excludeClipId`) | `clips/routes.ts:446` → `clip-caption-preset-apply.ts:59-101` | `readProjectSelection(scope)` and `mutateProjectSelection({ ...scope })` both carry `excludeClipId` (`clip-caption-preset-apply.ts:59,65,98`), so this clip is never read. | No barrier. Comment that said "revision-guarded autosave" updated. |
| 22 | `tool-panels/generated-images-panel.tsx:252` create image → `POST generated-media/jobs` (with `clipId`) | `brand/routes.ts:476` → `generated-media-execution.ts:431-452` | **Yes** for `promptOrigin` `transcript_selection` and `broll_cue`: validates the range against `clip.startSec/endSec` and the cue against `endSec - startSec` of the saved clip. Those change only when a window trim is saved, so a request can race an in-flight, offline or failed trim commit. `manual` reads only that the clip exists (`:431-436`). | **Barrier added** for `origin !== "manual"`: `generated-images-panel.tsx:252`. |
| 23 | same panel: list (`?clipId`), cancel, delete result, `saveToBrandProfile` (`generated-images-browser.ts:42-60`) | `brand/routes.ts:461-507`, brand membership | Job rows filtered by clip id (`generated-media-execution.ts:551-561`), job state, brand membership. No document read. | No barrier. |
| 24 | `tool-panels/audio-library.ts:77,258,274` audio assets + playback URL | brand domain | Workspace audio library. | No barrier. |
| 25 | `tool-panels/broll-panel.tsx:118` library search | library domain | Workspace library search. | No barrier. |
| 26 | `tool-panels/brand-template-panel.tsx:345` brand templates | brand domain | Workspace brand templates. | No barrier. |
| 27 | `tool-panels/graphic-image-slot.tsx:55-59`, `uploads-tab.tsx` uploads, validation job, visual asset library | brand domain | Workspace media. The clip document later references the asset; the server validates that on the save `PUT` (`validateSceneReferences`, `studio/routes.ts` put). | No barrier. |
| 28 | `studio-text-layers.tsx:412` `clipQueries.list` (count of other clips) | clips list | Project clip list (counts other clips). | No barrier. |

Not present in the Studio folder (grep found no call): dubbing, AI title generation into the document, censor scan network calls (`tool-panels/auto-censor-scan.ts` is client-only), `ai-tools/*` rows (client-only edits). Clip `GET editor-assets` is not called by web (the only `editor-assets` hits are the brand-template route in `packages/api-client/src/brand/queries.ts:189`).

## 3. Behaviour the owner's rule forced into the design

- The save-issue popover's "Remove it" (dangling B-roll) is an ordinary edit that clears the blocked state (`markCloudDirty`), and it then commits with `checkpoint-cloud` (`studio-shell.tsx`, the `removeBroll` action: "Removing the cause answers a stopped save, so commit now, as Retry does"). Test: "removing dangling B-roll placements lets the next explicit save succeed".
- Cmd/Ctrl-S is handled before `keyBelongsToTarget`, so it works with a text field focused and always calls `preventDefault()` (`studio-shell.tsx:2281`, `takeSaveShortcut` in `studio-shortcut-target.ts`). A held key stops the dialog but saves once.
- `handleSave` (`studio-shell.tsx:1865`) is now called by the shortcut and the header Save button (it was unused). Its waiter is why an edit made during a Cmd-S commit saves again until the cloud is current; a trim-only commit has no waiter and so does not chain.

## 4. Verification

See the final message for the command output. New or rewritten tests: `studio-editing-session-cloud.test.ts` (52 pass), `save-indicator.test.tsx`.

## 5. Fable fixes (2026-12-05)

Packet: `fable-fixes.md`. Every cited file:line was read first; the numbers were approximate and the claims held.

1. **No Device Draft.** The session arms one timer, only while `deviceDraftAvailable` is false: 5 s after the last edit, at most 30 s after the first unsaved edit (`armDegradedCommit`, `SESSION` after `markCloudDirty`). It fires `wakeCloudCheckpoint()` and nothing else; it is cleared on close, ownership loss, a clean document and a current cloud. It also arms when a draft write fails with edits unsaved. The header no longer masks `local` as `degraded` (`displayedSaveState`, `top-bar.tsx`): unsaved edits show "Unsaved changes" and Save; only a clean degraded session shows "Cloud safety only". Toast and Save-failure copy no longer claim the device draft is safe. Finding beyond the packet: the degraded toast sat behind the recovery-kind check (`recoveryNoticeRef`, which returns when the kind is unchanged), so with kind `none` it could not appear; it has its own once-only effect now.
2. **Typing then Save.** Fields commit on blur (`row-text-field.tsx` `onBlur` -> `finish(true)` -> `commit` -> `studioSession.dispatch`, synchronous). The capture-phase shortcut now blurs the focused text field first and restores focus and caret after the save starts (`commitFocusedField`). Restoring focus runs the field's `onFocus`, which seeks to the row start as any focus does.
3. **Reader tab barrier.** A clean reader now loads the Device Draft at barrier time; a draft that differs from the cloud document returns `cloud-blocked` / `unsaved-in-another-tab`, mapped to "Unsaved changes in another tab. Take over here or save there." by Save, export, Duplicate, title ideas, Create clip and image generation. A failed draft read is treated as no draft. The emoji panel's run shows its own "save" failure since it takes a boolean.
4. **Bounded barriers.** `checkpointCloud` (shell) is now `checkpointCloudWithin` (`checkpoint-cloud.ts`): 6 s, then not ok. The emoji path's own race is removed. Export (`prepare-cloud-revision`) and leave are unchanged.
5. **Undo/redo of a trim** commits through `commitWindowChange()`, the same rule as the trim.

Out of scope, recorded only: discard action for a recovered draft; the pagehide keepalive silently skipped over 48 KiB, with a stale token or while a save is in flight; commit on tab hidden (owner decision); server slimming; Delete sending one wasted PUT.
