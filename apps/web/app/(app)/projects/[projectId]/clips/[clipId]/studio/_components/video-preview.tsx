"use client";

import { type ReactNode, useRef, useState, useCallback, useEffect, useMemo, useLayoutEffect } from "react";
import { Box, Flex, Menu, Portal, Text } from "@chakra-ui/react";
import { Spinner } from "@narriflow/ui/components/spinner";
import watermarkBadge from "@narriflow/composition-plan/watermark-badge.png";
import {
  captionSceneCutRanges,
  compositionAssetRef,
  insertedSceneRanges,
  interpolateCompositionCropTrack,
  planClipComposition,
  type CompositionBackgroundLayer,
  type CompositionBrollVideoLayer,
  type CompositionBrollImageLayer,
  type CompositionCaptionVisualLayer,
  type CompositionLogoVisualLayer,
  type CompositionOutputTreatmentVisualLayer,
  type CompositionTextVisualLayer,
  type CompositionMotionGraphicVisualLayer,
  type CompositionInsertedSceneLayer,
  type CompositionAssetAvailability,
  type CompositionActiveRange,
  type CompositionMediaOverlayVisualLayer,
  type CompositionPictureCoversVisualLayer,
  type CompositionPictureEffectsVisualLayer,
  type CompositionSeam,
  type CompositionRect,
  visualMediaKind,
} from "@narriflow/composition-plan";
import { animatedMediaUs, compositionUsFromSeconds } from "@narriflow/composition-plan/animated-image";
import { AnimatedImageCanvas } from "@/lib/animated-image/animated-image-canvas";
import {
  Smartphone,
  Square,
  Monitor,
  RectangleVertical,
  Check,
  ChevronDown,
  AlertTriangle,
  RotateCcw,
} from "lucide-react";
import {
  clipAspectRatioOptions,
  editedToSource,
  isClipLayoutEvidenceFailure,
  resolveEffectiveLogoSettings,
  type LogoCenter,
  type LogoPosition,
} from "@narriflow/validators";
import { useStudio } from "./studio-shell";
import { fetchAudioPlayback, useAudioApi } from "./tool-panels/audio-library";
import type { AspectRatio, StudioSceneFont } from "./studio-shell";
import { BackgroundMenu } from "./layout/background-menu";
import { LayoutMenu } from "./layout/layout-menu";
import { PREVIEW_TOOLBAR_MENU, PREVIEW_TOOLBAR_MENU_ITEM, PREVIEW_TOOLBAR_PILL } from "./preview-toolbar";
import { layoutEvidenceStatusFromNotices, layoutSceneAt, layoutTrackScenes, type LayoutEvidenceStatus, type LayoutTrack } from "./layout/layout-menu-model";
import { useClockSelection } from "./clock-selection";
import { type PlaybackClock, usePlaybackTime } from "./playback-clock";
import { STUDIO_DECK_ATTRIBUTE } from "./studio-editing-session-media-browser";
import { TileSelection } from "./layout/tile-selection";
import {
  sceneFontPreviewFamily,
  systemSceneFontPreviewFamily,
} from "./scene-fonts";
import { InteractiveCaptionOverlay } from "./interactive-caption-overlay";
import { HeldCueEmojis } from "./emoji/held-cue-emojis";
import { emojiFollowingCue } from "./emoji/held-cue-boxes";
import { InteractiveSceneOverlay } from "./interactive-scene-overlay";
import { classicCaptionLayerOf } from "./caption-cue-at";
import { StudioTextLayers } from "./studio-text-layers";
import { motionGraphicImageAvailability } from "./motion-graphic-images";
import { StudioMotionGraphics } from "./motion-graphic-layer";
import { type MediaOverlayFile, StudioMediaOverlays } from "./media-overlay-layer";
import { StudioMediaOverlayCanvas, useUnreachableOverlaySlices } from "./media-overlay-canvas";
import { PREVIEW_Z } from "./preview-stacking";
import { PictureEffectCovers, PictureEffectStage, usePictureEffectPainter } from "./picture-effect-painter";
import { compilePictureEffects } from "./picture-effects-preview";
import { MusicPreviewTrack } from "./music-preview-track";
import { SfxPreviewTrack } from "./sfx-preview-track";
import { CensorBeepPreviewTrack } from "./censor-beep-preview-track";
import { SplitSecondaryTile, type SplitSecondaryTileCropRect } from "./split-secondary-tile";
import type { NormalizedCropRect } from "./normalized-crop";
import {
  brollPreviewLocalTime,
  manualBrollPreviewWindow,
  type ManualBrollPreviewWindow,
} from "./broll-preview";
import {
  adoptCompositionPreviewResult,
  adoptCompositionMotion,
  previewMotionStyle,
  BACKGROUND_BLUR_VIDEO_FIT,
  compositionInvalidText,
  compositionNoticeEntries,
  manualBrollAvailabilityForPlan,
  mediaOverlayAssetRef,
  mediaOverlayAvailabilityForPlan,
  type MediaOverlayPreviewAsset,
  orderedCompositionSourceLayers,
  plannedCompositionFrameStyle,
  plannedCompositionMaskStyle,
  plannedCompositionAudioState,
  plannedCompositionBackgroundBlurStyle,
  plannedCompositionSourceDimensions,
  plannedCompositionVideoStyle,
  plannedSceneTextPreview,
} from "./composition-preview-adapter";
import {
  adoptResolvedAudioAssets,
  reconcileSelectedAudioAssets,
  type PreviewAudioAssetResolutionMap,
} from "./preview-audio-asset-resolution";
import {
  applyCompositionDocumentQaFixture,
  applyCompositionPlanQaFixture,
} from "./composition-plan-qa-fixture";

/** After this long with no metadata yet, hint that the source is just large. */
const SLOW_LOAD_HINT_MS = 10_000;

/** Absolute-position styles for the 3x3 `LogoPosition` grid, mirroring
 *  logo placement in the composition FFmpeg adapter (left/right/center-x,
 *  top/bottom/center-y) so preview placement matches burn-in. The margins
 *  are in preview pixels: the plan's side and top/bottom insets, scaled.
 *  A free `center` wins, as in the adapter: the logo's centre sits at that
 *  percent of the frame. */
function logoPositionStyle(
  position: LogoPosition,
  center: LogoCenter | null,
  marginX: number,
  marginY: number,
): React.CSSProperties {
  if (center) {
    return {
      position: "absolute",
      left: `${center.xPct}%`,
      top: `${center.yPct}%`,
      transform: "translate(-50%, -50%)",
    };
  }
  // Mirror the FFmpeg adapter's logoOverlayPosition split("-") parsing.
  // "center" alone has no second segment, so it falls through both branches to the
  // centered default — matching the worker exactly.
  const [vertical, horizontal] = position.split("-");
  const style: React.CSSProperties = { position: "absolute" };
  let translateX = "0";
  let translateY = "0";

  if (horizontal === "left") style.left = `${marginX}px`;
  else if (horizontal === "right") style.right = `${marginX}px`;
  else {
    style.left = "50%";
    translateX = "-50%";
  }

  if (vertical === "top") style.top = `${marginY}px`;
  else if (vertical === "bot") style.bottom = `${marginY}px`;
  else {
    style.top = "50%";
    translateY = "-50%";
  }

  style.transform = `translate(${translateX}, ${translateY})`;
  return style;
}

// ─── Aspect ratio helpers ─────────────────────────────────────────────────────

const ASPECT_RATIO_CONFIG: Record<AspectRatio, { w: number; h: number; icon: React.ReactNode; label: string; name: string }> = {
  "9:16": { w: 9, h: 16, icon: <Smartphone size={15} />, label: "9:16", name: "Vertical" },
  "1:1":  { w: 1, h: 1,  icon: <Square size={15} />,     label: "1:1", name: "Square" },
  "16:9": { w: 16, h: 9, icon: <Monitor size={15} />,    label: "16:9", name: "Landscape" },
  "4:5":  { w: 4,  h: 5, icon: <RectangleVertical size={15} />, label: "4:5", name: "Portrait" },
};

function explicitCropVideoStyle(
  crop: NormalizedCropRect | null,
  tileWidthPx: number,
  tileHeightPx: number,
  visible: boolean,
): React.CSSProperties | null {
  if (
    !crop ||
    crop.w <= 0 ||
    crop.h <= 0 ||
    tileWidthPx <= 0 ||
    tileHeightPx <= 0
  ) {
    return null;
  }
  const width = tileWidthPx / crop.w;
  const height = tileHeightPx / crop.h;
  return {
    position: "absolute",
    left: `${-crop.x * width}px`,
    top: `${-crop.y * height}px`,
    width: `${width}px`,
    height: `${height}px`,
    maxWidth: "none",
    display: visible ? "block" : "none",
  };
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

function BrollPreviewLayer({
  src,
  poster,
  window,
  currentTime,
  isPlaying,
  onDuration,
  onAvailabilityChange,
}: {
  src: string;
  poster: string | null;
  window: ManualBrollPreviewWindow;
  currentTime: number;
  isPlaying: boolean;
  onDuration: (durationSec: number) => void;
  onAvailabilityChange: (state: "available" | "failed") => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const localTime = brollPreviewLocalTime(currentTime, window);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      const bounded = Math.min(
        Math.max(0, localTime),
        Math.max(0, video.duration - 0.05),
      );
      if (Math.abs(video.currentTime - bounded) > 0.16) {
        video.currentTime = bounded;
      }
    }
    if (isPlaying) {
      void video.play().catch(() => {
        // The poster remains visible if the remote preview cannot autoplay.
      });
    } else {
      video.pause();
    }
  }, [isPlaying, localTime]);

  return (
    <Box
      position="absolute"
      inset="0"
      zIndex={PREVIEW_Z.videoBroll}
      bg="black"
      pointerEvents="none"
      aria-label="B-roll preview"
    >
      {/* Decorative cutaway: spoken captions remain in the interactive
          overlay above this layer, so this video intentionally has no track. */}
      <video
        ref={ref}
        src={src}
        poster={poster ?? undefined}
        muted
        playsInline
        preload="metadata"
        onLoadedMetadata={(event) => {
          onAvailabilityChange("available");
          const durationSec = event.currentTarget.duration;
          if (Number.isFinite(durationSec) && durationSec > 0) {
            onDuration(durationSec);
          }
          event.currentTarget.currentTime = Math.min(
            localTime,
            Math.max(0, durationSec - 0.05),
          );
        }}
        onError={() => onAvailabilityChange("failed")}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          display: "block",
        }}
      />
      <Flex
        position="absolute"
        top="8px"
        left="8px"
        align="center"
        gap="5px"
        px="7px"
        h="20px"
        borderRadius="l1"
        bg="studio.surface/88"
        borderWidth="1px"
        borderColor="studio.borderStrong"
        color="studio.accentFg"
        textStyle="eyebrow"
        fontSize="9px"
      >
        B-roll · {(window.endSec - window.startSec).toFixed(1)}s
      </Flex>
    </Box>
  );
}

// ─── Playhead readers ─────────────────────────────────────────────────────────

const isStandbyDeck = (video: HTMLVideoElement): boolean => video.getAttribute(STUDIO_DECK_ATTRIBUTE) === "standby";

/**
 * Renders `children` with the playhead. Only this subtree re-renders on a clock tick, so the layers that follow the
 * playhead continuously (captions, overlays, the cutaway) do not re-render the whole preview with them (P0 §4).
 */
function AtPlayhead({ clock, children }: { clock: PlaybackClock; children: (timeSec: number) => ReactNode }) {
  const timeSec = usePlaybackTime(clock);
  return <>{children(timeSec)}</>;
}

/** Hands the planned source-audio envelope (output fades, censors) to the session's media gain. */
function SourceAudioEnvelope({
  clock,
  schedule,
  setGain,
}: {
  clock: PlaybackClock;
  schedule: Parameters<typeof plannedCompositionAudioState>[0] | null;
  setGain: (gain: number) => void;
}) {
  const select = useCallback(
    (timeSec: number) => (schedule ? plannedCompositionAudioState(schedule, timeSec).source.envelopeGain : 1),
    [schedule],
  );
  const gain = useClockSelection(clock, select);
  useEffect(() => {
    setGain(gain);
  }, [gain, setGain]);
  useEffect(() => () => setGain(1), [setGain]);
  return null;
}

type CompositionPreview = ReturnType<typeof adoptCompositionPreviewResult>;

const sameItems = <T,>(left: readonly T[], right: readonly T[]): boolean =>
  left.length === right.length && left.every((item, index) => item === right[index]);

/** The preview changes only where the scene or the set of active layers changes, never within one. */
function sameCompositionPreview(left: CompositionPreview, right: CompositionPreview): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.sceneId === right.sceneId &&
    left.canvas === right.canvas &&
    left.planFingerprint === right.planFingerprint &&
    sameItems(left.layers, right.layers) &&
    sameItems(left.notices, right.notices)
  );
}

const sameRects = (left: readonly CompositionRect[], right: readonly CompositionRect[]): boolean =>
  left.length === right.length &&
  left.every((rect, index) => {
    const other = right[index]!;
    return rect === other || (rect.x === other.x && rect.y === other.y && rect.width === other.width && rect.height === other.height);
  });

/** An inserted Scene Block over the footage: its entrance and exit motion, animated image and video follow the playhead. */
function InsertedScenePreview({
  clock,
  scene,
  sceneStartSec,
  canvas,
  asset,
  animated,
  font,
  text,
  isPlaying,
  reducedMotion,
}: {
  clock: PlaybackClock;
  scene: CompositionInsertedSceneLayer;
  sceneStartSec: number;
  canvas: { readonly width: number; readonly height: number };
  asset: MediaOverlayPreviewAsset | null;
  animated: boolean;
  font: StudioSceneFont | null;
  text: ReturnType<typeof plannedSceneTextPreview> | null;
  isPlaying: boolean;
  reducedMotion: boolean;
}) {
  const currentTime = usePlaybackTime(clock);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const motionStyle = previewMotionStyle(
    scene.motion ? adoptCompositionMotion(scene.motion, currentTime, reducedMotion) : null,
    canvas,
  );
  useEffect(() => {
    const node = videoRef.current;
    const content = scene.content;
    if (!node || content.kind !== "video") return;
    const localSec = Math.max(0, currentTime - sceneStartSec);
    const desiredSec = Math.min(content.sourceEndSec, content.sourceStartSec + localSec);
    if (Number.isFinite(node.duration) && Math.abs(node.currentTime - desiredSec) > 0.25) {
      node.currentTime = desiredSec;
    }
    node.volume = content.volume / 100;
    node.muted = content.muted;
    if (isPlaying) {
      void node.play().catch(() => undefined);
    } else {
      node.pause();
    }
  }, [currentTime, isPlaying, scene, sceneStartSec]);
  const content = scene.content;
  return (
    <Flex position="absolute" inset="0" zIndex={PREVIEW_Z.insertedScene} align="center" justify="center" overflow="hidden" bg={content.kind === "color" ? content.color : content.backgroundColor} style={motionStyle}>
      {content.kind === "text" ? (
        text ? (
          <Text maxW={`${text.maxWidthPx}px`} textAlign="center" whiteSpace="pre" fontFamily={font ? sceneFontPreviewFamily(font) : systemSceneFontPreviewFamily(content.fontFamily)} fontSize={`${text.fontSizePx}px`} fontWeight={font?.weight ?? 700} fontStyle={font?.style.toLowerCase().includes("italic") ? "italic" : "normal"} lineHeight={`${text.lineHeightPx}px`} color={content.color}>{text.text}</Text>
        ) : null
      ) : content.kind === "image" && animated && asset ? (
        <AnimatedImageCanvas
          assetKey={`${asset.id}:${asset.fingerprint}`}
          url={asset.accessUrl}
          mediaUs={animatedMediaUs({ sourceStartSec: 0, activeStartSec: sceneStartSec, compositionUs: compositionUsFromSeconds(currentTime) })}
          fallbackUrl={asset.thumbnailUrl ?? null}
          objectFit={content.fit}
          style={{ width: "100%", height: "100%" }}
        />
      ) : content.kind === "image" && asset?.accessUrl ? (
        <img src={asset.accessUrl} alt="" style={{ width: "100%", height: "100%", objectFit: content.fit }} />
      ) : content.kind === "video" && asset?.accessUrl ? (
        <Box width="full" height="full">
          <video ref={videoRef} src={asset.accessUrl} muted={content.muted} autoPlay playsInline style={{ width: "100%", height: "100%", objectFit: content.fit }} />
        </Box>
      ) : null}
    </Flex>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

/** A soft-fill action on the preview placeholder card. It grows with its label
 *  (min height, not a fixed one) so a wrapped label or a larger browser font
 *  never spills out of the control. */
const PLACEHOLDER_ACTION_STYLE = {
  align: "center",
  justify: "center",
  gap: "1.5",
  maxW: "full",
  minH: "32px",
  px: "3",
  py: "1.5",
  borderRadius: "l2",
  bg: "studio.raised",
  color: "studio.fg",
  fontSize: "12px",
  fontWeight: "500",
  lineHeight: "1.3",
  textAlign: "center",
  cursor: "pointer",
  transition: "background 120ms ease",
  _hover: { bg: "studio.borderStrong" },
  _focusVisible: { outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" },
} as const;

const NO_CAPTION_LAYERS: readonly CompositionCaptionVisualLayer[] = [];
const NO_INSERTED_SCENES: readonly CompositionActiveRange[] = [];
const NO_SEAMS: readonly CompositionSeam[] = [];

export function VideoPreview() {
  const prefersReducedMotion = usePrefersReducedMotion();
  const {
    editorDocument,
    clipInfo,
    aspectRatio, setAspectRatio,
    reportLayoutTrack,
    studioEdits,
    mediaDeckRefs,
    playbackClock,
    displayClock,
    setSourceAudioEnvelope,
    sourcePurged,
    reloadPlayback,
    activeVideoUrl,
    activeOffsetSec,
    brollUrl,
    brollPreviewAsset,
    visualAssets,
		sceneFonts,
    setBrollPreviewAsset,
    editedTimeMap,
    compositeToBaseEdited,
    deselectCaption,
    deselectTextLayer,
    selectedMotionGraphicId,
    deselectMotionGraphic,
    isPlaying,
    duration,
    brandLogo,
    layoutEvidence,
    layoutPreparing,
    reportCompositionPlanStatus,
    reportCaptionLayers,
    compositionPlanQaFixture,
    retryMediaAccess,
    selectedMediaOverlayId,
    selectMediaOverlay,
  } = useStudio("editorDocument", "clipInfo", "aspectRatio", "setAspectRatio", "reportLayoutTrack", "studioEdits", "mediaDeckRefs", "playbackClock", "displayClock", "setSourceAudioEnvelope", "sourcePurged", "reloadPlayback", "activeVideoUrl", "activeOffsetSec", "brollUrl", "brollPreviewAsset", "visualAssets", "sceneFonts", "setBrollPreviewAsset", "editedTimeMap", "compositeToBaseEdited", "deselectCaption", "deselectTextLayer", "selectedMotionGraphicId", "deselectMotionGraphic", "isPlaying", "duration", "brandLogo", "layoutEvidence", "layoutPreparing", "reportCompositionPlanStatus", "reportCaptionLayers", "compositionPlanQaFixture", "retryMediaAccess", "selectedMediaOverlayId", "selectMediaOverlay");
  const audioApi = useAudioApi();
  const { unreachable: unreachableOverlays, report: reportUnreachableOverlay } = useUnreachableOverlaySlices();
  const previewEditorDocument = useMemo(
    () => applyCompositionDocumentQaFixture(editorDocument, compositionPlanQaFixture),
    [compositionPlanQaFixture, editorDocument],
  );

  // Effective logo settings for THIS clip — studioEdits.logo overrides
  // merged over the project brand snapshot's defaults, via the exact same
  // helper the worker uses for burn-in (resolveEffectiveLogoSettings), so
  // preview and render can't fork. `null` when the project has no logo.
  const effectiveLogo = brandLogo
    ? resolveEffectiveLogoSettings(
        {
          position: brandLogo.position,
          opacity: brandLogo.opacity,
          scalePct: brandLogo.scalePct,
          center: brandLogo.center,
        },
        studioEdits.logo,
      )
    : null;

  const [videoLoaded, setVideoLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [isStalled, setIsStalled] = useState(false);
  const [bufferedFraction, setBufferedFraction] = useState(0);
  const [slowLoadHint, setSlowLoadHint] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [previewWidth, setPreviewWidth] = useState(0);
  // The rendered preview height is needed to map plan destinations to CSS.
  const [previewHeight, setPreviewHeight] = useState(0);
  // Source dimensions are captured from loadedmetadata and feed the same
  // plan geometry used by export.
  // Null until the main video has loaded metadata at least once; a source
  // switch (proxy <-> full source) reloads it from the SAME physical
  // source file, so the value doesn't need to be invalidated on that
  // transition, only ever (re)set forward.
  const [sourceDims, setSourceDims] = useState<{ width: number; height: number } | null>(null);
  const [backgroundImageAvailability, setBackgroundImageAvailability] =
    useState<
      | { state: "missing" | "pending" | "failed" }
      | { state: "available"; ref: string }
    >({ state: "missing" });
	const visualBrollAvailability = useMemo(() => {
		if (studioEdits.visualBroll.length === 0) return undefined;
		const placements = studioEdits.visualBroll.map((placement) => {
			const asset = visualAssets.find((candidate) =>
				candidate.id === placement.asset.id &&
				candidate.fingerprint === placement.asset.fingerprint &&
				candidate.kind === "image" &&
				candidate.accessUrl,
			);
			return asset ? {
				id: placement.id,
				ref: compositionAssetRef("visual_asset", `${asset.id}:${asset.fingerprint}`),
				kind: "image" as const,
				startSec: placement.startSec,
				endSec: placement.endSec,
			} : null;
		});
		return placements.every((placement) => placement !== null)
			? { state: "available" as const, placements: placements.filter((placement) => placement !== null) }
			: { state: "failed" as const };
	}, [studioEdits.visualBroll, visualAssets]);
  const containerRef = useRef<HTMLDivElement>(null);
  /** Whether the current press began on the empty preview background (see the area's onClick). */
  const backgroundPressRef = useRef(false);
  const videoContainerRef = useRef<HTMLDivElement>(null);
  // Two stacked decks on the same source; the media adapter shows the active one (decisions.md D18). Both decks share
  // the rate, so the secondary tiles read it from the first.
  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const [attachDeckA, attachDeckB] = mediaDeckRefs;
  const attachMainVideo = useCallback(
    (element: HTMLVideoElement | null) => {
      mainVideoRef.current = element;
      attachDeckA(element);
    },
    [attachDeckA],
  );
  // Music Blocks (vizard-parity.md "Music/SFX library"): a block's `url` for
  // an asset picked in a past session may be an expired R2 presign — the
  // presign TTL is much shorter than a document's lifetime. For blocks with
  // an `assetId` this map holds freshly-fetched playback URLs, keyed by
  // assetId (blocks that share a track share one request), that win over the
  // possibly stale `url`; never written back into studioEdits, so resolving
  // them can't dirty the document. The explicit pending/failed states keep
  // the plan honest while access is refreshed.
  const [musicAssetResolutions, setMusicAssetResolutions] =
    useState<PreviewAudioAssetResolutionMap>({});
  const musicAssetResolutionsRef = useRef(musicAssetResolutions);
  useEffect(() => {
    musicAssetResolutionsRef.current = musicAssetResolutions;
  }, [musicAssetResolutions]);
  const musicBlocks = studioEdits.music.blocks;
  const musicAssetIdsKey = useMemo(
    () =>
      Array.from(
        new Set(
          musicBlocks.flatMap((block) => (block.assetId ? [block.assetId] : [])),
        ),
      )
        .sort()
        .join("\n"),
    [musicBlocks],
  );
  // Pasted-link blocks learn their track length from media metadata; a link
  // that errors is marked failed until the block's url changes.
  const [musicUrlDurations, setMusicUrlDurations] = useState<
    Record<string, number>
  >({});
  const [failedMusicUrls, setFailedMusicUrls] = useState<
    Record<string, true>
  >({});
  const musicUrlsKey = useMemo(
    () =>
      Array.from(
        new Set(
          musicBlocks.flatMap((block) =>
            !block.assetId && block.url ? [block.url] : [],
          ),
        ),
      )
        .sort()
        .join("\n"),
    [musicBlocks],
  );
  useEffect(() => {
    const urls = new Set(musicUrlsKey ? musicUrlsKey.split("\n") : []);
    setFailedMusicUrls((current) => {
      const kept = Object.keys(current).filter((url) => urls.has(url));
      return kept.length === Object.keys(current).length
        ? current
        : Object.fromEntries(kept.map((url) => [url, true as const]));
    });
  }, [musicUrlsKey]);
  // Same id -> playback-url resolution for SFX placements, batched per
  // unique assetId. These URLs are preview-only and never dirty the editor
  // document.
  const [sfxAssetResolutions, setSfxAssetResolutions] =
    useState<PreviewAudioAssetResolutionMap>({});
  const sfxAssetResolutionsRef = useRef(sfxAssetResolutions);
  useEffect(() => {
    sfxAssetResolutionsRef.current = sfxAssetResolutions;
  }, [sfxAssetResolutions]);
  const sfxAssetIdsKey = useMemo(
    () =>
      Array.from(new Set(studioEdits.sfx.map((placement) => placement.assetId)))
        .sort()
        .join("\n"),
    [studioEdits.sfx],
  );
  const arConfig = ASPECT_RATIO_CONFIG[aspectRatio];
  const activeBrollAsset =
    brollPreviewAsset?.url === brollUrl ? brollPreviewAsset : null;
  const [brollMediaProbe, setBrollMediaProbe] = useState<{
    url: string | null;
    state: "pending" | "available" | "failed";
  }>({ url: null, state: "pending" });
  const brollMediaState = !brollUrl
    ? "missing"
    : brollMediaProbe.url === brollUrl
      ? brollMediaProbe.state
      : "pending";
  const handleBrollAvailability = useCallback(
    (state: "available" | "failed") => {
      if (brollUrl) setBrollMediaProbe({ url: brollUrl, state });
    },
    [brollUrl],
  );
  const brollWindow = useMemo(
    () =>
      brollUrl
        ? manualBrollPreviewWindow(duration, activeBrollAsset?.durationSec)
        : null,
    [activeBrollAsset?.durationSec, brollUrl, duration],
  );
  const handleBrollDuration = useCallback(
    (durationSec: number) => {
      if (!brollUrl) return;
      setBrollPreviewAsset({
        url: brollUrl,
        durationSec,
        posterUrl: activeBrollAsset?.posterUrl ?? null,
        authorName: activeBrollAsset?.authorName ?? null,
        pageUrl: activeBrollAsset?.pageUrl ?? null,
      });
    }, [activeBrollAsset, brollUrl, setBrollPreviewAsset],
  );

  // The persisted composition plan owns every source frame. Each scene's background look sits behind its
  // letterboxed source layers; every scene with the Image style draws the clip's one image.
  const background = studioEdits.background;
  const backgroundUsesImage = background.scenes.some((scene) => scene.style === "image");
  useEffect(() => {
    if (!backgroundUsesImage || !background.imageUrl) {
      setBackgroundImageAvailability({ state: "missing" });
      return;
    }
    let active = true;
    const image = new Image();
    setBackgroundImageAvailability({ state: "pending" });
    image.onload = () => {
      if (active) {
        setBackgroundImageAvailability({
          state: "available",
          ref: compositionAssetRef("background", background.imageUrl!),
        });
      }
    };
    image.onerror = () => {
      if (active) setBackgroundImageAvailability({ state: "failed" });
    };
    image.src = background.imageUrl;
    return () => {
      active = false;
      image.onload = null;
      image.onerror = null;
    };
  }, [background.imageUrl, backgroundUsesImage]);
  const compositionSourceIdentity = compositionAssetRef(
    "source",
    clipInfo.projectId,
  );
  // Evidence for another source reads as not analysed; the plan checks the
  // window itself.
  const eligibleLayoutEvidence =
    layoutEvidence?.sourceIdentity === compositionSourceIdentity
      ? layoutEvidence
      : null;
  const measuredLayoutEvidence =
    eligibleLayoutEvidence && !isClipLayoutEvidenceFailure(eligibleLayoutEvidence)
      ? eligibleLayoutEvidence
      : null;
  const compositionSourceDims = useMemo(() => {
    if (clipInfo.sourceKind === "audio") return { width: 0, height: 0 };
    if (!sourceDims) return null;
    return plannedCompositionSourceDimensions(sourceDims, measuredLayoutEvidence);
  }, [clipInfo.sourceKind, measuredLayoutEvidence, sourceDims]);
  const musicBlockPlayback = useMemo(
    (): Record<
      string,
      { src: string | null; availability: CompositionAssetAvailability }
    > =>
      Object.fromEntries(
        musicBlocks.map((block) => {
          if (block.assetId) {
            const resolution = musicAssetResolutions[block.assetId];
            return [
              block.id,
              resolution?.state === "available"
                ? {
                    src: resolution.url,
                    availability: {
                      state: "available" as const,
                      ref: compositionAssetRef("music", block.assetId),
                      durationSec: resolution.durationSec,
                    },
                  }
                : {
                    src: null,
                    availability:
                      resolution?.state === "failed"
                        ? { state: "failed" as const }
                        : { state: "pending" as const },
                  },
            ];
          }
          const src = block.url;
          return [
            block.id,
            src && !failedMusicUrls[src]
              ? {
                  src,
                  availability: {
                    state: "available" as const,
                    ref: compositionAssetRef("music", src),
                    durationSec: musicUrlDurations[src],
                  },
                }
              : { src: null, availability: { state: "failed" as const } },
          ];
        }),
      ),
    [failedMusicUrls, musicAssetResolutions, musicBlocks, musicUrlDurations],
  );
  const musicAvailability = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(musicBlockPlayback).map(([id, playback]) => [
          id,
          playback.availability,
        ]),
      ),
    [musicBlockPlayback],
  );
  const soundEffectAvailability = useMemo(
    () =>
      Object.fromEntries(
        studioEdits.sfx.map((placement) => {
          const resolution = sfxAssetResolutions[placement.assetId];
          return [
            placement.id,
            resolution?.state === "available"
              ? {
                  state: "available" as const,
                  ref: compositionAssetRef("sound-effect", placement.assetId),
                  durationSec: resolution.durationSec,
                }
              : resolution?.state === "failed"
                ? { state: "failed" as const }
                : { state: "pending" as const },
          ];
        }),
      ),
    [sfxAssetResolutions, studioEdits.sfx],
  );
  const [sceneFontLoadState, setSceneFontLoadState] = useState<
    Record<string, "pending" | "available" | "failed">
  >({});
  const sceneVisualAvailability = useMemo(() => Object.fromEntries(
    editorDocument.sceneBlocks.flatMap((scene) => {
      if (scene.content.kind !== "image" && scene.content.kind !== "video") return [];
      const assetReference = scene.content.asset;
      const asset = visualAssets.find((candidate) =>
        candidate.id === assetReference.id &&
        candidate.fingerprint === assetReference.fingerprint,
      );
      return [[scene.id, asset?.accessUrl
        ? { state: "available" as const, ref: compositionAssetRef("visual_asset", `${asset.id}:${asset.fingerprint}`) }
        : { state: "failed" as const }]];
    }),
  ), [editorDocument.sceneBlocks, visualAssets]);
  const graphicImageAvailability = useMemo(
    () => motionGraphicImageAvailability(studioEdits.motionGraphics, visualAssets),
    [studioEdits.motionGraphics, visualAssets],
  );
  const previewVisualAssets: readonly MediaOverlayPreviewAsset[] = visualAssets;
  const mediaOverlayAvailability = useMemo(
    () => mediaOverlayAvailabilityForPlan(studioEdits.mediaOverlays, previewVisualAssets),
    [studioEdits.mediaOverlays, previewVisualAssets],
  );
  // The file behind each overlay layer, by the ref the plan gave it.
  const mediaOverlayFiles = useMemo(() => {
    const files = new Map<string, MediaOverlayFile>();
    for (const { asset: reference } of studioEdits.mediaOverlays) {
      const asset = previewVisualAssets.find((candidate) => candidate.id === reference.id && candidate.fingerprint === reference.fingerprint);
      if (!asset) continue;
      files.set(mediaOverlayAssetRef(asset), {
        assetKey: `${asset.id}:${asset.fingerprint}`,
        assetId: asset.id,
        url: asset.accessUrl,
        thumbnailUrl: asset.thumbnailUrl ?? null,
        accessFailed: asset.accessFailed === true,
      });
    }
    return files;
  }, [studioEdits.mediaOverlays, previewVisualAssets]);
  const mediaOverlayFileFor = useCallback((sourceRef: string) => mediaOverlayFiles.get(sourceRef) ?? null, [mediaOverlayFiles]);
  const sceneFontAvailability = useMemo(() => Object.fromEntries(
    editorDocument.sceneBlocks.flatMap((scene) => {
      if (scene.content.kind !== "text" || !scene.content.fontAsset) return [];
      const fontReference = scene.content.fontAsset;
      const font = sceneFonts.find((candidate) =>
        candidate.id === fontReference.id &&
        candidate.fingerprint === fontReference.fingerprint,
      );
      if (!font?.accessUrl) return [[scene.id, { state: "failed" as const }]];
      const key = `${font.id}:${font.fingerprint}`;
      const loadState = sceneFontLoadState[key] ?? "pending";
      return [[scene.id, loadState === "available"
        ? { state: "available" as const, ref: compositionAssetRef("brand_font", key) }
        : { state: loadState as "pending" | "failed" }]];
    }),
  ), [editorDocument.sceneBlocks, sceneFontLoadState, sceneFonts]);
  useEffect(() => {
    const loaded: FontFace[] = [];
    let active = true;
    for (const font of sceneFonts) {
      if (!font.accessUrl) continue;
      const key = `${font.id}:${font.fingerprint}`;
      setSceneFontLoadState((current) => ({ ...current, [key]: "pending" }));
      const face = new FontFace(
        sceneFontPreviewFamily(font),
        `url(${JSON.stringify(font.accessUrl)})`,
        {
          style: font.style.toLowerCase().includes("italic") ? "italic" : "normal",
          weight: String(font.weight),
        },
      );
      document.fonts.add(face);
      loaded.push(face);
      void face.load().then(
        () => {
          if (active) setSceneFontLoadState((current) => ({ ...current, [key]: "available" }));
        },
        () => {
          if (active) setSceneFontLoadState((current) => ({ ...current, [key]: "failed" }));
        },
      );
    }
    return () => {
      active = false;
      for (const face of loaded) document.fonts.delete(face);
    };
  }, [sceneFonts]);
  const compositionPlanResult = useMemo(() => {
    if (!compositionSourceDims) return null;
    const target = clipAspectRatioOptions.find(
      (option) => option.value === aspectRatio,
    );
    if (!target) return null;
    const result = planClipComposition({
      document: previewEditorDocument,
      captionLanguage: clipInfo.captionLanguage,
      source: {
        identity: compositionSourceIdentity,
        kind: clipInfo.sourceKind,
        width: clipInfo.sourceKind === "audio" ? 0 : compositionSourceDims.width,
        height: clipInfo.sourceKind === "audio" ? 0 : compositionSourceDims.height,
        hasAudio: true,
      },
      evidence: { layout: eligibleLayoutEvidence },
      assets: {
        backgroundImage: backgroundImageAvailability,
        music: musicAvailability,
        soundEffects: soundEffectAvailability,
			sceneVisuals: sceneVisualAvailability,
			sceneFonts: sceneFontAvailability,
        ...(graphicImageAvailability ? { motionGraphicImages: graphicImageAvailability } : {}),
        ...(mediaOverlayAvailability ? { mediaOverlays: mediaOverlayAvailability } : {}),
        ...(visualBrollAvailability
			? { broll: visualBrollAvailability }
			: brollUrl
          ? {
              broll: manualBrollAvailabilityForPlan({
                url: brollUrl,
                ref: compositionAssetRef("broll", brollUrl),
                window: brollWindow,
                mediaState: brollMediaState,
              }),
            }
          : {}),
        ...(brandLogo && effectiveLogo
          ? brandLogo.url
            ? {
                logo: {
                  state: "available" as const,
                  ref: brandLogo.ref,
                  settings: effectiveLogo,
                },
              }
            : { logo: { state: "failed" as const } }
          : {}),
      },
      targets: [
        {
          id: aspectRatio,
          aspectRatio,
          width: target.width,
          height: target.height,
          outputTreatment: {
            resolution: clipInfo.can1080pExport ? "1080p" : "720p",
            watermark: clipInfo.exportHasWatermark,
          },
        },
      ],
    });
    return applyCompositionPlanQaFixture(result, compositionPlanQaFixture);
  }, [
    aspectRatio,
    backgroundImageAvailability,
    compositionSourceIdentity,
    previewEditorDocument,
    eligibleLayoutEvidence,
    brollUrl,
    brollMediaState,
    brollWindow,
		visualBrollAvailability,
    brandLogo,
    effectiveLogo,
    clipInfo.can1080pExport,
    clipInfo.captionLanguage,
    clipInfo.exportHasWatermark,
    clipInfo.sourceKind,
    musicAvailability,
    soundEffectAvailability,
		sceneVisualAvailability,
		sceneFontAvailability,
		graphicImageAvailability,
    mediaOverlayAvailability,
    compositionSourceDims,
    compositionPlanQaFixture,
  ]);
	const blockingSceneNotice = compositionPlanResult?.status === "invalid"
		? false
		: compositionPlanResult?.plan.notices.some((notice) => ["scene_asset_pending", "scene_asset_unavailable", "scene_font_pending", "scene_font_unavailable"].includes(notice.code)) ?? false;
  const compositionPlanStatus = blockingSceneNotice ? "blocked" : compositionPlanResult?.status ?? "unresolved";
  // Reports to the shell run in layout effects: see `useReportedState`.
  useLayoutEffect(() => {
    reportCompositionPlanStatus(compositionPlanStatus);
  }, [compositionPlanStatus, reportCompositionPlanStatus]);
  // The Captions panel preview reads the same caption layers the overlay draws.
  const plannedCaptionLayers = useMemo(
    () =>
      compositionPlanResult && compositionPlanResult.status !== "invalid"
        ? (compositionPlanResult.plan.targets
            .find((target) => target.id === aspectRatio)
            ?.visualLayers.filter((layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption") ?? [])
        : NO_CAPTION_LAYERS,
    [aspectRatio, compositionPlanResult],
  );

  // Text Layers are one static scene of the whole target on its canvas, painted from the clock like a
  // Scene Style; the worker lays them out on the same canvas (`compileCompositionPlanTextLayers`).
  const plannedTextTarget = useMemo(() => {
    const target = compositionPlanResult && compositionPlanResult.status !== "invalid"
      ? compositionPlanResult.plan.targets.find((candidate) => candidate.id === aspectRatio)
      : undefined;
    const layers = target?.visualLayers.filter((layer): layer is CompositionTextVisualLayer => layer.kind === "text") ?? [];
    return target && layers.length > 0 ? { layers, canvas: target.canvas } : null;
  }, [aspectRatio, compositionPlanResult]);
  // Where the clip ends: no emoji shows past it (the worker reads the same plan duration).
  const plannedEndMs = compositionPlanResult && compositionPlanResult.status !== "invalid" ? compositionPlanResult.plan.editedDurationSec * 1000 : undefined;
  // A Scene Style draws every cue of the target at once, not the one under the playhead.
  const sceneCaptionLayers = useMemo(() => plannedCaptionLayers.filter((layer) => layer.scene !== undefined), [plannedCaptionLayers]);
  // Where a Scene Style caption is cut: at inserted scenes and where a motion graphic hides the
  // captions. The worker reads the same ranges off the same target.
  const plannedCaptionSceneCuts = useMemo(() => {
    const target = compositionPlanResult && compositionPlanResult.status !== "invalid"
      ? compositionPlanResult.plan.targets.find((candidate) => candidate.id === aspectRatio)
      : undefined;
    const ranges = target ? captionSceneCutRanges(target) : [];
    return ranges.length > 0 ? ranges : NO_INSERTED_SCENES;
  }, [aspectRatio, compositionPlanResult]);
  // The Captions panel preview and a new motion graphic's placement read the same caption layers the overlay draws.
  useLayoutEffect(() => {
    reportCaptionLayers(plannedCaptionLayers, plannedCaptionSceneCuts);
  }, [plannedCaptionLayers, plannedCaptionSceneCuts, reportCaptionLayers]);
  // Motion Graphics are one scene of the target's graphics, cut at the inserted scenes only (spec 2.4).
  const plannedMotionGraphicTarget = useMemo(() => {
    const target = compositionPlanResult && compositionPlanResult.status !== "invalid"
      ? compositionPlanResult.plan.targets.find((candidate) => candidate.id === aspectRatio)
      : undefined;
    const layers = target?.visualLayers.filter((layer): layer is CompositionMotionGraphicVisualLayer => layer.kind === "motion_graphic") ?? [];
    if (!target || layers.length === 0) return null;
    const inserted = insertedSceneRanges(target);
    return { layers, canvas: target.canvas, insertedScenes: inserted.length > 0 ? inserted : NO_INSERTED_SCENES };
  }, [aspectRatio, compositionPlanResult]);
  // Media Overlays: the target's slices and the placeholders of files the plan could not use (z 28).
  const plannedMediaOverlayTarget = useMemo(() => {
    if (!compositionPlanResult || compositionPlanResult.status === "invalid") return null;
    const { plan } = compositionPlanResult;
    const target = plan.targets.find((candidate) => candidate.id === aspectRatio);
    if (!target) return null;
    const layers = target.visualLayers.filter((layer): layer is CompositionMediaOverlayVisualLayer => layer.kind === "media-overlay");
    const placeholders = plan.mediaOverlayPlaceholders.filter((placeholder) => placeholder.targetId === target.id);
    if (layers.length === 0 && placeholders.length === 0) return null;
    return { layers, placeholders, canvas: target.canvas, editedDurationSec: plan.editedDurationSec };
  }, [aspectRatio, compositionPlanResult]);
  // Picture effects (transitions and animations): the target's windows on the output frame grid, painted from the clock.
  const { numerator: fpsNumerator, denominator: fpsDenominator } = clipInfo.renderFrameRate;
  const plannedPictureEffects = useMemo(() => {
    if (!compositionPlanResult || compositionPlanResult.status === "invalid") return null;
    const { plan } = compositionPlanResult;
    const target = plan.targets.find((candidate) => candidate.id === aspectRatio);
    if (!target) return null;
    const effects = target.visualLayers.find((layer): layer is CompositionPictureEffectsVisualLayer => layer.kind === "picture_effects") ?? null;
    const covers = target.visualLayers.find((layer): layer is CompositionPictureCoversVisualLayer => layer.kind === "picture_covers") ?? null;
    return compilePictureEffects({ effects, covers }, { numerator: fpsNumerator, denominator: fpsDenominator }, plan.editedDurationSec);
  }, [aspectRatio, compositionPlanResult, fpsNumerator, fpsDenominator]);
  const pictureEffects = usePictureEffectPainter({ clock: displayClock, compiled: plannedPictureEffects, reducedMotion: prefersReducedMotion });
  // The preview reads the playhead only through narrow selections, so a clock tick re-renders it only where the scene
  // or the set of active layers changes (P0 §4); the layers that follow time continuously read it in `AtPlayhead`.
  const selectCompositionPreview = useCallback(
    (timeSec: number) =>
      compositionPlanResult?.status === "invalid"
        ? null
        : adoptCompositionPreviewResult(compositionPlanResult, aspectRatio, timeSec),
    [aspectRatio, compositionPlanResult],
  );
  const compositionPreview = useClockSelection(playbackClock, selectCompositionPreview, sameCompositionPreview);
  const plannedAudioSchedule =
    compositionPlanResult && compositionPlanResult.status !== "invalid"
      ? compositionPlanResult.plan.audioSchedule
      : null;
  const plannedSourceLayers = useMemo(
    () => orderedCompositionSourceLayers(compositionPreview?.layers ?? []),
    [compositionPreview],
  );
  // Each source layer's crop at the playhead: a crop track moves it, a static crop never re-renders the preview.
  const selectSourceCrops = useCallback(
    (timeSec: number) =>
      plannedSourceLayers.map((layer) =>
        interpolateCompositionCropTrack(layer.sourceCrop, layer.sourceCropTrack, timeSec),
      ),
    [plannedSourceLayers],
  );
  const plannedSourceCrops = useClockSelection(playbackClock, selectSourceCrops, sameRects);
  const plannedBackgroundLayer = compositionPreview?.layers.find(
    (layer): layer is CompositionBackgroundLayer => layer.kind === "background",
  );
  const plannedBrollLayer = compositionPreview?.layers.find(
    (layer): layer is CompositionBrollVideoLayer | CompositionBrollImageLayer =>
      layer.kind === "broll-video" || layer.kind === "broll-image",
  );
	const plannedVisualBrollAsset = plannedBrollLayer?.kind === "broll-image"
		? visualAssets.find((asset) =>
			plannedBrollLayer.sourceRef === compositionAssetRef("visual_asset", `${asset.id}:${asset.fingerprint}`),
		)
		: null;
  const plannedInsertedScene = compositionPreview?.layers.find(
    (layer): layer is CompositionInsertedSceneLayer => layer.kind === "inserted-scene",
  );
  // The plan says whether it chose from evidence: a pending notice means not
  // analysed yet, a degraded one means analysis failed.
  const layoutEvidenceState: LayoutEvidenceStatus = layoutEvidenceStatusFromNotices(
    compositionPreview?.notices.map((notice) => notice.code) ?? [],
    layoutPreparing,
  );
  const layoutSceneTrack = useMemo(() => {
    if (!compositionPlanResult || compositionPlanResult.status === "invalid") return null;
    const target = compositionPlanResult.plan.targets.find((candidate) => candidate.id === aspectRatio);
    return target ? layoutTrackScenes(target.scenes) : null;
  }, [aspectRatio, compositionPlanResult]);
  const planSeams = compositionPlanResult && compositionPlanResult.status !== "invalid" ? compositionPlanResult.plan.seams : NO_SEAMS;
  const layoutTrack = useMemo(
    (): LayoutTrack | null =>
      layoutSceneTrack ? { aspect: aspectRatio, evidenceStatus: layoutEvidenceState, scenes: layoutSceneTrack, seams: planSeams } : null,
    [aspectRatio, layoutEvidenceState, layoutSceneTrack, planSeams],
  );
  useLayoutEffect(() => {
    reportLayoutTrack(layoutTrack);
  }, [layoutTrack, reportLayoutTrack]);
  // The Background and Layout menus edit the scene under the playhead: they read its start, which changes only at a
  // scene boundary (NaN, which finds no scene, when the track has none there).
  const selectLayoutSceneTime = useCallback(
    (timeSec: number) => (layoutTrack ? (layoutSceneAt(layoutTrack.scenes, timeSec)?.startSec ?? Number.NaN) : 0),
    [layoutTrack],
  );
  const layoutSceneTimeSec = useClockSelection(playbackClock, selectLayoutSceneTime);
  const insertedSceneAssetReference = (() => {
    const content = plannedInsertedScene?.content;
    return content?.kind === "image" || content?.kind === "video" ? content.asset : null;
  })();
  const insertedSceneAsset = insertedSceneAssetReference
    ? previewVisualAssets.find((asset) => asset.id === insertedSceneAssetReference.id && asset.fingerprint === insertedSceneAssetReference.fingerprint)
    : null;
  // An animated image Scene Block plays from media time 0 at the scene's start, as the export's scene sequence does.
  const insertedSceneAnimated =
    plannedInsertedScene?.content.kind === "image" &&
    insertedSceneAsset !== null &&
    insertedSceneAsset !== undefined &&
    visualMediaKind({ kind: insertedSceneAsset.kind, contentType: insertedSceneAsset.contentType ?? (insertedSceneAsset.animated ? "image/gif" : "") }) === "animated-image";
  const insertedSceneFontReference = plannedInsertedScene?.content.kind === "text"
    ? plannedInsertedScene.content.fontAsset
    : null;
  const insertedSceneFont = insertedSceneFontReference
    ? sceneFonts.find((font) =>
        font.id === insertedSceneFontReference.id &&
        font.fingerprint === insertedSceneFontReference.fingerprint,
      )
    : null;
  const plannedInsertedSceneText =
    plannedInsertedScene?.content.kind === "text" &&
    plannedInsertedScene.textRender &&
    compositionPreview &&
    previewWidth > 0
      ? plannedSceneTextPreview(
          plannedInsertedScene.textRender,
          compositionPreview.canvas,
          previewWidth,
        )
      : null;
  const activeBrollWindow = plannedBrollLayer?.activeRange ?? null;
  const brollActive = Boolean(plannedBrollLayer);
  // The classic line: the one cue of a classic or Dynamic preset, or a Scene Style's untimed utterance (the scene draws the rest).
  const plannedCaptionLayer = compositionPreview ? classicCaptionLayerOf(compositionPreview.layers) : undefined;
  // The cue after it: the one cue's held emoji gives way to its text and its emoji, as in the export.
  const plannedEmojiFollowing = useMemo(
    () => (plannedCaptionLayer ? emojiFollowingCue(plannedCaptionLayers, plannedCaptionLayer, plannedEndMs) : undefined),
    [plannedCaptionLayers, plannedCaptionLayer, plannedEndMs],
  );
  const plannedLogoLayer = compositionPreview?.layers.find(
    (layer): layer is CompositionLogoVisualLayer => layer.kind === "logo",
  );
  const plannedOutputTreatment = compositionPreview?.layers.find(
    (layer): layer is CompositionOutputTreatmentVisualLayer =>
      layer.kind === "output-treatment",
  );
  const plannedSourceDims = compositionPlanResult?.status === "invalid"
    ? null
    : compositionPlanResult?.plan.source ?? null;
  const compositionNoticeItems = compositionPreview
    ? compositionNoticeEntries(compositionPreview.notices, layoutPreparing)
    : [];
  const compositionInvalidTextValue =
    compositionPlanResult?.status === "invalid"
      ? compositionInvalidText(compositionPlanResult.error.code)
      : null;
  const compositionStatusItems = (compositionInvalidTextValue
    ? [{ key: "invalid-composition", text: compositionInvalidTextValue }]
    : compositionNoticeItems).concat(
      prefersReducedMotion &&
        (plannedInsertedScene?.motion?.entrance || plannedInsertedScene?.motion?.exit || plannedPictureEffects?.hasPose)
        ? [{ key: "reduced-motion", text: "Motion preview paused by reduced-motion preference." }]
        : [],
    );
  const backgroundActive = Boolean(plannedBackgroundLayer);
  const backgroundFill = plannedBackgroundLayer?.fill ?? null;
  const backgroundStageStyle: React.CSSProperties =
    backgroundFill?.kind === "image" && background.imageUrl
      ? {
          backgroundImage: `url(${background.imageUrl})`,
          backgroundSize: "cover",
          backgroundPosition: "center",
          backgroundColor: backgroundFill.fallbackColor,
        }
      : backgroundFill?.kind === "image"
        ? { backgroundColor: backgroundFill.fallbackColor }
        : backgroundFill?.kind === "color"
          ? { backgroundColor: backgroundFill.color }
          : {};
  const backgroundBlurStyle =
    plannedBackgroundLayer && compositionPreview
      ? plannedCompositionBackgroundBlurStyle(
          plannedBackgroundLayer,
          compositionPreview.canvas,
          previewWidth,
        )
      : null;

  const resetLoadIndicators = useCallback(() => {
    setVideoLoaded(false);
    setLoadError(false);
    setIsStalled(false);
    setBufferedFraction(0);
    setSlowLoadHint(false);
  }, []);

  const handleRetry = useCallback(async () => {
    resetLoadIndicators();
    setRetryNonce((n) => n + 1);
    if ((await reloadPlayback()) === "failed") setLoadError(true);
  }, [reloadPlayback, resetLoadIndicators]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new source resets presentation-only load indicators.
  useEffect(() => {
    resetLoadIndicators();
  }, [activeVideoUrl, resetLoadIndicators]);

  const handleLoadedMetadata = useCallback(
    (event: React.SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget;
      setVideoLoaded(true);
      setLoadError(false);
      setIsStalled(false);
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        setSourceDims({ width: video.videoWidth, height: video.videoHeight });
      }
    },
    [],
  );
  // The standby deck's own trouble is the media adapter's (it degrades a failed standby to a seek in place): the
  // load indicators follow the deck on screen.
  const handleVideoError = useCallback((event: React.SyntheticEvent<HTMLVideoElement>) => {
    if (isStandbyDeck(event.currentTarget)) return;
    setLoadError(true);
    setVideoLoaded(false);
  }, []);
  const handleVideoStalled = useCallback((event: React.SyntheticEvent<HTMLVideoElement>) => {
    if (!isStandbyDeck(event.currentTarget)) setIsStalled(true);
  }, []);
  const handleVideoProgress = useCallback(
    (event: React.SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget;
      if (isStandbyDeck(video)) return;
      setIsStalled(false);
      if (video.duration > 0 && video.buffered.length > 0) {
        const bufferedEnd = video.buffered.end(video.buffered.length - 1);
        setBufferedFraction(Math.min(1, bufferedEnd / video.duration));
      }
    },
    [],
  );

  // Large sources can sit well below HAVE_METADATA for a long time with no
  // error and no stall event — surface a hint rather than looking frozen.
  // (In practice this only fires for the opted-into full-source fallback —
  // the proxy is small enough that this basically never trips for it.)
  // biome-ignore lint/correctness/useExhaustiveDependencies: retryNonce intentionally restarts the slow-load timer.
  useEffect(() => {
    if (!activeVideoUrl || videoLoaded || loadError) {
      setSlowLoadHint(false);
      return;
    }
    const timeoutId = setTimeout(() => setSlowLoadHint(true), SLOW_LOAD_HINT_MS);
    return () => clearTimeout(timeoutId);
  }, [activeVideoUrl, videoLoaded, loadError, retryNonce]);

  // Music/SFX library — stale presigned URL resolution (vizard-parity.md).
  // Batched per unique assetId, so blocks sharing one track cost one request.
  // Deliberately does NOT write the result into `studioEdits`; this is purely
  // a preview-side lookup whose pending/failed state feeds the shared plan.
  useEffect(() => {
    const assetIds = musicAssetIdsKey ? musicAssetIdsKey.split("\n") : [];
    const currentResolutions = musicAssetResolutionsRef.current;
    const missingIds = assetIds.filter((id) => !(id in currentResolutions));
    setMusicAssetResolutions((current) =>
      reconcileSelectedAudioAssets(current, assetIds),
    );
    if (missingIds.length === 0) return;
    void Promise.all(
      missingIds.map(async (id) => {
        try {
          const data = await fetchAudioPlayback(audioApi, id);
          return data?.url && data.durationSec && data.durationSec > 0
            ? ([
                id,
                {
                  state: "available" as const,
                  url: data.url,
                  durationSec: data.durationSec,
                },
              ] as const)
            : ([id, { state: "failed" as const }] as const);
        } catch {
          return [id, { state: "failed" as const }] as const;
        }
      }),
    ).then((entries) => {
      setMusicAssetResolutions((current) =>
        adoptResolvedAudioAssets(current, entries),
      );
    });
  }, [musicAssetIdsKey, audioApi]);

  // Same stale-presign resolution for SFX placements, batched by unique
  // assetId so N placements sharing one asset cost one request each, not N.
  useEffect(() => {
    const assetIds = sfxAssetIdsKey ? sfxAssetIdsKey.split("\n") : [];
    const currentResolutions = sfxAssetResolutionsRef.current;
    const missingIds = assetIds.filter((id) => !(id in currentResolutions));
    setSfxAssetResolutions((current) =>
      reconcileSelectedAudioAssets(current, assetIds),
    );
    if (missingIds.length === 0) return;
    void Promise.all(
      missingIds.map(async (id) => {
        try {
          const data = await fetchAudioPlayback(audioApi, id);
          return data?.url && data.durationSec && data.durationSec > 0
            ? ([
                id,
                {
                  state: "available" as const,
                  url: data.url,
                  durationSec: data.durationSec,
                },
              ] as const)
            : ([id, { state: "failed" as const }] as const);
        } catch {
          return [id, { state: "failed" as const }] as const;
        }
      }),
    ).then((entries) => {
      setSfxAssetResolutions((current) =>
        adoptResolvedAudioAssets(current, entries),
      );
    });
  }, [sfxAssetIdsKey, audioApi]);

  useEffect(() => {
    const el = videoContainerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setPreviewWidth(entry.contentRect.width);
        setPreviewHeight(entry.contentRect.height);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Calculate video dimensions to fit within container while maintaining aspect ratio
  const videoW = arConfig.w;
  const videoH = arConfig.h;

  // Split packet C (reused by screen packet C): file-local seconds (the same unit `video.currentTime` reads on the
  // main video) a secondary tile should be showing at the playhead — the clock's edited time run back through
  // `editedToSource` + `activeOffsetSec`. The tile Crop dialog's still of the source reads the same second.
  const fileSecondsAt = useCallback(
    (timeSec: number) => editedToSource(editedTimeMap, compositeToBaseEdited(timeSec)) - activeOffsetSec,
    [activeOffsetSec, compositeToBaseEdited, editedTimeMap],
  );

  const plannedMainSourceLayer = plannedSourceLayers[0];
  const plannedMainCrop = plannedSourceCrops[0] ?? null;
  const autoMainCrop = useMemo(() => {
    if (!plannedMainCrop || !plannedSourceDims) return null;
    return {
      x: plannedMainCrop.x / plannedSourceDims.width,
      y: plannedMainCrop.y / plannedSourceDims.height,
      w: plannedMainCrop.width / plannedSourceDims.width,
      h: plannedMainCrop.height / plannedSourceDims.height,
    };
  }, [plannedMainCrop, plannedSourceDims]);
  const secondarySourceLayers = plannedSourceLayers.slice(1);
  const secondarySourceCrops = secondarySourceLayers.map(
    (layer, index): SplitSecondaryTileCropRect | null => {
      const crop = plannedSourceCrops[index + 1];
      if (
        !crop ||
        !plannedSourceDims ||
        !compositionPreview ||
        previewWidth <= 0 ||
        previewHeight <= 0
      ) {
        return null;
      }
      return {
        x: crop.x / plannedSourceDims.width,
        y: crop.y / plannedSourceDims.height,
        w: crop.width / plannedSourceDims.width,
        h: crop.height / plannedSourceDims.height,
        tileWidthPx:
          previewWidth * (layer.destination.width / compositionPreview.canvas.width),
        tileHeightPx:
          previewHeight * (layer.destination.height / compositionPreview.canvas.height),
      };
    },
  );

  const previewPhase: "unavailable" | "loading" | "error" | "ready" =
    !activeVideoUrl
      ? "unavailable"
      : loadError
        ? "error"
        : videoLoaded
          ? "ready"
          : "loading";

  const autoMainVideoStyle = explicitCropVideoStyle(
    autoMainCrop,
    previewWidth,
    previewHeight,
    previewPhase === "ready",
  );
  const plannedMainVideoStyle =
    plannedMainSourceLayer && plannedMainCrop && plannedSourceDims && previewWidth > 0 && previewHeight > 0
      ? plannedCompositionVideoStyle(
          // The crop at the playhead, already sampled from the layer's track.
          { ...plannedMainSourceLayer, sourceCrop: plannedMainCrop, sourceCropTrack: undefined },
          plannedSourceDims,
          {
            width:
              previewWidth *
              (plannedMainSourceLayer.destination.width /
                (compositionPreview?.canvas.width ?? 1)),
            height:
              previewHeight *
              (plannedMainSourceLayer.destination.height /
                (compositionPreview?.canvas.height ?? 1)),
          },
          previewPhase === "ready",
        )
      : null;
  const mainVideoStyle: React.CSSProperties = plannedMainVideoStyle ?? autoMainVideoStyle ?? {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: previewPhase === "ready" ? "block" : "none",
  };
  const plannedSourceFrameStyle =
    plannedMainSourceLayer && compositionPreview
      ? plannedCompositionFrameStyle(
          plannedMainSourceLayer,
          compositionPreview.canvas,
        )
      : null;
  const plannedMainMaskStyle =
    plannedMainSourceLayer && compositionPreview
      ? plannedCompositionMaskStyle(
          plannedMainSourceLayer,
          compositionPreview.canvas,
          { width: previewWidth, height: previewHeight },
        )
      : {};
  const secondarySourceMaskStyles = secondarySourceLayers.map((layer) =>
    compositionPreview
      ? plannedCompositionMaskStyle(layer, compositionPreview.canvas, {
          width: previewWidth,
          height: previewHeight,
        })
      : {},
  );
  return (
    <Flex
      direction="column"
      h="100%"
      bg="studio.canvas"
      align="center"
      overflow="hidden"
    >
      {/* Controls bar, in OpusClip's order: Background · ratio · Layout */}
      <Flex
        w="100%"
        align="center"
        justify="center"
        gap="2"
        py="2.5"
        px="4"
        flexShrink={0}
        position="relative"
      >
        <BackgroundMenu track={layoutTrack} timeSec={layoutSceneTimeSec} />

        {/* Aspect ratio menu */}
        <Menu.Root
          onSelect={({ value }) => setAspectRatio(value as AspectRatio)}
          positioning={{ placement: "bottom" }}
        >
          <Menu.Trigger asChild>
            <Flex
              as="button"
              {...PREVIEW_TOOLBAR_PILL}
              aria-label={`Change aspect ratio (current: ${arConfig.label})`}
              title="Change aspect ratio"
            >
              {arConfig.icon}
              {arConfig.label}
              <ChevronDown size={12} />
            </Flex>
          </Menu.Trigger>
          <Portal>
            <Menu.Positioner>
              <Menu.Content {...PREVIEW_TOOLBAR_MENU}>
                {Object.entries(ASPECT_RATIO_CONFIG).map(([ratio, cfg]) => {
                  const isCurrent = aspectRatio === ratio;
                  return (
                    <Menu.Item
                      key={ratio}
                      value={ratio}
                      {...PREVIEW_TOOLBAR_MENU_ITEM}
                    >
                      <Box color="studio.fgMuted">{cfg.icon}</Box>
                      <Text fontSize="14px">{cfg.name}</Text>
                      <Text fontSize="13px" color="studio.fgSubtle" fontVariantNumeric="tabular-nums">
                        {cfg.label}
                      </Text>
                      <Box ms="auto" w="16px" color="studio.accentFg">
                        {isCurrent ? <Check size={16} /> : null}
                      </Box>
                    </Menu.Item>
                  );
                })}
              </Menu.Content>
            </Menu.Positioner>
          </Portal>
        </Menu.Root>

        <LayoutMenu track={layoutTrack} timeSec={layoutSceneTimeSec} />
      </Flex>

      {/* Video area */}
      <Box
        ref={containerRef}
        flex="1"
        w="100%"
        display="flex"
        alignItems="center"
        justifyContent="center"
        overflow="hidden"
        bg="studio.canvas"
        position="relative"
        onPointerDownCapture={(e) => {
          backgroundPressRef.current = e.target === e.currentTarget;
        }}
        onClick={(e) => {
          // Only a press that began on the empty background deselects. Selecting a layer opens its
          // panel and narrows the preview, so the release can land on the background under the pointer.
          if (e.target === e.currentTarget && backgroundPressRef.current) {
            deselectCaption();
            deselectTextLayer();
            if (selectedMotionGraphicId) deselectMotionGraphic();
            if (selectedMediaOverlayId) selectMediaOverlay(null);
          }
          backgroundPressRef.current = false;
        }}
      >
        {/* Video container with aspect ratio */}
        <Box
          ref={videoContainerRef}
          position="relative"
          style={{
            aspectRatio: `${videoW} / ${videoH}`,
            maxHeight: "100%",
            maxWidth: "100%",
            height: "100%",
            width: "auto",
          }}
          bg="black"
          overflow="hidden"
          borderRadius="2px"
        >
          {compositionStatusItems.length > 0 ? (
            <Flex
              position="absolute"
              top="8px"
              left="50%"
              transform="translateX(-50%)"
              zIndex={PREVIEW_Z.status}
              px="8px"
              py="4px"
              bg="studio.surface/92"
              borderWidth="1px"
              borderColor="studio.borderStrong"
              borderRadius="l1"
              color="studio.fgMuted"
              fontSize="10px"
              role={compositionInvalidTextValue ? "alert" : "status"}
              aria-live="polite"
              aria-atomic="true"
              pointerEvents="none"
              direction="column"
              gap="2px"
            >
              {compositionStatusItems.map((item) => (
                <Text key={item.key}>{item.text}</Text>
              ))}
            </Flex>
          ) : null}

          {/* Graphite ghost stage while no video is ready to show */}
          {previewPhase !== "ready" && (
            <Flex
              position="absolute"
              inset="0"
              zIndex="overlay"
              bg="studio.subtle"
              align="center"
              justify="center"
            >
              <Flex
                direction="column"
                align="center"
                justify="center"
                gap="2"
                w="70%"
                maxW="240px"
                aspectRatio={videoW / videoH}
                bg="studio.surface"
                borderRadius="l3"
                color="studio.fgSubtle"
                p="4"
                textAlign="center"
              >
                {previewPhase === "unavailable" && (
                  <>
                    <Monitor size={28} strokeWidth={1.5} />
                    <Text fontSize="12px" color="studio.fgMuted">
                      Preview unavailable
                    </Text>
                    <Text fontSize="11px" color="studio.fgSubtle" textAlign="center">
                      {sourcePurged
                        ? "The original video for this project has been removed. We may remove the original from a project older than 90 days once its clips are finished. Your clips and finished exports are still here. To export again, import the video again."
                        : "The original video couldn\u2019t be reached right now. Try reloading the page."}
                    </Text>
                  </>
                )}

                {previewPhase === "loading" && (
                  <>
                    <Spinner size="sm" />
                    <Text fontSize="12px" color="studio.fgMuted">
                      Preparing preview…
                    </Text>
                    <Box w="72%" h="3px" bg="studio.raised" borderRadius="full" overflow="hidden">
                      <Box
                        h="full"
                        bg="studio.accent"
                        borderRadius="full"
                        w={`${Math.max(bufferedFraction * 100, 4)}%`}
                        animation="meter-fill"
                      />
                    </Box>
                    {isStalled && (
                      <Text fontSize="11px" color="studio.fgSubtle" textAlign="center">
                        Connection stalled — waiting to resume…
                      </Text>
                    )}
                    {!isStalled && slowLoadHint && (
                      <Text fontSize="11px" color="studio.fgSubtle" textAlign="center">
                        Still loading — large source
                      </Text>
                    )}
                  </>
                )}

                {previewPhase === "error" && (
                  <>
                    <Flex color="studio.danger" align="center" justify="center">
                      <AlertTriangle size={24} strokeWidth={1.5} aria-hidden />
                    </Flex>
                    <Text fontSize="12px" color="studio.danger">
                      Couldn&rsquo;t load the video preview
                    </Text>
                    <Flex as="button" onClick={handleRetry} {...PLACEHOLDER_ACTION_STYLE}>
                      <RotateCcw size={12} />
                      Retry
                    </Flex>
                  </>
                )}
              </Flex>
            </Flex>
          )}

          {/* The footage (background, tiles, B-roll, the inserted scene) is the stage the picture effects move; tile
              selection, overlays, text, captions and the logo stay outside it. */}
          <PictureEffectStage painter={pictureEffects}>
          {/* Clip background sits behind letterboxed source layers. */}
          {backgroundActive && (
            <Box position="absolute" inset="0" overflow="hidden" style={backgroundStageStyle}>
              {backgroundBlurStyle && activeVideoUrl ? (
                <>
                  <Box position="absolute" inset="0">
                    <AtPlayhead clock={playbackClock}>
                      {(timeSec) => (
                        <SplitSecondaryTile
                          src={activeVideoUrl}
                          isPlaying={isPlaying}
                          targetTimeSec={fileSecondsAt(timeSec)}
                          objectFit={BACKGROUND_BLUR_VIDEO_FIT.objectFit}
                          objectPosition={BACKGROUND_BLUR_VIDEO_FIT.objectPosition}
                          visible={previewPhase === "ready"}
                          mainVideoRef={mainVideoRef}
                        />
                      )}
                    </AtPlayhead>
                  </Box>
                  <Box style={backgroundBlurStyle} />
                </>
              ) : null}
            </Box>
          )}

          {/* The first planned source layer holds the two media decks: the
              active one is the playback clock, the audio and the picture, the
              standby waits hidden on the next kept frame. Every additional
              planned source layer gets a muted companion using the planner's
              exact destination and crop. */}
          <Box
            style={
              plannedSourceFrameStyle ?? {
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
              }
            }
            overflow="visible"
            zIndex={
              plannedMainSourceLayer?.zIndex ?? 1
            }
          >
            <Box
              position="absolute"
              inset="0"
              overflow="hidden"
              style={plannedMainMaskStyle}
            >
              {[attachMainVideo, attachDeckB].map((attachDeck, index) => (
                // biome-ignore lint/a11y/useMediaCaption: captions render via the separate interactive caption overlay; the raw video has no VTT track source to attach.
                <video
                  key={index === 0 ? "deck-a" : "deck-b"}
                  ref={attachDeck}
                  crossOrigin="anonymous"
                  style={mainVideoStyle}
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={handleLoadedMetadata}
                  onError={handleVideoError}
                  onStalled={handleVideoStalled}
                  onProgress={handleVideoProgress}
                />
              ))}
            </Box>
          </Box>

          {activeVideoUrl
            ? secondarySourceLayers.map((sourceLayer, index) => {
                return (
                  <Box
                    key={`secondary-source-${index}`}
                    style={
                      compositionPreview
                        ? plannedCompositionFrameStyle(
                            sourceLayer,
                            compositionPreview.canvas,
                          )
                        : undefined
                    }
                    overflow="visible"
                    zIndex={sourceLayer.zIndex}
                  >
                    <Box
                      position="absolute"
                      inset="0"
                      overflow="hidden"
                      style={secondarySourceMaskStyles[index]}
                    >
                      <AtPlayhead clock={playbackClock}>
                        {(timeSec) => (
                          <SplitSecondaryTile
                            src={activeVideoUrl}
                            isPlaying={isPlaying}
                            targetTimeSec={fileSecondsAt(timeSec)}
                            objectFit={sourceLayer.fit}
                            objectPosition="50% 50%"
                            cropRect={secondarySourceCrops[index]}
                            visible={previewPhase === "ready"}
                            mainVideoRef={mainVideoRef}
                          />
                        )}
                      </AtPlayhead>
                    </Box>
                  </Box>
                );
              })
            : null}

          {brollUrl ? (
            <video
              key={`broll-probe:${brollUrl}`}
              src={brollUrl}
              muted
              playsInline
              preload="metadata"
              aria-hidden="true"
              tabIndex={-1}
              onLoadedMetadata={(event) => {
                handleBrollAvailability("available");
                const durationSec = event.currentTarget.duration;
                if (Number.isFinite(durationSec) && durationSec > 0) {
                  handleBrollDuration(durationSec);
                }
              }}
              onError={() => handleBrollAvailability("failed")}
              style={{ display: "none" }}
            />
          ) : null}

          {brollUrl && activeBrollWindow && brollActive ? (
            <AtPlayhead clock={playbackClock}>
              {(timeSec) => (
                <BrollPreviewLayer
                  src={brollUrl}
                  poster={activeBrollAsset?.posterUrl ?? null}
                  window={activeBrollWindow}
                  currentTime={timeSec}
                  isPlaying={isPlaying}
                  onDuration={handleBrollDuration}
                  onAvailabilityChange={handleBrollAvailability}
                />
              )}
            </AtPlayhead>
          ) : null}

			{plannedBrollLayer?.kind === "broll-image" && plannedVisualBrollAsset?.accessUrl ? (
				<Box position="absolute" inset="0" zIndex={PREVIEW_Z.imageBroll} overflow="hidden" bg="studio.canvas">
					<img
						src={plannedVisualBrollAsset.accessUrl}
						alt=""
						style={{ width: "100%", height: "100%", objectFit: "cover" }}
					/>
				</Box>
			) : null}

          {plannedInsertedScene && compositionPreview ? (
            <InsertedScenePreview
              key={plannedInsertedScene.sceneBlockId}
              clock={playbackClock}
              scene={plannedInsertedScene}
              sceneStartSec={compositionPreview.sceneStartSec}
              canvas={compositionPreview.canvas}
              asset={insertedSceneAsset ?? null}
              animated={insertedSceneAnimated}
              font={insertedSceneFont ?? null}
              text={plannedInsertedSceneText}
              isPlaying={isPlaying}
              reducedMotion={prefersReducedMotion}
            />
          ) : null}

          </PictureEffectStage>
          <PictureEffectCovers painter={pictureEffects} footage={Boolean(plannedPictureEffects?.footage.length)} top={Boolean(plannedPictureEffects?.top.length)} />
          {compositionPreview ? (
            <AtPlayhead clock={playbackClock}>
              {(timeSec) => (
                <TileSelection
                  layers={plannedSourceLayers}
                  canvas={compositionPreview.canvas}
                  track={layoutTrack}
                  timeSec={timeSec}
                  sourceDims={plannedSourceDims}
                  sourceTimeSec={fileSecondsAt(timeSec)}
                  videoUrl={activeVideoUrl}
                  enabled={previewPhase === "ready" && layoutEvidenceState === "available" && !brollActive && !plannedInsertedScene && pictureEffects.atRest}
                />
              )}
            </AtPlayhead>
          ) : null}

          {/* The layers that follow the playhead continuously, with the planned audio state at it. */}
          <AtPlayhead clock={playbackClock}>
            {(timeSec) => {
              const plannedAudioState = plannedAudioSchedule
                ? plannedCompositionAudioState(plannedAudioSchedule, timeSec)
                : null;
              return (
                <>
                      {plannedMediaOverlayTarget && previewWidth > 0 ? (
                        <StudioMediaOverlays
                          layers={plannedMediaOverlayTarget.layers}
                          placeholders={plannedMediaOverlayTarget.placeholders}
                          scale={previewWidth / plannedMediaOverlayTarget.canvas.width}
                          currentTime={timeSec}
                          editedDurationSec={plannedMediaOverlayTarget.editedDurationSec}
                          isPlaying={isPlaying}
                          fileFor={mediaOverlayFileFor}
                          onUnreachableChange={reportUnreachableOverlay}
                        />
                      ) : null}
                      {/* Hit areas, "Try again", selection frame, grips and Crop over the painted overlays (hit areas and
                          Try again in overlay order at the painter's z, after it; chrome at z 75). */}
                      {plannedMediaOverlayTarget && previewWidth > 0 ? (
                        <StudioMediaOverlayCanvas
                          layers={plannedMediaOverlayTarget.layers}
                          placeholders={plannedMediaOverlayTarget.placeholders}
                          canvas={plannedMediaOverlayTarget.canvas}
                          scale={previewWidth / plannedMediaOverlayTarget.canvas.width}
                          currentTime={timeSec}
                          editedDurationSec={plannedMediaOverlayTarget.editedDurationSec}
                          fileFor={mediaOverlayFileFor}
                          onRetryAccess={retryMediaAccess}
                          unreachable={unreachableOverlays}
                        />
                      ) : null}

                      {/* Hidden background-music preview tracks, one per planned Music
                          Block: decorative render-parity beds with no user-facing
                          controls. Play/pause, in-point seeking and volume/fade/duck
                          ramps are driven by the per-block planned state off the shared
                          playback clock. */}
                      {compositionPlanResult && compositionPlanResult.status !== "invalid"
                        ? compositionPlanResult.plan.audioSchedule.music.map((planned) => {
                            const playback = musicBlockPlayback[planned.id];
                            const block = musicBlocks.find(
                              (candidate) => candidate.id === planned.id,
                            );
                            if (!playback?.src || !block) return null;
                            const src = playback.src;
                            return (
                              <MusicPreviewTrack
                                key={planned.id}
                                src={src}
                                planned={
                                  plannedAudioState?.music.find(
                                    (candidate) => candidate.id === planned.id,
                                  ) ?? null
                                }
                                isPlaying={isPlaying}
                                onDuration={(durationSec) => {
                                  if (!block.assetId) {
                                    setMusicUrlDurations((current) =>
                                      current[src] === durationSec
                                        ? current
                                        : { ...current, [src]: durationSec },
                                    );
                                  }
                                }}
                                onPlaybackFailure={() => {
                                  if (block.assetId) {
                                    setMusicAssetResolutions((current) => ({
                                      ...current,
                                      [block.assetId as string]: { state: "failed" },
                                    }));
                                  } else {
                                    setFailedMusicUrls((current) => ({
                                      ...current,
                                      [src]: true,
                                    }));
                                  }
                                }}
                              />
                            );
                          })
                        : null}

                      {/* One-shot SFX placements (vizard-parity.md "Music/SFX library") —
                          best-effort preview, see sfx-preview-track.tsx. Keyed on the
                          placement's own stable id (not a resolution-version suffix,
                          L7): SfxPreviewTrack's volume effect now depends on `src`
                          directly, so a newly-resolved (or re-picked) URL updates the
                          SAME mounted instance instead of needing a full remount to
                          pick up the new value. */}
                      {compositionPlanResult && compositionPlanResult.status !== "invalid"
                        ? compositionPlanResult.plan.audioSchedule.soundEffects.map((planned) => {
                            const placement = studioEdits.sfx.find(
                              (candidate) => candidate.id === planned.id,
                            );
                            if (!placement) return null;
                            const activeState = plannedAudioState?.soundEffects.find(
                              (candidate) => candidate.id === planned.id,
                            );
                            const sfxResolution = sfxAssetResolutions[placement.assetId];
                            return (
                              <SfxPreviewTrack
                                key={planned.id}
                                placement={{
                                  startSec: planned.activeRange.startSec,
                                  endSec: planned.activeRange.endSec,
                                  volume: (activeState?.volume ?? 0) * 100,
                                }}
                                src={sfxResolution?.state === "available" ? sfxResolution.url : null}
                                onPlaybackFailure={() => {
                                  setSfxAssetResolutions((current) => ({
                                    ...current,
                                    [placement.assetId]: { state: "failed" },
                                  }));
                                }}
                                isPlaying={isPlaying}
                                currentTime={timeSec}
                              />
                            );
                          })
                        : null}

                      <CensorBeepPreviewTrack
                        beep={plannedAudioState?.beep ?? null}
                        isPlaying={isPlaying}
                      />

                      {plannedTextTarget && previewWidth > 0 ? (
                        <StudioTextLayers
                          layers={plannedTextTarget.layers}
                          canvas={plannedTextTarget.canvas}
                          scale={previewWidth / plannedTextTarget.canvas.width}
                          currentTime={timeSec}
                          boundsRef={containerRef}
                        />
                      ) : null}

                      {plannedMotionGraphicTarget && previewWidth > 0 ? (
                        <StudioMotionGraphics
                          layers={plannedMotionGraphicTarget.layers}
                          insertedScenes={plannedMotionGraphicTarget.insertedScenes}
                          canvas={plannedMotionGraphicTarget.canvas}
                          scale={previewWidth / plannedMotionGraphicTarget.canvas.width}
                          currentTime={timeSec}
                          boundsRef={containerRef}
                        />
                      ) : null}
                </>
              );
            }}
          </AtPlayhead>
          {plannedAudioSchedule ? (
            <SourceAudioEnvelope clock={playbackClock} schedule={plannedAudioSchedule} setGain={setSourceAudioEnvelope} />
          ) : null}

          {sceneCaptionLayers.length > 0 ? (
            <InteractiveSceneOverlay videoContainerRef={videoContainerRef} layers={sceneCaptionLayers} insertedScenes={plannedCaptionSceneCuts} endMs={plannedEndMs} />
          ) : null}
          <AtPlayhead clock={playbackClock}>
            {(timeSec) => (
              <>
                {plannedCaptionLayer ? (
                  <InteractiveCaptionOverlay
                    videoContainerRef={videoContainerRef}
                    layer={plannedCaptionLayer}
                    currentTime={timeSec}
                    emojiFollowing={plannedEmojiFollowing}
                  />
                ) : null}
                <HeldCueEmojis
                  layers={plannedCaptionLayers}
                  timeSec={timeSec}
                  previewWidth={previewWidth}
                  timeSource={playbackClock}
                  fps={clipInfo.renderFrameRate.numerator / clipInfo.renderFrameRate.denominator}
                />
              </>
            )}
          </AtPlayhead>

          {/* The plan places the brand logo above captions and text. Wait for
              a measured preview width so the planned pixel geometry never
              flashes at zero size on first paint. */}
          {brandLogo?.url && plannedLogoLayer && previewWidth > 0 ? (
            <img
              src={brandLogo.url}
              alt=""
              aria-hidden="true"
              style={{
                ...logoPositionStyle(
                  plannedLogoLayer.position,
                  plannedLogoLayer.center,
                  previewWidth * (plannedLogoLayer.margin.xPx / compositionPreview!.canvas.width),
                  previewWidth * (plannedLogoLayer.margin.yPx / compositionPreview!.canvas.width),
                ),
                width: `${previewWidth * (plannedLogoLayer.widthPx / compositionPreview!.canvas.width)}px`,
                height: "auto",
                opacity: plannedLogoLayer.opacity,
                zIndex: PREVIEW_Z.logo,
                pointerEvents: "none",
              }}
            />
          ) : null}

          {plannedOutputTreatment?.watermark.enabled ? (
            // The export's badge file, placed in the planned output frame.
            <img
              src={watermarkBadge.src}
              alt=""
              aria-hidden="true"
              draggable={false}
              style={{
                position: "absolute",
                left: `${(plannedOutputTreatment.watermark.rectPx.x / plannedOutputTreatment.watermark.outputPx.width) * 100}%`,
                top: `${(plannedOutputTreatment.watermark.rectPx.y / plannedOutputTreatment.watermark.outputPx.height) * 100}%`,
                width: `${(plannedOutputTreatment.watermark.rectPx.width / plannedOutputTreatment.watermark.outputPx.width) * 100}%`,
                height: "auto",
                maxWidth: "none",
                pointerEvents: "none",
                userSelect: "none",
                zIndex: PREVIEW_Z.watermark,
              }}
            />
          ) : null}
        </Box>
      </Box>
    </Flex>
  );
}
