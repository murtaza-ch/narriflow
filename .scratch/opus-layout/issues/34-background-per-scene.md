# 34 - Background per scene, with "Apply to all same layout" and "Reset all same layout"

**What to build:** The Background menu edits the scene at the playhead, as OpusClip's does. Two full-width buttons spread the look to every scene with the same layout, or reset those scenes. The extra text in the menu goes.

**Blocked by:** None.

**Status:** done

**Source:** owner request on 2026-12-05 ("Remove unnecessary text … Opus has two buttons … make them functional and test them properly"). OpusClip behaviour measured by Astra: `../opus-background-buttons.md`, with screenshots in `../evidence/background-buttons/`. This reverses ADR 0027's "corner and padding per layout kind" decision. Update the ADR in the same change.

## OpusClip behaviour (measured)
- Background style, Blur Amount, Color, Corner and Padding all apply **to the current scene only**. Another scene with the same layout keeps its own values.
- **Apply to all same layout** copies the current scene's style, its style value (amount or color), corner and padding to every scene with the same layout. Scenes with another layout are untouched. The panel stays open. There is no toast. One Undo reverts it.
- **Reset all same layout** returns every scene with that layout, including the current one, to the default look. Other layouts are untouched. One Undo reverts it.
- Both buttons are always visible. Apply is disabled when no other same-layout scene differs from the current one. Reset is disabled when every same-layout scene is already at the default.
- The panel holds, in order: "Background style", style row ›, style-specific row (Amount slider / Color swatch), "Adjust settings", Corner, Padding, then **Apply to all same layout** (primary, full width) and **Reset all same layout** (secondary, full width). There is no helper text and no number beside any slider.

## Model (orchestrator decision)
- `packages/validators/src/scene-layout.ts`:
  - **A Background Look** = `{ style, blur, color, cornerPct, paddingPct }`, with the same ranges as today. `DEFAULT_BACKGROUND_LOOK` is Blur 30, color null, corner 0, padding 0. Reset uses this default.
  - `studioBackgroundSchema` becomes `{ imageUrl, scenes }`:
    - `imageUrl` stays one per clip. Deviation: our Image style is a URL field, not OpusClip's media library. Every scene with the Image style uses the clip's one image, so the renderer keeps its single image input.
    - `scenes` is a sparse list of `{ id, aspectRatio, startSec, endSec, ...look }`. Reuse the scene-edit rules: unique ids, no overlap within a ratio, the same max count, the same minimum duration.
  - **A scene's look** is the record covering the scene's midpoint in that ratio, otherwise `DEFAULT_BACKGROUND_LOOK`. This is the same midpoint rule the layout scene edits use. Put one helper in validators, e.g. `backgroundLookAt(background, aspect, startSec, endSec)`, and use it in both the plan and the Studio.
  - A record whose look equals the default is dropped, so a reset leaves no records.
  - Remove `tiles` and the kind-keyed model completely, and update `studioBackgroundEqual` (pre-production policy: no legacy parser). Existing documents that have the old `background` shape should parse to the default. Check how `studioEdits` decoding treats unknown/invalid sub-objects today and follow that. Do not add a migration reader.
- `packages/composition-plan/src/clip-composition-plan.ts` `layoutScenesForTarget`: compute each scene's look with the helper. `backgroundFill` takes the look plus the clip's `imageUrl`. Corner and padding come from the look. `showsBackground` = Fit, or corner > 0, or padding > 0, as now.
  - The renderer already draws one background layer per scene. Confirm `composition-ffmpeg-adapter.ts` handles different fills (blur / color / image) in different scenes of one target. Add a plan-level test if it doesn't. Do not rework the renderer unless a test proves it wrong.
- `applyStudioEditsPatchSchema.background` (apply to every clip in the project): scene ranges don't carry across clips. Find its callers. If nothing first-party sends a background patch, remove that branch. If something does, stop and report it.
- Studio, in `layout/background-menu.tsx` + `background-menu-model.ts`:
  - **The current scene** is the source scene under the playhead in the current ratio's layout track. Use the same scene and range the layout menu uses when it pins a scene. That includes the single whole-clip scene before evidence exists or when there is none. Inserted (B-roll) scenes have no editable look: the controls show the default and are disabled, with no explanation text.
  - Any control writes the current scene's full look into its record (that scene's range), replacing overlapping records in that ratio. Keep today's coalesce keys so a slider drag is one undo step.
  - **Apply to all same layout:** one `setStudioEdits` call writes the current look to every source scene in the track whose effective layout kind equals the current scene's.
  - **Reset all same layout:** one `setStudioEdits` call drops the records of every scene of that kind.
  - Enabled rules as measured above. The `layoutKind` comparison uses each scene's effective kind (pin or AI choice), the same value the layout lane shows.
  - Remove:
    - the "Shows behind Fit scenes…" text;
    - the "Applies to all … scenes" line;
    - the value label beside each slider;
    - the small Reset button;
    - the evidence-pending and "move the playhead" explanation paragraphs. Controls are disabled instead.
  - Buttons follow Narriflow's Studio language. No borders. The primary uses the Studio's primary/inverse fill, the secondary uses a soft fill. Height ~36px, radius like the menu items, 12-13px gap above. Disabled state comes from the existing tokens.
  - Undo/redo works with no extra code because every change goes through `setStudioEdits`.
- Docs: update ADR 0027 (the decision and the reason: matching OpusClip, owner request 2026-12-05) and `GLOSSARY.md` if it defines Background or the corner/padding scope.

## Acceptance
- [x] validators unit tests:
  - the schema accepts a look per scene, and rejects overlap and bad ranges;
  - `backgroundLookAt` uses the midpoint rule, and falls back to the default when no record covers the midpoint;
  - a default-equal record is dropped by the model helpers;
  - an old `tiles` document is rejected (strict schema; the one stored dev document is reset by SQL at deploy).
- [x] composition-plan tests:
  - two Fill scenes with different looks give two different background fills and corner/padding values;
  - a Fit scene with no record gets Blur 30;
  - the Image style in two scenes shares the clip `imageUrl`.
- [x] background-menu-model unit tests:
  - setting a value on scene A leaves B (same kind) unchanged;
  - Apply writes A's look to B but not to C (another kind);
  - Reset clears A and B but not C;
  - the enabled rules for both buttons, including a single scene of a kind and all-default.
- [x] A browser fixture test, if the Studio has a fixture pattern for toolbar menus, covering: the panel has no helper text or slider values, and both buttons are present and toggle enabled. (No toolbar-menu browser fixture exists; the panel is a props-driven `BackgroundPanel` covered by a static-markup test in `background-menu.test.tsx`.)
- [x] Gates: `bun run lint`, `bun run typecheck`, `bun run test`, `bun run --cwd apps/api test:inventory`, `bun run --cwd apps/api openapi:check`, `bun run --cwd apps/api build:worker`, `bun run check:web-split`. No PostgreSQL gates or heavy suites (owner ban).

## Comments

- Implemented 2026-12-05. `studioEdits.background` is now `{ imageUrl, scenes }` (`scene-layout.ts`: `DEFAULT_BACKGROUND_LOOK`, `sceneBackgroundSchema`, `backgroundLookAt`, `backgroundLookEqual`). `tiles` and the kind-keyed model are gone. The schema is strict (orchestrator follow-up): an old clip-wide document is rejected, and the one dev clip that stored a background is reset by SQL at deploy.
- Current scene in the Studio: `layoutSceneAt(track.scenes, timeSec)` on the layout track, range `scene.editRange` (the plan's `layout.range`). The menu no longer needs evidence to be "available"; a source scene is editable whenever it has a layout and range (so the whole-clip scene works). Inserted scenes show the default look and disable the controls.
- `applyStudioEditsPatchSchema.background`: no first-party caller sent it (only the transition panel and title apply-to-all post to `apply-studio-edits`), so the branch is removed, along with the `"background"` response field in `routes.ts`.
- FFmpeg adapter already chose each scene's fill independently (blur, colour pad, image input split per scene). Added a real-FFmpeg case with a colour, an image and a blur scene in one target; it passed without adapter changes. `clip-render-attempt.ts` now downloads the clip image when any scene uses the Image style.
- Docs: ADR 0027 decision amended and the rejected option reversed; `GLOSSARY.md` gains Background Look.
- Gates are in the final report.
- Review fixes (Sol, `review-sol-16.md`), 2026-12-05:
  - P1-1: `rebaseStudioEdits` now rebases `background.scenes` through the same function as layout pins (`rebaseSceneRanges`, generalised from `rebaseSceneLayouts`; no parallel path). Records whose footage is cut, or left under 0.075 s, are dropped. Regressions in `editor-document.test.ts` cover cut, trim, restore/re-cut and the A/B/C case.
  - P1-2: every set / Apply / Reset first re-keys the ratio's records to the current track's scenes (`normalizeLooks` in `background-menu-model.ts`), then applies the targeted change, so a record spanning replanned scenes cannot take untargeted scenes' looks with it. Other ratios' records are untouched and stale records drop. A change that alters no look is no edit. Sol's reproduction (whole-clip pink, then Fill / Split / Fit; Corner on Fill, Reset) is a test, as is Apply from a wider-record scene. A scene short of 0.075 s that had its look only from a wider record loses it on the first re-key, since it cannot hold a record.
  - P2: `isEditableScene` is false for a scene shorter than the record minimum (controls disabled), and Apply, Reset and `backgroundButtonStates` ignore such scenes. Projected-gap regression (evidence 0-5.94 of 6 s) covers set, Apply and Reset.
  - History: `background-menu-history.test.ts` drives the model through the Studio session: Apply and Reset are one undo step each, a slider drag coalesces.
- Second review (Sol, `review-sol-17.md`), 2026-12-05. Model change, not special cases:
  - Background records have no minimum duration (`sceneBackgroundSchema` needs only `endSec > startSec`); layout edits keep 0.075 s. Rebasing drops a background record only when it becomes empty. Every source scene, however short, is editable and holds its own record, so the earlier "short scenes are uneditable" rule and its button exclusions are gone (this supersedes the P2 note above and its stated limitation).
  - Edits read every source scene's effective look, change the targeted ones, and write the ratio's records again as minimal runs: consecutive scenes that touch (within 1e-6 s) and share a look are one record. A run keeps the id of the existing record that starts where it does, so slider coalescing still works. Other ratios' records are untouched.
  - An edit that changes no scene's look returns `null` before any limit check; `"limit"` only when the minimal merged records exceed 128. Sol's cap case (127 records at 16:9 plus one shared 9:16 record, replanned to Fill / Split / Fit) now resets Fill, leaving one 4-12 record.
  - Regressions use the real plan: the 0.06 s tail (evidence 0-5.94 of 6 s) keeps its pink render after Corner on Split and after Reset on Split, and takes edits of its own; the cap cases; Apply merging two adjacent scenes into one record and editing one splitting it again (`background-menu-plan.test.ts`, `background-menu-model.test.ts`).
- Round 3 follow-up (orchestrator, after review-sol-18 P2): the shared edited-time mapper keeps ranges on a millisecond grid and drops anything under 1 ms, so background records now live on that grid. `sceneBackgroundSchema` needs at least 1 ms; `buildRecords` rounds record ranges to the millisecond; `isEditableScene` is false for a scene whose range is under one grid step (shorter than any output frame). A 1 ms record survives an unrelated cut (`editor-document.test.ts`); the 2–2.0004 sliver is not editable and a neighbour's record is stored as 2–6 (`background-menu-model.test.ts`).
- Round 4 (orchestrator, after Sol's live check `../live-check-background-buttons-sol.md`):
  - P2: a layout-lane click seeked to the scene's exact start. A paused seek settles on the frame on screen, which starts at or before that instant, so the Studio showed the previous scene's layout and look. The export draws that frame the same way, so the lookup was right and the click target was wrong. `laneSeekTimeSec` now seeks 50 ms inside the scene (one frame at 20 fps), or to the middle of a shorter scene.
  - P2: Reset left the clip's `imageUrl` behind. `edit()` now drops `imageUrl` once no record uses the Image style.
  - P3: the colour row reads "Select color", as OpusClip's does.
  - Accepted deviations, not changed: the Image style takes a URL rather than OpusClip's media library, and there is no Video style; Amount runs 0–100 on our blur scale rather than OpusClip's 1–60.
- Round 5 (orchestrator, after Sol's re-check `../recheck-background-buttons-sol.md`): the 50 ms lane inset still failed for scenes under 100 ms and for 15 fps proxies. The real fault was in playback: after a paused seek, the video's frame callback reported the start time of the frame on screen, which is at or before the seek, and the session moved the playhead back to it. A paused playhead now stays where it was put (`projectMediaTime` ignores media time while paused, as it already did inside inserted Scenes). The one exception is "ended", which the element reports after "pause" and which still parks the playhead at the end. The lane inset was removed, so the lane again seeks to the scene's start. Regressions are in `studio-editing-session-playback.test.ts`. This also fixes the same drift for transcript-word and other paused seeks.
- Round 6 (orchestrator, after Sol's second re-check `../recheck2-background-buttons-sol.md`): P2 React #185 when an arrow key is held on a Background slider. Reproduced on deployed dev in a fresh tab, with no takeover involved: the slider always stopped at 27 after 60 presses. Two commits per press × 26 presses is just over React's limit of 50. Cause:
  - The slider flushes each step synchronously. Every edit rebuilds the composition plan, and the preview's effects then reported the plan's unchanged caption layers (as new arrays) and layout track back to the shell. The layout track went through an updater that returned the current track, but that is still a queued update.
  - React keeps a render queued from an effect at Default priority. While Default work is pending, it counts every Sync commit as nested and never resets the count, so it throws.
  - Fix: `useReportedState` (`studio/_components/reported-state.ts`) returns before calling `setState` when a report equals the last one: `layoutTrackEqual` for the track, structural `plainDataEqual` for the caption layers and Scene Style cuts. Any other Studio slider whose edit rebuilds the plan, such as music volume, could hit the same overflow, and this fixes them too.
  - The regression test `reported-state.mounted.test.tsx` covers it. A control with a plain `useState` reproduces "Maximum update depth exceeded" with 60 synchronous steps, and the same steps through `useReportedState` commit cleanly.
- Round 7 (orchestrator, after Sol's third re-check `../recheck3-background-buttons-sol.md`). Background now passes. P2: Caption Size still threw #185, because a report that really changes (`preset.fontSize`) still went through `setState` from a passive effect at Default priority. The preview's three shell reports (composition status, caption layers, layout track) now run in `useLayoutEffect`. React renders an update from a layout effect in the same flush, so nothing waits at Default priority. `useReportedState` documents the rule and still skips equal reports. `reported-state.mounted.test.tsx` now covers a changing report: from a passive effect it reproduces the overflow even through the hook, and from a layout effect it commits 60 steps cleanly.
  - On deployed dev after 7d62fd459, Caption Size still threw. My trap pointed at a second source of the same class: the Captions panel's live-cue hook copied clock values into state from a passive effect that re-ran on every new set of caption layers. Fix: `useClockSelection` (`clock-selection.ts`) reads a cached clock selection through `useSyncExternalStore`, so a new input is read during the same render and no effect calls `setState`. Every hook of that shape now uses it: the live caption layer (one shared `live-caption-layer.ts` replacing the copies in caption-emphasis and emoji-chips), the Scene Style overlay's bounds (re-built on every caption step), the emoji list's current row, and the transcript's active row and word. `live-caption-layer.mounted.test.tsx` runs 60 synchronous steps with new layers; it fails with #185 on the old effect-based hook.
- Sol's fourth re-check (`../recheck4-background-buttons-sol.md`): correct and valid. On deployed dev the following were all clean, with no exceptions or console errors:
  - Caption Size, using the previously failing sequence of 60 paced presses then 52 unpaced, reached 128.
  - Background Amount went 60, then 0 ↔ 100.
  - Outline width took 120 unpaced presses.
  - Source audio volume went 60, then 0 ↔ 100.
  - The transcript row, transcript word and caption cue follow play and pause.

  Correction to my earlier rationale: `CaptionSceneFrame.onBuilt` also fires in the key chain (the look stage is synchronous: custom Outline width), not only after deferred builds. It survives the direct test, so it was left as is. Make it a layout-effect report only if a reproduction appears, since the preset thumbnails share it.
