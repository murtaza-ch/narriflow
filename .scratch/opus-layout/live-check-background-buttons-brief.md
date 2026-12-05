# Live check: per-scene Background with Apply/Reset all same layout

Deployed dev, 2026-12-05: web on Vercel at commit 15870ee57 and API Worker cc771cca.

## Where
- The owner's signed-in Chrome. The approved route is a single-websocket CDP relay to `ws://127.0.0.1:9222/devtools/browser`, described in `/Users/murtaza/.claude/projects/-Users-murtaza-Documents-dev-narriflow/memory/owner-chrome-session-access.md`.
  - The owner clicks Allow once. Open one connection, put no timeout on the first connect, and reuse it for everything.
- Open a **visible new window**: `Target.createTarget {url, newWindow: true, background: false}`. Background tabs never load the video, and the Studio then hides its controls. Close the window at the end.
- Never print or save cookies or tokens.
- URL: `https://narriflow-dev.vercel.app/projects/e1fb3684-1e8a-49f3-bfa3-9c2dd95c3fbc/clips/3f4f41fc-7261-4d4b-a469-5161cb3ac532/studio`.
  - The clip is "The Last Recording in This Room", 9:16.
  - Its layout lane earlier showed five segments: Fill, Split, Fill, Fit, Fill.
- Hard-reload once so the new web build is used.

## What changed
- The Background menu (toolbar above the preview) now edits **the scene under the playhead only**, as OpusClip's does.
- The panel shows, in order:
  - "Background style" and a style row;
  - the style row's own control (the Amount slider for Blur, a swatch for Color);
  - "Adjust settings" with Corner and Padding;
  - two full-width buttons: **Apply to all same layout** (primary) and **Reset all same layout** (secondary).
- There is no helper text, no number beside any slider, and no small Reset button.
- Apply copies the current scene's look (style, amount or colour, corner, padding) to every scene with the same effective layout. Other layouts are untouched.
- Reset returns every scene of that layout to the default look (Blur 30, corner 0, padding 0). Other layouts are untouched.
- Apply is enabled only if another same-layout scene differs from the current one. Reset is enabled only if some same-layout scene is not at the default.
- Each button press is one Undo step.
- OpusClip's measured reference: `.scratch/opus-layout/opus-background-buttons.md`.

## Checks (screenshot each into `.scratch/opus-layout/evidence/live-background-buttons/`)
1. **Panel text.** Open Background on a Fill scene. Record every visible string in the panel. There must be no helper sentences and no slider values. Both buttons are present. At the default look, Apply and Reset are both disabled.
2. **Per scene.** On Fill scene #1, set Padding and Corner above 0 (in Fill they make the background visible) and change Blur Amount.
   - Seek to Fill scene #3: its panel must still show the default.
   - Back on #1, the panel shows the edited values.
   - Measure the preview, e.g. the video tile's inset from the canvas, at #1 vs #3.
3. **Enabled states after the edit.** On #1, Apply and Reset are both enabled. On #3 (default), Apply is enabled because #1 differs, and Reset is enabled because #1 is non-default.
4. **Apply.** From #1, press Apply to all same layout.
   - Fill scenes #3 and #5 now show #1's values in the panel and the preview.
   - The Split and Fit scenes still show the default.
   - The panel stays open, and Apply is now disabled.
5. **Undo.** One Undo restores #3 and #5 to the default, and #1 keeps its edit. Redo (or Apply again), then continue.
6. **Different layout.** On the Fit scene, change the style to Color and pick a colour.
   - Fill scenes are unchanged.
   - Apply is disabled if Fit is the only Fit scene, and Reset is enabled.
7. **Reset.** On a Fill scene, press Reset all same layout.
   - Every Fill scene goes back to the default.
   - The Fit scene keeps its Color look.
   - One Undo brings the Fill looks back. Then Reset again.
8. **Persistence.** Wait for "Saved", reload the Studio, and confirm the Fit scene's Color look and the Fill defaults survive.
9. **Console.** Report errors and uncaught exceptions. Known noise: ERR_CONNECTION_CLOSED from the workers.dev ECH reset, and the Clerk dev-key warning.
10. **Cleanup.** Undo or reset everything back to the default look (Reset on Fill and on Fit), wait for Saved, and close the window.

## Report
Write `.scratch/opus-layout/live-check-background-buttons.md`: a table of check | PASS/FAIL | observation (with measured numbers), then the evidence file list. For any FAIL, give exact repro steps and what you saw, and don't speculate about code.
