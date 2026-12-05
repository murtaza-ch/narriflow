# Third Background re-check

Reviewed fix `d6bc8e16fc14257151b33cf105c31061b68e2ce3` on 2026-12-05, using `git show d6bc8e16f -- apps/`, the Round 6 rationale, the reporting hook, composition layer types and builders, preview effects, shell consumers and mount boundaries. Live checks used the owner's existing deployed-dev Chrome tab through the running port 9333 relay. Attached with flatten, activated, hard-reloaded, used `Page.bringToFront` and focus emulation, and sought through the first DOM `[data-layout-kind]` segment. No direct port 9222 connection, relay restart, tracked-file edit, staging, or commit. All new files are under `.scratch/opus-layout/`.

The specific Background Amount reproduction passes. One P2 remains in another plan-rebuilding slider, so the broader slider-overflow claim is not valid yet.

## P2: Caption Size still overflows React when its changing report schedules state

Location: [reported-state.ts:19](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/reported-state.ts:19), called by [video-preview.tsx:886](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/video-preview.tsx:886). The UI path is [caption-customize.tsx:195](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/tool-panels/caption-customize.tsx:195).

`useReportedState` drops equal reports correctly, but a caption-size change changes `layer.preset.fontSize`. `plainDataEqual` correctly returns false, and the passive preview effect still queues shell state through `setValue`. The synchronous slider commits can therefore still hit the nested-update limit. This is a remaining instance of the diagnosed mechanism, not evidence that the commit introduced a new failure.

Live reproduction on the requested clip, after the successful Background tests:

1. Open Captions, Customize. Size initially reads 128.
2. Focus Size, press Home, then 60 ArrowRight keydown/keyup pairs with 40 ms between pairs. This first run reaches 76, with no application exceptions or console errors in the collected events.
3. Keep Size focused and send 52 further ArrowRight pairs without added pacing, intending to restore 128.
4. The value stops at 102, so only 26 increments apply. `Runtime.exceptionThrown` reports `Minified React error #185`, with the application stack including session `publish`, `dispatch`, and `onChange`.

Evidence: [first caption burst](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck3-sol/caption-burst.json), [second burst and exception](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck3-sol/play-reset.json), [reproduction script](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck3-sol/play-reset.ts). Source URLs in saved exception text are redacted. No cookies or tokens were read or printed.

A scratch-only extension of the committed mounted regression independently demonstrates the gap. It retains the equal-report control and adds changing caption text on every synchronous step. Sixty steps through `useReportedState` then throw `Maximum update depth exceeded`. The test asserts this failure occurs. All five scratch tests pass, including the original controls. [Test source](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck3-sol/changed-reports.test.tsx), [output](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck3-sol/changed-reports-tests.txt).

The fix needs to address changing effect reports as well, while preserving their updates. The regression should cover a real changing caption field, in addition to equal caption arrays.

I do not claim a frozen playhead from this occurrence. The first post-exception script's display selector matched no elements, so those measurements establish media playback and pause only. After reload, a corrected selector confirmed the display advances and holds normally.

## Other code review results

- `plainDataEqual` fits the current caption-layer shape. The layer, preset, cue words, emojis, Dynamic Style block and Scene Style metadata are nested plain objects, arrays and primitives. Font faces, canvas measurements, painters and scene programs are resolved elsewhere, not stored in these reports. Non-plain values compare by identity, so a new instance causes a report instead of being silently treated as equal. Symbols, sparse-array distinctions and cycles are not part of this model.
- Real changes to caption fields, scene cuts, caption removal and valid-to-invalid plan transitions remain observable. A later empty report differs from populated data. The failure above is excessive scheduling for changed reports, not suppressed updates.
- The ref is updated only in the reporting callback, which the preview calls from committed effects. Repeated equal StrictMode effect reports skip the second setter while the first queued update remains. The hook's state and ref share the shell lifetime; there is no separate setter that could leave the ref behind. All equality functions passed here are stable module functions.
- Clip and workspace changes remount the keyed `StudioData` subtree; reset increments the `StudioShell` key. Both state and ref reinitialize together. `StudioEditorTree` mounts `VideoPreview` unconditionally. Hiding the timeline does not unmount it. A future conditional preview unmount would need a clearing contract, but there is no such current path. Remounting reports changed values normally.
- `layoutTrackEqual` checks the scene fields read by the current lane and layout/background controls. The omitted detailed crop geometry is not consumed from this track for painting; preview painting reads the new plan directly. This equality function predates the fix.
- The remaining preview-to-shell composition-status effect depends on a primitive status, and the source-envelope effect depends on a primitive gain. They do not run for every plan rebuild with unchanged values. Background-image resolution depends on the image URL and whether any scene uses it; asset resolution effects depend on selected asset keys. I found no other unconditional no-op shell setter tied to every plan rebuild. The changing caption report itself is enough to retain the failure.

## Live checks and verification

- Background Fill #1 with Corner 19 and Padding 7: Home then 60 ArrowRight presses at 40 ms reaches Amount 60.
- Background Amount: unpaced 100 ArrowLeft presses reaches 0, then unpaced 100 ArrowRight presses reaches 100. Corner and Padding remain 19 and 7. [Measurements](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck3-sol/sliders.json).
- Application exceptions and console errors collected after those Background runs and the first paced caption run: zero. The later caption burst contributes the React exception above, so the complete check is not console-clean. Two later reload/panel-navigation script errors were automation timing/selector failures and are not application findings.
- After reload, Play advances the actual display from 00:00.00 to 00:00.60 and then 00:01.60. Pause holds 00:01.60 in two samples separated by 800 ms. Media also advances and pauses. [Measurements](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck3-sol/final-cycle.json).
- `bun test 'apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components'`: 1,186 pass, one skip, zero failures, 17,914 assertions across 106 files, 16.25 seconds.
- Scratch mounted probe: five pass, zero failures, 14 assertions, 208 ms. Initial scratch module resolution failed because its directory lacks the web package's dependencies; the recorded successful run uses explicit web dependency paths. No PostgreSQL test suite or heavy suite was run.

## Cleanup

Reset Background through the UI and waited for exact Saved. Restored Caption Size to its original 128 and waited for Saved. The final read-only SQL reused `.scratch/opus-layout/recheck-sol/db.py` and its existing psql connection handling. Revision 203 stores `{"scenes": [], "imageUrl": null}`. [DB verification](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck3-sol/db-final.json), [caption restoration](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck3-sol/restored.json).

Navigated the owner tab to `/home` and detached the review attachment. The relay remains running.
