import {
  type ClipAspectRatio,
  type ClipLayoutEvidence,
  type FitCropRatio,
  LAYOUT_KINDS,
  LAYOUT_TILE_COUNTS,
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
 * A scene's layout is `edit.layout ?? chooseSceneLayout(...)`. Given the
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

export interface FrameFaceOptions {
  /** Target face height as a fraction of the (zoomed) crop height. */
  readonly targetFaceFrac?: number;
  /** Zoom ceiling. */
  readonly maxZoom?: number;
  /** Where the face centre sits vertically within the crop (0 = top). */
  readonly headroomFrac?: number;
}

export interface FramedCrop {
  readonly cxNorm: number;
  readonly cyNorm: number;
  readonly zoom: number;
}

/**
 * Crop framing for one face: zoom toward a target on-screen face size (never
 * zooming out past the base crop, never past `maxZoom`), with the face centre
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
  if (!(face.h > 0) || !(baseCropHFrac > 0)) {
    return { cxNorm: face.cx, cyNorm: 0.5, zoom: 1 };
  }
  const zoom = Math.min(maxZoom, Math.max(1, targetFaceFrac / (face.h / baseCropHFrac)));
  // The crop centre sits `0.5 - headroomFrac` of a crop height below the face.
  const cyNorm = clamp(face.cy + ((0.5 - headroomFrac) * baseCropHFrac) / zoom, 0, 1);
  return { cxNorm: face.cx, cyNorm, zoom };
}

// ---------------------------------------------------------------------------
// Selector
// ---------------------------------------------------------------------------

/** A dominant speaker in a two-person scene gets a single-subject layout. */
export const LAYOUT_DOMINANT_MIN_SCENE_SEC = 5;
export const LAYOUT_DOMINANT_MIN_SPEECH_SHARE = 0.72;
export const LAYOUT_DOMINANT_MIN_FACE_RATIO = 1.35;

export type SceneLayoutClass =
  | "facecam-moving"
  | "facecam-static"
  | "group"
  | "four"
  | "three"
  | "two"
  | "one"
  | "graphics"
  | "footage";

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
  two: ["split", "gameplay", "screenshare", "fit", "fill"],
  group: ["fit", "fill"],
  one: ["fill", "fit"],
  graphics: ["fit", "fill"],
  footage: ["fill", "fit"],
};

/** What classifying a scene needs of its clip: the motion verdict and the source frame the tiles crop from. */
type LayoutEvidenceMotion = Pick<ClipLayoutEvidence, "contentMotion" | "sourceWidth" | "sourceHeight">;

/** Classifies a scene by what is on screen; the first matching rule wins. */
export function classifySceneForLayout(
  scene: LayoutEvidenceScene,
  evidence: LayoutEvidenceMotion,
): SceneLayoutClass {
  if (scene.facecam) {
    return evidence.contentMotion === "static" ? "facecam-static" : "facecam-moving";
  }
  const { subjects } = scene;
  if (scene.group || !subjectsFitTiles(subjects, { width: evidence.sourceWidth, height: evidence.sourceHeight })) {
    return "group";
  }
  if (subjects.length === 4) return "four";
  if (subjects.length === 3) return "three";
  if (subjects.length === 2) return hasDominantSpeaker(scene) ? "one" : "two";
  if (subjects.length === 1) return "one";
  return scene.content === "graphics" ? "graphics" : "footage";
}

/** The layout that gives each of 2, 3 or 4 subjects its own tile. */
const TILE_LAYOUT_FOR_COUNT: Partial<Record<number, "split" | "three" | "four">> = {
  2: "split",
  3: "three",
  4: "four",
};

/**
 * Whether every subject can get its own tile without a neighbour's face in
 * its crop. Each subject is framed exactly as `sceneLayoutTiles` frames it
 * (`framedTile`, for the real source) in the tile `tileSubjects` gives it;
 * the layout fits when no other subject's face box falls inside that crop.
 * Evidence stores a face's height only, so its width is taken as the same
 * number of pixels (detector boxes are close to square). One subject, or
 * more than four, has nothing to check here.
 */
function subjectsFitTiles(subjects: readonly LayoutEvidenceSubject[], source: Size): boolean {
  const kind = TILE_LAYOUT_FOR_COUNT[subjects.length];
  if (!kind) return true;
  const rects = sceneLayoutTileRects({
    kind,
    aspect: "9:16",
    canvas: TILE_GRID_CANVAS,
    source,
    fitCrop: "original",
  });
  const tiles = tileSubjects(kind, subjects);
  return tiles.every((owner, index) => {
    if (!owner) return true;
    const { sourceCrop } = framedTile(
      { index, destination: rects[index]!, cornerRadiusPx: 0 },
      source,
      owner,
    );
    return subjects.every(
      (other) => other === owner || !faceInCrop(other, sourceCrop, source),
    );
  });
}

/** Whether any of a subject's face box (centre ± half its size) lies inside a source crop. */
function faceInCrop(face: LayoutEvidenceSubject, crop: CompositionRect, source: Size): boolean {
  const halfHeight = face.h / 2;
  const halfWidth = (face.h * source.height) / source.width / 2;
  return (
    face.cx + halfWidth > crop.x / source.width &&
    face.cx - halfWidth < (crop.x + crop.width) / source.width &&
    face.cy + halfHeight > crop.y / source.height &&
    face.cy - halfHeight < (crop.y + crop.height) / source.height
  );
}

/** The 9:16 canvas on which Split, Three and Four tiles are defined. */
const TILE_GRID_CANVAS = { width: 1080, height: 1920 } as const;

/**
 * Which subject each tile of a multi-person layout frames: Split and Four
 * left to right; Three puts the primary on top and the others left to right
 * below. A tile without its own subject gets null (callers reuse the primary).
 */
function tileSubjects(
  kind: "split" | "three" | "four",
  subjects: readonly LayoutEvidenceSubject[],
): (LayoutEvidenceSubject | null)[] {
  const count = LAYOUT_TILE_COUNTS[kind];
  if (kind !== "three") {
    return Array.from({ length: count }, (_, index) => subjects[index] ?? null);
  }
  const primary = primarySubject(subjects);
  const others = subjects.filter((subject) => subject !== primary);
  return Array.from({ length: count }, (_, index) =>
    index === 0 ? primary : (others[index - 1] ?? null),
  );
}

function hasDominantSpeaker(scene: LayoutEvidenceScene): boolean {
  if (scene.endSec - scene.startSec < LAYOUT_DOMINANT_MIN_SCENE_SEC) return false;
  const [left, right] = scene.subjects;
  if (!left || !right) return false;
  const [top, other] = (left.speechShare ?? -1) >= (right.speechShare ?? -1) ? [left, right] : [right, left];
  return (
    top.speechShare !== null &&
    top.speechShare >= LAYOUT_DOMINANT_MIN_SPEECH_SHARE &&
    top.h > LAYOUT_DOMINANT_MIN_FACE_RATIO * other.h
  );
}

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
  const ranking = SCENE_LAYOUT_RANKINGS[classifySceneForLayout(scene, evidence)];
  const ordered = [...ranking, ...LAYOUT_KINDS.filter((kind) => !ranking.includes(kind))];
  // Preferences guarantee one offered layout; Fill is offered everywhere.
  return ordered.find((kind) => allowed.includes(kind) && offered.includes(kind)) ?? "fill";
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
  const first = tiles[0];
  if (!LAYOUT_CAPTION_SEAM[kind] || !first) return null;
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
 * - Split and Four take subjects left to right; Three puts the primary on
 *   top and the others left to right below. Missing subjects reuse the
 *   primary.
 * - ScreenShare and Gameplay frame tile 0 tight on the facecam (its rect
 *   when the clip has one, else the primary face); tile 1 is a centred cover
 *   crop of the whole frame, static.
 * - A tile with a manual crop shows it and does not track. AI-framed tiles
 *   follow their subject's track at a fixed zoom.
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
    const content = tileContent(input, index);
    if (content.show === "subject") {
      return framedTile(base, source, content.subject, content.tight ? TIGHT_FRAME : {});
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
  | { readonly show: "subject"; readonly subject: LayoutEvidenceSubject; readonly tight: boolean }
  | { readonly show: "rect"; readonly rect: NormalizedRect; readonly manual: boolean }
  | { readonly show: "centre"; readonly cx: number };

function tileContent(input: SceneLayoutTilesInput, index: number): TileContent {
  const manual = input.crops?.[index];
  if (manual) return { show: "rect", rect: manual, manual: true };
  const { scene } = input;
  const subjects = scene?.subjects ?? [];
  const primary = primarySubject(subjects);
  const framed = (subject: LayoutEvidenceSubject | null | undefined, tight = false): TileContent =>
    subject ? { show: "subject", subject, tight } : { show: "centre", cx: 0.5 };
  switch (input.kind) {
    case "fill":
      return framed(scene?.facecam ? null : primary);
    case "fit":
      return { show: "centre", cx: subjects.length > 0 ? mean(subjects.map((s) => s.cx)) : 0.5 };
    case "split":
    case "three":
    case "four":
      return framed(tileSubjects(input.kind, subjects)[index] ?? primary);
    case "screenshare":
    case "gameplay":
      if (index > 0) return { show: "centre", cx: 0.5 };
      if (scene?.facecam && input.facecam) {
        return { show: "rect", rect: input.facecam, manual: false };
      }
      return framed(primary, true);
  }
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
): SceneLayoutTile {
  const ratio = base.destination.width / base.destination.height;
  const baseCropHFrac = coverSize(source, ratio).height / source.height;
  const cropFor = (cx: number, cy: number) => {
    const framed = frameFaceInCrop({ cx, cy, h: subject.h }, baseCropHFrac, options);
    return coverCropAt(source, ratio, framed.cxNorm, framed.cyNorm, framed.zoom);
  };
  const track = subject.track.map((key) => ({ ...cropFor(key.cx, key.cy), timeSec: key.timeSec }));
  return {
    ...base,
    sourceCrop: cropFor(subject.cx, subject.cy),
    ...(track.length > 0 ? { sourceCropTrack: track } : {}),
    subjectId: subject.id,
    manualCrop: false,
  };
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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
