# Live review of Background buttons

Tested 2026-12-05 in the owner's current signed-in Chrome tab through the existing HTTP CDP relay. Viewport 1512 × 805 CSS pixels, screenshots 3024 × 1610. Studio was hard-reloaded once before edits. Clip `3f4f41fc-7261-4d4b-a469-5161cb3ac532`, “The Last Recording in This Room”, 9:16, 39.32 seconds. No tracked files changed. No export, publish, upload, or database write was performed.

Core Apply/Reset behavior passes when the playhead is inside a scene. The review found two functional issues and several differences from the measured OpusClip reference.

| Check | PASS/FAIL | Observation with measured values |
| --- | --- | --- |
| Default panel text and order | PASS | Exactly `Background style`, `Blur`, `Amount`, `Adjust settings`, `Corner`, `Padding`, `Apply to all same layout`, `Reset all same layout`. No helper sentences, visible slider values, or small Reset button. Both full-width buttons present. Evidence 01. |
| Default button state | PASS | Blur 30, Corner 0, Padding 0. Apply and Reset both disabled. Evidence 01, 31. |
| Individual scene scope | PASS | Fill #1 set to Blur 78, Corner 19, Padding 7. Fill #3 at 24.05 seconds remained Blur 30/0/0; returning to #1 retained 78/19/7. Evidence 12, 13, 21. |
| Preview reflects Padding/Corner | PASS | Canvas at x=805.867, y=128, 201.375 × 358 CSS px. Default Fill video clip container matches canvas with zero inset. Edited foreground clip container x=820.031, y=142.164, 173.031 × 329.656, inset 14.164 px on each edge, radius 32.8167 px. Applied Fill #3 has the same container values. Evidence 12, 13, 15 JSON. |
| Enabled states after individual edit | PASS | On edited #1 and default #3, both Apply and Reset enabled. Evidence 12, 13. |
| Apply across Fill | PASS | Fill #3 at 24.05 seconds and #5 at 38.90 seconds both became Blur 78/19/7. Apply disabled after application, Reset enabled. Panel remained open. Evidence 14–16. |
| Other layouts unaffected by Apply | PASS | Split at 12.14 seconds and Fit at 36.67 seconds remained Blur 30/0/0, both buttons disabled. Evidence 17, 18. |
| Apply is one Undo step | PASS | One toolbar Undo returned #3 and #5 to 30/0/0 and retained #1 at 78/19/7. Redo restored the applied state. Evidence 19–21, 24. |
| Unique Fit style and button states | PASS | Changed sole Fit scene to Color, selected #992E2E, Corner/Padding 0. Apply disabled, Reset enabled. Fill retained 78/19/7. Evidence 23, 24; db-fit-only.json. |
| Reset across Fill | PASS | All three Fill scenes returned to Blur 30/0/0; both buttons disabled. Fit kept Color #992E2E. Evidence 25–28. |
| Reset is one Undo step | PASS | One Undo restored applied Fill 78/19/7. Reset again returned Fill defaults. Evidence 29, 31. |
| Persistence across reload | PASS | Fit retained Color #992E2E, and Fill retained defaults after hard reload. DB revision 143 contained only the Fit record. Evidence 30, 31, db-fit-only.json. The first reload occurred while the indicator still read Saving, so this also exercised an in-flight save; the final cleanup separately waited for exact Saved. |
| Continuous rapid drag is one Undo step | PASS | One pointer-down, six rapid moves at track fractions .1/.7/.2/.9/.35/.8, then pointer-up changed Padding 0→17. Exactly one Undo restored 0, with both buttons disabled. Evidence 32, 33. |
| Unique Split button states | PASS | Split Corner 0→25 enabled Reset while Apply stayed disabled. Reset restored the Split default. Evidence 34. |
| Image rendering and per-scene scope | PASS | Selected Image, entered the existing public site asset `https://narriflow-dev.vercel.app/landing/story-chef.webp`, pressed its Apply, set Padding 12. The image visibly rendered behind the inset video. Other Fill scene stayed Blur 30/0/0 until same-layout Apply. Image/Padding 12 then copied to Fill #3; Fit retained Color. Evidence 35–39. The image is a CSS background, so an initial img-element-only probe returned no matches; screenshot 36 confirms rendering. |
| Scene navigation at boundaries | FAIL | Clicking the Split layout segment landed at displayed 11.04 and showed Layout: Fill, including #1's Padding 4. Clicking Fill #3 landed at 13.38 and showed Split. Clicking Fit landed at 34.86 and showed Fill. Interior ruler seeks gave the correct layouts. Evidence 41–43. |
| Minimal stored records and millisecond grid | PASS | After Fill Apply, exactly three non-default records, ranges [0,11.049), [13.385,34.873), [38.610,39.320). After Fill Reset, exactly one Fit Color record [34.873,38.610). No default scene records. Evidence db-after-apply.json, db-fit-only.json. |
| Image Reset clears stored background | FAIL | Resetting all edited layouts produced `scenes: []` but retained the global Image URL, even after exact Saved. DB revision 150. Both buttons were disabled, so Reset could not remove this leftover URL. Evidence 44 and db-after-image-reset.json. |
| OpusClip Amount range | FAIL | Narriflow accessibility range 0–100; tested value 78. Reference range 1–60. Evidence 12 JSON. |
| OpusClip style options and Image flow | FAIL | Narriflow submenu offers Blur, None, Color, Image. Video is absent. Image keeps the popover open with a URL field and extra Apply button. Reference offers Video and opens Media with All/Images/Videos/Audio and Upload image or Upload video. Evidence 35, 36; style menu text was inspected. |
| OpusClip Color row wording | FAIL | Narriflow Color panel shows `Color` as the row label, while reference reads `Select color`. Evidence 22, 23. |
| Console and uncaught exceptions | PASS | No application uncaught exceptions observed. Four Clerk development-key warnings in the initial event drain. A later SyntaxError came from the reviewer's malformed Runtime.evaluate probe, not application code. An attempted cleanup shortcut removed one character instead of selecting the entire URL; that temporary test URL was subsequently cleared through the input. Neither artifact is counted as an app failure. |
| Final cleanup | PASS | Cleared Image URL through the Image input, pressed its Apply, then Reset all same layout. Waited for exact Saved. Final DB background is `{"scenes": [], "imageUrl": null}`. Returned the existing tab to `/home` and detached the CDP target. Evidence 48, 45, db-final.json. |

Reset returning Blur 30 rather than OpusClip's measured None is an explicit requirement of this brief, so it passes this task. Slider fills are blue in Narriflow and light neutral in the reference; this is a visible styling difference, consistent with Narriflow's documented interactive color role.

## Findings

### P2: Layout segment navigation exposes the previous scene's Background controls

1. Seek into Fill #1 and set Padding above 0. The final reproduction used Padding 4.
2. Close Background and click the center of the Split segment in the Scene layouts lane.
3. Open Background.
4. Observe displayed time 00:11.04, toolbar Layout: Fill, Padding 4, and both buttons enabled instead of the unique Split scene's defaults and disabled buttons.
5. Click the following Fill segment. Displayed time becomes 00:13.38, toolbar shows Split, and both buttons are disabled even though another Fill scene differs.
6. Click Fit. Displayed time becomes 00:34.86 and toolbar still shows Fill.

This makes the scene selected by the user's lane click disagree with the controls offered. The same-layout buttons consequently target the preceding layout. This occurred repeatedly. No source-code cause was inferred. Screenshots and DOM measurements: 41–43.

### P2: Reset leaves the stored Image URL behind

1. On Fill #1, select Image, enter the public image URL above, press the URL row's Apply, and set Padding 12.
2. Press Apply to all same layout.
3. Press Reset all same layout on Fill. Reset any separately edited layout too.
4. Wait for exact Saved.
5. Read stored background with the supplied read-only SQL.

Observed at revision 150: `{"scenes": [], "imageUrl": "https://narriflow-dev.vercel.app/landing/story-chef.webp"}`. All visible looks were default and both buttons disabled. Required cleanup shape is `{"scenes": [], "imageUrl": null}`. Workaround succeeded: select Image again, empty the URL field, press its Apply, then Reset. Final state verified separately.

### P3: Image and Video workflows differ from the reference

1. Open Background, then its style submenu.
2. Observe no Video choice.
3. Choose Image.

Narriflow displays an image URL input and Apply button in Background. OpusClip opens Media with category tabs and Upload image. Image URL rendering itself worked, and same-layout propagation preserved other layouts.

### P3: Amount range differs from the reference

1. Open Background with Blur selected.
2. Inspect Amount's accessible min/max or drag toward the right end.

Observed min 0 and max 100, including tested value 78. OpusClip was measured at 1–60. No numeric values are visible at rest in either app.

### P3: Color row wording differs from the reference

1. Open Background and select Color.
2. Read the row beside the swatch.

Narriflow reads Color; OpusClip reads Select color. See 22–23.

## Evidence

All evidence is under `evidence/live-background-buttons-sol/`. JSON companions contain panel text, accessible values, layout/time, and CSS geometry. Screenshots 03–11 are the initial boundary-navigation probe; their original filenames use the intended target scene, while the JSON records the actual preceding layout. Use 12 onward for the interior-scene functional checks.

- [01-default.jpg](evidence/live-background-buttons-sol/01-default.jpg)
- [02-edit-fill1.jpg](evidence/live-background-buttons-sol/02-edit-fill1.jpg)
- [03-fill3-before.jpg](evidence/live-background-buttons-sol/03-fill3-before.jpg)
- [03-fill3-before.json](evidence/live-background-buttons-sol/03-fill3-before.json)
- [04-fill1-return.jpg](evidence/live-background-buttons-sol/04-fill1-return.jpg)
- [04-fill1-return.json](evidence/live-background-buttons-sol/04-fill1-return.json)
- [05-applied-current.jpg](evidence/live-background-buttons-sol/05-applied-current.jpg)
- [05-applied-current.json](evidence/live-background-buttons-sol/05-applied-current.json)
- [06-fill3-applied.jpg](evidence/live-background-buttons-sol/06-fill3-applied.jpg)
- [06-fill3-applied.json](evidence/live-background-buttons-sol/06-fill3-applied.json)
- [07-fill5-applied.jpg](evidence/live-background-buttons-sol/07-fill5-applied.jpg)
- [07-fill5-applied.json](evidence/live-background-buttons-sol/07-fill5-applied.json)
- [08-split-default.jpg](evidence/live-background-buttons-sol/08-split-default.jpg)
- [08-split-default.json](evidence/live-background-buttons-sol/08-split-default.json)
- [09-fit-default.jpg](evidence/live-background-buttons-sol/09-fit-default.jpg)
- [09-fit-default.json](evidence/live-background-buttons-sol/09-fit-default.json)
- [10-undo-fill3.jpg](evidence/live-background-buttons-sol/10-undo-fill3.jpg)
- [10-undo-fill3.json](evidence/live-background-buttons-sol/10-undo-fill3.json)
- [11-undo-fill1.jpg](evidence/live-background-buttons-sol/11-undo-fill1.jpg)
- [11-undo-fill1.json](evidence/live-background-buttons-sol/11-undo-fill1.json)
- [12-fill1-edited.jpg](evidence/live-background-buttons-sol/12-fill1-edited.jpg)
- [12-fill1-edited.json](evidence/live-background-buttons-sol/12-fill1-edited.json)
- [13-fill3-default.jpg](evidence/live-background-buttons-sol/13-fill3-default.jpg)
- [13-fill3-default.json](evidence/live-background-buttons-sol/13-fill3-default.json)
- [14-apply.jpg](evidence/live-background-buttons-sol/14-apply.jpg)
- [14-apply.json](evidence/live-background-buttons-sol/14-apply.json)
- [15-fill3-applied.jpg](evidence/live-background-buttons-sol/15-fill3-applied.jpg)
- [15-fill3-applied.json](evidence/live-background-buttons-sol/15-fill3-applied.json)
- [16-fill5-applied.jpg](evidence/live-background-buttons-sol/16-fill5-applied.jpg)
- [16-fill5-applied.json](evidence/live-background-buttons-sol/16-fill5-applied.json)
- [17-split-default.jpg](evidence/live-background-buttons-sol/17-split-default.jpg)
- [17-split-default.json](evidence/live-background-buttons-sol/17-split-default.json)
- [18-fit-default.jpg](evidence/live-background-buttons-sol/18-fit-default.jpg)
- [18-fit-default.json](evidence/live-background-buttons-sol/18-fit-default.json)
- [19-undo-fill3.jpg](evidence/live-background-buttons-sol/19-undo-fill3.jpg)
- [19-undo-fill3.json](evidence/live-background-buttons-sol/19-undo-fill3.json)
- [20-undo-fill5.jpg](evidence/live-background-buttons-sol/20-undo-fill5.jpg)
- [20-undo-fill5.json](evidence/live-background-buttons-sol/20-undo-fill5.json)
- [21-undo-fill1.jpg](evidence/live-background-buttons-sol/21-undo-fill1.jpg)
- [21-undo-fill1.json](evidence/live-background-buttons-sol/21-undo-fill1.json)
- [22-fit-color.jpg](evidence/live-background-buttons-sol/22-fit-color.jpg)
- [22-fit-color.json](evidence/live-background-buttons-sol/22-fit-color.json)
- [23-fit-red.jpg](evidence/live-background-buttons-sol/23-fit-red.jpg)
- [23-fit-red.json](evidence/live-background-buttons-sol/23-fit-red.json)
- [24-fill-preserved.jpg](evidence/live-background-buttons-sol/24-fill-preserved.jpg)
- [24-fill-preserved.json](evidence/live-background-buttons-sol/24-fill-preserved.json)
- [25-reset-fill1.jpg](evidence/live-background-buttons-sol/25-reset-fill1.jpg)
- [25-reset-fill1.json](evidence/live-background-buttons-sol/25-reset-fill1.json)
- [26-reset-fill3.jpg](evidence/live-background-buttons-sol/26-reset-fill3.jpg)
- [26-reset-fill3.json](evidence/live-background-buttons-sol/26-reset-fill3.json)
- [27-reset-fill5.jpg](evidence/live-background-buttons-sol/27-reset-fill5.jpg)
- [27-reset-fill5.json](evidence/live-background-buttons-sol/27-reset-fill5.json)
- [28-fit-preserved.jpg](evidence/live-background-buttons-sol/28-fit-preserved.jpg)
- [28-fit-preserved.json](evidence/live-background-buttons-sol/28-fit-preserved.json)
- [29-undo-reset.jpg](evidence/live-background-buttons-sol/29-undo-reset.jpg)
- [29-undo-reset.json](evidence/live-background-buttons-sol/29-undo-reset.json)
- [30-persisted-fit.jpg](evidence/live-background-buttons-sol/30-persisted-fit.jpg)
- [30-persisted-fit.json](evidence/live-background-buttons-sol/30-persisted-fit.json)
- [31-persisted-fill.jpg](evidence/live-background-buttons-sol/31-persisted-fill.jpg)
- [31-persisted-fill.json](evidence/live-background-buttons-sol/31-persisted-fill.json)
- [32-drag.jpg](evidence/live-background-buttons-sol/32-drag.jpg)
- [32-drag.json](evidence/live-background-buttons-sol/32-drag.json)
- [33-drag-one-undo.jpg](evidence/live-background-buttons-sol/33-drag-one-undo.jpg)
- [33-drag-one-undo.json](evidence/live-background-buttons-sol/33-drag-one-undo.json)
- [34-split-edited.jpg](evidence/live-background-buttons-sol/34-split-edited.jpg)
- [34-split-edited.json](evidence/live-background-buttons-sol/34-split-edited.json)
- [35-image-selected.jpg](evidence/live-background-buttons-sol/35-image-selected.jpg)
- [35-image-selected.json](evidence/live-background-buttons-sol/35-image-selected.json)
- [36-image-fill1.jpg](evidence/live-background-buttons-sol/36-image-fill1.jpg)
- [36-image-fill1.json](evidence/live-background-buttons-sol/36-image-fill1.json)
- [37-image-fill3-default.jpg](evidence/live-background-buttons-sol/37-image-fill3-default.jpg)
- [37-image-fill3-default.json](evidence/live-background-buttons-sol/37-image-fill3-default.json)
- [38-image-applied-fill3.jpg](evidence/live-background-buttons-sol/38-image-applied-fill3.jpg)
- [38-image-applied-fill3.json](evidence/live-background-buttons-sol/38-image-applied-fill3.json)
- [39-image-fit-unchanged.jpg](evidence/live-background-buttons-sol/39-image-fit-unchanged.jpg)
- [39-image-fit-unchanged.json](evidence/live-background-buttons-sol/39-image-fit-unchanged.json)
- [41-boundary-click-split.jpg](evidence/live-background-buttons-sol/41-boundary-click-split.jpg)
- [41-boundary-click-split.json](evidence/live-background-buttons-sol/41-boundary-click-split.json)
- [42-boundary-click-fill3.jpg](evidence/live-background-buttons-sol/42-boundary-click-fill3.jpg)
- [42-boundary-click-fill3.json](evidence/live-background-buttons-sol/42-boundary-click-fill3.json)
- [43-boundary-click-fit.jpg](evidence/live-background-buttons-sol/43-boundary-click-fit.jpg)
- [43-boundary-click-fit.json](evidence/live-background-buttons-sol/43-boundary-click-fit.json)
- [44-cleanup-saved.jpg](evidence/live-background-buttons-sol/44-cleanup-saved.jpg)
- [44-cleanup-saved.json](evidence/live-background-buttons-sol/44-cleanup-saved.json)
- [45-returned-home.jpg](evidence/live-background-buttons-sol/45-returned-home.jpg)
- [46-image-cleared.jpg](evidence/live-background-buttons-sol/46-image-cleared.jpg)
- [46-image-cleared.json](evidence/live-background-buttons-sol/46-image-cleared.json)
- [47-final-reset.jpg](evidence/live-background-buttons-sol/47-final-reset.jpg)
- [47-final-reset.json](evidence/live-background-buttons-sol/47-final-reset.json)
- [48-cleaned-image-url.jpg](evidence/live-background-buttons-sol/48-cleaned-image-url.jpg)
- [48-cleaned-image-url.json](evidence/live-background-buttons-sol/48-cleaned-image-url.json)
- [console-summaries.json](evidence/live-background-buttons-sol/console-summaries.json)
- [db-after-apply.json](evidence/live-background-buttons-sol/db-after-apply.json)
- [db-after-image-reset.json](evidence/live-background-buttons-sol/db-after-image-reset.json)
- [db-final.json](evidence/live-background-buttons-sol/db-final.json)
- [db-fit-only.json](evidence/live-background-buttons-sol/db-fit-only.json)

Final verified database revision: 152.
