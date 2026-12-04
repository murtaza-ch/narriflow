import type { CompositionScene, CompositionSceneLayout } from "@narriflow/composition-plan";
import {
  type ClipAspectRatio,
  type FitCropRatio,
  fitCropRatiosForAspect,
  LAYOUT_KIND_LABELS,
  LAYOUT_TILE_COUNTS,
  type LayoutKind,
  layoutKindsForAspect,
  type NormalizedRect,
  type SceneLayoutEdit,
  SCENE_LAYOUT_EDIT_MIN_DURATION_SEC,
  SCENE_LAYOUT_EDITS_MAX,
  type StudioLayout,
  toggleAllowedLayout as togglePreferenceLayout,
} from "@narriflow/validators";

/**
 * The Studio's layout controls as pure functions (`.scratch/opus-layout/spec.md`): the plan's scenes as a
 * layout track, the scene at the playhead, and the three edits the Layout menu makes. Every edit returns the
 * next `studioEdits.layout`, or null when nothing would change.
 */

/** One scene on the layout track, on the composition clock. */
export interface LayoutTrackScene {
  readonly id: string;
  readonly startSec: number;
  readonly endSec: number;
  /** The plan's layout and who chose it; null for an inserted scene. */
  readonly layout: CompositionSceneLayout | null;
  /**
   * The whole layout scene in edited time before inserted scenes, which is what a scene edit covers. An
   * inserted scene splits a layout scene into slices; every slice carries the whole scene's range.
   */
  readonly editRange: { readonly startSec: number; readonly endSec: number } | null;
}

/** Whether layouts were chosen from layout evidence yet. */
export type LayoutEvidenceStatus = "pending" | "available" | "failed";

/** The preview target's layout scenes, as the preview reports them to the Studio. */
export interface LayoutTrack {
  readonly aspect: ClipAspectRatio;
  readonly evidenceStatus: LayoutEvidenceStatus;
  readonly scenes: readonly LayoutTrackScene[];
}

const INSERT_SLICE = ":insert-slice:";

/** The layout track of one plan target. Slices of one layout scene share its id prefix and its edit range. */
export function layoutTrackScenes(scenes: readonly CompositionScene[]): LayoutTrackScene[] {
  const ranges = new Map<string, { startSec: number; endSec: number }>();
  const baseIdOf = (id: string) => id.split(INSERT_SLICE)[0]!;
  for (const scene of scenes) {
    if (!scene.layout) continue;
    const range = scene.sourceRange ?? { startSec: scene.startSec, endSec: scene.endSec };
    const baseId = baseIdOf(scene.id);
    const known = ranges.get(baseId);
    ranges.set(
      baseId,
      known
        ? { startSec: Math.min(known.startSec, range.startSec), endSec: Math.max(known.endSec, range.endSec) }
        : { startSec: range.startSec, endSec: range.endSec },
    );
  }
  return scenes.map((scene) => ({
    id: scene.id,
    startSec: scene.startSec,
    endSec: scene.endSec,
    layout: scene.layout ?? null,
    editRange: scene.layout ? (ranges.get(baseIdOf(scene.id)) ?? null) : null,
  }));
}

/** Index of the scene at `timeSec` (the last scene owns the clip's end), or -1. */
export function layoutSceneIndexAt(scenes: readonly LayoutTrackScene[], timeSec: number): number {
  return scenes.findIndex(
    (scene, index) => timeSec >= scene.startSec && (timeSec < scene.endSec || index === scenes.length - 1),
  );
}

export function layoutSceneAt(scenes: readonly LayoutTrackScene[], timeSec: number): LayoutTrackScene | null {
  return scenes[layoutSceneIndexAt(scenes, timeSec)] ?? null;
}

/** Equal tracks draw the same lane and menu, so the Studio need not re-render. */
export function layoutTrackEqual(left: LayoutTrack | null, right: LayoutTrack | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.aspect === right.aspect &&
    left.evidenceStatus === right.evidenceStatus &&
    left.scenes.length === right.scenes.length &&
    left.scenes.every((scene, index) => {
      const other = right.scenes[index]!;
      return (
        scene.id === other.id &&
        scene.startSec === other.startSec &&
        scene.endSec === other.endSec &&
        scene.layout?.kind === other.layout?.kind &&
        scene.layout?.source === other.layout?.source &&
        scene.layout?.editId === other.layout?.editId &&
        scene.editRange?.startSec === other.editRange?.startSec &&
        scene.editRange?.endSec === other.editRange?.endSec
      );
    })
  );
}

/** The toolbar trigger: "Layout: Split", or "Layout: Analyzing…" before evidence exists. */
export function layoutTriggerLabel(scene: LayoutTrackScene | null, evidenceStatus: LayoutEvidenceStatus): string {
  if (evidenceStatus === "pending") return "Layout: Analyzing…";
  return scene?.layout ? `Layout: ${LAYOUT_KIND_LABELS[scene.layout.kind]}` : "Layout";
}

/** Whether the Current layout list can change this scene: a source scene whose layouts came from evidence (or its failure). */
export function canChangeSceneLayout(scene: LayoutTrackScene | null, evidenceStatus: LayoutEvidenceStatus): boolean {
  return evidenceStatus !== "pending" && Boolean(scene?.layout && scene.editRange);
}

export type ApplySceneLayoutResult = StudioLayout | "limit" | null;

/**
 * Pins `scene` to `kind` for `aspect`: one edit with the scene's exact range replaces every edit of that ratio
 * it overlaps (their crops go with them). Picking the layout the scene already shows changes nothing; "limit"
 * means the ratio already holds the most pinned scenes.
 */
export function applySceneLayout(
  layout: StudioLayout,
  aspect: ClipAspectRatio,
  scene: LayoutTrackScene,
  kind: LayoutKind,
  editId: string,
): ApplySceneLayoutResult {
  const range = scene.editRange;
  if (!scene.layout || !range || !layoutKindsForAspect(aspect).includes(kind)) return null;
  if (scene.layout.kind === kind) return null;
  if (range.endSec - range.startSec < SCENE_LAYOUT_EDIT_MIN_DURATION_SEC) return null;
  const kept = layout.scenes.filter(
    (edit) => edit.aspectRatio !== aspect || edit.endSec <= range.startSec || edit.startSec >= range.endSec,
  );
  if (kept.length >= SCENE_LAYOUT_EDITS_MAX) return "limit";
  const scenes = [
    ...kept,
    { id: editId, aspectRatio: aspect, startSec: range.startSec, endSec: range.endSec, layout: kind },
  ].sort((left, right) => left.startSec - right.startSec || left.aspectRatio.localeCompare(right.aspectRatio));
  return { ...layout, scenes };
}

/**
 * Checks or unchecks a layout AI may use for `aspect` and clears that ratio's scene edits, as OpusClip does.
 * Unchecking the last layout changes nothing. `reset` says scene edits were cleared (the toast's cue).
 */
export function toggleAllowedLayout(
  layout: StudioLayout,
  aspect: ClipAspectRatio,
  kind: LayoutKind,
): { layout: StudioLayout; reset: boolean } | null {
  const preferences = togglePreferenceLayout(layout.preferences, aspect, kind);
  if (preferences === layout.preferences) return null;
  const scenes = layout.scenes.filter((edit) => edit.aspectRatio !== aspect);
  return { layout: { preferences, scenes }, reset: scenes.length !== layout.scenes.length };
}

/** Sets Fit's crop ratio for `aspect`; scene edits stay. */
export function setFitCrop(layout: StudioLayout, aspect: ClipAspectRatio, fitCrop: FitCropRatio): StudioLayout | null {
  const current = layout.preferences[aspect];
  if (current.fitCrop === fitCrop || !fitCropRatiosForAspect(aspect).includes(fitCrop)) return null;
  return { ...layout, preferences: { ...layout.preferences, [aspect]: { ...current, fitCrop } } };
}

export type SetTileCropResult = StudioLayout | "limit" | null;

/**
 * Writes (or, with a null rect, clears back to automatic) one tile's manual crop in `scene`. A crop pins the
 * scene to the layout it shows now: the edit has the scene's exact range, keeps that edit's other crops when it
 * already pinned this layout there, and replaces every other edit of the ratio it overlaps. Clearing a crop the
 * scene never had changes nothing; the scene stays pinned after the last crop is cleared. "limit" means the ratio
 * already holds the most pinned scenes.
 */
export function setTileCrop(
  layout: StudioLayout,
  aspect: ClipAspectRatio,
  scene: LayoutTrackScene,
  tileIndex: number,
  rect: NormalizedRect | null,
  editId: string,
): SetTileCropResult {
  const range = scene.editRange;
  const kind = scene.layout?.kind;
  if (!kind || !range || !Number.isInteger(tileIndex) || tileIndex < 0 || tileIndex >= LAYOUT_TILE_COUNTS[kind]) {
    return null;
  }
  if (range.endSec - range.startSec < SCENE_LAYOUT_EDIT_MIN_DURATION_SEC) return null;
  const midSec = (range.startSec + range.endSec) / 2;
  const covering = layout.scenes.find(
    (edit) => edit.aspectRatio === aspect && edit.startSec <= midSec && midSec < edit.endSec,
  );
  const pinned = covering?.layout === kind ? covering : null;
  const crops: (NormalizedRect | null)[] = [...(pinned?.crops ?? [])];
  while (crops.length <= tileIndex) crops.push(null);
  const before = crops[tileIndex] ?? null;
  if (before === rect || (before && rect && before.x === rect.x && before.y === rect.y && before.w === rect.w && before.h === rect.h)) {
    return null;
  }
  if (!pinned && !rect) return null;
  crops[tileIndex] = rect;
  while (crops.length > 0 && crops[crops.length - 1] === null) crops.pop();
  const kept = layout.scenes.filter(
    (edit) => edit.aspectRatio !== aspect || edit.endSec <= range.startSec || edit.startSec >= range.endSec,
  );
  if (kept.length >= SCENE_LAYOUT_EDITS_MAX) return "limit";
  const edit: SceneLayoutEdit = {
    id: pinned?.id ?? editId,
    aspectRatio: aspect,
    startSec: range.startSec,
    endSec: range.endSec,
    layout: kind,
    ...(crops.length > 0 ? { crops } : {}),
  };
  const scenes = [...kept, edit].sort(
    (left, right) => left.startSec - right.startSec || left.aspectRatio.localeCompare(right.aspectRatio),
  );
  return { ...layout, scenes };
}
