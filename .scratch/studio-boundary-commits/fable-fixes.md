# Fable final review: fixes packet (2026-12-05)

Context: `spec.md` (option D, boundary commits), `audit.md`, Sol reviews 1–6 (last two "correct and valid"). Fable's final review returned **fix first** with three must-fix UI-level paths plus should-fix items. Owner rule: no guesses — verify every file:line below before changing it, and prove each fix with a test that fails on the current code.

`S/` = `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`.

## Must-fix

### 1. No Device Draft → no durable copy, header hides it, copy lies
Evidence (Fable): when IndexedDB fails, draft writes stop (`S/studio-editing-session.ts` ~3266, flags set ~3023/3047/3252/3348; no document fallback in `S/studio-editing-session-browser.ts` ~440-454). The shell masks dirty `local` as `degraded` (`S/studio-shell.tsx` ~2440 `displayedSaveState`), and `S/top-bar.tsx` `SaveIndicator` renders "Cloud safety only" before the unsaved branch, so no "Unsaved changes", no Save button. Toast says "Saving to Narriflow still works" (`S/studio-shell.tsx` ~1289), and `handleSave` failure copy says "Your device draft is safe" (~1873).
Failure: storage blocked/full, 30 min of edits, tab crash → all lost (old autosave exposure was ≤5 s).

Decision (Claude, on Fable's recommendation — the one state where a timer is justified):
- In the session, **only while the Device Draft is unavailable** (durability.device degraded / draft writes disabled), an accepted document edit owes a cloud commit on a coarse timer: trailing 5 s after the last edit, but no later than 30 s after the first unsaved edit. Use the existing owed-commit machinery (`wakeCloudCheckpoint`), one timer, cleared on close/terminal/current. When the draft is available, behaviour is unchanged (no timer at all). Test with `ManualRuntime`: degraded draft + 20 edits over 10 s → saves happen (≥1, bounded); healthy draft → 0 saves (existing test still passes).
- Header: do not mask a dirty state as `degraded`. Dirty → "Unsaved changes" + Save (as normal). Clean + degraded → keep "Cloud safety only".
- Copy: toast → "This browser could not open its recovery storage, so Narriflow saves your edits to the cloud every few seconds instead." `handleSave` failure copy must not claim the device draft is safe when it is degraded.

### 2. ⌘S does not save the field being typed in, then shows "Saved"
Evidence: text fields keep local state until blur (`S/transcript/row-text-field.tsx` ~127-143, 178). The capture-phase ⌘S handler (`S/studio-shell.tsx` ~2279, `S/studio-shortcut-target.ts` ~62-70) calls `handleSave` without committing the field; a clean document returns `cloud-current` at once (`S/studio-editing-session.ts` ~1305).
Fix: before `handleSave()`, commit the focused field by blurring `document.activeElement` (if it is an HTMLElement inside the Studio) and restore focus after. Verify the field's blur commit reaches the session synchronously (dispatch) before the checkpoint runs; if it does not, find the real commit path and use it. Test: focused uncommitted text + ⌘S → one PUT containing the typed text (or the closest test the folder's existing style supports, e.g. row-text-field + takeSaveShortcut order).

### 3. A read-only tab's barrier is empty, so it exports/duplicates a stale document
Evidence: a clean reader resolves `cloud-prepared`/`cloud-current` immediately (`S/studio-editing-session.ts` ~1325-1331, 1305-1310, 2970-2983; test ~1279-1288). Export, Duplicate, Create clip stay reachable (`S/top-bar.tsx` ~256, 379, 433; `S/transcript/word-view.tsx` ~384). Server compares revisions only (`packages/services/src/clip-export.service.ts` ~755).
Failure: tab A (writer) holds 20 min of unsaved edits; tab B (reader) exports the old revision successfully.
Fix: in `waitForCloudCurrent` (or the checkpoint/prepare operations) for a reader, load the Device Draft (same key the writer writes); if a draft exists and its document differs from `cloudDocument`, return `cloud-blocked` with a new, typed reason (e.g. `unsaved-in-another-tab`). Map it in every caller's copy to: "Unsaved changes in another tab. Take over here or save there." A reader with no draft or an equal draft still prepares. Tests for both.

## Should-fix (do these too)

4. **Unbounded barriers.** Duplicate, title ideas (`apps/web/app/(app)/projects/[projectId]/clip-actions-menu.tsx` ~197, 280), Create clip (`S/transcript/word-view.tsx` ~384), image generation (`S/tool-panels/generated-images-panel.tsx` ~252) wait on `checkpointCloud` with no timeout; offline+dirty spins forever then fires when the network returns. Move the emoji path's 6 s race (`S/emoji/studio-caption-emojis.tsx` ~60-70) into the shared `checkpointCloud` so all callers get it (timeout → `false`, existing error copy). Do not change export (`prepare-cloud-revision`) or leave (they have their own handling). Remove the now-duplicate race in the emoji path. Test the timeout.
5. **Undo/redo of a window trim does not commit** (`S/studio-editing-session.ts` ~961-974 vs trim ~1063). After undo/redo, if the window fingerprint changed and now differs from the cloud's, `wakeCloudCheckpoint()` (same rule as trim). Tests: trim → saved → undo → 1 save; trim (unsaved) → undo back to cloud window → 0 saves.

## Docs
- `docs/adr/0002-studio-editing-session.md` amendment: add title ideas to the server-read barriers; note the degraded-draft timer exception.
- `docs/runbooks/studio-editing-session.md`: add the degraded-draft and reader-tab checks.
- `audit.md`: sections 1 and 3 still describe `cloudCommitRequested` and the old "Remove it" behaviour — update to the current names (`cloudCommitOwedVersion`, `wakeCloudCheckpoint`/`resumeCloudCheckpoint`/`payOwedCommit`), and append a "Fable fixes" note.

## Out of scope (record only; do not build)
Discard action for a recovered draft; pagehide keepalive silently skipped >48 KiB / stale token / in-flight save; commit on tab hidden (owner decision); server slimming; Delete sending one wasted PUT.

## Verification (paste results)
From `apps/web`: `bun test "app/(app)/projects/[projectId]/clips/[clipId]/studio"` and `bun test "app/(app)/projects/[projectId]"` for clip-actions-menu if it has tests; then from the repo root `bun run typecheck`, `bunx biome check <changed files>`, `bun run check:web-split`. No PostgreSQL gates, `next build`, or heavy suites. Do not commit. Peers share this checkout: touch only the files above; do not revert others' changes. List every changed file at the end.
