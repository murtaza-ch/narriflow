# 25 - Without evidence, layouts follow the allowed set; dead ends and copy

**Source:** Fable's layout-application review, items 1 and 5 (owner approved 2026-12-05).

**The problem:**
- With no usable evidence, `planClipComposition` hard-codes Fill and ignores every pin. "No usable evidence" means pending (`layout_analyzing`), failed (`layout_<reason>`), or uncovered (`uncovered: true` gap scenes). The code is at `packages/composition-plan/src/clip-composition-plan.ts` ~1060.
- So a Fit-only clip, including a Captioned Video with `framing: "fit"`, opens as Fill and jumps to Fit when evidence lands. If analysis fails it exports Fill, and the user cannot choose Fit.
- ADR 0027 ("Typed state while evidence is missing") already promises "Fill when allowed, otherwise Fit … Scene edits still apply". The code and `scene-layout-composition.test.ts` ~234 say otherwise.

**What must hold (orchestrator decisions):**
1. **One rule for all three no-evidence states:**
   - The scene is Fill if the ratio's allowed set includes Fill, otherwise Fit. Tiles are centred and have no subjects.
   - A pin whose layout is `fill` or `fit` applies there.
   - A pin of any other kind is ignored there, and the rule applies instead. Nothing was measured to frame Split, Three and so on.
   - Preview and export use the same plan, so both follow the rule.
2. **Studio Current layout:**
   - **Failed:** offer a picker with Fill and Fit only, both pinnable. This removes the dead end.
   - **Pending and uncovered:** show the note and no picker. Evidence is coming, and a pin made now would override AI picks later.
3. **Tile selection and crop:** disabled wherever the scene has no evidence (pending, failed, uncovered). Today `video-preview.tsx` ~1762 opens a crop dialog on an uncovered scene, and its Apply does nothing.
4. **Copy:** one source of truth in `layout-menu-model.ts`, used by `composition-preview-adapter.ts` ~238 as well. One wording per state:
   - pending: keep today's "Analyzing…" lane label and note
   - uncovered: "Layouts for this part are chosen when you export."
   - failed: one wording, used everywhere (pick the clearest existing one)
   - Nothing may promise "Fill" any more.
5. **ADR 0027 and the glossary** (if it mentions this) match the new behaviour.

**Tests:**
- [x] Planner, for each of the three states × allowed {Fill,Fit,Split}, {Fit}, {Split}, {Fit,Split}: expect Fill, Fit, Fit and Fit respectively.
- [x] A Fit pin applies in each state. A Split pin is ignored in each state.
- [x] A Captioned Video with `framing: "fit"` is Fit while pending and while failed.
- [x] Studio model:
  - the failed scene offers exactly Fill and Fit, and pinning works
  - pending and uncovered scenes offer no picker and no tile selection
  - copy per state
- [x] Update `scene-layout-composition.test.ts` ~234 and any golden this changes, and state the reason in Comments.

**Scope:** `packages/composition-plan`, `apps/web/.../studio/_components/{layout/*,video-preview.tsx,composition-preview-adapter.ts}`, ADR 0027. Do not touch `apps/media` (ticket 24 is running there) or `studio-editing-session.ts` (ticket 27).

**Blocked by:** none

**Status:** done

## Comments

**Behaviour change, per file**
- `packages/composition-plan/src/clip-composition-plan.ts`: `layoutScenesForTarget` has one rule for pending, failed and uncovered scenes. The scene is Fill if the ratio's allowed set includes Fill, else Fit. A Fill or Fit pin on the scene's midpoint applies there, and any other pin is ignored. Pin crops are dropped without a scene (centred tiles, no subjects). Previously these states were hard-coded Fill and ignored every pin.
- `layout/layout-menu-model.ts`: `LAYOUT_STATE_COPY` is the single source of copy (lane label, pending, unrendered, uncovered, failed). New `sceneLayoutChoices` gives all offered layouts with evidence, Fill and Fit after a failure, and none while pending, unrendered or uncovered. `canChangeSceneLayout` now takes the aspect. `applySceneLayout` takes an optional `evidenceStatus` and refuses a layout outside the choices. New `canSelectSceneTiles` is true only with evidence on a covered scene.
- `layout/layout-menu.tsx`: the Current layout list renders `sceneLayoutChoices` (Fill and Fit when failed) and passes the status to `applySceneLayout`.
- `layout/layout-lane.tsx`: the pending lane label reads `LAYOUT_STATE_COPY.analyzingLabel` (same "Analyzing…").
- `layout/tile-selection.tsx`: tiles are selectable only when `canSelectSceneTiles` holds for the scene under the playhead. An uncovered scene no longer opens the Crop dialog; pending and failed were already off.
- `composition-preview-adapter.ts`: the four layout notices use `LAYOUT_STATE_COPY`; both failure codes share one wording.
- ADR 0027 (typed state bullet, residual gaps, no-retirement bullet), `GLOSSARY.md` (Layout Evidence) and `apps/web/content/docs/studio-layouts.mdx` describe the new rule.

**Copy**
- pending: "Finding the best layout for each scene. You can pick one once this finishes." (note and notice), lane label "Analyzing…"
- uncovered: "Layouts for this part are chosen when you export."
- failed: "Layout analysis isn't available for this clip. Pick Fill or Fit for each scene." (replaces the "No people or scene changes were detected" and "Layout analysis is unavailable" variants)
- unrendered (poll gave up): unchanged, "Layouts are chosen when this clip is rendered."

**Tests / goldens changed**
- `scene-layout-composition.test.ts`: the old block asserting "ignores the allowed set and scene edits" is replaced by the three states × four allowed sets, Fit/Fill pins applying, other pins ignored, and Captioned Video `framing: "fit"` (the old block would now fail by design). No file golden changed: the other 616 composition-plan tests pass unchanged.
- `layout-menu-model.test.ts`, `composition-preview-adapter.test.ts`: the new copy, the failed picker, and no picker or tile selection for pending, unrendered and uncovered. The old "Fill until you export" and "only fit allowed: gap is still Fill" assertions are now Fit.

**Deviations / notes**
- A pin on a covered scene made before evidence went stale keeps working; only Fill and Fit pins survive the no-evidence states, and a stored Split pin is ignored, not deleted.
- Tile crops of an applied Fill or Fit pin are not drawn without a scene (centred, per decision 1); they apply again when evidence lands.
- `video-preview.tsx` needed no edit: its `enabled` prop is unchanged and `TileSelection` now gates per scene itself.
