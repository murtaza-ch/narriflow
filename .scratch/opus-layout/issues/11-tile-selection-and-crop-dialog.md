# 11 - Tile selection and Crop dialog

**What to build:** `S/layout/tile-selection.tsx` (click a tile in the preview → outline + floating Crop button, built on `selection-chrome.tsx`) and `S/layout/tile-crop-dialog.tsx` (source frame at the playhead, one rectangle locked to the tile's shape — Fit allows the crop-ratio presets — with handles, Reset, Apply; writes `crops[tileIndex]` on the scene edit, pinning the scene's current layout). Match `evidence/editor-split-crop.png`, `editor-split-lower-crop.png`, `editor-split-crop-applied.png`.

**Blocked by:** 09

**Status:** done

## Acceptance

- [x] Click a tile in the preview: it is outlined and a small floating Crop button appears; Escape or a press elsewhere deselects. Tiles stay on the grid (no canvas drag).
- [x] Crop opens a dialog with the source frame at the playhead and one rectangle locked to the tile's shape, with eight handles, move, Reset and Apply. Fit also offers the ratio presets (Original, 4:3, 1:1 per aspect).
- [x] Apply writes `crops[tileIndex]` on a scene edit with the scene's exact range and pins its current layout, as one undo step. Reset writes `null` for that tile (back to automatic).

## Comments

**Built (2026-12-04, Claude Sonnet 5.5).** `S/` = `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`.
- **`S/layout/tile-crop-model.ts`** (pure, 11 tests): move, ratio-locked resize from all eight handles (corner anchors the opposite corner; edge anchors the opposite edge and grows around the centre), `cropRectWithRatio`, normalization for storage (4 decimals, always inside the frame), ratio labels, Fit's preset ratios.
- **`S/layout/layout-menu-model.ts`**: new `setTileCrop(layout, aspect, scene, tileIndex, rect | null, editId)` (7 tests). It writes one edit with the scene's exact range, keeps the other tiles' crops when the scene was already pinned to this layout, replaces other overlapping edits of the ratio, refuses tiles the layout lacks, returns `"limit"` at 128 edits. Clearing the last crop keeps the pin; clearing a crop that was never there changes nothing.
- **`S/layout/tile-selection.tsx`** mounts in the preview's video container: a hit box per planned source layer (below B-roll, text, graphics and captions), a hover hairline, the selected tile's frame and the Crop button above everything (`PREVIEW_Z.tileFrame`). It is off while B-roll or an inserted scene covers the tiles, while the preview isn't ready, and until layout evidence is available (scene edits wait for real scenes). Crop pauses playback, freezes the tile's current crop at the playhead, and opens the dialog. The selection clears itself when its tile leaves the plan (another scene or layout).
- **`S/layout/tile-crop-dialog.tsx`**: Studio dialog patterns (surface, no borders, Crop title, Aspect ratio row, frame with dimmed surroundings, Reset and Apply). Non-Fit tiles show their fixed shape as text ("9:8"); Fit shows `FitCropThumb` presets. Reset shows only when the tile has a manual crop (no greyed dead ends). The frame is a paused `<video>` of the preview's source seeked to the playhead; if it can't load, the rectangle still works.
- **Shared files, my hunks only:** `selection-chrome.tsx` (`SelectionFrame` takes an optional `inset`, default unchanged; the tile frame draws inside because the stage clips its edges), `preview-stacking.ts` (`tileFrame: 76`), `video-preview.tsx` (one import, `tileCropSourceTimeSec`, one `<TileSelection>` mount).

**Verification.** `bun test` on `S/layout`: 49 pass, 0 fail (new: 11 geometry, 7 `setTileCrop`, 2 mount). Biome clean on all touched files. `check:web-split` passed. Web `tsc` typecheck: see the final report.

**Deviations / notes.**
- **Fit presets change the ratio's Fit crop.** The plan draws a manual crop as the largest tile-ratio rect inside it, and Fit's tile shape comes from `preferences[aspect].fitCrop`. A preset that differs from the tile would otherwise be silently trimmed, so Apply with a different Fit preset writes the crop and `setFitCrop` in the same single undo step. That also reshapes Fit tiles in the ratio's other scenes (their manual crops are shown as the largest tile-ratio rect inside). Pure free-form tiles stay deferred, as fable-advice §2.3 says.
- Escape or a press anywhere that isn't a tile or the Crop button deselects (a window listener, active only while a tile is selected and the dialog is closed); the dialog's own Escape just closes it. Selecting a tile does not clear a selected caption or text layer; a press on those deselects the tile.
- No live visual check: the local API is down and the 06 migration is unapplied (same as ticket 09). The Astra comparison against the OpusClip screenshots is still to do.
- The manual crop's even-pixel rounding in the plan was not touched; Apply stores four-decimal normalized rects.
