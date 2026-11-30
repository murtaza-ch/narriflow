"use client";

import { useRef, useState, useCallback, useEffect, useMemo, useLayoutEffect } from "react";
import { Box, Flex, Menu, Portal, Text } from "@chakra-ui/react";
import { Spinner } from "@narriflow/ui/components/spinner";
import watermarkBadge from "@narriflow/composition-plan/watermark-badge.png";
import {
  automaticLayoutInputFingerprint,
  captionSceneCutRanges,
  compositionAssetRef,
  insertedSceneRanges,
  interpolateCompositionCropTrack,
  planClipComposition,
  screenLayoutInputFingerprint,
  splitLayoutInputFingerprint,
  type CompositionBackgroundLayer,
  type CompositionBrollVideoLayer,
  type CompositionBrollImageLayer,
  type CompositionCaptionVisualLayer,
  type CompositionLogoVisualLayer,
  type CompositionOutputTreatmentVisualLayer,
  type CompositionTextVisualLayer,
  type CompositionMotionGraphicVisualLayer,
  type CompositionTransitionVisualLayer,
  type CompositionInsertedSceneLayer,
  type CompositionAssetAvailability,
  type CompositionActiveRange,
} from "@narriflow/composition-plan";
import {
  Smartphone,
  Square,
  Monitor,
  RectangleVertical,
  PanelsTopLeft,
  Check,
  ChevronDown,
  AlertTriangle,
  RotateCcw,
} from "lucide-react";
import {
  CLIP_AUTO_LAYOUT_ENGINE,
  clipAspectRatioOptions,
  editedToSource,
  resolveEffectiveFramingMode,
  resolveEffectiveLogoSettings,
  SCREEN_LAYOUT_ENGINE_VERSION,
  SCREEN_LAYOUT_VERSION,
  speakerLayoutOverrideFromScene,
  type LogoCenter,
  type LogoPosition,
  type SpeakerLayerRole,
  type SpeakerLayerTransform,
  type ResolvedSpeakerLayoutScene,
} from "@narriflow/validators";
import { useStudio } from "./studio-shell";
import { fetchAudioPlayback, useAudioApi } from "./tool-panels/audio-library";
import type { AspectRatio } from "./studio-shell";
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
import { PREVIEW_Z } from "./preview-stacking";
import { MusicPreviewTrack } from "./music-preview-track";
import { SfxPreviewTrack } from "./sfx-preview-track";
import { CensorBeepPreviewTrack } from "./censor-beep-preview-track";
import { SplitSecondaryTile, type SplitSecondaryTileCropRect } from "./split-secondary-tile";
import type { NormalizedCropRect } from "./normalized-crop";
import {
  activeAutoLayoutSegment,
  resetSpeakerLayerTransform,
} from "./auto-layout-preview";
import { InteractiveSpeakerLayer } from "./interactive-speaker-layer";
import {
  brollPreviewLocalTime,
  manualBrollPreviewWindow,
  type ManualBrollPreviewWindow,
} from "./broll-preview";
import {
  adoptCompositionPreviewResult,
  adoptCompositionMotion,
  compositionInvalidText,
  compositionNoticeEntries,
  manualBrollAvailabilityForPlan,
  orderedCompositionSourceLayers,
  plannedCompositionFrameStyle,
  plannedCompositionMaskStyle,
  plannedCompositionAudioState,
  plannedCompositionSourceDimensions,
  plannedCompositionUsesStackedStage,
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
import { applyStudioMotionPreview } from "./studio-editing-session";
import { createClipTransitionPreview, previewMotionStyle } from "./composition-motion-preview";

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

function speakerFrameStyle(layer: SpeakerLayerTransform): React.CSSProperties {
  return {
    position: "absolute",
    left: `${layer.frameX * 100}%`,
    top: `${layer.frameY * 100}%`,
    width: `${layer.frameWidth * 100}%`,
    height: `${layer.frameHeight * 100}%`,
    transform: `rotate(${layer.rotationDeg}deg)`,
    transformOrigin: "center",
  };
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

// Split preview (split packet C): heuristic horizontal seat positions for
// the stacked 2-up tiles, fed straight into CSS `object-position`'s X
// component. These are fixed, hand-picked positions, NOT per-segment: the
// render pipeline instead detects real face clusters per shot segment and
// re-centers each tile individually (see the worker's split framing task,
// packet B), and switches which framing (2-up vs single speaker) applies
// per segment. No face detection is available client-side, so the live
// preview always shows this same static 2-up regardless of playhead
// position — same "render is the source of truth" stance as the music
// preview comment further down in this file: good enough to block out
// where the two speakers will sit, without claiming frame-accurate parity
// with the actual export.
//
// H2 (adversarial review): these are NOT "a fraction of the source video's
// width" the way a plain centered crop's `cx` is (that's what the render
// pipeline's `TwoUpRegionSpec.cx` means, and what an earlier version of this
// comment wrongly implied these matched). Under `object-fit: cover`,
// `object-position`'s X component `p` does NOT pick a point on the
// UNSCALED source — `cover` first scales the source up until it fills the
// tile in both dimensions, THEN `p` anchors the overflow: the resulting
// VISIBLE center lands at `p*(1-r) + r/2` of the way across the source,
// where `r = tileAspect / videoAspect` is the fraction of source width the
// tile's viewport actually shows. For a 1920x1080 source stacked into 9:16
// tiles, r ~= 0.775, so the previous `0.33`/`0.67` values rendered as visible
// centers ~0.438/0.562 — far from the intended left/right seats, and close
// enough to each other to read as near-duplicate tiles.
//
// Anchoring to the source's left edge keeps the initial media position stable
// before the planned layer transform is applied.
const SPLIT_TOP_TILE_CX = 0;

const PILL_STYLES = {
  alignItems: "center",
  gap: "8px",
  px: "12px",
  h: "36px",
  bg: "transparent",
  borderWidth: "0",
  borderRadius: "l2",
  color: "studio.fg",
  fontSize: "14px",
  fontWeight: "500",
  cursor: "pointer",
  transition: "background 120ms ease, border-color 120ms ease, color 120ms ease",
  userSelect: "none",
} as const;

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
  motionStyle,
}: {
  src: string;
  poster: string | null;
  window: ManualBrollPreviewWindow;
  currentTime: number;
  isPlaying: boolean;
  onDuration: (durationSec: number) => void;
  onAvailabilityChange: (state: "available" | "failed") => void;
  motionStyle?: ReturnType<typeof previewMotionStyle>;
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
      style={motionStyle}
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

// ─── Main component ───────────────────────────────────────────────────────────

const NO_CAPTION_LAYERS: readonly CompositionCaptionVisualLayer[] = [];
const NO_INSERTED_SCENES: readonly CompositionActiveRange[] = [];

export function VideoPreview() {
  const prefersReducedMotion = usePrefersReducedMotion();
  const {
    editorDocument,
    motionPreview,
    clipInfo,
    aspectRatio, setAspectRatio,
    activeTool, setActiveTool, reportLayoutScene,
    studioEdits,
    mediaRef,
    playbackClock,
    setSourceAudioEnvelope,
    sourceVideoUrl,
    previewVideoUrl,
    sourcePurged,
    useOriginalSourceFallback,
    setUseOriginalSourceFallback,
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
    captionSelected,
    selectedTextLayerId,
    setStudioEdits,
    endCoalesce,
    isPlaying,
    playbackRate,
    duration,
    brandLogo,
    layoutAnalysis,
    layoutAnalysisFailure,
    autoLayoutAnalysis,
    splitLayoutAnalysis,
    splitLayoutFailure,
    autoLayoutAnalysisStatus,
    reportCompositionPlanStatus,
    reportCaptionLayers,
    compositionPlanQaFixture,
  } = useStudio("editorDocument", "motionPreview", "clipInfo", "aspectRatio", "setAspectRatio", "activeTool", "setActiveTool", "reportLayoutScene", "studioEdits", "mediaRef", "playbackClock", "setSourceAudioEnvelope", "sourceVideoUrl", "previewVideoUrl", "sourcePurged", "useOriginalSourceFallback", "setUseOriginalSourceFallback", "reloadPlayback", "activeVideoUrl", "activeOffsetSec", "brollUrl", "brollPreviewAsset", "visualAssets", "sceneFonts", "setBrollPreviewAsset", "editedTimeMap", "compositeToBaseEdited", "deselectCaption", "deselectTextLayer", "selectedMotionGraphicId", "deselectMotionGraphic", "captionSelected", "selectedTextLayerId", "setStudioEdits", "endCoalesce", "isPlaying", "playbackRate", "duration", "brandLogo", "layoutAnalysis", "layoutAnalysisFailure", "autoLayoutAnalysis", "splitLayoutAnalysis", "splitLayoutFailure", "autoLayoutAnalysisStatus", "reportCompositionPlanStatus", "reportCaptionLayers", "compositionPlanQaFixture");
  const audioApi = useAudioApi();
  const previewEditorDocument = useMemo(
    () => applyCompositionDocumentQaFixture(
      applyStudioMotionPreview(editorDocument, motionPreview),
      compositionPlanQaFixture,
    ),
    [compositionPlanQaFixture, editorDocument, motionPreview],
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
  const [isBuffering, setIsBuffering] = useState(false);
  const [bufferedFraction, setBufferedFraction] = useState(0);
  const [slowLoadHint, setSlowLoadHint] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [currentTime, setCurrentTime] = useState(() => playbackClock.getSnapshot());
  const [previewWidth, setPreviewWidth] = useState(0);
  // The rendered preview height is needed to map plan destinations to CSS.
  const [previewHeight, setPreviewHeight] = useState(0);
  const [selectedSpeakerRole, setSelectedSpeakerRole] =
    useState<SpeakerLayerRole | null>(null);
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
  const transitionOverlayRef = useRef<HTMLDivElement>(null);
  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const attachMainVideo = useCallback(
    (element: HTMLVideoElement | null) => {
      mainVideoRef.current = element;
      mediaRef(element);
    },
    [mediaRef],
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

  // The persisted composition plan owns every source frame. Background
  // settings remain clip-wide and sit behind any letterboxed source layers.
  const background = studioEdits.background;
  useEffect(() => {
    if (background.mode !== "image" || !background.imageUrl) {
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
  }, [background.imageUrl, background.mode]);
  const effectiveFramingMode = resolveEffectiveFramingMode(studioEdits);
  const compositionSourceIdentity = compositionAssetRef(
    "source",
    clipInfo.projectId,
  );
  const splitEngineVersion = "explicit-split-v1";
  const screenEngineVersion = SCREEN_LAYOUT_ENGINE_VERSION;
  const splitFingerprint = splitLayoutInputFingerprint({
    sourceIdentity: compositionSourceIdentity,
    clipStartSec: editorDocument.clipStartSec,
    clipEndSec: editorDocument.clipEndSec,
    deletedRanges: editorDocument.deletedRanges,
    engineVersion: splitEngineVersion,
  });
  const screenFingerprint = screenLayoutInputFingerprint({
    sourceIdentity: compositionSourceIdentity,
    clipStartSec: editorDocument.clipStartSec,
    clipEndSec: editorDocument.clipEndSec,
    deletedRanges: editorDocument.deletedRanges,
    engineVersion: screenEngineVersion,
  });
  const eligibleAutoLayoutAnalysis =
    autoLayoutAnalysis?.sourceIdentity === compositionSourceIdentity
      ? autoLayoutAnalysis
      : null;
  const automaticLayoutAnalysis =
    eligibleAutoLayoutAnalysis?.engine === CLIP_AUTO_LAYOUT_ENGINE
      ? eligibleAutoLayoutAnalysis
      : null;
  const eligibleSplitLayoutAnalysis =
    splitLayoutAnalysis?.sourceIdentity === compositionSourceIdentity
      ? splitLayoutAnalysis
      : null;
  const exactScreenLayoutAnalysis =
    layoutAnalysis?.version === SCREEN_LAYOUT_VERSION &&
    layoutAnalysis.sourceIdentity === compositionSourceIdentity &&
    layoutAnalysis.inputFingerprint === screenFingerprint
      ? layoutAnalysis
      : null;
  const exactSplitLayoutFailure =
    splitLayoutFailure?.sourceIdentity === compositionSourceIdentity &&
    splitLayoutFailure.inputFingerprint === splitFingerprint
      ? splitLayoutFailure
      : null;
  const exactScreenLayoutFailure =
    layoutAnalysisFailure?.sourceIdentity === compositionSourceIdentity &&
    layoutAnalysisFailure.inputFingerprint === screenFingerprint
      ? layoutAnalysisFailure
      : null;
  const compositionSourceDims = useMemo(() => {
    if (!sourceDims) return null;
    const durableDimensions =
      effectiveFramingMode === "screen"
        ? exactScreenLayoutAnalysis
        : effectiveFramingMode === "split"
          ? eligibleSplitLayoutAnalysis
          : automaticLayoutAnalysis;
    return plannedCompositionSourceDimensions(sourceDims, durableDimensions);
  }, [
    automaticLayoutAnalysis,
    effectiveFramingMode,
    eligibleSplitLayoutAnalysis,
    exactScreenLayoutAnalysis,
    sourceDims,
  ]);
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
      evidence: {
        automaticLayout: automaticLayoutAnalysis
            ? {
                state: "available",
                value: {
                  sourceIdentity: compositionSourceIdentity,
                  inputFingerprint: automaticLayoutInputFingerprint({
                    sourceIdentity: compositionSourceIdentity,
                    clipStartSec: editorDocument.clipStartSec,
                    clipEndSec: editorDocument.clipEndSec,
                    deletedRanges: editorDocument.deletedRanges,
                    engineVersion: CLIP_AUTO_LAYOUT_ENGINE,
                  }),
                  engineVersion: CLIP_AUTO_LAYOUT_ENGINE,
                  analysis: automaticLayoutAnalysis,
                },
              }
            : {
                state:
                  autoLayoutAnalysisStatus === "failed" ? "failed" : "missing",
              },
        splitLayout: eligibleSplitLayoutAnalysis
          ? {
              state: "available",
              value: {
                sourceIdentity: compositionSourceIdentity,
                inputFingerprint: splitLayoutInputFingerprint({
                  sourceIdentity: compositionSourceIdentity,
                  clipStartSec: eligibleSplitLayoutAnalysis.clipStartSec,
                  clipEndSec: eligibleSplitLayoutAnalysis.clipEndSec,
                  deletedRanges: eligibleSplitLayoutAnalysis.deletedRanges,
                  engineVersion: splitEngineVersion,
                }),
                engineVersion: splitEngineVersion,
                source: "explicit-detector",
                segments: eligibleSplitLayoutAnalysis.segments,
                fallbackSegments: eligibleSplitLayoutAnalysis.noSplitSegments,
              },
            }
          : exactSplitLayoutFailure
            ? { state: "failed", reason: exactSplitLayoutFailure.reason }
          : {
              state: "missing",
            },
        screenLayout:
          exactScreenLayoutAnalysis
            ? {
                state: "available",
                value: {
                  sourceIdentity: compositionSourceIdentity,
                  inputFingerprint: exactScreenLayoutAnalysis.inputFingerprint,
                  engineVersion: screenEngineVersion,
                  source: "durable-pip",
                  pictureInPicture:
                    exactScreenLayoutAnalysis.pipUsable &&
                    exactScreenLayoutAnalysis.pipRect
                      ? {
                          state: "confirmed",
                          rect: {
                            x: exactScreenLayoutAnalysis.pipRect.x,
                            y: exactScreenLayoutAnalysis.pipRect.y,
                            width: exactScreenLayoutAnalysis.pipRect.w,
                            height: exactScreenLayoutAnalysis.pipRect.h,
                          },
                        }
                      : { state: "unavailable" },
                  faceBand: exactScreenLayoutAnalysis.faceBandSegments
                    ? {
                        state: "available",
                        segments: exactScreenLayoutAnalysis.faceBandSegments,
                      }
                    : { state: "unavailable" },
                },
            }
            : exactScreenLayoutFailure
              ? { state: "failed", reason: exactScreenLayoutFailure.reason }
              : { state: "missing" },
      },
      assets: {
        backgroundImage: backgroundImageAvailability,
        music: musicAvailability,
        soundEffects: soundEffectAvailability,
			sceneVisuals: sceneVisualAvailability,
			sceneFonts: sceneFontAvailability,
        ...(graphicImageAvailability ? { motionGraphicImages: graphicImageAvailability } : {}),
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
      capabilities: {
        automaticSpeakerLayout:
          true,
        automaticSpeakerEngineVersion: CLIP_AUTO_LAYOUT_ENGINE,
        explicitSplitLayout:
          true,
        splitEngineVersion,
        screenLayout: true,
        screenEngineVersion,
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
    editorDocument,
    previewEditorDocument,
    automaticLayoutAnalysis,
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
    eligibleSplitLayoutAnalysis,
    autoLayoutAnalysisStatus,
    exactScreenLayoutAnalysis,
    exactScreenLayoutFailure,
    exactSplitLayoutFailure,
    compositionSourceDims,
    compositionPlanQaFixture,
  ]);
	const blockingSceneNotice = compositionPlanResult?.status === "invalid"
		? false
		: compositionPlanResult?.plan.notices.some((notice) => ["scene_asset_pending", "scene_asset_unavailable", "scene_font_pending", "scene_font_unavailable"].includes(notice.code)) ?? false;
  const compositionPlanStatus = blockingSceneNotice ? "blocked" : compositionPlanResult?.status ?? "unresolved";
  useEffect(() => {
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
  useEffect(() => {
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
  const compositionPreview = useMemo(() => {
    if (compositionPlanResult?.status === "invalid") return null;
    return adoptCompositionPreviewResult(
      compositionPlanResult,
      aspectRatio,
      currentTime,
    );
  }, [aspectRatio, compositionPlanResult, currentTime]);
  const plannedAudioState = useMemo(
    () =>
      compositionPlanResult && compositionPlanResult.status !== "invalid"
        ? plannedCompositionAudioState(
            compositionPlanResult.plan.audioSchedule,
            currentTime,
          )
        : null,
    [compositionPlanResult, currentTime],
  );
  const plannedSourceLayers = useMemo(
    () => orderedCompositionSourceLayers(compositionPreview?.layers ?? []),
    [compositionPreview],
  );
  useEffect(() => {
    setSourceAudioEnvelope(plannedAudioState?.source.envelopeGain ?? 1);
  }, [plannedAudioState?.source.envelopeGain, setSourceAudioEnvelope]);
  useEffect(
    () => () => setSourceAudioEnvelope(1),
    [setSourceAudioEnvelope],
  );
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
  const compositionSourceStartSec = plannedInsertedScene
    ? null
    : compositionPreview?.sourceRange?.startSec ??
      compositionPreview?.sceneStartSec ??
      null;
  const compositionSourceEndSec = plannedInsertedScene
    ? null
    : compositionPreview?.sourceRange?.endSec ??
      compositionPreview?.sceneEndSec ??
      null;
  const compositionSceneId = compositionPreview?.sceneId ?? null;
  const analyzedSpeakerLayerCount = useMemo(() => {
    const sourceTime = compositionSourceStartSec;
    if (sourceTime === null) return 0;
    const evidenceSegment = activeAutoLayoutSegment(
      automaticLayoutAnalysis?.segments ?? [],
      sourceTime,
    );
    if (evidenceSegment) return evidenceSegment.subjects.length;
    return 0;
  }, [automaticLayoutAnalysis, compositionSourceStartSec]);
  useEffect(() => {
    if (!compositionSceneId) {
      reportLayoutScene(null);
      return;
    }
    reportLayoutScene({
      id: compositionSceneId,
      startSec: compositionSourceStartSec,
      endSec: compositionSourceEndSec,
      speakerLayerCount: analyzedSpeakerLayerCount,
      speakerAnalysisStatus: automaticLayoutAnalysis
        ? "available"
        : autoLayoutAnalysisStatus === "failed"
          ? "failed"
          : "pending",
      coveredBy: plannedInsertedScene
        ? "inserted-scene"
        : plannedBrollLayer
          ? "broll"
          : null,
    });
  }, [
    analyzedSpeakerLayerCount,
    compositionSceneId,
    compositionSourceStartSec,
    compositionSourceEndSec,
    autoLayoutAnalysisStatus,
    automaticLayoutAnalysis,
    plannedBrollLayer,
    plannedInsertedScene,
    reportLayoutScene,
  ]);
  const insertedSceneAssetReference = (() => {
    const content = plannedInsertedScene?.content;
    return content?.kind === "image" || content?.kind === "video" ? content.asset : null;
  })();
  const insertedSceneAsset = insertedSceneAssetReference
    ? visualAssets.find((asset) => asset.id === insertedSceneAssetReference.id && asset.fingerprint === insertedSceneAssetReference.fingerprint)
    : null;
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
  const insertedSceneVideoRef = useRef<HTMLVideoElement | null>(null);
  const insertedSceneMotionStyle = previewMotionStyle(
    plannedInsertedScene?.motion
      ? adoptCompositionMotion(
          plannedInsertedScene.motion,
          currentTime,
          prefersReducedMotion,
        )
      : null,
    compositionPreview?.canvas ?? null,
  );
  useEffect(() => {
    const node = insertedSceneVideoRef.current;
    const content = plannedInsertedScene?.content;
    if (!node || content?.kind !== "video" || !compositionPreview) return;
    const localSec = Math.max(0, currentTime - compositionPreview.sceneStartSec);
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
  }, [compositionPreview, currentTime, isPlaying, plannedInsertedScene]);
  const activeBrollWindow = plannedBrollLayer?.activeRange ?? null;
  const brollActive = Boolean(plannedBrollLayer);
  const brollMotionStyle = previewMotionStyle(
    plannedBrollLayer?.motion
      ? adoptCompositionMotion(plannedBrollLayer.motion, currentTime, prefersReducedMotion)
      : null,
    compositionPreview?.canvas ?? null,
  );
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
  const plannedTransitionLayer = compositionPreview?.layers.find(
    (layer): layer is CompositionTransitionVisualLayer =>
      layer.kind === "transition",
  );
  const plannedOutputTreatment = compositionPreview?.layers.find(
    (layer): layer is CompositionOutputTreatmentVisualLayer =>
      layer.kind === "output-treatment",
  );
  const transitionCanvas = compositionPreview?.canvas;
  useLayoutEffect(() => {
    if (!plannedTransitionLayer || !transitionCanvas || prefersReducedMotion) return;
    const element = plannedTransitionLayer.application === "overlay"
      ? transitionOverlayRef.current
      : videoContainerRef.current;
    if (!element) return;
    const preview = createClipTransitionPreview({
      element,
      motion: plannedTransitionLayer.motion,
      canvas: transitionCanvas,
      application: plannedTransitionLayer.application,
      clock: playbackClock,
      playing: isPlaying && !isBuffering,
      rate: playbackRate,
    });
    return () => preview.dispose();
  }, [plannedTransitionLayer, transitionCanvas, playbackClock, isPlaying, isBuffering, playbackRate, prefersReducedMotion]);
  const plannedSourceDims = compositionPlanResult?.status === "invalid"
    ? null
    : compositionPlanResult?.plan.source ?? null;
  const compositionNoticeItems = compositionPreview
    ? compositionNoticeEntries(compositionPreview.notices, {
        requestedMode: compositionPreview.requestedMode,
        effectiveMode: compositionPreview.effectiveMode,
      })
    : [];
  const compositionInvalidTextValue =
    compositionPlanResult?.status === "invalid"
      ? compositionInvalidText(compositionPlanResult.error.code)
      : null;
  const compositionStatusItems = (compositionInvalidTextValue
    ? [{ key: "invalid-composition", text: compositionInvalidTextValue }]
    : compositionNoticeItems).concat(
      prefersReducedMotion &&
        [plannedInsertedScene?.motion, plannedBrollLayer?.motion, plannedTransitionLayer?.motion]
          .some((motion) => motion?.entrance || motion?.exit)
        ? [{ key: "reduced-motion", text: "Motion preview paused by reduced-motion preference." }]
        : [],
    );
  const backgroundActive = Boolean(plannedBackgroundLayer);
  const isSplit = Boolean(
    compositionPreview?.effectiveMode === "split" &&
      plannedCompositionUsesStackedStage(compositionPreview),
  );
  const isScreen = compositionPreview?.effectiveMode === "screen";
  const plannedSpeakerScene = useMemo<ResolvedSpeakerLayoutScene | null>(() => {
    const speakerRoles = plannedSourceLayers.map((layer) => layer.speaker?.role);
    const supportsManualOverride =
      (speakerRoles.length === 1 && speakerRoles[0] === "single") ||
      (speakerRoles.length === 2 &&
        speakerRoles.includes("top") &&
        speakerRoles.includes("bottom"));
    if (
      !compositionPreview ||
      plannedSourceLayers.length === 0 ||
      plannedSourceLayers.some((layer) => !layer.speaker) ||
      !supportsManualOverride
    ) {
      return null;
    }
    return {
      startSec: compositionPreview.sceneStartSec,
      endSec: compositionPreview.sceneEndSec,
      layout: plannedSourceLayers.length === 2 ? "two-up" : "single",
      layers: plannedSourceLayers.map((layer) => ({ ...layer.speaker!.transform })),
      overrideId: plannedSourceLayers[0]!.speaker!.overrideId,
    };
  }, [compositionPreview, plannedSourceLayers]);
  const activeSpeakerScene = plannedSpeakerScene;
  const activeSpeakerSceneKey = activeSpeakerScene
    ? `${aspectRatio}:${activeSpeakerScene.startSec.toFixed(3)}:${activeSpeakerScene.endSec.toFixed(3)}:${activeSpeakerScene.layout}`
    : null;

  useEffect(() => {
    if (captionSelected || selectedTextLayerId) {
      setSelectedSpeakerRole(null);
    }
  }, [captionSelected, selectedTextLayerId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the scene key intentionally invalidates selection when scene boundaries change.
  useEffect(() => {
    if (
      selectedSpeakerRole &&
      !activeSpeakerScene?.layers.some((layer) => layer.role === selectedSpeakerRole)
    ) {
      setSelectedSpeakerRole(null);
    }
  }, [activeSpeakerSceneKey, activeSpeakerScene, selectedSpeakerRole]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedSpeakerRole(null);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const selectSpeakerLayer = useCallback(
    (role: SpeakerLayerRole) => {
      deselectCaption();
      deselectTextLayer();
      if (selectedMotionGraphicId) deselectMotionGraphic();
      setSelectedSpeakerRole(role);
    },
    [deselectCaption, deselectTextLayer, selectedMotionGraphicId, deselectMotionGraphic],
  );

  const updateSpeakerLayer = useCallback(
    (nextLayer: SpeakerLayerTransform, gesture: string) => {
      if (!activeSpeakerScene) return;
      setStudioEdits(
        (previous) => {
          const nextScene = {
            ...activeSpeakerScene,
            layers: activeSpeakerScene.layers.map((layer) =>
              layer.role === nextLayer.role ? nextLayer : layer,
            ),
          };
          const id =
            activeSpeakerScene.overrideId ??
            `speaker-scene-${crypto.randomUUID()}`;
          const override = speakerLayoutOverrideFromScene(nextScene, aspectRatio, id);
          const withoutCurrent = previous.speakerLayoutOverrides.filter(
            (candidate) => candidate.id !== activeSpeakerScene.overrideId,
          );
          return {
            ...previous,
            speakerLayoutOverrides: [...withoutCurrent.slice(-63), override],
          };
        },
        `${activeSpeakerSceneKey ?? "speaker-scene"}:${gesture}`,
      );
    },
    [activeSpeakerScene, activeSpeakerSceneKey, aspectRatio, setStudioEdits],
  );

  const resetActiveSpeakerLayer = useCallback((role: SpeakerLayerRole) => {
    if (!activeSpeakerScene) return;
    setStudioEdits((previous) => {
      if (!activeSpeakerScene.overrideId) return previous;

      if (plannedSourceLayers.length === 0) return previous;
      const defaults = {
        ...activeSpeakerScene,
        overrideId: null,
        layers: plannedSourceLayers.map((layer) => ({
          ...layer.speaker!.defaultTransform,
        })),
      };
      const reset = resetSpeakerLayerTransform(
        activeSpeakerScene.layers,
        defaults.layers,
        role,
      );
      if (!reset.changed) return previous;

      const nextScene = { ...activeSpeakerScene, layers: reset.layers };
      const withoutCurrent = previous.speakerLayoutOverrides.filter(
        (candidate) => candidate.id !== activeSpeakerScene.overrideId,
      );

      return {
        ...previous,
        speakerLayoutOverrides: reset.isFullyReset
          ? withoutCurrent
          : [
              ...withoutCurrent.slice(-63),
              speakerLayoutOverrideFromScene(
                nextScene,
                aspectRatio,
                activeSpeakerScene.overrideId,
              ),
            ],
      };
    });
    endCoalesce();
  }, [activeSpeakerScene, aspectRatio, endCoalesce, plannedSourceLayers, setStudioEdits]);

  const autoTwoUp = activeSpeakerScene?.layout === "two-up";
  const hasSecondarySource = plannedSourceLayers.length > 1 || autoTwoUp;
  const backgroundStageStyle: React.CSSProperties = plannedBackgroundLayer
    ? plannedBackgroundLayer.imageRef && background.imageUrl
      ? {
          backgroundImage: `url(${background.imageUrl})`,
          backgroundSize: "cover",
          backgroundPosition: "center",
          backgroundColor: plannedBackgroundLayer.color,
        }
      : { backgroundColor: plannedBackgroundLayer.color }
    : {};

  const resetLoadIndicators = useCallback(() => {
    setVideoLoaded(false);
    setLoadError(false);
    setIsStalled(false);
    setIsBuffering(false);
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
  const handleVideoError = useCallback(() => {
    setLoadError(true);
    setVideoLoaded(false);
  }, []);
  const handleVideoStalled = useCallback(() => setIsStalled(true), []);
  const handleVideoProgress = useCallback(
    (event: React.SyntheticEvent<HTMLVideoElement>) => {
      const video = event.currentTarget;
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

  useEffect(() => playbackClock.subscribe(() => {
    setCurrentTime(playbackClock.getSnapshot());
  }), [playbackClock]);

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

  // Distinguish "generating" (no proxy yet, but one can still arrive) from
  // "unavailable" (no proxy, and none ever can — the source was purged)
  // from "loading"/"errored"/"ready" once something is actually playing.
  // "generating" is the honest default: it means we deliberately haven't
  // started loading anything yet because the proxy isn't ready and the user
  // hasn't opted into the full-source fallback — surfacing this honestly is
  // the whole point of Problem A (silently falling back used to cost ~44s).
  // Once past that gate, activeVideoUrl is always set — it's either the
  // proxy, or the source the fallback button already required to be
  // present before it could be clicked — so there's no reachable "nothing
  // loaded" state left to model here (there used to be one; it was dead).
  // Split packet C (reused by screen packet C): file-local seconds (the same
  // unit `video.currentTime` reads on the main video) the secondary bottom
  // tile should be showing right now — runs the clock's edited time back
  // through `editedToSource` + `activeOffsetSec`, the exact reverse of what
  // `playerRippleStartSec` above does for the clip's opening instant. Only
  // meaningful (and only computed) while split or screen is active; the tile
  // that consumes it doesn't otherwise exist.
  const secondaryTileTargetTimeSec = hasSecondarySource
    ? editedToSource(editedTimeMap, compositeToBaseEdited(currentTime)) - activeOffsetSec
    : 0;

  const autoMainLayer = activeSpeakerScene?.layers.find((layer) =>
    activeSpeakerScene.layout === "two-up" ? layer.role === "top" : layer.role === "single",
  );
  const plannedMainSourceLayer = plannedSourceLayers[0];
  const autoMainCrop = useMemo(() => {
    if (!plannedMainSourceLayer || !plannedSourceDims) return null;
    const crop = interpolateCompositionCropTrack(
      plannedMainSourceLayer.sourceCrop,
      plannedMainSourceLayer.sourceCropTrack,
      currentTime,
    );
    return {
      x: crop.x / plannedSourceDims.width,
      y: crop.y / plannedSourceDims.height,
      w: crop.width / plannedSourceDims.width,
      h: crop.height / plannedSourceDims.height,
    };
  }, [plannedMainSourceLayer, plannedSourceDims, currentTime]);
  const secondarySourceLayers = plannedSourceLayers.slice(1);
  const secondarySourceCrops = secondarySourceLayers.map(
    (layer): SplitSecondaryTileCropRect | null => {
      if (
        layer.fit === "contain" ||
        !plannedSourceDims ||
        !compositionPreview ||
        previewWidth <= 0 ||
        previewHeight <= 0
      ) {
        return null;
      }
      const crop = interpolateCompositionCropTrack(
        layer.sourceCrop,
        layer.sourceCropTrack,
        currentTime,
      );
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

  const previewPhase: "generating" | "unavailable" | "loading" | "error" | "ready" =
    !previewVideoUrl && !useOriginalSourceFallback
      ? sourcePurged
        ? "unavailable"
        : "generating"
      : loadError
        ? "error"
        : videoLoaded
          ? "ready"
          : "loading";

  const autoMainVideoStyle = explicitCropVideoStyle(
    autoMainCrop,
    previewWidth * (autoMainLayer?.frameWidth ?? 1),
    previewHeight * (autoMainLayer?.frameHeight ?? (autoTwoUp ? 0.5 : 1)),
    previewPhase === "ready",
  );
  const plannedMainVideoStyle =
    plannedMainSourceLayer && plannedSourceDims && previewWidth > 0 && previewHeight > 0
      ? plannedCompositionVideoStyle(
          plannedMainSourceLayer,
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
          currentTime,
        )
      : null;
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
      {/* Controls bar */}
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
        {/* Aspect ratio menu */}
        <Menu.Root
          onSelect={({ value }) => setAspectRatio(value as AspectRatio)}
          positioning={{ placement: "bottom" }}
        >
          <Menu.Trigger asChild>
            <Flex
              as="button"
              {...PILL_STYLES}
              _hover={{ bg: "studio.raised", color: "studio.fg" }}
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
              <Menu.Content
                minW="220px"
                p="1"
                bg="studio.surface"
                borderWidth="0"
                borderRadius="12px"
                boxShadow="none"
              >
                {Object.entries(ASPECT_RATIO_CONFIG).map(([ratio, cfg]) => {
                  const isCurrent = aspectRatio === ratio;
                  return (
                    <Menu.Item
                      key={ratio}
                      value={ratio}
                      gap="2.5"
                      h="36px"
                      px="2.5"
                      borderRadius="8px"
                      color="studio.fg"
                      bg="transparent"
                      _hover={{ bg: "studio.raised" }}
                      _highlighted={{ bg: "studio.raised" }}
                      cursor="pointer"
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

        {/* Opens the same scene layout gallery shown in the inspector. */}
        <Flex
          as="button"
          {...PILL_STYLES}
          bg={activeTool === "layout" ? "studio.raised" : "transparent"}
          _hover={{ bg: "studio.raised", color: "studio.fg" }}
          onClick={() => setActiveTool("layout")}
          title="Open scene layouts"
          aria-label="Open scene layouts"
        >
          <PanelsTopLeft size={16} />
          Layout
        </Flex>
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
          {/* Clip background sits behind letterboxed source layers. */}
          {backgroundActive && (
            <Box position="absolute" inset="0" style={backgroundStageStyle} />
          )}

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
                borderWidth="1px"
                borderStyle="dashed"
                borderColor={previewPhase === "error" ? "studio.dangerBorder" : "studio.borderStrong"}
                borderRadius="l2"
                color="studio.fgSubtle"
                p="4"
              >
                {previewPhase === "generating" && (
                  <>
                    <Spinner size="sm" />
                    <Text fontSize="12px" color="studio.fgMuted">
                      Preview generating…
                    </Text>
                    <Text fontSize="11px" color="studio.fgSubtle" textAlign="center">
                      A lightweight preview is being cut for this clip — this
                      usually takes a minute or two.
                    </Text>
                    {sourceVideoUrl && (
                      <>
                        <Flex
                          as="button"
                          onClick={() => setUseOriginalSourceFallback(true)}
                          align="center"
                          gap="1.5"
                          px="10px"
                          h="28px"
                          borderRadius="l2"
                          borderWidth="1px"
                          borderColor="studio.borderStrong"
                          color="studio.fg"
                          fontSize="12px"
                          fontWeight="500"
                          cursor="pointer"
                          transition="background 120ms ease, border-color 120ms ease"
                          _hover={{ bg: "studio.raised", borderColor: "studio.fgSubtle" }}
                        >
                          Use original source instead
                        </Flex>
                        <Text fontSize="10px" color="studio.fgSubtle" textAlign="center">
                          Can be slow to load for long sources.
                        </Text>
                      </>
                    )}
                  </>
                )}

                {previewPhase === "unavailable" && (
                  <>
                    <Monitor size={28} strokeWidth={1.5} />
                    <Text fontSize="12px" color="studio.fgMuted">
                      Preview unavailable
                    </Text>
                    <Text fontSize="11px" color="studio.fgSubtle" textAlign="center">
                      This project&rsquo;s source video has been removed, so a
                      preview can no longer be generated for this clip.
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
                    <Text fontSize="12px" color="studio.danger" textAlign="center">
                      Couldn&rsquo;t load the video preview
                    </Text>
                    <Flex
                      as="button"
                      onClick={handleRetry}
                      align="center"
                      gap="1.5"
                      px="10px"
                      h="28px"
                      borderRadius="l2"
                      borderWidth="1px"
                      borderColor="studio.borderStrong"
                      color="studio.fg"
                      fontSize="12px"
                      fontWeight="500"
                      cursor="pointer"
                      transition="background 120ms ease, border-color 120ms ease"
                      _hover={{ bg: "studio.raised", borderColor: "studio.fgSubtle" }}
                    >
                      <RotateCcw size={12} />
                      Retry
                    </Flex>
                  </>
                )}
              </Flex>
            </Flex>
          )}

          {/* The first planned source layer keeps the existing media element
              mounted so it remains the playback clock and audio source.
              Every additional planned source layer gets a muted companion
              using the planner's exact destination and crop. */}
          <Box
            style={
              plannedSourceFrameStyle ?? (autoMainLayer
                ? speakerFrameStyle(autoMainLayer)
                : {
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: hasSecondarySource ? "50%" : 0,
                  })
            }
            overflow="visible"
            zIndex={
              plannedMainSourceLayer?.zIndex ?? 1
            }
            borderBottomWidth={hasSecondarySource && !plannedSourceFrameStyle ? "1px" : "0"}
            borderColor="studio.border"
          >
            <Box
              position="absolute"
              inset="0"
              overflow="hidden"
              bg={plannedMainSourceLayer?.fit === "contain" ? "black" : undefined}
              style={plannedMainMaskStyle}
            >
              {/* biome-ignore lint/a11y/useMediaCaption: captions render via the separate interactive caption overlay; the raw video has no VTT track source to attach. */}
              <video
                ref={attachMainVideo}
                style={
                  plannedMainVideoStyle ?? autoMainVideoStyle ?? {
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    objectFit: isScreen ? "contain" : "cover",
                    objectPosition: isSplit ? `${SPLIT_TOP_TILE_CX * 100}% 50%` : undefined,
                    display: previewPhase === "ready" ? "block" : "none",
                  }
                }
                playsInline
                preload="metadata"
                onLoadedMetadata={handleLoadedMetadata}
                onError={handleVideoError}
                onStalled={handleVideoStalled}
                onSeeking={() => setIsBuffering(true)}
                onSeeked={() => setIsBuffering(false)}
                onWaiting={() => setIsBuffering(true)}
                onPlaying={() => setIsBuffering(false)}
                onProgress={handleVideoProgress}
              />
            </Box>
            {activeSpeakerScene && autoMainLayer ? (
              <InteractiveSpeakerLayer
                layer={autoMainLayer}
                canvasRef={videoContainerRef}
                selected={selectedSpeakerRole === autoMainLayer.role}
                onSelect={() => selectSpeakerLayer(autoMainLayer.role)}
                onChange={updateSpeakerLayer}
                onGestureEnd={endCoalesce}
                onReset={() => resetActiveSpeakerLayer(autoMainLayer.role)}
              />
            ) : null}
          </Box>

          {activeVideoUrl
            ? secondarySourceLayers.map((sourceLayer, index) => {
                const speakerLayer = sourceLayer.speaker?.transform ?? null;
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
                      bg={sourceLayer.fit === "contain" ? "black" : undefined}
                      style={secondarySourceMaskStyles[index]}
                    >
                      <SplitSecondaryTile
                        src={activeVideoUrl}
                        isPlaying={isPlaying}
                        targetTimeSec={secondaryTileTargetTimeSec}
                        objectFit={sourceLayer.fit}
                        objectPosition="50% 50%"
                        cropRect={secondarySourceCrops[index]}
                        visible={previewPhase === "ready"}
                        mainVideoRef={mainVideoRef}
                      />
                    </Box>
                    {activeSpeakerScene && speakerLayer ? (
                      <InteractiveSpeakerLayer
                        layer={speakerLayer}
                        canvasRef={videoContainerRef}
                        selected={selectedSpeakerRole === speakerLayer.role}
                        onSelect={() => selectSpeakerLayer(speakerLayer.role)}
                        onChange={updateSpeakerLayer}
                        onGestureEnd={endCoalesce}
                        onReset={() => resetActiveSpeakerLayer(speakerLayer.role)}
                      />
                    ) : null}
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
            <BrollPreviewLayer
              src={brollUrl}
              poster={activeBrollAsset?.posterUrl ?? null}
              window={activeBrollWindow}
              currentTime={currentTime}
              isPlaying={isPlaying}
              onDuration={handleBrollDuration}
              onAvailabilityChange={handleBrollAvailability}
              motionStyle={brollMotionStyle}
            />
          ) : null}

			{plannedBrollLayer?.kind === "broll-image" && plannedVisualBrollAsset?.accessUrl ? (
				<Box position="absolute" inset="0" zIndex={PREVIEW_Z.imageBroll} overflow="hidden" bg="studio.canvas" style={brollMotionStyle}>
					<img
						src={plannedVisualBrollAsset.accessUrl}
						alt=""
						style={{ width: "100%", height: "100%", objectFit: "cover" }}
					/>
				</Box>
			) : null}

          {plannedInsertedScene ? (
            <Flex key={plannedInsertedScene.sceneBlockId} position="absolute" inset="0" zIndex={PREVIEW_Z.insertedScene} align="center" justify="center" overflow="hidden" bg={plannedInsertedScene.content.kind === "color" ? plannedInsertedScene.content.color : plannedInsertedScene.content.kind === "text" ? plannedInsertedScene.content.backgroundColor : plannedInsertedScene.content.backgroundColor} style={insertedSceneMotionStyle}>
              {plannedInsertedScene.content.kind === "text" ? (
                plannedInsertedSceneText ? (
                  <Text maxW={`${plannedInsertedSceneText.maxWidthPx}px`} textAlign="center" whiteSpace="pre" fontFamily={insertedSceneFont ? sceneFontPreviewFamily(insertedSceneFont) : systemSceneFontPreviewFamily(plannedInsertedScene.content.fontFamily)} fontSize={`${plannedInsertedSceneText.fontSizePx}px`} fontWeight={insertedSceneFont?.weight ?? 700} fontStyle={insertedSceneFont?.style.toLowerCase().includes("italic") ? "italic" : "normal"} lineHeight={`${plannedInsertedSceneText.lineHeightPx}px`} color={plannedInsertedScene.content.color}>{plannedInsertedSceneText.text}</Text>
                ) : null
              ) : plannedInsertedScene.content.kind === "image" && insertedSceneAsset?.accessUrl ? (
                <img src={insertedSceneAsset.accessUrl} alt="" style={{ width: "100%", height: "100%", objectFit: plannedInsertedScene.content.fit }} />
              ) : plannedInsertedScene.content.kind === "video" && insertedSceneAsset?.accessUrl ? (
                <Box width="full" height="full">
                  <video ref={insertedSceneVideoRef} src={insertedSceneAsset.accessUrl} muted={plannedInsertedScene.content.muted} autoPlay playsInline style={{ width: "100%", height: "100%", objectFit: plannedInsertedScene.content.fit }} />
                </Box>
              ) : null}
            </Flex>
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
                    currentTime={currentTime}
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
              currentTime={currentTime}
              boundsRef={containerRef}
            />
          ) : null}

          {plannedMotionGraphicTarget && previewWidth > 0 ? (
            <StudioMotionGraphics
              layers={plannedMotionGraphicTarget.layers}
              insertedScenes={plannedMotionGraphicTarget.insertedScenes}
              canvas={plannedMotionGraphicTarget.canvas}
              scale={previewWidth / plannedMotionGraphicTarget.canvas.width}
              currentTime={currentTime}
              boundsRef={containerRef}
            />
          ) : null}

          {sceneCaptionLayers.length > 0 ? (
            <InteractiveSceneOverlay videoContainerRef={videoContainerRef} layers={sceneCaptionLayers} insertedScenes={plannedCaptionSceneCuts} endMs={plannedEndMs} />
          ) : null}
          {plannedCaptionLayer ? (
            <InteractiveCaptionOverlay
              videoContainerRef={videoContainerRef}
              layer={plannedCaptionLayer}
              currentTime={currentTime}
              emojiFollowing={plannedEmojiFollowing}
            />
          ) : null}
          <HeldCueEmojis
            layers={plannedCaptionLayers}
            timeSec={currentTime}
            previewWidth={previewWidth}
            timeSource={playbackClock}
            fps={clipInfo.renderFrameRate.numerator / clipInfo.renderFrameRate.denominator}
          />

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

          {plannedTransitionLayer?.application === "overlay" ? (
            <Box
              position="absolute"
              inset="0"
              ref={transitionOverlayRef}
              bg={plannedTransitionLayer.color}
              style={{ opacity: 0 }}
              pointerEvents="none"
              zIndex={PREVIEW_Z.transition}
              aria-hidden="true"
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
