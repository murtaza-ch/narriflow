# Fourth Background re-check

Correct and valid. No actionable findings in `7d62fd45936acfbcd096c8eaf801efb83a23a734` and `eb37f90c3c575929e32c8aa87e0017802e7065bc`.

Reviewed both commit diffs, Round 7 of ticket 34, all `useClockSelection` callers, playback-clock creation, the preview reports and their shell consumers, the Scene Style build/look stages, and remaining preview/panel effects. HEAD was `eb37f90c3`. No tracked files were edited, staged or committed. New scripts, measurements and this report are under `.scratch/opus-layout/`.

## Code review

- `useClockSelection` caches the accepted selection, returning the previous object when `keep` accepts it. Every object-producing caller supplies an equality predicate. Primitive row indices use `Object.is`. The current selectors are deterministic and memoized on their inputs; repeatedly reading one clock/input pair stabilizes the returned snapshot.
- All production callers receive the session playback clock. Its object is memoized on the session, and its `subscribe` property has stable identity. The caption and emoji wrappers keep that same clock; rebuilding their wrapper or layers does not replace `subscribe`. It subscribes only to time changes, so ordinary document edits do not themselves broadcast clock ticks.
- A paused input change still changes the selector and is read in that render. It does not depend on a new tick. The live-caption equality includes layer identity and active-word index, so updated layer content is not hidden. The transcript selectors include timing maps, rows, utterances and hold duration as appropriate.
- The bounds predicate compares against the last accepted box, not the most recent rejected candidate. Small movements therefore accumulate until the total exceeds 2 canvas px. Null is accepted immediately; a later box is accepted again. Clearing bounds while `built` is null is valid: the overlay already returns null when there is no build. Font/build loading normally retains the last program through `useCaptionScene`, so that existing retention behavior continues.
- The three shell reports run after DOM mutation and before paint, with stable callbacks. Layout-effect updates give the shell the committed status, caption layers/cuts and layout track before paint. The caption layers and inserted-scene cuts are one reported value, so the change does not create a partial handoff between them. Those values still derive from the same target plan. Empty/invalid reports clear populated values, and inserted-scene ranges/cuts follow the rebuilt plan. I found no report-to-plan feedback loop. Inserted-scene ordering was checked in code and the component suite, not by inserting a new scene into the owner's document.
- Remaining preview effects are keyed to asset identities, URLs, primitive status/gain, mount lifetime or actual playback events. They do not synchronously copy every rebuilt caption array into state. Scene program loading and idle-gate settlement are asynchronous; unchanged program/look keys retain their built objects.

## Challenge to the remaining painter rationale

The statement that `CaptionSceneFrame.onBuilt` only schedules Default work after deferred builds is too broad. `useCaptionScene` applies its cheap look stage synchronously. Changing Anime's custom Outline width reaches the same passive `onBuilt`/`handleBuilt` setters during keydown. The trap recorded 240 Default-lane observations during the 120 alternating width presses, all marked `keydown`.

That is not a reproduced defect. Those 120 presses completed, returned width 6 to 6, and produced no exceptions or console errors. The changed caption report also runs through the new layout-effect path. The current code survives this direct test of the synchronous look-stage case. I would retain this case when extending permanent regressions rather than rely on the task source of the callback as a proof. React's nested-update accounting depends on both committed and remaining lanes; "a non-Sync commit always resets it" is also too general.

Evidence: [outline run](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/outline-burst.json), [script](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/outline-burst.ts).

## Live checks

Used the owner's specified current Chrome target through port 9333, attached with flatten, navigated to the requested Studio clip, hard-reloaded, brought it to front and enabled focus emulation. No direct connection to port 9222, relay restart, cookie read or token read. A separate preview tab opened during browser-tool setup was closed before testing; all Studio checks used the relay attachment.

- Caption Size on Anime, itself a Scene Style: Home to 16, 60 ArrowRight pairs at 40 ms to 76, then exactly 52 unpaced ArrowRight pairs to 128. No React #185, exceptions or console errors. This repeats the previous failing sequence, including its second burst. [Measurement](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/caption.json).
- Background on the first Fill scene: set Corner 19 and Padding 7, Home on Amount, then 60 ArrowRight pairs at 40 ms to 60. Unpaced 100 ArrowLeft pairs reached 0; 100 ArrowRight pairs reached 100. Corner and Padding remained 19 and 7. No exceptions or console errors. [Measurement](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/background.json).
- Additional Customize control: selected Custom Outline, then 120 unpaced alternating right/left pairs on Outline width. Width returned from 6 to 6, clean. Returned Outline to Template afterward.
- Music panel's Source audio volume: Home, 60 paced right presses to 60, 100 unpaced left presses to 0, 100 right presses back to its initial 100. Clean. [Measurement](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/music.json).
- Sentence transcript playback: display advanced from 00:00.00 to 00:01.26 and 00:02.53. The highlighted sentence moved from "up with some of" to "in this office," and the visible Scene caption moved with it. Pause held the display at 00:02.73, the same highlighted row, caption and media positions across samples 800 ms apart. [Measurement](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/play-rows.json).
- Word transcript playback: highlighted "Wrap" at 00:01.03, then "moments" at 00:02.13, matching the visible caption. Pause held the word, cue and display at 00:02.16 across samples 800 ms apart. [Measurement](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/word-play.json).
- Collected application exceptions and console errors were zero throughout these runs and cleanup. Two early selector failures were automation errors and did not throw in the app.

## Verification and cleanup

`bun test 'apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components'`: 1,188 pass, one skip, zero failures, 17,922 assertions across 107 files in 17.68 s. [Output](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-tests.txt).

A scratch mounted probe of the actual `useClockSelection` passes paused input changes, stable object identity, accumulated hysteresis, null clearing, replacement-clock subscription cleanup, 60 synchronous changing inputs and unmount cleanup: one pass, 16 assertions. Its first invocation needed an explicit relative test path; its first executed version restored window before React's scheduled teardown finished. The corrected probe waits for teardown and passes. [Probe](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/clock-selection.test.tsx), [output](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/clock-selection-tests.txt).

No PostgreSQL test suite or heavy suite was run. The requested read-only SQL reused the previous review's script and connection handling.

Restored Caption Size to 128, Outline to Template, source volume to 100, and Sentence transcript view. Reset Background through the UI and waited for Saved. Read-only SQL at revision 223 confirms exactly `{"scenes": [], "imageUrl": null}`. No image URL was printed. [Cleanup](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/cleanup.json), [DB confirmation](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/db-final.json).

Navigated the owner's tab to `/home` and detached. The relay remains running. [Final state](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck4-sol/finish.json).
