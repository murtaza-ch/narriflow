import {
  type ClipCompositionPlan,
  type CompositionCaptionVisualLayer,
  type CompositionCropKeyframe,
  type CompositionLogoVisualLayer,
  type CompositionMotionGraphicVisualLayer,
  type CompositionPictureCoversVisualLayer,
  type CompositionRect,
  type CompositionSourceVideoLayer,
  type CompositionTargetPlan,
  type CompositionTextVisualLayer,
  type CompositionVisualLayer,
  interpolateCompositionCropTrack,
} from "@narriflow/composition-plan";
import { type ClipCutPlan, EDITOR_PACKAGE_MAX_PIECES, EDITOR_PACKAGE_SOURCE_PAD_SEC, type FrameRate, timelineFrameRate } from "@narriflow/validators";
import { WorkflowFailure } from "@narriflow/services/workflow-attempt-contract";
import { packageFolderName } from "./names";

export type PieceKind = "text" | "graphic" | "caption" | "logo" | "fade";
export type PieceLayer =
  | CompositionTextVisualLayer
  | CompositionMotionGraphicVisualLayer
  | CompositionCaptionVisualLayer
  | CompositionLogoVisualLayer
  | CompositionPictureCoversVisualLayer;

/** One transparent layer file. The file has exactly `frames` frames and sits at `startFrame`. */
export interface EditorPackagePiece {
  readonly kind: PieceKind;
  readonly path: string;
  /** What the editor's timeline shows. */
  readonly name: string;
  /** Its track among the tracks of its kind, from 0, bottom first. */
  readonly track: number;
  readonly startFrame: number;
  readonly frames: number;
  /** The only visual layer the piece draws. A fade holds one window. */
  readonly layer: PieceLayer;
}

/** Where the source frame sits on the canvas: `x`, `y` is the centre of the whole frame, `scale` is canvas pixels per
 * source pixel, and `crop` is what is cut off each side, in percent of the source frame. */
export interface ShotPlacement {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
  readonly crop: { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number } | null;
}

/** One kept stretch of original footage behind one tile. */
export interface OriginalShot {
  readonly tile: number;
  readonly startFrame: number;
  readonly frames: number;
  /** The first frame it shows of `media/source.mp4`. */
  readonly sourceFrame: number;
  /** At least one; more when the crop moves. `frame` counts from the shot's first frame. */
  readonly placements: readonly (ShotPlacement & { readonly frame: number })[];
}

export interface SourceWindow {
  readonly startSec: number;
  readonly frames: number;
  readonly width: number;
  readonly height: number;
}

export interface EditorPackageAudio {
  readonly source: boolean;
  readonly dialogue: boolean;
  readonly music: boolean;
  readonly soundEffects: boolean;
}

/** Every file in the package and its place on the timeline. */
export interface EditorPackageManifest {
  readonly title: string;
  readonly folder: string;
  readonly canvas: { readonly width: number; readonly height: number };
  readonly frameRate: FrameRate;
  readonly frames: number;
  readonly source: SourceWindow;
  /** The source picture `originals` are measured in; `media/source.mp4` can be smaller. */
  readonly sourceSize: { readonly width: number; readonly height: number };
  readonly audio: EditorPackageAudio;
  readonly originals: readonly OriginalShot[];
  readonly pieces: readonly EditorPackagePiece[];
}

export const PICTURE_PATH = "media/picture.mp4";
export const SOURCE_PATH = "media/source.mp4";
export const DIALOGUE_PATH = "media/dialogue.wav";
export const MUSIC_PATH = "media/music.wav";
export const SFX_PATH = "media/sfx.wav";
export const SUBTITLES_PATH = "captions.srt";

/** Floating point must not push a time that is on a frame to the next one. */
const FRAME_EPSILON = 1e-6;
const LONGEST_SOURCE_EDGE = 1920;

const fpsOf = (rate: FrameRate) => rate.numerator / rate.denominator;

export function packageTarget(plan: ClipCompositionPlan, targetId: string): CompositionTargetPlan {
  const target = plan.targets.find((candidate) => candidate.id === targetId);
  if (!target) throw new Error("clip_composition_target_missing");
  return target;
}

/** `plan` with the target drawing only `layers`: the production compilers then draw one piece, or only the picture. */
export function planWithLayers(plan: ClipCompositionPlan, targetId: string, layers: readonly CompositionVisualLayer[]): ClipCompositionPlan {
  return { ...plan, targets: [{ ...packageTarget(plan, targetId), visualLayers: layers }] };
}

/** The layers `media/picture.mp4` keeps: those under every title that cannot be a flat overlay, or that a title covers.
 * Fades become pieces, but their layer stays without its windows: it also puts the picture on the clip's frame clock. */
export function pictureLayers(target: CompositionTargetPlan): CompositionVisualLayer[] {
  return target.visualLayers.flatMap((layer): CompositionVisualLayer[] =>
    layer.kind === "picture_covers" ? [{ ...layer, windows: [] }] : layer.kind === "picture_effects" || layer.kind === "media-overlay" ? [layer] : []);
}

/** The footage around the clip. It starts a whole number of frames before the clip, so both files take the same
 * source frames, and its longest edge is at most 1920. */
export function sourceWindow(input: {
  readonly clipStartSec: number;
  readonly clipEndSec: number;
  readonly sourceDurationSec: number | null;
  readonly source: { readonly width: number; readonly height: number };
  readonly frameRate: FrameRate;
}): SourceWindow {
  const fps = fpsOf(input.frameRate);
  const padFrames = Math.floor(Math.min(EDITOR_PACKAGE_SOURCE_PAD_SEC, input.clipStartSec) * fps + FRAME_EPSILON);
  const startSec = Math.max(0, input.clipStartSec - padFrames / fps);
  const paddedEnd = input.clipEndSec + EDITOR_PACKAGE_SOURCE_PAD_SEC;
  const endSec = Math.max(input.clipEndSec, input.sourceDurationSec === null ? paddedEnd : Math.min(input.sourceDurationSec, paddedEnd));
  const { width, height } = input.source;
  const scale = Math.min(1, LONGEST_SOURCE_EDGE / Math.max(width, height));
  const even = (value: number) => Math.max(2, 2 * Math.round((value * scale) / 2));
  return { startSec, frames: Math.max(1, Math.round((endSec - startSec) * fps)), width: even(width), height: even(height) };
}

/** Every span an ASS script draws in, in whole milliseconds. */
function assEvents(ass: string): { startMs: number; endMs: number }[] {
  const ms = (hours: string, minutes: string, seconds: string, hundredths: string) =>
    ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000 + Number(hundredths) * 10;
  return [...ass.matchAll(/^Dialogue: [^,]*,(\d+):(\d\d):(\d\d)\.(\d\d),(\d+):(\d\d):(\d\d)\.(\d\d),/gm)]
    .map((match) => ({ startMs: ms(match[1]!, match[2]!, match[3]!, match[4]!), endMs: ms(match[5]!, match[6]!, match[7]!, match[8]!) }))
    .filter((event) => event.endMs > event.startMs);
}

interface FrameRange { startFrame: number; endFrame: number }

/** The first frame at or after `sec`: the rule a script's events follow. */
function firstFrameAt(sec: number, fps: number, frames: number): number {
  return Math.min(frames, Math.max(0, Math.ceil(sec * fps - FRAME_EPSILON)));
}

/**
 * The frames each caption cue owns. Every frame the script draws belongs to exactly one cue: cues that follow each
 * other share a boundary frame's time, and a Scene Style draws past its cue, so the script's own events decide the
 * ends and the next cue's first frame cuts them.
 */
export function captionFrameRanges(cues: readonly CompositionCaptionVisualLayer[], ass: string, frameRate: FrameRate, frames: number): (FrameRange & { cue: CompositionCaptionVisualLayer })[] {
  const fps = fpsOf(frameRate);
  const frameAt = (sec: number) => firstFrameAt(sec, fps, frames);
  const events = assEvents(ass);
  const drawn: FrameRange[] = [];
  for (const range of events
    .map((event) => ({ startFrame: frameAt(event.startMs / 1000), endFrame: frameAt(event.endMs / 1000) }))
    .filter((range) => range.endFrame > range.startFrame)
    .sort((a, b) => a.startFrame - b.startFrame)) {
    const last = drawn.at(-1);
    if (last && range.startFrame <= last.endFrame) last.endFrame = Math.max(last.endFrame, range.endFrame);
    else drawn.push({ ...range });
  }
  // The script writes hundredths of a second, so its cue can start just before the plan's.
  const starts = cues.map((cue) => {
    const near = events.filter((event) => Math.abs(event.startMs / 1000 - cue.activeRange.startSec) <= 0.011).map((event) => event.startMs / 1000);
    return { cue, startFrame: frameAt(Math.min(cue.activeRange.startSec, ...near)) };
  });
  return drawn.flatMap((span) => {
    const inside = starts.filter(({ startFrame }) => startFrame >= span.startFrame && startFrame < span.endFrame);
    const owners = inside.length > 0 ? inside : starts.filter(({ startFrame }) => startFrame <= span.startFrame).slice(-1);
    if (owners.length === 0) throw new Error("editor_package_caption_without_cue");
    return owners.map(({ cue, startFrame }, index) => ({
      cue,
      startFrame: index === 0 ? span.startFrame : startFrame,
      endFrame: owners[index + 1]?.startFrame ?? span.endFrame,
    })).filter((range) => range.endFrame > range.startFrame);
  });
}

function rangeOf(layer: { readonly activeRange: { readonly startSec: number; readonly endSec: number } }, fps: number, frames: number): FrameRange {
  return {
    startFrame: Math.max(0, Math.floor(layer.activeRange.startSec * fps + FRAME_EPSILON)),
    endFrame: Math.min(frames, Math.ceil(layer.activeRange.endSec * fps - FRAME_EPSILON)),
  };
}

/** Tracks that keep paint order: an item goes above every earlier item it overlaps in time. */
export function packTracks(ranges: readonly FrameRange[]): number[] {
  const tracks: number[] = [];
  ranges.forEach((range, index) => {
    let track = 0;
    for (let earlier = 0; earlier < index; earlier++) {
      const other = ranges[earlier]!;
      if (other.startFrame < range.endFrame && range.startFrame < other.endFrame) track = Math.max(track, tracks[earlier]! + 1);
    }
    tracks.push(track);
  });
  return tracks;
}

const oneLine = (text: string) => [...text.replace(/\s+/g, " ").trim()].slice(0, 60).join("");
/** `big-number-classic` reads as "Big number classic". */
const labelOf = (id: string) => `${id.charAt(0).toUpperCase()}${id.slice(1).replaceAll("-", " ")}`;
const DIRECTORY = { text: "text", graphic: "graphics", caption: "captions", fade: "fades" } as const;

function packagePieces(target: CompositionTargetPlan, captionAss: string, frameRate: FrameRate, frames: number): EditorPackagePiece[] {
  const fps = fpsOf(frameRate);
  const pending: Record<PieceKind, (FrameRange & { name: string; layer: PieceLayer })[]> = { text: [], graphic: [], caption: [], logo: [], fade: [] };
  for (const layer of target.visualLayers) {
    switch (layer.kind) {
      case "text":
        // Exactly the frames that show it: a title does not move, so its piece holds one of them.
        pending.text.push({ startFrame: firstFrameAt(layer.activeRange.startSec, fps, frames), endFrame: firstFrameAt(layer.activeRange.endSec, fps, frames), name: oneLine(layer.value.text) || "Text", layer });
        break;
      case "motion_graphic":
        pending.graphic.push({ ...rangeOf(layer, fps, frames), name: labelOf(layer.value.templateId), layer });
        break;
      case "logo":
        pending.logo.push({ ...rangeOf(layer, fps, frames), name: "Logo", layer });
        break;
      case "picture_covers":
        for (const window of layer.windows) {
          const one = { ...layer, activeRange: { startSec: window.startSec, endSec: window.endSec }, windows: [window] };
          pending.fade.push({ ...rangeOf(one, fps, frames), name: labelOf(window.effect), layer: one });
        }
        break;
      // Cut by the script below.
      case "caption":
      // In `media/picture.mp4`.
      case "picture_effects":
      case "media-overlay":
        break;
      case "output-treatment":
        // A 1080p output without the mark draws nothing here.
        if (layer.watermark.enabled || layer.resolution !== "1080p") throw new Error("editor_package_output_treatment_unsupported");
        break;
      default:
        layer satisfies never;
        throw new Error("editor_package_layer_unsupported");
    }
  }
  const cues = target.visualLayers.filter((layer) => layer.kind === "caption");
  for (const { cue, ...range } of captionFrameRanges(cues, captionAss, frameRate, frames)) {
    pending.caption.push({ ...range, name: oneLine(cue.words.map((word) => word.text).join(" ")) || "Caption", layer: cue });
  }
  const pieces = (Object.keys(pending) as PieceKind[]).flatMap((kind) => {
    // A range past the last frame shows nothing in the video either.
    const ranges = pending[kind].filter((range) => range.endFrame > range.startFrame);
    const tracks = packTracks(ranges);
    return ranges.map((range, index): EditorPackagePiece => ({
      kind,
      path: kind === "logo" ? "media/logo.mov" : `media/${DIRECTORY[kind]}/${String(index + 1).padStart(3, "0")}.mov`,
      name: range.name,
      track: tracks[index]!,
      startFrame: range.startFrame,
      frames: range.endFrame - range.startFrame,
      layer: range.layer,
    }));
  });
  if (pieces.length > EDITOR_PACKAGE_MAX_PIECES) {
    throw new WorkflowFailure("editor_package_too_many_layers", "permanent", `The clip has ${pieces.length} titles, graphics and captions`);
  }
  return pieces;
}

function placementAt(layer: CompositionSourceVideoLayer, timeSec: number, source: { readonly width: number; readonly height: number }, canvas: { readonly width: number; readonly height: number }): ShotPlacement {
  const crop: CompositionRect = interpolateCompositionCropTrack(layer.sourceCrop, layer.sourceCropTrack, timeSec);
  const tile = layer.destination;
  const scale = Math.max(tile.width / crop.width, tile.height / crop.height);
  const centerX = crop.x + crop.width / 2;
  const centerY = crop.y + crop.height / 2;
  const shown = { width: tile.width / scale, height: tile.height / scale };
  const percent = (value: number, whole: number) => Math.min(100, Math.max(0, (100 * value) / whole));
  const fillsCanvas = tile.x <= 0 && tile.y <= 0 && tile.x + tile.width >= canvas.width && tile.y + tile.height >= canvas.height;
  return {
    scale,
    x: tile.x + tile.width / 2 + (source.width / 2 - centerX) * scale,
    y: tile.y + tile.height / 2 + (source.height / 2 - centerY) * scale,
    crop: fillsCanvas ? null : {
      left: percent(centerX - shown.width / 2, source.width),
      right: percent(source.width - centerX - shown.width / 2, source.width),
      top: percent(centerY - shown.height / 2, source.height),
      bottom: percent(source.height - centerY - shown.height / 2, source.height),
    },
  };
}

/** The original footage behind every tile, one shot per scene and kept stretch. Inserted scenes and B-roll have no
 * original here; the gap or the covered footage is what the clip really used. */
function originalShots(input: {
  readonly plan: ClipCompositionPlan;
  readonly target: CompositionTargetPlan;
  readonly cutPlan: ClipCutPlan;
  readonly window: SourceWindow;
  readonly frameRate: FrameRate;
  readonly frames: number;
}): OriginalShot[] {
  const { plan, target, window, frames } = input;
  const fps = fpsOf(input.frameRate);
  return target.scenes.flatMap((scene) => {
    // A clip without inserted scenes states no range: its timeline is the edited source. An inserted scene states null.
    const range = scene.sourceRange === undefined ? scene : scene.sourceRange;
    if (!range) return [];
    const layers = scene.layers.filter((layer) => layer.kind === "source-video");
    return input.cutPlan.segments.flatMap((segment) => {
      const editedEnd = segment.editedStartSec + segment.sourceEndSec - segment.sourceStartSec;
      const baseStart = Math.max(range.startSec, segment.editedStartSec);
      const baseEnd = Math.min(range.endSec, editedEnd);
      if (baseEnd <= baseStart) return [];
      // `sourceRange` counts edited seconds without the inserted scenes; the timeline counts with them.
      const inserted = scene.startSec - range.startSec;
      const startFrame = Math.round((baseStart + inserted) * fps);
      const sourceFrame = Math.round((segment.sourceStartSec + baseStart - segment.editedStartSec - window.startSec) * fps);
      const length = Math.min(Math.round((baseEnd + inserted) * fps), frames, startFrame + window.frames - sourceFrame) - startFrame;
      if (length <= 0) return [];
      return layers.map((layer): OriginalShot => {
        const keys = (layer.sourceCropTrack ?? []).map((key: CompositionCropKeyframe) => Math.round(key.timeSec * fps) - startFrame);
        const at = [...new Set([0, ...keys.filter((frame) => frame > 0 && frame < length - 1), length - 1])].sort((a, b) => a - b);
        const placements = at.map((frame) => ({ frame, ...placementAt(layer, (startFrame + frame) / fps, plan.source, target.canvas) }));
        const moves = placements.some((placement) => placement.scale !== placements[0]!.scale || placement.x !== placements[0]!.x || placement.y !== placements[0]!.y);
        return { tile: layer.tile.index, startFrame, frames: length, sourceFrame, placements: moves ? placements : placements.slice(0, 1) };
      });
    });
  });
}

export function buildEditorPackageManifest(input: {
  readonly plan: ClipCompositionPlan;
  readonly targetId: string;
  readonly title: string;
  readonly cutPlan: ClipCutPlan;
  readonly frameRate: FrameRate;
  /** The picture's length. The plan's length in frames until the picture is made, then its real count. */
  readonly frames: number;
  readonly source: SourceWindow;
  readonly audio: EditorPackageAudio;
  /** The script the captions burn from; empty without captions. */
  readonly captionAss: string;
}): EditorPackageManifest {
  const target = packageTarget(input.plan, input.targetId);
  if (target.kind !== "video") throw new WorkflowFailure("editor_package_unsupported_source", "permanent", "The clip has no picture");
  if (!timelineFrameRate(input.frameRate)) throw new WorkflowFailure("editor_package_unsupported_frame_rate", "permanent", `A timeline cannot run at ${input.frameRate.numerator}/${input.frameRate.denominator}`);
  return {
    title: input.title.trim() || "Narriflow clip",
    folder: packageFolderName(input.title),
    canvas: { width: target.canvas.width, height: target.canvas.height },
    frameRate: input.frameRate,
    frames: input.frames,
    source: input.source,
    sourceSize: { width: input.plan.source.width, height: input.plan.source.height },
    audio: input.audio,
    originals: originalShots({ plan: input.plan, target, cutPlan: input.cutPlan, window: input.source, frameRate: input.frameRate, frames: input.frames }),
    pieces: packagePieces(target, input.captionAss, input.frameRate, input.frames),
  };
}

/** Every media file the timeline names, and so every file that must exist, relative to the package folder. */
export function manifestMediaPaths(manifest: EditorPackageManifest): string[] {
  const { dialogue, music, soundEffects } = manifest.audio;
  return [
    PICTURE_PATH,
    SOURCE_PATH,
    ...(dialogue ? [DIALOGUE_PATH] : []),
    ...(music ? [MUSIC_PATH] : []),
    ...(soundEffects ? [SFX_PATH] : []),
    ...manifest.pieces.map((piece) => piece.path),
  ];
}
