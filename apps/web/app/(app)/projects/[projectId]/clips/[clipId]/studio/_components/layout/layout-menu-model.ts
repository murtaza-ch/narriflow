import type { CompositionScene, CompositionSceneLayout, CompositionSeam } from "@narriflow/composition-plan";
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
   * The whole layout scene in edited time before inserted scenes, which is what a scene edit covers. B-roll and
   * inserted scenes split a layout scene into slices; every slice carries the whole scene's range.
   */
  readonly editRange: { readonly startSec: number; readonly endSec: number } | null;
}

/**
 * Whether layouts were chosen from evidence. It follows the data, never a clock: `pending` has no evidence and a
 * render or export of the clip is queued or running, `unprepared` has none and nothing is coming until the clip is
 * exported, `failed` is a typed analysis failure.
 */
export type LayoutEvidenceStatus = "pending" | "unprepared" | "available" | "failed";

/** The preview target's layout scenes, as the preview reports them to the Studio. */
export interface LayoutTrack {
  readonly aspect: ClipAspectRatio;
  readonly evidenceStatus: LayoutEvidenceStatus;
  readonly scenes: readonly LayoutTrackScene[];
  /** The plan's seams (clip-wide, on the composition clock) for the lane's transition markers. */
  readonly seams: readonly CompositionSeam[];
}

/**
 * The layout track of one plan target. Every slice of a layout scene carries the scene's whole range
 * (`layout.range`), which is what an edit writes. Slices that touch on the clock (B-roll splits one) are one entry; an
 * inserted scene between two slices keeps them apart.
 */
export function layoutTrackScenes(scenes: readonly CompositionScene[]): LayoutTrackScene[] {
  const track: LayoutTrackScene[] = [];
  for (const scene of scenes) {
    const layout = scene.layout ?? null;
    const editRange = layout ? { startSec: layout.range.startSec, endSec: layout.range.endSec } : null;
    const last = track[track.length - 1];
    if (
      last?.layout &&
      last.editRange &&
      editRange &&
      last.editRange.startSec === editRange.startSec &&
      last.editRange.endSec === editRange.endSec &&
      Math.abs(last.endSec - scene.startSec) < 1e-6
    ) {
      track[track.length - 1] = { ...last, endSec: scene.endSec };
      continue;
    }
    track.push({ id: scene.id, startSec: scene.startSec, endSec: scene.endSec, layout, editRange });
  }
  return track;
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

function seamEqual(left: CompositionSeam, right: CompositionSeam): boolean {
  return (
    left.sourceMs === right.sourceMs &&
    left.editedSec === right.editedSec &&
    left.compositionSec === right.compositionSec &&
    left.kind === right.kind &&
    left.leftSec === right.leftSec &&
    left.rightSec === right.rightSec &&
    left.eligible === right.eligible &&
    left.blockedBy === right.blockedBy &&
    left.maxDurationSec === right.maxDurationSec &&
    left.record?.type === right.record?.type &&
    left.record?.durationSec === right.record?.durationSec &&
    left.record?.sourceMs === right.record?.sourceMs &&
    left.transition?.type === right.transition?.type &&
    left.transition?.durationSec === right.transition?.durationSec &&
    left.transition?.source === right.transition?.source
  );
}

/** Equal tracks draw the same lane and menu, so the Studio need not re-render. */
export function layoutTrackEqual(left: LayoutTrack | null, right: LayoutTrack | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.aspect === right.aspect &&
    left.evidenceStatus === right.evidenceStatus &&
    left.seams.length === right.seams.length &&
    left.seams.every((seam, index) => seamEqual(seam, right.seams[index]!)) &&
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
        scene.layout?.uncovered === other.layout?.uncovered &&
        scene.editRange?.startSec === other.editRange?.startSec &&
        scene.editRange?.endSec === other.editRange?.endSec
      );
    })
  );
}

/** Plan notices that mean analysis itself failed. `layout_partial_coverage` is not one: the covered scenes are measured. */
const LAYOUT_FAILURE_NOTICES: ReadonlySet<string> = new Set(["layout_analysis_unavailable", "layout_detection_unavailable"]);

/**
 * The track's evidence status from the plan's notice codes and whether a render or export of the clip is queued or
 * running: "analyzing" is pending while something is in flight and unprepared when nothing is (the plan is the same
 * either way), only the typed failures are failed, and everything else, partial coverage included, is available.
 * Partial coverage keeps the picker on every covered scene, since each has measured layouts.
 */
export function layoutEvidenceStatusFromNotices(noticeCodes: readonly string[], preparing: boolean): LayoutEvidenceStatus {
  if (noticeCodes.includes("layout_analyzing")) return preparing ? "pending" : "unprepared";
  return noticeCodes.some((code) => LAYOUT_FAILURE_NOTICES.has(code)) ? "failed" : "available";
}

/** The toolbar trigger: "Layout: Split", or "Layout: Analyzing…" before evidence exists. */
export function layoutTriggerLabel(scene: LayoutTrackScene | null, evidenceStatus: LayoutEvidenceStatus): string {
  if (evidenceStatus === "pending") return "Layout: Analyzing…";
  return scene?.layout ? `Layout: ${LAYOUT_KIND_LABELS[scene.layout.kind]}` : "Layout";
}

/**
 * The one wording per evidence state, shared by the Current layout note, the lane and the plan's notices
 * (`composition-preview-adapter.ts`). Nothing here promises a layout: without evidence the plan shows Fill when the
 * ratio allows it, else Fit, and the copy names no layout.
 */
export const LAYOUT_STATE_COPY = {
  /** The lane label while evidence is pending. */
  analyzingLabel: "Analyzing…",
  analyzing: "Finding the best layout for each scene. You can pick one once this finishes.",
  /** No evidence and no render or export queued: the layouts are chosen when the clip is exported. */
  unprepared: "Layouts are chosen when this clip is exported.",
  uncovered: "Layouts for this part are chosen when you export.",
  failed: "Layout analysis isn't available for this clip. Pick Fill or Fit for each scene.",
} as const;

/** The layouts a scene without measured evidence can be pinned to: nothing was measured to frame any other. */
const UNMEASURED_LAYOUT_KINDS: readonly LayoutKind[] = ["fill", "fit"];

/**
 * The layouts the Current layout list offers for this scene, in canonical order; empty when it offers none.
 * With evidence that is every layout the ratio offers. After a typed failure it is Fill and Fit only, both pinnable.
 * While evidence is pending and on footage the analysis never reached (`layout.uncovered`)
 * there is no list: evidence is coming, and a pin made now would override AI picks later.
 */
export function sceneLayoutChoices(
  scene: LayoutTrackScene | null,
  evidenceStatus: LayoutEvidenceStatus,
  aspect: ClipAspectRatio,
): readonly LayoutKind[] {
  if (!scene?.layout || !scene.editRange || scene.layout.uncovered) return [];
  const offered = layoutKindsForAspect(aspect);
  if (evidenceStatus === "available") return offered;
  if (evidenceStatus === "failed") return offered.filter((kind) => UNMEASURED_LAYOUT_KINDS.includes(kind));
  return [];
}

/** Whether the Current layout list can change this scene. */
export function canChangeSceneLayout(
  scene: LayoutTrackScene | null,
  evidenceStatus: LayoutEvidenceStatus,
  aspect: ClipAspectRatio,
): boolean {
  return sceneLayoutChoices(scene, evidenceStatus, aspect).length > 0;
}

/**
 * Whether the scene's tiles can be selected and cropped: only where evidence was measured. A crop frames a tile
 * on a subject, and a scene without evidence has centred tiles and no subjects.
 */
export function canSelectSceneTiles(scene: LayoutTrackScene | null, evidenceStatus: LayoutEvidenceStatus): boolean {
  return evidenceStatus === "available" && Boolean(scene?.layout && scene.editRange) && !scene?.layout?.uncovered;
}

/** What the Current layout group says in place of its list when `canChangeSceneLayout` is false. */
export function currentLayoutNote(evidenceStatus: LayoutEvidenceStatus, scene?: LayoutTrackScene | null): string {
  if (evidenceStatus === "pending") return LAYOUT_STATE_COPY.analyzing;
  if (evidenceStatus === "unprepared") return LAYOUT_STATE_COPY.unprepared;
  if (scene?.layout?.uncovered) return LAYOUT_STATE_COPY.uncovered;
  if (evidenceStatus === "failed") return LAYOUT_STATE_COPY.failed;
  return "Move the playhead onto your video to change its layout.";
}

export type ApplySceneLayoutResult = StudioLayout | "limit" | null;

/**
 * Pins `scene` to `kind` for `aspect`: one edit with the scene's exact range replaces every edit of that ratio
 * it overlaps (their crops go with them). `evidenceStatus` limits the layouts to `sceneLayoutChoices`. Picking the layout the scene already shows changes nothing; "limit"
 * means the ratio already holds the most pinned scenes.
 */
export function applySceneLayout(
  layout: StudioLayout,
  aspect: ClipAspectRatio,
  scene: LayoutTrackScene,
  kind: LayoutKind,
  editId: string,
  evidenceStatus: LayoutEvidenceStatus = "available",
): ApplySceneLayoutResult {
  const range = scene.editRange;
  if (!range || !sceneLayoutChoices(scene, evidenceStatus, aspect).includes(kind)) return null;
  if (scene.layout?.kind === kind) return null;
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
  if (!kind || scene.layout?.uncovered || !range || !Number.isInteger(tileIndex) || tileIndex < 0 || tileIndex >= LAYOUT_TILE_COUNTS[kind]) {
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
