import {
  CLIP_COMPOSITION_PLAN_VERSION,
  COMPOSITION_MOTION_VERSION,
  SCENE_CONTINUITY_EPSILON_SEC,
  assertCompositionSceneTextRender,
  interpolateCompositionCropTrack,
  sampleCompositionMotion,
  type ClipCompositionPlan,
  type ClipCompositionPlanResult,
  type CompositionBrollAvailability,
  type CompositionAudioSchedule,
  type CompositionLayer,
  type CompositionSourceVideoLayer,
  type CompositionNotice,
  type CompositionSceneTextRender,
  type CompositionVisualLayer,
  type CompositionMotionPlan,
  type CompositionMotionState,
  type CompositionActiveRange,
  type CompositionMediaOverlayPlaceholder,
  type CompositionMediaOverlayVisualLayer,
  type MediaOverlayAvailability,
  type MediaOverlayGeometry,
  compositionAssetRef,
  visualMediaKind,
} from "@narriflow/composition-plan";
import { animatedMediaUs, compositionUsFromSeconds } from "@narriflow/composition-plan/animated-image";
import { duckingGainMultiplierAt, type StudioMediaOverlay } from "@narriflow/validators";
import { LAYOUT_STATE_COPY } from "./layout/layout-menu-model";

/** Keeps planner layer order intact so the first source layer remains the
 * stable, clock-driving video and every later layer becomes a companion. */
export function orderedCompositionSourceLayers(
  layers: readonly (CompositionLayer | CompositionVisualLayer)[],
): CompositionSourceVideoLayer[] {
  return layers.filter(
    (layer): layer is CompositionSourceVideoLayer =>
      layer.kind === "source-video",
  );
}

export function plannedSceneTextPreview(
  render: CompositionSceneTextRender,
  canvas: { width: number; height: number },
  previewWidth: number,
) {
  assertCompositionSceneTextRender(render, canvas);
  if (!Number.isFinite(previewWidth) || previewWidth <= 0) {
    throw new Error("invalid_clip_composition_scene_text");
  }
  const scale = previewWidth / canvas.width;
  return {
    text: render.lines.join("\n"),
    fontSizePx: render.fontSizePx * scale,
    lineHeightPx: render.lineHeightPx * scale,
    maxWidthPx: render.maxWidthPx * scale,
  };
}

export function adoptCompositionMotion(
  motion: CompositionMotionPlan,
  editedTimeSec: number,
  reducedMotion: boolean,
) {
  if (motion.version !== COMPOSITION_MOTION_VERSION) {
    throw new Error("unsupported_composition_motion_version");
  }
  return sampleCompositionMotion(motion, editedTimeSec, { reducedMotion });
}

/** The CSS for one sampled Scene Block motion state: opacity, translate/scale including crop, and an inset clip. */
export function previewMotionStyle(
  motion: CompositionMotionState | null,
  canvas: { readonly width: number; readonly height: number } | null,
) {
  if (!motion || !canvas) return undefined;
  const cropScale = canvas.width / Math.max(1, motion.crop.width);
  const cropCenterX = motion.crop.x + motion.crop.width / 2;
  const cropCenterY = motion.crop.y + motion.crop.height / 2;
  const translateX = (motion.transform.translateX + canvas.width / 2 - cropCenterX) / canvas.width;
  const translateY = (motion.transform.translateY + canvas.height / 2 - cropCenterY) / canvas.height;
  const clipTop = (motion.clip.y / canvas.height) * 100;
  const clipRight = ((canvas.width - motion.clip.x - motion.clip.width) / canvas.width) * 100;
  const clipBottom = ((canvas.height - motion.clip.y - motion.clip.height) / canvas.height) * 100;
  const clipLeft = (motion.clip.x / canvas.width) * 100;
  return {
    opacity: motion.opacity,
    transform: `translate(${(translateX * 100).toFixed(3)}%, ${(translateY * 100).toFixed(3)}%) scale(${(motion.transform.scale * cropScale).toFixed(6)})`,
    transformOrigin: "center",
    clipPath: `inset(${clipTop.toFixed(3)}% ${clipRight.toFixed(3)}% ${clipBottom.toFixed(3)}% ${clipLeft.toFixed(3)}%)`,
  };
}

function rangeContains(
  range: { startSec: number; endSec: number },
  timeSec: number,
): boolean {
  return timeSec >= range.startSec && timeSec <= range.endSec;
}

function fadeEnvelopeAt(
  fades: {
    fadeIn: { startSec: number; endSec: number };
    fadeOut: { startSec: number; endSec: number };
  },
  timeSec: number,
): number {
  let gain = 1;
  const fadeInDuration = fades.fadeIn.endSec - fades.fadeIn.startSec;
  if (fadeInDuration > 0 && timeSec < fades.fadeIn.endSec) {
    gain = Math.min(
      gain,
      Math.max(0, Math.min(1, (timeSec - fades.fadeIn.startSec) / fadeInDuration)),
    );
  }
  const fadeOutDuration = fades.fadeOut.endSec - fades.fadeOut.startSec;
  if (fadeOutDuration > 0 && timeSec > fades.fadeOut.startSec) {
    gain = Math.min(
      gain,
      Math.max(0, Math.min(1, (fades.fadeOut.endSec - timeSec) / fadeOutDuration)),
    );
  }
  return gain;
}

export function plannedCompositionAudioState(
  schedule: CompositionAudioSchedule,
  editedTimeSec: number,
) {
  const timeSec = Math.max(0, editedTimeSec);
  const outputGain = fadeEnvelopeAt(schedule.outputFades, timeSec);
  const activeCensor = schedule.censors.find(
    (censor) => timeSec >= censor.startSec && timeSec < censor.endSec,
  );
  const sourceEnvelopeGain = activeCensor ? 0 : outputGain;
  const beep = activeCensor?.treatment === "beep"
    ? {
        frequencyHz: activeCensor.frequencyHz,
        volume:
          activeCensor.gain *
          outputGain *
          fadeEnvelopeAt(
            {
              fadeIn: {
                startSec: activeCensor.startSec,
                endSec: activeCensor.startSec + activeCensor.fadeInSec,
              },
              fadeOut: {
                startSec: activeCensor.endSec - activeCensor.fadeOutSec,
                endSec: activeCensor.endSec,
              },
            },
            timeSec,
          ),
      }
    : null;
  const plannedMusic: {
    id: string;
    sourceRef: string;
    timelineTimeSec: number;
    loop: true;
    volume: number;
  }[] = [];
  for (const music of schedule.music) {
    if (!rangeContains(music.activeRange, timeSec)) continue;
    let volume = music.gain;
    const fadeInDuration = music.fades.fadeIn.endSec - music.fades.fadeIn.startSec;
    if (fadeInDuration > 0 && timeSec < music.fades.fadeIn.endSec) {
      volume *= Math.max(
        0,
        Math.min(1, (timeSec - music.fades.fadeIn.startSec) / fadeInDuration),
      );
    }
    const fadeOutDuration =
      music.fades.fadeOut.endSec - music.fades.fadeOut.startSec;
    if (fadeOutDuration > 0 && timeSec > music.fades.fadeOut.startSec) {
      volume = Math.min(
        volume,
        music.gain *
          Math.max(
            0,
            Math.min(1, (music.fades.fadeOut.endSec - timeSec) / fadeOutDuration),
          ),
      );
    }
    if (music.ducking.enabled) {
      volume *= duckingGainMultiplierAt(timeSec, [...music.ducking.windows], {
        duckedGainFraction: music.ducking.duckedGainFraction,
        attackSec: music.ducking.attackSec,
        releaseSec: music.ducking.releaseSec,
      });
    }
    // The in-point plus time elapsed inside the block, wrapped over the track.
    const trackTimeSec =
      music.sourceStartSec + (timeSec - music.activeRange.startSec);
    plannedMusic.push({
      id: music.id,
      sourceRef: music.sourceRef,
      timelineTimeSec:
        music.sourceDurationSec && music.sourceDurationSec > 0
          ? trackTimeSec % music.sourceDurationSec
          : trackTimeSec,
      loop: true,
      volume: Math.max(0, Math.min(1, volume * outputGain)),
    });
  }
  const soundEffects = schedule.soundEffects
    .filter((effect) => rangeContains(effect.activeRange, timeSec))
    .map((effect) => ({
      id: effect.id,
      sourceRef: effect.sourceRef,
      localTimeSec: timeSec - effect.activeRange.startSec,
      volume: effect.gain * outputGain,
    }));
  const peakGainSum =
    sourceEnvelopeGain * schedule.source.gain +
    (beep?.volume ?? 0) +
    plannedMusic.reduce((sum, block) => sum + block.volume, 0) +
    soundEffects.reduce((sum, effect) => sum + effect.volume, 0);
  // The browser plays media elements and the oscillator through separate
  // output nodes, so it cannot share FFmpeg's final limiter. While a beep is
  // active, apply conservative shared headroom across every audible branch;
  // an isolated tone remains at its exact configured level.
  const mixGain = beep && peakGainSum > 0.95 ? 0.95 / peakGainSum : 1;
  return {
    scheduleFingerprint: schedule.fingerprint,
    mixGain,
    source: {
      muted: schedule.source.muted || !schedule.source.available,
      volume: schedule.source.gain * sourceEnvelopeGain * mixGain,
      outputGain,
      envelopeGain: sourceEnvelopeGain * mixGain,
    },
    beep: beep ? { ...beep, volume: beep.volume * mixGain } : null,
    music: plannedMusic.map((block) => ({ ...block, volume: block.volume * mixGain })),
    soundEffects: soundEffects.map((effect) => ({
      ...effect,
      volume: effect.volume * mixGain,
    })),
  };
}

export function manualBrollAvailabilityForPlan(input: {
  url: string | null;
  ref: string | null;
  window: { startSec: number; endSec: number } | null;
  mediaState: "missing" | "pending" | "available" | "failed";
}): CompositionBrollAvailability | undefined {
  if (!input.url) return undefined;
  if (input.mediaState === "failed" || !input.window || !input.ref) {
    return { state: "failed" };
  }
  if (input.mediaState !== "available") return { state: "pending" };
  return {
    state: "available",
    placements: [
      {
        id: "manual",
        ref: input.ref,
        startSec: input.window.startSec,
        endSec: input.window.endSec,
      },
    ],
  };
}

const COMPOSITION_NOTICE_COPY: Readonly<Record<string, string>> = {
  background_image_pending: "Checking background image…",
  background_image_unavailable:
    "Background image unavailable. Using the selected color.",
  layout_analyzing: LAYOUT_STATE_COPY.analyzing,
  layout_partial_coverage: LAYOUT_STATE_COPY.uncovered,
  layout_analysis_unavailable: LAYOUT_STATE_COPY.failed,
  layout_detection_unavailable: LAYOUT_STATE_COPY.failed,
  broll_asset_pending: "Checking B-roll media… Showing the base composition for now.",
  broll_asset_unavailable: "B-roll is unavailable. Showing the base composition.",
  logo_asset_pending: "Checking logo media…",
  logo_asset_unavailable: "Logo media is unavailable. Showing the rest of the composition.",
  music_asset_pending: "Checking music… The clip remains available without it.",
  music_asset_unavailable: "Music is unavailable. Playing the rest of the mix.",
  sound_effect_asset_pending:
    "Checking a sound effect… The clip remains available without it.",
  sound_effect_asset_unavailable:
    "A sound effect is unavailable. Playing the rest of the mix.",
	scene_asset_pending: "Checking the inserted Scene asset… Export is paused until it is available.",
	scene_asset_unavailable: "An inserted Scene asset is unavailable. Replace or remove this Scene before exporting.",
	scene_font_pending: "Checking the inserted Scene font… Export is paused until it is available.",
	scene_font_unavailable: "An inserted Scene font is unavailable. Replace the font or remove this Scene before exporting.",
  motion_graphic_unknown_template:
    "A motion graphic's template is no longer in the library. It isn't shown in the preview or the export.",
  motion_graphic_image_pending: "Loading a motion graphic's image… Its placeholder shows until then.",
  motion_graphic_image_unavailable:
    "A motion graphic's image is unavailable, so its placeholder shows. Upload the image again in the graphic's settings.",
  audio_only_background_unsupported:
    "Audiograms use the standard waveform background. Remove the background choice to clear this notice.",
};

function compositionNoticeAction(code: string): string {
  if (code.includes("background")) {
    return "Choose another background or turn it off.";
  }
  if (
    code.startsWith("broll_") ||
    code.startsWith("logo_") ||
    code.startsWith("music_") ||
    code.startsWith("sound_effect_")
  ) {
    return "Replace or remove the affected optional asset.";
  }
	if (code.startsWith("scene_")) return "Replace or remove the affected Scene reference.";
  if (code.startsWith("motion_graphic_image_")) return "Upload the image again, or remove it, in the graphic's settings.";
  if (code.startsWith("motion_graphic_")) return "Delete the graphic from the Graphics lane.";
  return "Choose another layout to clear this notice.";
}

export function compositionNoticeText(
  code: string | null | undefined,
  context?: { notice: CompositionNotice; layoutPreparing?: boolean },
): string | null {
  // The plan says only that there is no evidence; whether anything is coming is the clip's render state.
  const detail =
    code === "layout_analyzing" && context?.layoutPreparing === false
      ? LAYOUT_STATE_COPY.unprepared
      : code
        ? COMPOSITION_NOTICE_COPY[code] ?? null
        : null;
  if (!detail || !context) return detail;
  const scope = context.notice.sceneId
    ? `${context.notice.targetId}, scene ${context.notice.sceneId}`
    : context.notice.targetId;
  const action = context.notice.userActionPossible
    ? ` ${compositionNoticeAction(context.notice.code)}`
    : "";
  return `${scope} · ${detail}${action}`;
}

export function compositionNoticeTexts(
  notices: readonly CompositionNotice[],
  layoutPreparing?: boolean,
): string[] {
  return compositionNoticeEntries(notices, layoutPreparing).map((entry) => entry.text);
}

export function compositionNoticeEntries(
  notices: readonly CompositionNotice[],
  layoutPreparing?: boolean,
): Array<{ key: string; text: string }> {
  return notices.flatMap((notice) => {
    const text = compositionNoticeText(notice.code, { notice, layoutPreparing });
    return text
      ? [
          {
            key: [
              notice.code,
              notice.targetId,
              notice.sceneId ?? "target",
              notice.assetId ?? "composition",
            ].join(":"),
            text,
          },
        ]
      : [];
  });
}

export function compositionInvalidText(code: string): string {
  if (code === "text_scene_unfit") {
    return "This Scene has too much text for this format. Shorten the copy or choose another format before exporting.";
  }
  if (code === "plan_size_exceeded") {
    return "This composition is too complex to export. Remove some timed elements and try again.";
  }
  return "This composition is invalid for the selected format. Choose another format or adjust the layout before exporting.";
}

/** Durable evidence carries the original's full-resolution dimensions. The
 * browser proxy is already display-oriented with square pixels, so evidence
 * recorded in another orientation or pixel aspect (coded rotated or anamorphic
 * dimensions) is not used to plan; the proxy's own dimensions are. */
const DURABLE_ASPECT_TOLERANCE = 0.01;

export function plannedCompositionSourceDimensions(
  proxy: { width: number; height: number },
  durable: { sourceWidth: number; sourceHeight: number } | null,
): { width: number; height: number } {
  if (!durable || durable.sourceWidth <= 0 || durable.sourceHeight <= 0) {
    return proxy;
  }
  const aspectRatio =
    durable.sourceWidth / durable.sourceHeight / (proxy.width / proxy.height);
  return Math.abs(aspectRatio - 1) <= DURABLE_ASPECT_TOLERANCE
    ? { width: durable.sourceWidth, height: durable.sourceHeight }
    : proxy;
}

export function plannedCompositionFrameStyle(
  layer: Extract<CompositionLayer, { kind: "source-video" }>,
  canvas: { width: number; height: number },
) {
  return {
    position: "absolute" as const,
    left: `${(layer.destination.x / canvas.width) * 100}%`,
    top: `${(layer.destination.y / canvas.height) * 100}%`,
    width: `${(layer.destination.width / canvas.width) * 100}%`,
    height: `${(layer.destination.height / canvas.height) * 100}%`,
  };
}

/** Scales the plan's output-pixel mask into the rendered preview canvas. */
export function plannedCompositionMaskStyle(
  layer: Extract<CompositionLayer, { kind: "source-video" }>,
  canvas: { width: number; height: number },
  preview: { width: number; height: number },
) {
  if (!layer.mask) return {};
  const scale = Math.min(
    preview.width / canvas.width,
    preview.height / canvas.height,
  );
  return { borderRadius: `${layer.mask.radiusPx * scale}px` };
}

/** How the blur background's video fills the canvas: the export's
 * `scale=…:force_original_aspect_ratio=increase,crop=canvas`, which CSS
 * `object-fit: cover` at the centre reproduces. The video box is the canvas
 * itself, never a larger one, so Amount changes the blur and nothing else. */
export const BACKGROUND_BLUR_VIDEO_FIT = {
  objectFit: "cover",
  objectPosition: "50% 50%",
} as const;

/** The preview of a blur background: a layer over the cover-fit video (above)
 * that blurs what is behind it. The plan's sigma is scaled to the rendered
 * canvas. A backdrop blur keeps the video's edge pixels as FFmpeg's gblur
 * does, where a CSS `filter` on the video would fade to transparent at its
 * edge and tempt the caller to enlarge the video to hide that. Null when the
 * layer is not a blur or the preview has no measured width yet; the stage
 * shows black instead. */
export function plannedCompositionBackgroundBlurStyle(
  layer: Extract<CompositionLayer, { kind: "background" }>,
  canvas: { width: number; height: number },
  previewWidth: number,
) {
  if (layer.fill.kind !== "blur" || !Number.isFinite(previewWidth) || previewWidth <= 0) {
    return null;
  }
  const sigmaPx = (layer.fill.sigmaPx * previewWidth) / canvas.width;
  const filter = sigmaPx > 0 ? `blur(${sigmaPx}px)` : "none";
  return {
    position: "absolute" as const,
    inset: "0px",
    backdropFilter: filter,
    WebkitBackdropFilter: filter,
  };
}

export function plannedCompositionVideoStyle(
  layer: Extract<CompositionLayer, { kind: "source-video" }>,
  source: { width: number; height: number },
  destinationPixels: { width: number; height: number },
  visible: boolean,
  timeSec?: number,
) {
  const crop = interpolateCompositionCropTrack(
    layer.sourceCrop,
    layer.sourceCropTrack,
    timeSec ?? layer.sourceCropTrack?.[0]?.timeSec ?? 0,
  );
  const normalized = {
    x: crop.x / source.width,
    y: crop.y / source.height,
    width: crop.width / source.width,
    height: crop.height / source.height,
  };
  const width = destinationPixels.width / normalized.width;
  const height = destinationPixels.height / normalized.height;
  return {
    position: "absolute" as const,
    left: `${-normalized.x * width}px`,
    top: `${-normalized.y * height}px`,
    width: `${width}px`,
    height: `${height}px`,
    maxWidth: "none" as const,
    display: visible ? "block" : "none",
  };
}

function assertFiniteRect(
  rect: { x: number; y: number; width: number; height: number },
  bounds: { width: number; height: number },
  code: string,
): void {
  if (
    ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
    rect.x < 0 ||
    rect.y < 0 ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    rect.x + rect.width > bounds.width ||
    rect.y + rect.height > bounds.height
  ) {
    throw new Error(code);
  }
}

function assertLayerGeometry(
  layer: CompositionLayer,
  canvas: { width: number; height: number },
  source: { width: number; height: number },
): void {
  assertFiniteRect(
    layer.destination,
    canvas,
    "invalid_clip_composition_destination",
  );
  if (layer.kind === "source-video") {
    if (
      ![layer.sourceCrop.x, layer.sourceCrop.y, layer.sourceCrop.width, layer.sourceCrop.height]
        .every(Number.isFinite) ||
      layer.sourceCrop.x < 0 ||
      layer.sourceCrop.y < 0 ||
      layer.sourceCrop.width <= 0 ||
      layer.sourceCrop.height <= 0 ||
      layer.sourceCrop.x + layer.sourceCrop.width > source.width ||
      layer.sourceCrop.y + layer.sourceCrop.height > source.height
    ) {
      throw new Error("invalid_clip_composition_source_crop");
    }
  }
}

function assertVisualLayers(
  layers: readonly CompositionVisualLayer[],
  canvas: { width: number; height: number },
  durationSec: number,
): void {
  let previousZIndex = -Infinity;
  for (const layer of layers) {
    assertFiniteRect(
      layer.destination,
      canvas,
      "invalid_clip_composition_visual_destination",
    );
    if (
      !Number.isFinite(layer.activeRange.startSec) ||
      !Number.isFinite(layer.activeRange.endSec) ||
      layer.activeRange.startSec < 0 ||
      layer.activeRange.endSec <= layer.activeRange.startSec ||
      layer.activeRange.endSec >
        durationSec + SCENE_CONTINUITY_EPSILON_SEC ||
      layer.zIndex < previousZIndex
    ) {
      throw new Error("invalid_clip_composition_visual_layers");
    }
    previousZIndex = layer.zIndex;
  }
}

export function adoptCompositionPreview(
  plan: ClipCompositionPlan,
  targetId: string,
  editedTimeSec: number,
) {
  if (plan.version !== CLIP_COMPOSITION_PLAN_VERSION) {
    throw new Error("unsupported_clip_composition_plan_version");
  }
  const target = plan.targets.find((candidate) => candidate.id === targetId);
  if (!target) throw new Error("clip_composition_target_missing");
  if (
    !Number.isInteger(target.canvas.width) ||
    !Number.isInteger(target.canvas.height) ||
    target.canvas.width <= 0 ||
    target.canvas.height <= 0 ||
    target.canvas.width % target.canvas.divisibleBy !== 0 ||
    target.canvas.height % target.canvas.divisibleBy !== 0
  ) {
    throw new Error("invalid_clip_composition_canvas");
  }
  if (target.scenes.length === 0) {
    throw new Error("invalid_clip_composition_scenes");
  }
  assertVisualLayers(target.visualLayers, target.canvas, plan.editedDurationSec);
  let cursor = 0;
  for (const [index, candidate] of target.scenes.entries()) {
    if (
      Math.abs(candidate.startSec - cursor) >
        SCENE_CONTINUITY_EPSILON_SEC ||
      candidate.endSec <= candidate.startSec ||
      (index === target.scenes.length - 1 &&
        Math.abs(candidate.endSec - plan.editedDurationSec) >
          SCENE_CONTINUITY_EPSILON_SEC)
    ) {
      throw new Error("invalid_clip_composition_scenes");
    }
    for (const layer of candidate.layers) {
      assertLayerGeometry(layer, target.canvas, plan.source);
      if (
        (layer.kind === "source-video" || layer.kind === "audiogram") &&
        layer.sourceRef !== plan.source.ref
      ) {
        throw new Error("invalid_clip_composition_source_ref");
      }
    }
    cursor = candidate.endSec;
  }

  const time = Math.max(0, Math.min(editedTimeSec, plan.editedDurationSec));
  const scene = target.scenes.find(
    (candidate, index) =>
      time >= candidate.startSec &&
      (time < candidate.endSec ||
        (index === target.scenes.length - 1 &&
          time <= candidate.endSec + SCENE_CONTINUITY_EPSILON_SEC)),
  );
  if (!scene) throw new Error("clip_composition_scene_missing");
  const mainSource = scene.layers.find(
    (
      layer,
    ): layer is Extract<
      CompositionLayer,
      { kind: "source-video" | "audiogram" }
    > => layer.kind === "source-video" || layer.kind === "audiogram",
  );
  const insertedScene = scene.layers.some((layer) => layer.kind === "inserted-scene");
  if (!mainSource && !insertedScene) throw new Error("clip_composition_source_layer_missing");
  const visualLayers = target.visualLayers.filter(
    (layer) =>
      time >= layer.activeRange.startSec &&
      (time < layer.activeRange.endSec ||
        (Math.abs(layer.activeRange.endSec - plan.editedDurationSec) <=
          SCENE_CONTINUITY_EPSILON_SEC &&
          time <= layer.activeRange.endSec + SCENE_CONTINUITY_EPSILON_SEC)),
  );

  return {
    planVersion: plan.version,
    planFingerprint: plan.fingerprint,
    mainMediaKey: mainSource?.sourceRef ?? plan.source.ref,
    canvas: target.canvas,
    sceneId: scene.id,
    sceneStartSec: scene.startSec,
    sceneEndSec: scene.endSec,
    sourceRange: scene.sourceRange ?? null,
    /** The scene's layout and who chose it; null for an inserted scene. */
    layout: scene.layout ?? null,
    layers: [...scene.layers, ...visualLayers],
    notices: plan.notices.filter(
      (notice) =>
        notice.targetId === target.id &&
        (notice.sceneId === null || notice.sceneId === scene.id),
    ),
  };
}

export function adoptCompositionPreviewResult(
  result: ClipCompositionPlanResult | null,
  targetId: string,
  editedTimeSec: number,
) {
  if (!result) return null;
  if (result.status === "invalid") {
    throw new Error(`invalid_clip_composition_plan:${result.error.code}`);
  }
  return adoptCompositionPreview(result.plan, targetId, editedTimeSec);
}

// ─── Media Overlays (plan D4, "Preview (DOM), from the same numbers") ─────────────────────────────

/**
 * What the Studio knows about one visual file (the fields of `StudioVisualAsset` the preview reads).
 * Only overlay files carry `contentType`, `width`, `height` and `animated`; the URL resolver marks `accessFailed`.
 */
export interface MediaOverlayPreviewAsset {
  readonly id: string;
  readonly kind: "image" | "video";
  readonly fingerprint: string;
  readonly durationSec: number | null;
  readonly accessUrl: string | null;
  readonly missing: boolean;
  readonly thumbnailUrl?: string | null;
  readonly contentType?: string | null;
  readonly width?: number | null;
  readonly height?: number | null;
  readonly animated?: boolean;
  readonly accessFailed?: boolean;
}

const wholeSide = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

/** The ref the plan gives an overlay file's layer: one key, so the painter finds the file again. */
export function mediaOverlayAssetRef(asset: { id: string; fingerprint: string }): string {
  return compositionAssetRef("visual_asset", `${asset.id}:${asset.fingerprint}`);
}

/**
 * `assets.mediaOverlays` for the plan, keyed `<assetId>:<fingerprint>`. A file still waiting for its
 * URL is `available`: the layer paints its thumbnail until the URL arrives. A missing file keeps its
 * size, so its placeholder sits where the overlay would. Undefined when the clip has no overlay.
 */
export function mediaOverlayAvailabilityForPlan(
  overlays: readonly Pick<StudioMediaOverlay, "asset">[],
  assets: readonly MediaOverlayPreviewAsset[],
): Record<string, MediaOverlayAvailability> | undefined {
  if (overlays.length === 0) return undefined;
  const availability: Record<string, MediaOverlayAvailability> = {};
  for (const { asset: reference } of overlays) {
    const key = `${reference.id}:${reference.fingerprint}`;
    if (availability[key]) continue;
    const asset = assets.find((candidate) => candidate.id === reference.id && candidate.fingerprint === reference.fingerprint);
    if (!asset) {
      availability[key] = { state: "missing" };
      continue;
    }
    const size = wholeSide(asset.width) && wholeSide(asset.height) ? { width: asset.width, height: asset.height } : null;
    if (asset.missing || !size) {
      availability[key] = { state: "missing", ...size };
      continue;
    }
    availability[key] = {
      state: "available",
      ref: mediaOverlayAssetRef(asset),
      kind: visualMediaKind({ kind: asset.kind, contentType: asset.contentType ?? (asset.animated ? "image/gif" : "") }),
      width: size.width,
      height: size.height,
      durationSec: asset.durationSec,
    };
  }
  return availability;
}

export interface MediaOverlayPreviewBox {
  /** The cropped window as drawn, turned about its centre by `rotationDeg`; it clips the media. */
  readonly wrapper: { readonly left: number; readonly top: number; readonly width: number; readonly height: number; readonly rotationDeg: number };
  /** The whole picture inside the wrapper, offset so the crop window shows. */
  readonly media: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
}

/** The plan's geometry in preview px (`scale = previewWidth / canvas.width`). Never reads the document. */
export function mediaOverlayPreviewBox(geometry: MediaOverlayGeometry, scale: number): MediaOverlayPreviewBox {
  const { source, crop, size, box, rotationDeg } = geometry;
  const kx = size.width / crop.width;
  const ky = size.height / crop.height;
  return {
    wrapper: {
      left: (box.x + box.width / 2 - size.width / 2) * scale,
      top: (box.y + box.height / 2 - size.height / 2) * scale,
      width: size.width * scale,
      height: size.height * scale,
      rotationDeg,
    },
    media: {
      left: -crop.x * kx * scale,
      top: -crop.y * ky * scale,
      width: source.width * kx * scale,
      height: source.height * ky * scale,
    },
  };
}

/** A video slice's media time at composition time `timeSec`: the in-point plus the time into the slice. */
export function mediaOverlayMediaSec(layer: Pick<CompositionMediaOverlayVisualLayer, "sourceStartSec" | "activeRange">, timeSec: number): number {
  return layer.sourceStartSec + (timeSec - layer.activeRange.startSec);
}

/**
 * An animated slice's media time in integer microseconds, through the one conversion the export's
 * schedule uses. The player reduces it modulo the loop with `animatedFrameIndexAt`; nothing here does.
 */
export function mediaOverlayMediaUs(layer: Pick<CompositionMediaOverlayVisualLayer, "sourceStartSec" | "activeRange">, timeSec: number): number {
  return animatedMediaUs({
    sourceStartSec: layer.sourceStartSec,
    activeStartSec: layer.activeRange.startSec,
    compositionUs: compositionUsFromSeconds(timeSec),
  });
}

/** Slices this close to the playhead are mounted (a video preloads and seeks before it shows); the rest are not. */
export const MEDIA_OVERLAY_MOUNT_WINDOW_SEC = 1.5;

/** The rule `adoptCompositionPreview` applies to visual layers: half-open, closed at the clip's end. */
function activeAt(range: CompositionActiveRange, timeSec: number, editedDurationSec: number): boolean {
  return (
    timeSec >= range.startSec &&
    (timeSec < range.endSec ||
      (Math.abs(range.endSec - editedDurationSec) <= SCENE_CONTINUITY_EPSILON_SEC &&
        timeSec <= range.endSec + SCENE_CONTINUITY_EPSILON_SEC))
  );
}

const nearAt = (range: CompositionActiveRange, timeSec: number) =>
  timeSec >= range.startSec - MEDIA_OVERLAY_MOUNT_WINDOW_SEC && timeSec < range.endSec + MEDIA_OVERLAY_MOUNT_WINDOW_SEC;

export interface MediaOverlayPreviewSlice {
  readonly key: string;
  readonly layer: CompositionMediaOverlayVisualLayer;
  readonly active: boolean;
}

export interface MediaOverlayPreviewPlaceholder {
  readonly key: string;
  readonly overlayId: string;
  readonly geometry: MediaOverlayGeometry;
  readonly range: CompositionActiveRange;
  readonly active: boolean;
}

/**
 * What the preview mounts at `timeSec`: the plan's slices and placeholder slices within
 * `MEDIA_OVERLAY_MOUNT_WINDOW_SEC` of the playhead, in plan order, each marked active when it shows.
 */
export function mediaOverlayPreviewSlices(input: {
  readonly layers: readonly CompositionMediaOverlayVisualLayer[];
  readonly placeholders: readonly CompositionMediaOverlayPlaceholder[];
  readonly timeSec: number;
  readonly editedDurationSec: number;
}): { slices: MediaOverlayPreviewSlice[]; placeholders: MediaOverlayPreviewPlaceholder[] } {
  const { timeSec, editedDurationSec } = input;
  const slices = input.layers
    .filter((layer) => nearAt(layer.activeRange, timeSec))
    .map((layer) => ({ key: layer.id, layer, active: activeAt(layer.activeRange, timeSec, editedDurationSec) }));
  const placeholders = input.placeholders.flatMap((placeholder) =>
    placeholder.slices.flatMap((range, index) =>
      nearAt(range, timeSec)
        ? [{
            key: `placeholder:${placeholder.overlayId}:${placeholder.targetId}:${index}`,
            overlayId: placeholder.overlayId,
            geometry: placeholder.geometry,
            range,
            active: activeAt(range, timeSec, editedDurationSec),
          }]
        : [],
    ),
  );
  return { slices, placeholders };
}
