# 10 - Background menu

**What to build:** `S/layout/background-menu.tsx` in the controls bar left of the ratio menu: Background style (Blur, None, Color, Image — no Video), Amount (blur), Corner and Padding writing `background.tiles[currentKind]` (per layout kind = OpusClip's "Apply to all same layout" result). Match `evidence/editor-background-options.png` / `editor-background-styles.png` in Narriflow's design language. Measure FFmpeg render time with a non-zero corner (geq mask) and record it.

**Blocked by:** 09

**Status:** done

## Comments

**Built (2026-12-04, Claude Sonnet 5.5).** `S/` = `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`.
- **`S/layout/background-menu-model.ts`** (pure): `tileStyleOf`, `setTileStyle(background, kind, patch)` (a kind back at 0/0 is dropped from `tiles`), `isHttpUrl`, labels and slider maxima.
- **`S/layout/background-menu.tsx`**: a "Background" pill built from `preview-toolbar.ts`, mounted in `video-preview.tsx` left of the ratio menu (Background · 9:16 · Layout: X). It opens a popover:
  - **Background style ›** opens a submenu to the right with Blur / None / Color / Image (radio rows, check on the current one), as in `editor-background-styles.png`. No Video.
  - Blur shows **Amount** (0-100, default 30). Color shows the Studio's `ColorField` (compact swatch). Image shows the old Layout panel's http(s) URL field (soft field, Enter or Apply, inline error). None draws black. All style edits write `studioEdits.background`.
  - **Adjust settings** has **Corner** (0-50) and **Padding** (0-20%) sliders. They write `background.tiles[kind]` for the layout kind of the scene at the playhead. The caption under them reads "Applies to all Split scenes", and **Reset** clears that kind. This stands in for OpusClip's "Apply to all same layout" / "Reset all same layout" buttons, since the model is per kind. While evidence is pending or the playhead is on an inserted scene, the sliders are replaced by a one-line explanation.
  - When the scene at the playhead draws no background (Fill with no corner/padding), a hint explains where the background shows.
  - Slider drags use coalesce keys (`background-blur`, `background-corner:<kind>`, ...) and `endCoalesce`, so one drag is one undo step. The popover body has no separator lines (owner's no-borders taste).
- **`video-preview.tsx`**: 3 lines only (import + mount). Committed as my own hunks.
- Tests: `background-menu-model.test.ts` (7), `background-menu.test.tsx` (2 static renders).

**Render-time measurement (corner mask).** Synthetic 5 s, 30 fps, 1920×1080 testsrc2 source, one 1080×960 tile on a 1080×1920 black canvas, libx264 veryfast, local FFmpeg 7.1.5, one process. The machine was under heavy load (load average ~100), so only the ratios matter:

| Tile mask | Wall time |
| --- | --- |
| none | 0.9 – 1.4 s |
| current adapter filter: `format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a=<rounded-rect>` (24 px corner) | 10.3 – 11.7 s |
| mask drawn once (1-frame `geq` on `gray`, `loop=size=1`) then `alphamerge` | 1.7 – 3.0 s |

- **Finding:** the `geq` mask in `sourceLayerMaskSuffix` (`apps/media/src/composition-ffmpeg-adapter.ts`) runs the expression on all three colour channels for every pixel of every frame, about 8-10x slower than no mask. A non-zero corner is therefore expensive per tile, per second of video.
- The alphamerge variant gives identical output (SSIM 1.000000 against the geq render) at 3-6x the speed. It is **not** applied here: it changes the compiled argv for every masked golden and the adapter is outside this ticket. Recommend a follow-up ticket to switch `sourceLayerMaskSuffix` to a one-frame mask plus `alphamerge` (and let the slider ship as is: Corner defaults to 0, and with no corner no mask is emitted).

**Verification:**
- `bun test` on the `layout/` folder: 29 pass, 0 fail.
- Biome clean on `layout/` and `video-preview.tsx`.
- Web `tsc --noEmit`: no errors in my files. Two errors remain, both in other sessions' uncommitted files: `packages/composition-plan/src/clip-composition-plan.ts` (`evenPixel` not exported by `scene-layout-plan`) and `packages/validators/src/editor-document.ts` (`editedEndToSource` duplicate import). These belong to the in-flight fixer.

**Deviations / not done:**
- No live visual check: the local API is down and the 06 migration is unapplied (same as ticket 09). The Astra comparison against `editor-background-options.png` is still to do. The popover nests a portaled Menu (style list) inside a Popover; this is the one interaction worth a manual check (clicking a style row must not close the popover).
- OpusClip's "Apply to all same layout" button is not built, because Corner/Padding already apply to every scene of the kind.
- The Image style takes a URL only (the pattern the old Layout panel had); there is no upload.
