import {
  backgroundLookAt,
  backgroundLookEqual,
  type BackgroundLook,
  type ClipAspectRatio,
  DEFAULT_BACKGROUND_LOOK,
  EDIT_RANGE_EPSILON_SEC,
  FLOAT_SLACK,
  roundMs,
  SCENE_LAYOUT_EDITS_MAX,
  type SceneBackground,
  type StudioBackground,
} from "@narriflow/validators";
import type { LayoutTrackScene } from "./layout-menu-model";

export type BackgroundStyle = BackgroundLook["style"];

export const BACKGROUND_STYLE_LABELS: Record<BackgroundStyle, string> = {
  blur: "Blur",
  none: "None",
  color: "Color",
  image: "Image",
};

/** Slider ranges, matching `sceneBackgroundSchema`. */
export const BLUR_MAX = 100;
export const CORNER_MAX_PCT = 50;
export const PADDING_MAX_PCT = 20;

/** "None" draws black, and a Color background with no colour picked yet draws black too. */
export const DEFAULT_BACKGROUND_COLOR = "#000000";

/**
 * The Background menu's edits as pure functions (ADR 0027). Each scene has its own look. Records are stored as
 * minimal runs: consecutive scenes that touch and share a look are one record. A scene is a source scene of the layout
 * track; an inserted scene has no range, so it has no look to edit. Every edit returns the next
 * `studioEdits.background`, "limit" when the minimal records would exceed the most allowed, or null when no scene's
 * look would change.
 *
 * An edit reads every source scene's effective look (a record written before evidence arrived can span scenes the
 * plan has since split), changes the targeted scenes' looks, and writes the whole ratio's records again from those
 * looks. Scenes the edit does not target therefore always keep what they showed.
 */
export type BackgroundEditResult = StudioBackground | "limit" | null;

type Range = { readonly startSec: number; readonly endSec: number };

/** Scene ranges that meet at a join differ by float noise at most. */
const TOUCH_EPSILON_SEC = 1e-6;

/** A range on the timeline's millisecond grid, where every stored edited-time range lives. */
const gridRange = (range: Range): Range => ({ startSec: roundMs(range.startSec), endSec: roundMs(range.endSec) });

/**
 * A scene whose look can be edited: a source scene with a range of its own at least one grid step long. A scene under
 * 1 ms is shorter than any output frame, and a record that short would not survive rebasing through a cut.
 */
export function isEditableScene(scene: LayoutTrackScene | null): scene is LayoutTrackScene & { readonly editRange: Range } {
  if (!scene?.layout || !scene.editRange) return false;
  const grid = gridRange(scene.editRange);
  return grid.endSec - grid.startSec >= EDIT_RANGE_EPSILON_SEC - FLOAT_SLACK;
}

/** The scene's look: the default for a scene with no record, and for one that cannot be edited. */
export function sceneLook(
  background: StudioBackground,
  aspect: ClipAspectRatio,
  scene: LayoutTrackScene | null,
): BackgroundLook {
  if (!isEditableScene(scene)) return DEFAULT_BACKGROUND_LOOK;
  return backgroundLookAt(background, aspect, scene.editRange.startSec, scene.editRange.endSec);
}

/** Every source scene of the track once, in time order. A layout scene an inserted scene splits has one entry per slice. */
function sourceScenes(scenes: readonly LayoutTrackScene[]) {
  const seen = new Set<string>();
  return scenes
    .filter(isEditableScene)
    .filter((scene) => {
      const key = `${scene.editRange.startSec}:${scene.editRange.endSec}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => left.editRange.startSec - right.editRange.startSec);
}

type SourceScene = ReturnType<typeof sourceScenes>[number];

/** The source scenes with `scene`'s effective layout (the layout lane's kind), `scene` included. */
function sameLayoutScenes(scenes: readonly LayoutTrackScene[], scene: SourceScene): SourceScene[] {
  return sourceScenes(scenes).filter((other) => other.layout?.kind === scene.layout?.kind);
}

const sameRange = (left: Range, right: Range) => left.startSec === right.startSec && left.endSec === right.endSec;

function sortRecords(records: readonly SceneBackground[]): SceneBackground[] {
  return [...records].sort(
    (left, right) => left.startSec - right.startSec || left.aspectRatio.localeCompare(right.aspectRatio),
  );
}

type SceneLooks = readonly { readonly scene: SourceScene; readonly look: BackgroundLook }[];

/**
 * The ratio's records for `looks`: consecutive scenes that touch and share a look are one record covering the run,
 * and a default look has none. A run keeps the id of the existing record that starts where it does, so a slider drag
 * keeps rewriting one record.
 */
function buildRecords(
  looks: SceneLooks,
  existing: readonly SceneBackground[],
  aspect: ClipAspectRatio,
  newId: () => string,
): SceneBackground[] {
  const records: SceneBackground[] = [];
  for (const { scene, look } of looks) {
    if (backgroundLookEqual(look, DEFAULT_BACKGROUND_LOOK)) continue;
    const range = gridRange(scene.editRange);
    const last = records[records.length - 1];
    if (last && Math.abs(last.endSec - range.startSec) <= TOUCH_EPSILON_SEC && backgroundLookEqual(last, look)) {
      records[records.length - 1] = { ...last, endSec: range.endSec };
      continue;
    }
    const keeps = existing.find((record) => record.startSec === range.startSec);
    records.push({ id: keeps?.id ?? newId(), aspectRatio: aspect, ...range, ...look });
  }
  return records;
}

/**
 * Reads every source scene's look, lets `change` rewrite some of them, and stores the result as minimal runs.
 * Null when no look changes (checked before any limit), "limit" when the minimal records pass the most allowed.
 */
function edit(
  background: StudioBackground,
  aspect: ClipAspectRatio,
  scenes: readonly LayoutTrackScene[],
  newId: () => string,
  change: (looks: SceneLooks) => SceneLooks,
): BackgroundEditResult {
  const before: SceneLooks = sourceScenes(scenes).map((scene) => ({ scene, look: sceneLook(background, aspect, scene) }));
  const after = change(before);
  if (after.every((entry, index) => backgroundLookEqual(entry.look, before[index]!.look))) return null;
  const mine = background.scenes.filter((record) => record.aspectRatio === aspect);
  const others = background.scenes.filter((record) => record.aspectRatio !== aspect);
  const next = [...others, ...buildRecords(after, mine, aspect, newId)];
  if (next.length > SCENE_LAYOUT_EDITS_MAX) return "limit";
  // The clip's image belongs to its Image scenes: once none is left, nothing shows it, so it goes too.
  const imageUrl = next.some((record) => record.style === "image") ? background.imageUrl : null;
  return { imageUrl, scenes: sortRecords(next) };
}

/** `looks` with `look` on every scene `target` accepts. */
const withLook = (looks: SceneLooks, target: (scene: SourceScene) => boolean, look: BackgroundLook): SceneLooks =>
  looks.map((entry) => (target(entry.scene) ? { scene: entry.scene, look } : entry));

/** Sets part of one scene's look. Other scenes, even with the same layout, keep theirs. */
export function setSceneLook(
  background: StudioBackground,
  aspect: ClipAspectRatio,
  scenes: readonly LayoutTrackScene[],
  scene: LayoutTrackScene | null,
  patch: Partial<BackgroundLook>,
  newId: () => string,
): BackgroundEditResult {
  if (!isEditableScene(scene)) return null;
  const look = { ...sceneLook(background, aspect, scene), ...patch };
  return edit(background, aspect, scenes, newId, (looks) => withLook(looks, (other) => sameRange(other.editRange, scene.editRange), look));
}

/**
 * "Apply to all same layout": the scene's look, to every other scene with the same layout. Scenes of another layout
 * keep theirs.
 */
export function applyLookToSameLayout(
  background: StudioBackground,
  aspect: ClipAspectRatio,
  scenes: readonly LayoutTrackScene[],
  scene: LayoutTrackScene | null,
  newId: () => string,
): BackgroundEditResult {
  if (!isEditableScene(scene)) return null;
  const look = sceneLook(background, aspect, scene);
  const kind = scene.layout?.kind;
  return edit(background, aspect, scenes, newId, (looks) => withLook(looks, (other) => other.layout?.kind === kind, look));
}

/** "Reset all same layout": every scene with the scene's layout, itself included, back to the default look. */
export function resetSameLayout(
  background: StudioBackground,
  aspect: ClipAspectRatio,
  scenes: readonly LayoutTrackScene[],
  scene: LayoutTrackScene | null,
  newId: () => string,
): BackgroundEditResult {
  if (!isEditableScene(scene)) return null;
  const kind = scene.layout?.kind;
  return edit(background, aspect, scenes, newId, (looks) => withLook(looks, (other) => other.layout?.kind === kind, DEFAULT_BACKGROUND_LOOK));
}

/**
 * Whether the two buttons do anything, measured as OpusClip's are (`.scratch/opus-layout/opus-background-buttons.md`).
 * Only source scenes count.
 */
export function backgroundButtonStates(
  background: StudioBackground,
  aspect: ClipAspectRatio,
  scenes: readonly LayoutTrackScene[],
  scene: LayoutTrackScene | null,
): { readonly canApply: boolean; readonly canReset: boolean } {
  if (!isEditableScene(scene)) return { canApply: false, canReset: false };
  const look = sceneLook(background, aspect, scene);
  const same = sameLayoutScenes(scenes, sourceScenes([scene])[0]!);
  const lookOf = (other: LayoutTrackScene) => sceneLook(background, aspect, other);
  return {
    // Another scene of this layout that differs from this one.
    canApply: same.some((other) => !sameRange(other.editRange, scene.editRange) && !backgroundLookEqual(lookOf(other), look)),
    // Any scene of this layout, this one included, away from the default.
    canReset: same.some((other) => !backgroundLookEqual(lookOf(other), DEFAULT_BACKGROUND_LOOK)),
  };
}

export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
