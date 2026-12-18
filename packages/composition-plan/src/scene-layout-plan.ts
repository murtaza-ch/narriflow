import {
  type ClipAspectRatio,
  type ClipLayoutEvidence,
  type FitCropRatio,
  LAYOUT_KINDS,
  LAYOUT_TILE_COUNTS,
  type LayoutEvidenceDivider,
  type LayoutEvidenceScene,
  type LayoutEvidenceSubject,
  type LayoutKind,
  layoutKindsForAspect,
  type NormalizedRect,
} from "@narriflow/validators";
import type { CompositionCropKeyframe, CompositionRect } from "./clip-composition-plan";

/**
 * OpusClip-style scene layouts as pure functions (fable-advice.md §2.2–2.3).
 *
 * A scene's layout is `edit.layout ?? chooseSceneLayout(...)`, held by
 * `holdShortLayoutDepartures` across a short departure. Given the
 * layout, `sceneLayoutTiles` places each tile on the canvas and chooses what
 * part of the source it shows. Studio preview and FFmpeg export both run this,
 * so they agree, and nothing is stored unless the user pinned it.
 */

// ---------------------------------------------------------------------------
// Face framing
// ---------------------------------------------------------------------------

/** Target face height as a share of a tile's crop height. */
export const FACE_FRAME_TARGET_FRACTION = 0.26;
/** Zoom ceiling for automatic face framing; bounds upscale softness. */
export const FACE_FRAME_MAX_ZOOM = 2.5;
/** Where the face centre sits vertically inside the crop (0 = top). */
export const FACE_FRAME_HEADROOM_FRACTION = 0.42;
/** ScreenShare and Gameplay frame their facecam tile tighter. */
export const TIGHT_FACE_FRAME_TARGET_FRACTION = 0.45;
export const TIGHT_FACE_FRAME_MAX_ZOOM = 4;
/** Split, Three and Four frame a face at most this share of the tile's height… */
export const LANE_FACE_FRAME_HEIGHT_FRACTION = 0.55;
/** …and at most this share of its width (a face box is square in pixels). Single Fill uses `FACE_FRAME_TARGET_FRACTION`. */
export const LANE_FACE_FRAME_WIDTH_FRACTION = 0.49;
/**
 * A scene gets one tile per subject only while the lane zoom leaves every face at most this share of its tile's
 * height and width; past it the tile would cut off the face, and the scene is a group (Fit).
 */
export const LANE_FACE_MAX_FILL_FRACTION = 0.65;
/** An AI-framed crop holds while the face box stays this share of the crop size inside its edges. */
export const FACE_HOLD_MARGIN_FRACTION = 0.06;
/** The smallest travel, as a share of the source side, a face makes before its crop moves. */
export const FACE_HOLD_MIN_DEADZONE = 0.01;

export interface FrameFaceOptions {
  /** Target face height as a fraction of the (zoomed) crop height. */
  readonly targetFaceFrac?: number;
  /** Zoom ceiling. */
  readonly maxZoom?: number;
  /** Where the face centre sits vertically within the crop (0 = top). */
  readonly headroomFrac?: number;
  /** Zoom floor, such as the zoom that fits a crop inside its subject's lane; `maxZoom` still wins. */
  readonly minZoom?: number;
}

export interface FramedCrop {
  readonly cxNorm: number;
  readonly cyNorm: number;
  readonly zoom: number;
}

/**
 * Crop framing for one face: zoom toward a target on-screen face size (never
 * zooming out past the base crop or `minZoom`, never past `maxZoom`), with the face centre
 * placed at `headroomFrac` of the crop height so eyes land near the upper
 * third. `baseCropHFrac` is the un-zoomed crop height as a share of source
 * height. The returned centre is source-normalized; the caller clamps the
 * window into the frame.
 */
export function frameFaceInCrop(
  face: { readonly cx: number; readonly cy: number; readonly h: number },
  baseCropHFrac: number,
  options: FrameFaceOptions = {},
): FramedCrop {
  const targetFaceFrac = options.targetFaceFrac ?? FACE_FRAME_TARGET_FRACTION;
  const maxZoom = options.maxZoom ?? FACE_FRAME_MAX_ZOOM;
  const headroomFrac = options.headroomFrac ?? FACE_FRAME_HEADROOM_FRACTION;
  const minZoom = Math.max(1, options.minZoom ?? 1);
  if (!(face.h > 0) || !(baseCropHFrac > 0)) {
    return { cxNorm: face.cx, cyNorm: 0.5, zoom: Math.min(maxZoom, minZoom) };
  }
  const zoom = Math.min(maxZoom, Math.max(minZoom, targetFaceFrac / (face.h / baseCropHFrac)));
  // The crop centre sits `0.5 - headroomFrac` of a crop height below the face.
  const cyNorm = clamp(face.cy + ((0.5 - headroomFrac) * baseCropHFrac) / zoom, 0, 1);
  return { cxNorm: face.cx, cyNorm, zoom };
}

// ---------------------------------------------------------------------------
// Selector
// ---------------------------------------------------------------------------

/** A Split subject with at least this share of the scene's speech takes the top tile. */
export const SPLIT_SPEAKER_MIN_SPEECH_SHARE = 0.6;

export type SceneLayoutClass =
  | "facecam-moving"
  | "facecam-static"
  | "group"
  | "four"
  | "three"
  | "two"
  | "corner"
  | "one"
  | "empty";

/**
 * A lone subject this small, this near a side edge and this high or low in the frame is a corner: probably a
 * streamer's camera the facecam detector missed, over a picture worth keeping, so it ranks Fit before Fill. All four
 * are source fractions of the subject's median face centre (`cx`, `cy`) and height (`h`). A subject at mid height
 * near a side (a far stage speaker) stays Fill.
 */
export const CORNER_SUBJECT_MAX_FACE_HEIGHT = 0.2;
/** How near the left or right edge the face centre is, as a share of the source width. */
export const CORNER_SUBJECT_SIDE_ZONE = 0.25;
/** A face centre at least this far down the source (0 = top) is low enough… */
export const CORNER_SUBJECT_LOW_CY = 0.6;
/** …and one at most this far down is high enough. */
export const CORNER_SUBJECT_HIGH_CY = 0.2;

/**
 * Preferred layouts per class, best first. The principle: never drop a
 * detected person and never invent one while another checked layout avoids
 * it. `chooseSceneLayout` completes each row with the remaining kinds in
 * canonical order, so a choice always exists.
 */
export const SCENE_LAYOUT_RANKINGS: Record<SceneLayoutClass, readonly LayoutKind[]> = {
  "facecam-moving": ["gameplay", "screenshare", "fit", "fill"],
  "facecam-static": ["screenshare", "gameplay", "fit", "fill"],
  four: ["four", "fit", "fill"],
  three: ["three", "fit", "fill"],
  two: ["split", "fit", "fill"],
  group: ["fit", "fill"],
  // A missed facecam: Fill would blow the small face up and lose the picture around it.
  corner: ["fit", "fill"],
  one: ["fill", "fit"],
  // Fill needs a subject to aim at: a blind centre crop of 16:9 keeps about a third of the picture, Fit keeps all of it.
  empty: ["fit", "fill"],
};

/** What classifying a scene needs of its clip: the motion verdict and the source frame the tiles crop from. */
type LayoutEvidenceMotion = Pick<ClipLayoutEvidence, "contentMotion" | "sourceWidth" | "sourceHeight">;

/**
 * Classifies a scene by what is on screen; the first matching rule wins, so a facecam scene is never a corner. `aspect`
 * is the ratio a lone subject's Fill is checked at against its panel (`subjectsFitTiles`); Split, Three and Four are
 * always checked at 9:16.
 */
export function classifySceneForLayout(
  scene: LayoutEvidenceScene,
  evidence: LayoutEvidenceMotion,
  aspect: ClipAspectRatio = "9:16",
): SceneLayoutClass {
  if (scene.facecam) {
    return evidence.contentMotion === "static" ? "facecam-static" : "facecam-moving";
  }
  const { subjects } = scene;
  const source = { width: evidence.sourceWidth, height: evidence.sourceHeight };
  if (scene.group || !subjectsFitTiles(scene, source, aspect)) {
    return "group";
  }
  if (subjects.length === 4) return "four";
  if (subjects.length === 3) return "three";
  if (subjects.length === 2) return "two";
  if (subjects.length === 1) return isCornerSubject(subjects[0]!) ? "corner" : "one";
  return "empty";
}

/** Whether a lone subject sits in a corner (`CORNER_SUBJECT_*`). */
function isCornerSubject(subject: LayoutEvidenceSubject): boolean {
  return (
    subject.h <= CORNER_SUBJECT_MAX_FACE_HEIGHT &&
    Math.min(subject.cx, 1 - subject.cx) <= CORNER_SUBJECT_SIDE_ZONE &&
    (subject.cy >= CORNER_SUBJECT_LOW_CY || subject.cy <= CORNER_SUBJECT_HIGH_CY)
  );
}

/** The layout that gives each of 2, 3 or 4 subjects its own tile. */
const TILE_LAYOUT_FOR_COUNT: Partial<Record<number, "split" | "three" | "four">> = {
  2: "split",
  3: "three",
  4: "four",
};

/**
 * Whether every subject can get its own tile without a neighbour's face or a
 * Divider in its crop: the faces do not overlap side by side, and each tile
 * `tileSubjects` gives a subject fits that subject's lane (`fitsLane`). A lone
 * subject in a scene with Dividers must fit its panel at the `aspect` Fill
 * ratio (`fitsPanel`). Otherwise one subject, or more than four, has nothing
 * to check here.
 */
function subjectsFitTiles(scene: LayoutEvidenceScene, source: Size, aspect: ClipAspectRatio): boolean {
  const { subjects, dividers } = scene;
  if (subjects.length === 1 && dividers.length > 0) {
    const [width, height] = aspect.split(":").map(Number) as [number, number];
    return fitsPanel(subjects[0]!, subjectPanel(subjects[0]!, dividers), width / height, source);
  }
  const kind = TILE_LAYOUT_FOR_COUNT[subjects.length];
  if (!kind) return true;
  const sorted = [...subjects].sort((a, b) => a.cx - b.cx);
  const apart = sorted.every(
    (right, index) =>
      index === 0 ||
      sorted[index - 1]!.cx + faceHalfWidth(sorted[index - 1]!, source) <=
        right.cx - faceHalfWidth(right, source),
  );
  if (!apart) return false;
  const lanes = subjectLanes(subjects, source, dividers);
  const rects = sceneLayoutTileRects({
    kind,
    aspect: "9:16",
    canvas: TILE_GRID_CANVAS,
    source,
    fitCrop: "original",
  });
  return tileSubjects(kind, subjects).every((owner, index) => {
    if (!owner) return true;
    const destination = rects[index]!;
    return fitsLane(owner, lanes.get(owner)!, destination.width / destination.height, source);
  });
}

/**
 * Whether a multi-tile crop of `ratio` fits `owner`'s lane: the face box lies inside the lane, the zoom that fits the
 * crop to the lane is within `FACE_FRAME_MAX_ZOOM`, and the framed zoom leaves the face within
 * `LANE_FACE_MAX_FILL_FRACTION` of the crop.
 */
function fitsLane(owner: LayoutEvidenceSubject, lane: SubjectLane, ratio: number, source: Size): boolean {
  const minZoom = laneMinZoom(lane, ratio, source);
  if (!faceInsideLane(owner, lane, source) || minZoom > FACE_FRAME_MAX_ZOOM) return false;
  const framing = { ...laneFraming(ratio), minZoom };
  const { zoom } = frameFaceInCrop(owner, coverSize(source, ratio).height / source.height, framing);
  return faceWithinCeiling(owner, ratio, zoom, source);
}

/**
 * Whether a lone subject's Fill of `ratio` fits its panel: the face box lies inside the panel, the zoom that fits the
 * crop to it is within `FACE_FRAME_MAX_ZOOM`, and any zoom the panel adds to Fill's own framing leaves the face within
 * `LANE_FACE_MAX_FILL_FRACTION` of the crop. Fill's own framing is not held to that ceiling.
 */
function fitsPanel(owner: LayoutEvidenceSubject, panel: SubjectLane, ratio: number, source: Size): boolean {
  const minZoom = laneMinZoom(panel, ratio, source);
  if (!faceInsideLane(owner, panel, source) || minZoom > FACE_FRAME_MAX_ZOOM) return false;
  const baseCropHFrac = coverSize(source, ratio).height / source.height;
  const own = frameFaceInCrop(owner, baseCropHFrac).zoom;
  const { zoom } = frameFaceInCrop(owner, baseCropHFrac, { minZoom });
  return zoom <= own || faceWithinCeiling(owner, ratio, zoom, source);
}

/** Whether the in-frame part of a face box lies inside the lane (a face cut by the frame edge is all the frame has). */
function faceInsideLane(face: LayoutEvidenceSubject, lane: SubjectLane, source: Size): boolean {
  const halfWidth = faceHalfWidth(face, source);
  return Math.max(0, face.cx - halfWidth) >= lane.left && Math.min(1, face.cx + halfWidth) <= lane.right;
}

/** Whether a `ratio` crop zoomed by `zoom` leaves the face within `LANE_FACE_MAX_FILL_FRACTION` of its height and width. */
function faceWithinCeiling(face: LayoutEvidenceSubject, ratio: number, zoom: number, source: Size): boolean {
  const cover = coverSize(source, ratio);
  const facePx = face.h * source.height;
  return (
    facePx <= LANE_FACE_MAX_FILL_FRACTION * (cover.height / zoom) &&
    facePx <= LANE_FACE_MAX_FILL_FRACTION * (cover.width / zoom)
  );
}

/** The 9:16 canvas on which Split, Three and Four tiles are defined. */
const TILE_GRID_CANVAS = { width: 1080, height: 1920 } as const;

/**
 * Which subject each tile of a multi-person layout frames, whatever order the
 * evidence lists them in. Split puts the subject with the highest speech share
 * on top when that share is at least `SPLIT_SPEAKER_MIN_SPEECH_SHARE`, else
 * takes subjects left to right; Four takes them left to right; Three puts the
 * primary on top and the others left to right below. A tile without its own
 * subject gets null (callers reuse the primary).
 */
function tileSubjects(
  kind: "split" | "three" | "four",
  subjects: readonly LayoutEvidenceSubject[],
): (LayoutEvidenceSubject | null)[] {
  const count = LAYOUT_TILE_COUNTS[kind];
  const sorted = [...subjects].sort((a, b) => a.cx - b.cx);
  const top = kind === "three" ? primarySubject(sorted) : kind === "split" ? splitSpeaker(sorted) : null;
  const ordered = top ? [top, ...sorted.filter((subject) => subject !== top)] : sorted;
  return Array.from({ length: count }, (_, index) => ordered[index] ?? null);
}

/** The subject with the highest speech share, when it reaches `SPLIT_SPEAKER_MIN_SPEECH_SHARE`; ties go left. */
function splitSpeaker(sorted: readonly LayoutEvidenceSubject[]): LayoutEvidenceSubject | null {
  let speaker: LayoutEvidenceSubject | null = null;
  for (const subject of sorted) {
    const share = subject.speechShare ?? 0;
    if (share >= SPLIT_SPEAKER_MIN_SPEECH_SHARE && share > (speaker?.speechShare ?? 0)) speaker = subject;
  }
  return speaker;
}

// ---------------------------------------------------------------------------
// Lanes
// ---------------------------------------------------------------------------

/** A subject's band of the source, as normalized x: a crop that frames the subject stays inside it. */
interface SubjectLane {
  readonly left: number;
  readonly right: number;
}

/** The midpoint of two neighbouring subjects' facing face-box edges, as normalized x. */
function faceGapMidpoint(left: LayoutEvidenceSubject, right: LayoutEvidenceSubject, source: Size): number {
  return (left.cx + faceHalfWidth(left, source) + right.cx - faceHalfWidth(right, source)) / 2;
}

/**
 * The subject's panel: the source between the nearest Divider edges on either side of its `cx`, or the frame edges.
 * Any crop that frames the subject stays inside it, so it never shows a Divider or the picture beyond one.
 */
function subjectPanel(subject: LayoutEvidenceSubject, dividers: readonly LayoutEvidenceDivider[]): SubjectLane {
  let left = 0;
  let right = 1;
  for (const divider of dividers) {
    if (divider.x <= subject.cx) left = Math.max(left, divider.x + divider.w / 2);
    else right = Math.min(right, divider.x - divider.w / 2);
  }
  return { left, right };
}

/**
 * Each subject's lane: subjects sorted by `cx`, each inside its panel (`subjectPanel`). Two neighbours in the same
 * panel split at the midpoint of their facing face-box edges; neighbours a Divider separates split at the Divider, each
 * lane ending at its own edge of the bar. Edges never step back: overlapping faces of unequal size (a pinned Three or
 * Four) can put a midpoint left of the edge before it, and that subject's lane then collapses onto the earlier edge
 * instead of inverting. Without Dividers the lanes tile the frame from 0 to 1.
 */
function subjectLanes(
  subjects: readonly LayoutEvidenceSubject[],
  source: Size,
  dividers: readonly LayoutEvidenceDivider[],
): Map<LayoutEvidenceSubject, SubjectLane> {
  const sorted = [...subjects].sort((a, b) => a.cx - b.cx);
  const panels = sorted.map((subject) => subjectPanel(subject, dividers));
  const lanes = new Map<LayoutEvidenceSubject, SubjectLane>();
  let left = panels[0]?.left ?? 0;
  sorted.forEach((subject, index) => {
    const panel = panels[index]!;
    const next = sorted[index + 1];
    const shared = next !== undefined && panels[index + 1]!.left === panel.left;
    const right = shared ? clamp(faceGapMidpoint(subject, next, source), left, panel.right) : panel.right;
    lanes.set(subject, { left, right });
    left = shared ? right : (panels[index + 1]?.left ?? 1);
  });
  return lanes;
}

/** The zoom at which a `ratio` crop is as wide as the lane's even-pixel bounds (`clampIntoLane`), so it never overshoots them. */
function laneMinZoom(lane: SubjectLane, ratio: number, source: Size): number {
  const laneWidth = Math.max(2, evenDown(lane.right * source.width) - evenUp(lane.left * source.width));
  return coverSize(source, ratio).width / laneWidth;
}

/** Split, Three and Four frame a face at most this share of the crop height and width (a face box is square in pixels). */
function laneFraming(ratio: number): FrameFaceOptions {
  return { targetFaceFrac: Math.min(LANE_FACE_FRAME_HEIGHT_FRACTION, LANE_FACE_FRAME_WIDTH_FRACTION * ratio) };
}

/** Half a face box's width as normalized x: evidence stores its height, and the box is square in pixels. */
function faceHalfWidth(face: LayoutEvidenceSubject, source: Size): number {
  return (face.h * source.height) / source.width / 2;
}

/** Slides a crop sideways into the lane, or centres it on the lane when it is wider than the lane. */
function clampIntoLane(crop: CompositionRect, lane: SubjectLane, source: Size): CompositionRect {
  const min = evenUp(lane.left * source.width);
  const max = evenDown(lane.right * source.width) - crop.width;
  const x = min <= max ? clamp(crop.x, min, max) : ((lane.left + lane.right) / 2) * source.width - crop.width / 2;
  return evenSourceCrop({ ...crop, x }, source);
}

/**
 * An automatic departure from the layout on screen that returns to it within this many edited seconds does not happen:
 * the scenes in between keep the layout on screen (`holdShortLayoutDepartures`).
 */
export const SCENE_LAYOUT_MIN_AUTO_SEC = 1;

/**
 * The layout AI uses for one scene: the first kind in the scene's ranking
 * that is both allowed and offered for the ratio. Deterministic, so
 * unchecking and re-checking a layout restores the same mixture.
 */
export function chooseSceneLayout(
  scene: LayoutEvidenceScene,
  evidence: LayoutEvidenceMotion,
  allowed: readonly LayoutKind[],
  aspect: ClipAspectRatio,
): LayoutKind {
  const offered = layoutKindsForAspect(aspect);
  const usable = (kind: LayoutKind) => allowed.includes(kind) && offered.includes(kind);
  const ranking = SCENE_LAYOUT_RANKINGS[classifySceneForLayout(scene, evidence, aspect)];
  const ordered = [...ranking, ...LAYOUT_KINDS.filter((kind) => !ranking.includes(kind))];
  // Preferences guarantee one offered layout; Fill is offered everywhere.
  return ordered.find(usable) ?? "fill";
}

/** One scene of a target, in timeline order, for `holdShortLayoutDepartures`. */
export interface SceneLayoutRun {
  /** How long the scene shows, in edited seconds. */
  readonly durationSec: number;
  /** The scene's own layout: its pin, else `chooseSceneLayout`; null for a gap (no measured footage). */
  readonly own: LayoutKind | null;
  /**
   * Whether an automatic scene may show `kind` instead of its own: its class's ranking row lists it and the ratio's
   * preferences allow and offer it. Null for a pinned scene, which never changes.
   */
  readonly keeps: ((kind: LayoutKind) => boolean) | null;
}

/**
 * The layout each scene shows (null for a gap). An automatic departure from the layout on screen that returns to it
 * in under `SCENE_LAYOUT_MIN_AUTO_SEC` does not happen. At an automatic scene whose own layout differs from the one
 * the scene before it shows, the stretch up to the first scene whose own layout (a pin's included) equals the shown
 * one keeps the shown layout, but only when that return exists, the stretch is under the limit, and every scene in it
 * is automatic and can keep that layout. Otherwise the scene shows its own layout and that becomes the one on screen.
 * All or nothing: no part of a stretch is held. The first scene, the tail and anything next to a gap are never held;
 * a gap is neither the layout on screen nor a return.
 */
export function holdShortLayoutDepartures(scenes: readonly SceneLayoutRun[]): (LayoutKind | null)[] {
  const shown = scenes.map((scene) => scene.own);
  let onScreen: LayoutKind | null = null;
  for (let index = 0; index < scenes.length; index += 1) {
    const { own, keeps } = scenes[index]!;
    if (own === null) {
      onScreen = null;
      continue;
    }
    if (onScreen !== null && keeps && own !== onScreen) {
      const returnIndex = shortReturn(scenes, index, onScreen);
      if (returnIndex !== null) {
        for (let held = index; held < returnIndex; held += 1) shown[held] = onScreen;
        index = returnIndex - 1;
        continue;
      }
    }
    onScreen = own;
  }
  return shown;
}

/** The index of the scene that returns to `kind` when the stretch from `start` can keep it, else null. */
function shortReturn(scenes: readonly SceneLayoutRun[], start: number, kind: LayoutKind): number | null {
  let totalSec = 0;
  for (let index = start; index < scenes.length; index += 1) {
    const scene = scenes[index]!;
    if (scene.own === null) return null;
    if (scene.own === kind) return totalSec < SCENE_LAYOUT_MIN_AUTO_SEC - 1e-6 ? index : null;
    totalSec += scene.durationSec;
    if (totalSec >= SCENE_LAYOUT_MIN_AUTO_SEC - 1e-6 || !scene.keeps?.(kind)) return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Tile geometry
// ---------------------------------------------------------------------------

/** Layouts whose default-position captions move to the 50% tile seam. */
export const LAYOUT_CAPTION_SEAM: Record<LayoutKind, boolean> = {
  fill: false,
  fit: false,
  split: true,
  three: true,
  four: true,
  screenshare: true,
  gameplay: false,
};

/** Gameplay's facecam strip takes this share of the canvas height. */
export const GAMEPLAY_FACECAM_HEIGHT_FRACTION = 0.3;

const FIT_CROP_ASPECTS: Record<Exclude<FitCropRatio, "original">, number> = {
  "4:3": 4 / 3,
  "1:1": 1,
};

type Size = { readonly width: number; readonly height: number };

export interface SceneLayoutGeometryInput {
  readonly kind: LayoutKind;
  readonly aspect: ClipAspectRatio;
  readonly canvas: Size;
  /** Source pixels; Fit "original" keeps the source's own ratio. */
  readonly source: Size;
  readonly fitCrop: FitCropRatio;
  /** Insets every tile by this share of canvas width, with the same gap between tiles. */
  readonly paddingPct?: number;
}

/** Grid edges and each tile's [col0, col1, row0, row1] span, in tile order. */
type TileGrid = {
  readonly xs: readonly number[];
  readonly ys: readonly number[];
  readonly spans: readonly (readonly [number, number, number, number])[];
};

function tileGrid(kind: Exclude<LayoutKind, "fit">, canvas: Size): TileGrid {
  const { width: w, height: h } = canvas;
  const midX = even(w / 2);
  const midY = even(h / 2);
  switch (kind) {
    case "fill":
      return { xs: [0, w], ys: [0, h], spans: [[0, 1, 0, 1]] };
    case "split":
    case "screenshare":
      return { xs: [0, w], ys: [0, midY, h], spans: [[0, 1, 0, 1], [0, 1, 1, 2]] };
    case "gameplay":
      return {
        xs: [0, w],
        ys: [0, even(h * GAMEPLAY_FACECAM_HEIGHT_FRACTION), h],
        spans: [[0, 1, 0, 1], [0, 1, 1, 2]],
      };
    case "three":
      return {
        xs: [0, midX, w],
        ys: [0, midY, h],
        spans: [[0, 2, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2]],
      };
    case "four":
      return {
        xs: [0, midX, w],
        ys: [0, midY, h],
        spans: [[0, 1, 0, 1], [1, 2, 0, 1], [0, 1, 1, 2], [1, 2, 1, 2]],
      };
  }
}

/**
 * Canvas rects for a layout's tiles, in tile index order, all even pixels.
 * Padding `p` (rounded to a multiple of 4 px) insets outer edges by `p` and
 * shared edges by `p / 2`, so tiles keep a `p` gap. Fit is the largest rect of its crop ratio inside the padded
 * canvas, centred. On ratios other than 9:16 only Fill and Fit exist.
 */
export function sceneLayoutTileRects(input: SceneLayoutGeometryInput): CompositionRect[] {
  const { kind, canvas } = input;
  if (!layoutKindsForAspect(input.aspect).includes(kind)) {
    throw new Error("scene_layout_unavailable_for_aspect");
  }
  // A multiple of 4, so shared edges move by an even p / 2 and halves stay equal.
  const padding = Math.round(((input.paddingPct ?? 0) / 100) * canvas.width / 4) * 4;
  if (kind === "fit") {
    const ratio = fitCropAspect(input.fitCrop, input.source);
    const innerWidth = canvas.width - 2 * padding;
    const innerHeight = canvas.height - 2 * padding;
    const width = even(Math.min(innerWidth, innerHeight * ratio));
    const height = even(Math.min(innerHeight, width / ratio));
    return [
      {
        x: even((canvas.width - width) / 2),
        y: even((canvas.height - height) / 2),
        width,
        height,
      },
    ];
  }
  const { xs, ys, spans } = tileGrid(kind, canvas);
  const start = (edges: readonly number[], index: number) =>
    even(edges[index]! + (index === 0 ? padding : padding / 2));
  const end = (edges: readonly number[], index: number) =>
    even(edges[index]! - (index === edges.length - 1 ? padding : padding / 2));
  return spans.map(([col0, col1, row0, row1]) => {
    const x = start(xs, col0);
    const y = start(ys, row0);
    return { x, y, width: end(xs, col1) - x, height: end(ys, row1) - y };
  });
}

function fitCropAspect(fitCrop: FitCropRatio, source: Size): number {
  return fitCrop === "original" ? source.width / source.height : FIT_CROP_ASPECTS[fitCrop];
}

/**
 * Where default-position captions sit for a seam layout: midway between the
 * first tile's bottom edge and the next row's top edge. Null when the layout
 * has no seam.
 */
export function sceneLayoutCaptionSeamY(
  kind: LayoutKind,
  tiles: readonly CompositionRect[],
): number | null {
  return LAYOUT_CAPTION_SEAM[kind] ? firstRowSeamY(tiles) : null;
}

/**
 * Where the top edge of a title still at its default Top place sits: on
 * Gameplay, the seam between the facecam strip and the game (576 px of 1920
 * unpadded, the middle of the gap with padding). The title hangs from it and
 * grows down into the top of the game by its own height, so it never reaches
 * the streamer's face. Null for every other layout.
 */
export function sceneLayoutTitleSeamY(
  kind: LayoutKind,
  tiles: readonly CompositionRect[],
): number | null {
  return kind === "gameplay" ? firstRowSeamY(tiles) : null;
}

/** Midway between the first tile's bottom edge and the next row's top edge, canvas px; null without a next row. */
function firstRowSeamY(tiles: readonly CompositionRect[]): number | null {
  const first = tiles[0];
  if (!first) return null;
  const firstBottom = first.y + first.height;
  const nextTop = Math.min(...tiles.filter((tile) => tile.y >= firstBottom).map((tile) => tile.y));
  return Number.isFinite(nextTop) ? (firstBottom + nextTop) / 2 : null;
}

// ---------------------------------------------------------------------------
// Tile sources
// ---------------------------------------------------------------------------

export interface SceneLayoutTile {
  readonly index: number;
  readonly destination: CompositionRect;
  /** Source pixels, the tile's own ratio. */
  readonly sourceCrop: CompositionRect;
  /** Present when an AI-framed tile follows its subject. Times are edited seconds: the scene's subject tracks are projected per slice (`layoutSceneForSlice`). */
  readonly sourceCropTrack?: readonly CompositionCropKeyframe[];
  /** The evidence subject this tile frames, or null for a centred, facecam or manual crop. */
  readonly subjectId: string | null;
  readonly manualCrop: boolean;
  /** Rounded-corner radius in canvas pixels; 0 = square. */
  readonly cornerRadiusPx: number;
}

export interface SceneLayoutTilesInput extends SceneLayoutGeometryInput {
  /** The scene as projected onto the edited timeline (tracks in edited seconds), or null before evidence exists (every tile centred). */
  readonly scene: LayoutEvidenceScene | null;
  /** The clip's facecam rect, used only when `scene.facecam`. */
  readonly facecam: NormalizedRect | null;
  /** The scene edit's per-tile manual crops; null or absent = automatic. */
  readonly crops?: readonly (NormalizedRect | null)[];
  /** Share (0–50) of each tile's shorter side used as its corner radius. */
  readonly cornerPct?: number;
}

/**
 * Every tile of a scene's layout: where it sits on the canvas and what part
 * of the source it shows.
 *
 * - Fill frames the primary subject (highest speech share, then largest
 *   face); a facecam scene or no subject shows the frame centre.
 * - Fit shows the largest rect of its ratio centred on the subjects' mean
 *   `cx`, static.
 * - Split puts the speaker on top, else takes subjects left to right; Four
 *   takes them left to right; Three puts the primary on top and the others
 *   left to right below. Missing subjects reuse the primary. Each crop stays
 *   inside its subject's lane, so it never shows a neighbour's face.
 * - In a scene with Dividers every crop that frames a subject, and each of its
 *   track keys, stays inside that subject's panel (`subjectPanel`), zooming in
 *   when the panel is narrower than the crop; Dividers never choose the kind.
 * - ScreenShare and Gameplay frame tile 0 tight on the facecam (its rect
 *   when the clip has one, else the primary face); tile 1 is a cover crop of
 *   the whole frame, static: centred, or slid sideways off the facecam rect
 *   in a facecam scene (`clearOfFacecam`).
 * - A tile with a manual crop shows it and does not track. An AI-framed tile
 *   keeps one zoom and holds its crop until the face leaves it (`heldCropTrack`).
 */
export function sceneLayoutTiles(input: SceneLayoutTilesInput): SceneLayoutTile[] {
  const { source } = input;
  const cornerPct = input.cornerPct ?? 0;
  return sceneLayoutTileRects(input).map((destination, index) => {
    const ratio = destination.width / destination.height;
    const base = {
      index,
      destination,
      cornerRadiusPx: Math.round(
        (cornerPct / 100) * Math.min(destination.width, destination.height),
      ),
    };
    const content = tileContent(input, index, ratio);
    if (content.show === "subject") {
      const framing =
        content.framing === "lane" ? laneFraming(ratio) : content.framing === "tight" ? TIGHT_FRAME : {};
      const options = content.lane ? { ...framing, minZoom: laneMinZoom(content.lane, ratio, source) } : framing;
      return framedTile(base, source, content.subject, options, content.lane);
    }
    return {
      ...base,
      sourceCrop:
        content.show === "rect"
          ? largestRectInside(source, ratio, pixelRect(content.rect, source))
          : coverCropAt(source, ratio, content.cx, 0.5, 1),
      subjectId: null,
      manualCrop: content.show === "rect" && content.manual,
    };
  });
}

const TIGHT_FRAME: FrameFaceOptions = {
  targetFaceFrac: TIGHT_FACE_FRAME_TARGET_FRACTION,
  maxZoom: TIGHT_FACE_FRAME_MAX_ZOOM,
};

/** What one tile shows: a framed subject, a fixed source rect, or a centred cover crop. */
type TileContent =
  | {
      readonly show: "subject";
      readonly subject: LayoutEvidenceSubject;
      /** Fill's own face size, the tight facecam framing of ScreenShare and Gameplay, or a multi-tile lane's. */
      readonly framing: "fill" | "tight" | "lane";
      /** The band of the source the crop stays inside: the subject's lane in Split, Three and Four, else its panel when the scene has Dividers. */
      readonly lane: SubjectLane | null;
    }
  | { readonly show: "rect"; readonly rect: NormalizedRect; readonly manual: boolean }
  | { readonly show: "centre"; readonly cx: number };

function tileContent(input: SceneLayoutTilesInput, index: number, ratio: number): TileContent {
  const manual = input.crops?.[index];
  if (manual) return { show: "rect", rect: manual, manual: true };
  const { scene } = input;
  const subjects = scene?.subjects ?? [];
  const primary = primarySubject(subjects);
  const dividers = scene?.dividers ?? [];
  const framed = (
    subject: LayoutEvidenceSubject | null | undefined,
    framing: "fill" | "tight" | "lane" = "fill",
    lane: SubjectLane | null = null,
  ): TileContent => {
    if (!subject) return { show: "centre", cx: 0.5 };
    const bound = lane ?? (dividers.length > 0 ? subjectPanel(subject, dividers) : null);
    return { show: "subject", subject, framing, lane: bound };
  };
  switch (input.kind) {
    case "fill":
      return framed(scene?.facecam ? null : primary);
    case "fit":
      return { show: "centre", cx: subjects.length > 0 ? mean(subjects.map((s) => s.cx)) : 0.5 };
    case "split":
    case "three":
    case "four": {
      const owner = tileSubjects(input.kind, subjects)[index] ?? primary;
      return framed(owner, "lane", owner ? (subjectLanes(subjects, input.source, dividers).get(owner) ?? null) : null);
    }
    case "screenshare":
    case "gameplay":
      if (index > 0) {
        const cx = scene?.facecam && input.facecam ? clearOfFacecam(input.source, ratio, input.facecam) : 0.5;
        return { show: "centre", cx };
      }
      if (scene?.facecam && input.facecam) {
        return { show: "rect", rect: input.facecam, manual: false };
      }
      return framed(primary, "tight");
  }
}

/**
 * The centre x of the game tile's full-height cover crop: centred, unless
 * that crop overlaps the facecam rect's x-range. Then it slides away from the
 * cam (right when the rect's centre is left of the middle, else left) until
 * its edge meets the rect's, rounded on the even grid away from the cam so
 * the overlap is exactly 0, and clamped into the frame: a cam wider than the
 * frame beside the crop leaves the crop on the far edge. A crop as wide as
 * the source cannot slide and stays centred.
 */
function clearOfFacecam(source: Size, ratio: number, facecam: NormalizedRect): number {
  // The width `coverCropAt` asks for at zoom 1, and the even width it draws.
  const width = Math.min(source.width, coverSize(source, ratio).width);
  const centred = coverCropAt(source, ratio, 0.5, 0.5, 1);
  const camLeft = facecam.x * source.width;
  const camRight = (facecam.x + facecam.w) * source.width;
  if (centred.width >= source.width) return 0.5;
  if (camRight <= centred.x || camLeft >= centred.x + centred.width) return 0.5;
  const x =
    facecam.x + facecam.w / 2 < 0.5
      ? Math.min(evenDown(source.width - centred.width), evenUp(camRight))
      : Math.max(0, evenDown(camLeft) - centred.width);
  return (x + width / 2) / source.width;
}

/** The subject with the highest speech share, then the largest face, then leftmost. */
export function primarySubject(
  subjects: readonly LayoutEvidenceSubject[],
): LayoutEvidenceSubject | null {
  let best: LayoutEvidenceSubject | null = null;
  for (const subject of subjects) {
    if (
      !best ||
      (subject.speechShare ?? -1) > (best.speechShare ?? -1) ||
      ((subject.speechShare ?? -1) === (best.speechShare ?? -1) && subject.h > best.h)
    ) {
      best = subject;
    }
  }
  return best;
}

function framedTile(
  base: Pick<SceneLayoutTile, "index" | "destination" | "cornerRadiusPx">,
  source: Size,
  subject: LayoutEvidenceSubject,
  options: FrameFaceOptions = {},
  lane: SubjectLane | null = null,
): SceneLayoutTile {
  const ratio = base.destination.width / base.destination.height;
  const baseCropHFrac = coverSize(source, ratio).height / source.height;
  const cropFor = (cx: number, cy: number) => {
    const framed = frameFaceInCrop({ cx, cy, h: subject.h }, baseCropHFrac, options);
    const crop = coverCropAt(source, ratio, framed.cxNorm, framed.cyNorm, framed.zoom);
    return lane ? clampIntoLane(crop, lane, source) : crop;
  };
  const sourceCrop = cropFor(subject.cx, subject.cy);
  const track = heldCropTrack(subject, sourceCrop, cropFor, source);
  return {
    ...base,
    sourceCrop,
    ...(track.length > 0 ? { sourceCropTrack: track } : {}),
    subjectId: subject.id,
    manualCrop: false,
  };
}

/**
 * The crop keys for a tile that follows its subject without swaying. The
 * crop starts at the median framing and holds on each axis while the face box
 * stays inside it, `FACE_HOLD_MARGIN_FRACTION` of the crop size from its
 * edges (a face too large for that holds within `FACE_HOLD_MIN_DEADZONE` of
 * where the crop last framed it). When the face leaves on an axis, a key
 * holds the crop at the previous track key's time and the next key re-centres
 * that axis at the time it left. A face that never leaves gives no keys: the
 * tile is static.
 */
function heldCropTrack(
  subject: LayoutEvidenceSubject,
  start: CompositionRect,
  cropFor: (cx: number, cy: number) => CompositionRect,
  source: Size,
): CompositionCropKeyframe[] {
  const faceSize = subject.h * source.height;
  const holds = (centre: number, from: number, length: number, anchor: number, side: number) => {
    const margin = FACE_HOLD_MARGIN_FRACTION * length;
    let min = from + margin + faceSize / 2;
    let max = from + length - margin - faceSize / 2;
    if (max - min < FACE_HOLD_MIN_DEADZONE * side) {
      min = anchor - (FACE_HOLD_MIN_DEADZONE * side) / 2;
      max = anchor + (FACE_HOLD_MIN_DEADZONE * side) / 2;
    }
    return centre >= min && centre <= max;
  };
  const keys: CompositionCropKeyframe[] = [];
  let held = start;
  let anchorX = subject.cx * source.width;
  let anchorY = subject.cy * source.height;
  let previousSec: number | null = null;
  for (const key of subject.track) {
    const x = key.cx * source.width;
    const y = key.cy * source.height;
    const holdsX = holds(x, held.x, held.width, anchorX, source.width);
    const holdsY = holds(y, held.y, held.height, anchorY, source.height);
    if (!(holdsX && holdsY)) {
      const target = cropFor(key.cx, key.cy);
      const next = { ...held, x: holdsX ? held.x : target.x, y: holdsY ? held.y : target.y };
      if (next.x !== held.x || next.y !== held.y) {
        if (previousSec !== null && keys.at(-1)?.timeSec !== previousSec) {
          keys.push({ ...held, timeSec: previousSec });
        }
        keys.push({ ...next, timeSec: key.timeSec });
        if (!holdsX) anchorX = x;
        if (!holdsY) anchorY = y;
        held = next;
      }
    }
    previousSec = key.timeSec;
  }
  return keys;
}

/** The largest rect of `ratio` inside the source, in source pixels. */
function coverSize(source: Size, ratio: number): Size {
  return source.width / source.height >= ratio
    ? { width: Math.round(source.height * ratio), height: source.height }
    : { width: source.width, height: Math.round(source.width / ratio) };
}

/** A `ratio` crop zoomed by `zoom`, centred at a normalized point and clamped into the source. */
function coverCropAt(
  source: Size,
  ratio: number,
  cxNorm: number,
  cyNorm: number,
  zoom: number,
): CompositionRect {
  const size = coverSize(source, ratio);
  const width = Math.min(source.width, size.width / zoom);
  const height = Math.min(source.height, size.height / zoom);
  return evenSourceCrop(
    { x: cxNorm * source.width - width / 2, y: cyNorm * source.height - height / 2, width, height },
    source,
  );
}

/** The largest `ratio` rect inside `bounds`, centred on it. */
function largestRectInside(source: Size, ratio: number, bounds: CompositionRect): CompositionRect {
  const size = coverSize(bounds, ratio);
  return evenSourceCrop(
    {
      x: bounds.x + (bounds.width - size.width) / 2,
      y: bounds.y + (bounds.height - size.height) / 2,
      width: size.width,
      height: size.height,
    },
    source,
  );
}

/**
 * A source crop on the even-pixel grid, inside the source: even size (at
 * least 2) and even origin. FFmpeg's `crop` rounds a 4:2:0 picture's crop to
 * this grid on its own, so a crop already on it is drawn the same in the
 * Studio and the export.
 */
export function evenSourceCrop(rect: CompositionRect, source: Size): CompositionRect {
  const width = clamp(even(rect.width), 2, evenDown(source.width));
  const height = clamp(even(rect.height), 2, evenDown(source.height));
  return {
    x: clamp(even(rect.x), 0, evenDown(source.width - width)),
    y: clamp(even(rect.y), 0, evenDown(source.height - height)),
    width,
    height,
  };
}

function pixelRect(rect: NormalizedRect, source: Size): CompositionRect {
  return {
    x: Math.round(rect.x * source.width),
    y: Math.round(rect.y * source.height),
    width: Math.max(2, Math.round(rect.w * source.width)),
    height: Math.max(2, Math.round(rect.h * source.height)),
  };
}

/** The nearest even pixel. */
export function even(value: number): number {
  return Math.round(value / 2) * 2;
}

function evenDown(value: number): number {
  return Math.floor(value / 2) * 2;
}

function evenUp(value: number): number {
  return Math.ceil(value / 2) * 2;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
