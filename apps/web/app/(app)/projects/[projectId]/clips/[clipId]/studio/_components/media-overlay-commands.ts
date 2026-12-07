import { mediaOverlayCenterAfterCrop } from "@narriflow/composition-plan";
import { MEDIA_OVERLAY_LIMITS, type StudioEdits, type StudioMediaOverlay, mostSimultaneousMediaOverlays } from "@narriflow/validators";

/**
 * Media Overlay edits (plan D4, §5.4) as pure functions of the Studio edits. Times are base edited
 * seconds, the Text Layer convention. Each command returns edits that parse with `studioEditsSchema`,
 * or a refusal and no change; the caller writes the result as one undo step.
 */

/** What a library tile already knows about its file: everything adding needs, and no URL. */
export interface AssetFacts {
  readonly id: string;
  readonly title: string;
  readonly fingerprint: string;
  readonly mediaKind: "image" | "animated-image" | "video";
  readonly contentType: string;
  readonly width: number;
  readonly height: number;
  /** A video's length or one animation loop; null for a still. */
  readonly durationSec: number | null;
  readonly thumbnailUrl: string | null;
}

/** Why an add or a retime changed nothing. */
export type MediaOverlayRefusal = "limit" | "simultaneous" | "too_short";

type Range = { startSec: number; endSec: number };

const MIN = MEDIA_OVERLAY_LIMITS.minDurationSec;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
/** Seconds kept to the microsecond, so float sums never leave 0.30000000000000004 in a document. */
const micro = (value: number) => Math.round(value * 1e6) / 1e6 || 0;
const hundredth = (value: number) => Math.round(value * 100) / 100 || 0;

/** The default length of a new overlay of this file (plan D4): image 2 s, animated image at least one loop, video its whole length. */
function defaultLengthSec(asset: Pick<AssetFacts, "mediaKind" | "durationSec">): number {
  switch (asset.mediaKind) {
    case "image":
      return MEDIA_OVERLAY_LIMITS.imageDefaultDurationSec;
    case "animated-image":
      return Math.max(MEDIA_OVERLAY_LIMITS.imageDefaultDurationSec, asset.durationSec ?? 0);
    case "video":
      return asset.durationSec ?? 0;
  }
}

/** Whether `range` would make more than four overlays show at one instant, next to every overlay but `exceptId`. */
function crowds(overlays: readonly StudioMediaOverlay[], range: Range, exceptId?: string): boolean {
  const others = overlays.filter((overlay) => overlay.id !== exceptId);
  return mostSimultaneousMediaOverlays([...others, range]) > MEDIA_OVERLAY_LIMITS.simultaneous;
}

function withOverlay(edits: StudioEdits, id: string, change: (overlay: StudioMediaOverlay) => StudioMediaOverlay): StudioEdits {
  if (!edits.mediaOverlays.some((overlay) => overlay.id === id)) return edits;
  return { ...edits, mediaOverlays: edits.mediaOverlays.map((overlay) => (overlay.id === id ? change(overlay) : overlay)) };
}

/**
 * A new overlay of `asset` starting at `atBaseSec`, centred, at scale 1, unrotated and uncropped, from
 * media time 0. Its length is the kind's default cut at the clip's end; a start nearer the end than
 * half a second moves back so the minimum fits. Refused: the 21st overlay (`limit`), a video under half
 * a second (`too_short`), a fifth overlay showing at one instant (`simultaneous`).
 */
export function addMediaOverlay(
  edits: StudioEdits,
  input: { asset: AssetFacts; atBaseSec: number; clipBaseDurationSec: number; newId: string },
): { edits: StudioEdits; overlayId: string } | { refused: MediaOverlayRefusal } {
  if (edits.mediaOverlays.length >= MEDIA_OVERLAY_LIMITS.count) return { refused: "limit" };
  const { asset } = input;
  const length = defaultLengthSec(asset);
  const clip = Math.max(0, input.clipBaseDurationSec);
  if (length < MIN || clip < MIN) return { refused: "too_short" };
  const startSec = micro(Math.min(clamp(Number.isFinite(input.atBaseSec) ? input.atBaseSec : 0, 0, clip), clip - MIN));
  const endSec = micro(Math.min(clip, startSec + length));
  if (crowds(edits.mediaOverlays, { startSec, endSec })) return { refused: "simultaneous" };
  const overlay: StudioMediaOverlay = {
    id: input.newId,
    asset: { kind: "visual_asset", id: asset.id, fingerprint: asset.fingerprint },
    startSec,
    endSec,
    sourceStartSec: 0,
    centerXPct: 50,
    centerYPct: 50,
    scale: 1,
    rotationDeg: 0,
    crop: { x: 0, y: 0, width: 1, height: 1 },
  };
  return { edits: { ...edits, mediaOverlays: [...edits.mediaOverlays, overlay] }, overlayId: overlay.id };
}

/** The overlay's centre set, each axis kept on the frame (0 to 100). */
export function moveMediaOverlay(edits: StudioEdits, id: string, center: { centerXPct: number; centerYPct: number }): StudioEdits {
  return withOverlay(edits, id, (overlay) => ({ ...overlay, centerXPct: clamp(center.centerXPct, 0, 100), centerYPct: clamp(center.centerYPct, 0, 100) }));
}

/** The overlay moved by `dxPct`, `dyPct` percent of the frame, rounded like a drag and kept on the frame. */
export function nudgeMediaOverlay(edits: StudioEdits, id: string, dxPct: number, dyPct: number): StudioEdits {
  const overlay = edits.mediaOverlays.find((candidate) => candidate.id === id);
  if (!overlay) return edits;
  return moveMediaOverlay(edits, id, { centerXPct: hundredth(overlay.centerXPct + dxPct), centerYPct: hundredth(overlay.centerYPct + dyPct) });
}

/** The overlay's scale, kept between 0.05 and 2 (1 fits the whole picture in the frame). */
export function scaleMediaOverlay(edits: StudioEdits, id: string, scale: number): StudioEdits {
  return withOverlay(edits, id, (overlay) => ({ ...overlay, scale: clamp(scale, MEDIA_OVERLAY_LIMITS.scaleMin, MEDIA_OVERLAY_LIMITS.scaleMax) }));
}

/** An angle as stored: rounded to 0.1° and turned into (-180, 180], so 190 is -170 and -180 is 180. */
export function normalizeRotationDeg(rotationDeg: number): number {
  if (!Number.isFinite(rotationDeg)) return 0;
  const turned = (((Math.round(rotationDeg * 10) / 10) % 360) + 360) % 360;
  const signed = Math.round((turned > 180 ? turned - 360 : turned) * 10) / 10 || 0;
  return signed === -180 ? 180 : signed;
}

export function rotateMediaOverlay(edits: StudioEdits, id: string, rotationDeg: number): StudioEdits {
  return withOverlay(edits, id, (overlay) => ({ ...overlay, rotationDeg: normalizeRotationDeg(rotationDeg) }));
}

type Crop = StudioMediaOverlay["crop"];

/** A crop inside the schema's bounds: each side at least 5% of the picture, the origin first, the extent inside the picture. */
export function clampMediaOverlayCrop(crop: Crop): Crop {
  const least = MEDIA_OVERLAY_LIMITS.cropMinFraction;
  const x = clamp(Number.isFinite(crop.x) ? crop.x : 0, 0, 1 - least);
  const y = clamp(Number.isFinite(crop.y) ? crop.y : 0, 0, 1 - least);
  return {
    x,
    y,
    width: clamp(Number.isFinite(crop.width) ? crop.width : 1, least, 1 - x),
    height: clamp(Number.isFinite(crop.height) ? crop.height : 1, least, 1 - y),
  };
}

/**
 * The overlay cropped to `crop` (clamped first), with its centre moved so what remains stays where it
 * was on the canvas (`mediaOverlayCenterAfterCrop`). That centre is clamped to the frame, so an overlay
 * already hanging far off the frame shifts by the clamped amount. Scale is unchanged.
 */
export function cropMediaOverlay(
  edits: StudioEdits,
  id: string,
  crop: Crop,
  sizes: { canvas: { width: number; height: number }; source: { width: number; height: number } },
): StudioEdits {
  return withOverlay(edits, id, (overlay) => {
    const to = clampMediaOverlayCrop(crop);
    const center = mediaOverlayCenterAfterCrop({
      canvas: sizes.canvas,
      source: sizes.source,
      centerXPct: overlay.centerXPct,
      centerYPct: overlay.centerYPct,
      scale: overlay.scale,
      rotationDeg: overlay.rotationDeg,
      from: overlay.crop,
      to,
    });
    return { ...overlay, crop: to, centerXPct: center.centerXPct, centerYPct: center.centerYPct };
  });
}

/** Which part of the block a timeline gesture moved. */
export type MediaOverlayEdge = "move" | "start" | "end";

/** The media time at `startSec` after the left edge moved by `deltaSec`: a still keeps 0, a video stops at 0, an animation wraps its loop. */
function sourceStartAfterStartEdge(overlay: StudioMediaOverlay, deltaSec: number, asset: Pick<AssetFacts, "mediaKind" | "durationSec">): number {
  switch (asset.mediaKind) {
    case "image":
      return 0;
    case "video":
      return micro(Math.max(0, overlay.sourceStartSec + deltaSec));
    case "animated-image": {
      const loop = asset.durationSec ?? 0;
      if (!(loop > 0)) return 0;
      const wrapped = micro((((overlay.sourceStartSec + deltaSec) % loop) + loop) % loop);
      return wrapped >= loop ? 0 : wrapped;
    }
  }
}

/**
 * The overlay after a timeline gesture: kept inside the clip and at least half a second long; refused
 * (`simultaneous`) when the new range would make five show at once. `sourceStartSec` follows the one
 * timing rule and is never passed in:
 * - `move` keeps the length and the media time; only `startSec` from `range` is read.
 * - `end` keeps the start; a video's end stops where its source runs out.
 * - `start` keeps the end and moves the media time with the edge, so the rest does not shift: a video's
 *   edge stops where its media time reaches 0, an animation wraps its loop, a still keeps 0.
 */
export function retimeMediaOverlay(
  edits: StudioEdits,
  id: string,
  range: Range,
  options: { edge: MediaOverlayEdge; asset: Pick<AssetFacts, "mediaKind" | "durationSec">; clipBaseDurationSec: number },
): { edits: StudioEdits } | { refused: "simultaneous" } {
  const overlay = edits.mediaOverlays.find((candidate) => candidate.id === id);
  if (!overlay) return { edits };
  const clip = Math.max(MIN, options.clipBaseDurationSec);
  const isVideo = options.asset.mediaKind === "video";
  // The longest a video can play from a media time: what is left of its source.
  const videoRoom = (sourceStartSec: number) => (isVideo && options.asset.durationSec !== null ? options.asset.durationSec - sourceStartSec : Number.POSITIVE_INFINITY);
  let next: StudioMediaOverlay;
  switch (options.edge) {
    case "move": {
      const length = clamp(overlay.endSec - overlay.startSec, MIN, Math.min(clip, Math.max(MIN, videoRoom(overlay.sourceStartSec))));
      const startSec = micro(clamp(range.startSec, 0, clip - length));
      next = { ...overlay, startSec, endSec: micro(startSec + length) };
      break;
    }
    case "end": {
      const startSec = clamp(overlay.startSec, 0, clip - MIN);
      const longest = Math.max(MIN, videoRoom(overlay.sourceStartSec));
      next = { ...overlay, startSec, endSec: micro(clamp(range.endSec, startSec + MIN, Math.min(clip, startSec + longest))) };
      break;
    }
    case "start": {
      const endSec = clamp(overlay.endSec, MIN, clip);
      let startSec = clamp(range.startSec, 0, endSec - MIN);
      // A video cannot show media before its first frame: the edge stops where the media time is 0.
      if (isVideo) startSec = Math.max(startSec, overlay.startSec - overlay.sourceStartSec);
      startSec = micro(startSec);
      const sourceStartSec = sourceStartAfterStartEdge(overlay, startSec - overlay.startSec, options.asset);
      next = { ...overlay, startSec, endSec: micro(endSec), sourceStartSec };
      break;
    }
  }
  if (crowds(edits.mediaOverlays, next, id)) return { refused: "simultaneous" };
  return { edits: withOverlay(edits, id, () => next) };
}

export function removeMediaOverlay(edits: StudioEdits, id: string): StudioEdits {
  return removeMediaOverlays(edits, [id]);
}

export function removeMediaOverlays(edits: StudioEdits, ids: readonly string[]): StudioEdits {
  const gone = new Set(ids);
  if (!edits.mediaOverlays.some((overlay) => gone.has(overlay.id))) return edits;
  return { ...edits, mediaOverlays: edits.mediaOverlays.filter((overlay) => !gone.has(overlay.id)) };
}

/** The toast a refused add or retime shows (plan §5.4). */
export function mediaOverlayRefusalToast(refusal: MediaOverlayRefusal): { title: string; description: string } {
  switch (refusal) {
    case "limit":
      return { title: `This clip has ${MEDIA_OVERLAY_LIMITS.count} overlays`, description: "Remove one to add another." };
    case "simultaneous":
      return { title: "Too many overlays at once", description: `Up to ${MEDIA_OVERLAY_LIMITS.simultaneous} can show at the same time. Move the playhead or shorten one.` };
    case "too_short":
      return { title: "This video is too short", description: "An overlay needs at least half a second of video." };
  }
}
