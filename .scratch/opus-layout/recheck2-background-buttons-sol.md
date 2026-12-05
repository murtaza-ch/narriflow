# Second Background playback re-check

Reviewed `a44e39904c8db744b345d9ebbd037ca9ea56e34a` on 2026-12-05, using `git show a44e39904 -- apps/`, the Round 5 rationale, the session and browser media adapter, and the deployed Studio in the owner's existing Chrome tab through the existing port 9333 relay. Attached with flatten, activated the tab, navigated to the requested clip, and hard-reloaded. No connection to port 9222, relay restart, tracked-file edit, staging, or commit.

The previous P2 is fixed. I found no correctness regression in the commit. One separate live P2 prevents an entirely clean validation: repeated Background slider key changes throw React error 185 and can leave playback presentation frozen until reload. I have not established that this is introduced by this commit. The changed playback guard does not account for the `onLook` exception stack.

## Finding

### P2: Repeated Background slider key changes throw and disrupt playback presentation

The live Background control path is [background-menu.tsx:303](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/layout/background-menu.tsx:303), through `onLook`, session `dispatch`, and `publish`. The exception stack includes these calls; the precise loop causing it is not diagnosed here.

Reproduction on the supplied deployed clip:

1. On Fill #1, open Background and focus the Amount slider. The scene also had Corner 19 and Padding 7.
2. Press Home, then send 60 ArrowRight keydown/keyup pairs, with 40 ms between pairs. These were normal CDP input events on the focused slider, not direct session mutations.
3. The value stopped at 38 rather than reaching 60, and `Runtime.exceptionThrown` reported `Minified React error #185`, the maximum update-depth error. A faster initial key burst also threw it independently.
4. Following the first occurrence, video playback advanced while the displayed time stayed at 00:04.99 through Play, Pause, and Play again. The initial end check also stayed at 00:38.60 while the video advanced beyond the clip endpoint. Reloading restored correct clock updates and end parking.

The 40 ms reproduction confirms this is not confined to the initial unpaced automation burst. I did not re-run the entire playback failure after the second exception; the second exception and dropped key changes are directly recorded. Treat the frozen-clock symptom as observed after the first exception, rather than a proven consequence of every occurrence.

Evidence: [console.json](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck2-background-buttons-sol/console.json), [initial playback measurements](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck2-background-buttons-sol/playback.json), [paced reproduction script](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck2-sol/ordinary-keys.ts). Two React exceptions were collected in this attachment. Source URLs in console evidence are redacted. No cookies or tokens were read or printed.

This is an additional live finding, not a claim that the reviewed diff introduced it. If the acceptance decision is restricted to regressions introduced by `a44e39904`, I found none.

## Code review

The session already owns paused positions and commands the video to them. Ignoring later frame-start timestamps preserves that ownership without changing the requested video position. The removed lane inset is therefore appropriate. The new end override is necessary because native `pause` precedes `ended`.

| Path | Review result |
| --- | --- |
| Paused initial load / rebind | The session owns `playbackSourceTimeSec`. `load` carries that source anchor minus the new asset offset, rate, and paused state. `loadedmetadata` applies the latest command in the browser adapter. Acknowledgments do not need to rewrite the paused clock. Additional rebind test passes. |
| Media pauses itself / failed Play | `paused` still changes state and publishes. Later time samples no longer alter the last presented paused instant. Resume commands the same element to play at its retained current position. Additional test and clean live cycle pass. |
| Ripple skip acknowledged after Pause | The skip updates the source anchor and sends the seek before the acknowledgment. A late acknowledgment still clears `pendingMediaSeekSourceSec`, while preserving the already-selected edited instant. A later load retains the kept source anchor. Additional test passes. |
| Rate changes | Rate is session-owned and sent independently of time projection. Inserted Scene timers rebase before rate changes. Existing tests and additional paused-rate test pass. |
| Inserted Scene handoff | The earlier inserted-Scene guard remains first. Paused composite seeks preserve their position. Existing tests cover explicit seeks, acknowledgment orders, pause/resume inside the Scene, and handoff back to source. All pass. |
| Seek beyond duration | `seekPlayback` clamps against composite duration before issuing media work; the end anchor remains slightly inside the final source segment. Acknowledgments preserve the requested logical endpoint. Additional out-of-range and restart test passes. |
| Display and frame stepping | The display reads the session clock. Left/Right seek by 1/30 second through `seekTo`, so they own the new paused instant. Additional frame-step acknowledgment test passes. |
| Playing | The new guard does not apply while playing. Existing ripple, source/proxy, inserted-Scene, and end tests pass. Clean live playback advances normally. |
| Ended | It alone bypasses the paused guard and enters the same ripple/end parking logic. The new test covers pause-before-ended; clean live playback parks at 39.32. |

The committed regression catches paused seek drift and verifies playing time advances again. The second regression catches loss of end parking when `pause` arrives first. I added scratch-only tests for both old counterexamples, at 30 fps and 15 fps, in both acknowledgment orders. No separate standards violation was found in the changed hunks.

## Live checks

The lane sequence was repeated after editing Fill #1 with a distinct Blur / Corner / Padding look. Fill #1 retained Corner 19 and Padding 7 on return; Blur was 57 after the initial burst settled. Earlier screenshots 01–06 are preliminary default-look checks, before successful keyboard edits. Screenshots 07–12 are the relevant edited-neighbor sequence.

| Scene | Actual start | Display | Layout, look, and buttons |
| --- | --- | --- | --- |
| Fill #1 | 0 | 00:00.00 | Custom look retained; Apply and Reset enabled. |
| Split | 11.048916 | 00:11.04 | Split, default 30/0/0; both buttons disabled. |
| Fill #3 | 13.384583 | 00:13.38 | Fill, default 30/0/0; both enabled because Fill #1 differs. |
| Fit | 34.872716 | 00:34.87 | Fit, default 30/0/0; both disabled. |
| Last Fill | 38.609783 | 00:38.60 | Fill, default 30/0/0; both enabled. |

The last Fill's display differs from the requested rounded 38.61 because the existing `timeline.tsx` formatter floors hundredths. Its session clock is exactly the scene start, 38.609782999999986. This is display formatting, not residual seek drift or selection of the previous scene.

After resetting and reloading, the final playback check passed:

- `favorite` starts at source 53.34. The first kept segment starts at 51.63, so its edited start is exactly 1.71. Two paused samples held 1.71.
- `technically,` starts at source 56.62, edited start 4.99. Two paused samples held 4.99.
- Play advanced to 6.04. Pause held 6.04 across a later sample. Play again advanced to 7.175, with the video continuing from the retained media position.
- Playing from the last Fill parked at clock 39.32, display 00:39.32, paused. The final screenshot was visually inspected.
- No additional console errors occurred during this clean final cycle. Development-key warnings and informational CSP report-only notices were observed elsewhere in the check. The two slider exceptions above mean the complete session was not error-free.

Final measurements: [live-final.json](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck2-background-buttons-sol/live-final.json). Evidence directory: [recheck2-background-buttons-sol](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck2-background-buttons-sol).

## Verification and cleanup

- `bun test 'apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components'`: 1,182 pass, one skip, zero failures across 105 files; 17,901 assertions, 16.71 seconds.
- `bun test ./.scratch/opus-layout/recheck2-sol/audit.test.ts`: nine pass, zero failures, 31 assertions. Includes one copied harness sanity test and eight added probes. [Source](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/recheck2-sol/audit.test.ts), [output](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck2-background-buttons-sol/adversarial-tests.txt).
- No PostgreSQL test suite or heavy suite was run. Final read-only SQL reused the previous review's psql command and connection handling. After exact Saved, revision 162 held `{"scenes": [], "imageUrl": null}`. [DB evidence](/Users/murtaza/Documents/dev/narriflow/.scratch/opus-layout/evidence/recheck2-background-buttons-sol/db-final.json).
- Returned the owner tab to `/home` and detached this review attachment. The relay was left running.

Review automation note: synthetic DOM Play clicks need the CDP `userGesture` flag to exercise audio playback. The final successful cycle used it. Preliminary scripts with a missing button match or a reload-time null body were review-script failures, not application findings. The React exceptions are separate native-input events with an application `onLook` stack.
