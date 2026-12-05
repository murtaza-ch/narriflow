# Live check: per-scene Background with Apply/Reset all same layout

Run on 2026-12-05 by Claude in the owner's own signed-in Chrome tab (narriflow-dev.vercel.app), on deployed dev: web 15870ee57 and API Worker cc771cca.
- Connection: one CDP websocket, which the owner allowed once.
- Clip: "The Last Recording in This Room" (3f4f41fc), 9:16.
- Lane: Fill (0–11.1 s), Split, Fill (~13.6–34.9 s), Fit (34.87–38.61 s), Fill (end).
- Afterwards the tab was returned to /home.

| Check | Result | Observation |
|---|---|---|
| 1. Panel text | PASS | The visible strings are "Background style", "Blur", "Amount", "Adjust settings", "Corner", "Padding", "Apply to all same layout" and "Reset all same layout". There is no helper text and no slider value. At the default look (30/0/0) both buttons are disabled. |
| 2. Per scene | PASS | Fill #1 was set to Amount 83, Corner 19, Padding 6, and the preview shows a padded, rounded tile over blur. Fill #3 at 0:20 still read 30/0/0 with one video layer; #1 has two layers. Back on #1 it read 83/19/6. |
| 3. Enabled states | PASS | After the edit, Apply and Reset were both enabled on #1. On #3 (default) both were also enabled. |
| 4. Apply | PASS | Pressed on #1: Fill #3 and Fill #5 read 83/19/6, and #3's preview shows the padded, rounded tile. Split and Fit stayed at 30/0/0. The panel stayed open and Apply became disabled. On the lone Split scene Apply and Reset were both disabled. |
| 5. Undo | PASS | One Undo put #3 and #5 back to 30/0/0 while #1 stayed 83/19/6. Redo restored all three. |
| 6. Different layout | PASS | Fit was set to Color and red picked (#F20F0F): the preview's letterbox is red. Fill scenes kept Blur 83/19/6. On Fit, Apply was disabled (the only Fit scene) and Reset enabled. |
| 7. Reset | PASS | Pressed on Fill #3: all Fill scenes went to 30/0/0, both buttons disabled, Fit kept Color. One Undo brought back 83/19/6 on the three Fill scenes. Reset was then pressed again. |
| 8. Persistence | PASS | "Saved", then reload: Fill scenes at 30/0/0 and Fit at red. The database held exactly one minimal record: `{style: color, color: #F20F0F, 34.873–38.61, 9:16}` at revision 128. |
| 9. Console | PASS | No errors or uncaught exceptions. Warnings only: the Clerk dev-key notice, and /home link-preload notices. |
| 10. Cleanup | PASS | Reset on Fit, then "Saved". The database shows `{"scenes": [], "imageUrl": null}` at revision 129. The tab was navigated back to /home and detached. |

Evidence: `evidence/live-background-buttons/` files 00–13 (panel default, edited #1, #3 default, after Apply for each scene, after Undo, the style menu, the Fit colour and colour picker, after Reset, after reload).
