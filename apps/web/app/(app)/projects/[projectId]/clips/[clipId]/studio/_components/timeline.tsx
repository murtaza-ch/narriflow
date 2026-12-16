"use client";

import { memo, useRef, useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { Box, Flex, Text, Slider, Popover, Portal, Stack, Tooltip } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { toaster } from "@narriflow/ui/components/toaster";
import {
  PanelBottomClose,
  PanelBottomOpen,
  Scissors,
  Trash2,
  SkipBack,
  Play,
  Pause,
  SkipForward,
  ZoomIn,
  ZoomOut,
  Undo2,
  AudioLines,
  Magnet,
  Film,
  Image as ImageIcon,
  Clapperboard,
  Type,
  Heading,
  Music,
  Blend,
  Images,
  LayoutPanelTop,
  Wand2,
} from "lucide-react";
import {
  editedToSource,
  sourceToEdited,
  sourceRangeToEdited,
  brollQueryForClip,
  planBrollCutaways,
  silenceLeadInSec,
} from "@narriflow/validators";
import type { EditedTimeMap, SceneBlock, SourceRange, TranscriptUtterance } from "@narriflow/validators";
import { canWriteSceneBlock, nearestSceneDropSec, sceneDropBoundaries as sceneDropBoundariesFrom, sceneDurationRange, sceneMoveAnchor } from "./timeline-scene-edits";
import type { ClipPreviewPeaks } from "@narriflow/validators/clip-preview-peaks";
import { useStudio } from "./studio-shell";
import { REMOVE_SILENCE_DEFAULTS, silenceCuts } from "./cleanup-cuts";
import { resolveTrimPosition, trimLimits, trimSourceCeilingSec } from "./trim-control";
import { usePlaybackTime } from "./playback-clock";
import { deletedRangesToCutMarkers, projectSegmentToEdited, type CutMarker } from "./edited-timeline";
import { loadClipPreviewPeaks, sampleAmplitudeAtSourceTime } from "./waveform-peaks";
import {
  getCachedTimelineThumbnail,
  requestTimelineThumbnail,
  setTimelineThumbnailPlaybackActive,
  type ThumbnailVideoKind,
} from "./timeline-preview-manager";
import {
  loadTrimTranscript,
  prefetchTrimTranscript,
  type TrimTranscript,
} from "./trim-transcript-cache";
import {
  TIMELINE_ZOOM_MAX,
  TIMELINE_ZOOM_MIN,
  timelineZoomMin,
  zoomForFitToSentence,
  zoomForFitToWord,
  zoomForWheel,
  zoomOutStep,
} from "./timeline-zoom";
import { labelForTimelineSegment } from "./subtitle-lines";
import { manualBrollPreviewWindow } from "./broll-preview";
import { studioSliderCss } from "./tool-panels/panel-ui";
import { MUSIC_LANE_EMPTY_HEIGHT, MUSIC_LANE_HEIGHT, MusicLane } from "./music-lane";
import { type DropLayout, LibraryDropLayer, useLibraryDragKind, useLibraryDropSurface } from "./library-drag-layer";
// The Text panel's timing fields use the same floor, so a chip retime cannot collapse a layer to a sliver.
import { MIN_TEXT_LAYER_DURATION_SEC, snapTextLayerMove, textChipRows, textLayerSeekTarget, textLayerSnapTargets } from "./text-layer-commands";
import { showTextPanelTab } from "./text-panel-tab";
import { GraphicsLane, graphicsLaneHeight } from "./graphics-lane";
import { hasLayoutLane, LAYOUT_LANE_HEIGHT, LayoutLane, layoutLaneLabel } from "./layout/layout-lane";
import { ANIMATION_LANE_HEIGHT, AnimationLane } from "./animation-lane";
import { useTransitionsPanelTab } from "./transitions-panel-tab";
import { motionGraphicRows } from "./graphics-lane-model";
import { MediaLane, mediaLaneHeight } from "./media-lane";
import { mediaOverlayRows } from "./media-lane-model";

// ─── Helpers ──────────────────────────────────────────────────────────────────

// Frame-accurate MM:SS.ff readout — sub-second precision that the shared
// integer-second formatTimecode helper intentionally doesn't cover.
function formatTimecode(secs: number) {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  const f = Math.floor((secs % 1) * 100);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(f).padStart(2, "0")}`;
}

function formatRulerLabel(secs: number) {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// ─── Thumbnail strip (canvas-based, memory-only session cache) ───────────────

function drawCachedStrip(
  target: HTMLCanvasElement,
  cached: HTMLCanvasElement,
  width: number,
  height: number,
) {
  const ctx = target.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(cached, 0, 0, width, height);
}

/**
 * Renders one cached canvas strip per segment. The canvas is intentionally capped
 * in internal pixel width so long clips do not create huge browser surfaces.
 */
const SegmentThumbnails = memo(function SegmentThumbnails({
  thumbnailVideoUrl,
  videoKind,
  offsetSec,
  sourcePreviewId,
  clipStartSec,
  editedStartSec,
  editedEndSec,
  editedTimeMap,
  cutsSignature,
  width,
  height,
}: {
  /** The proxy when one exists, else the source once the user has opted
   *  in, else null — same resolution rule as the main player's
   *  `activeVideoUrl` (see studio-shell.tsx), so the timeline never opens a
   *  full-source reader the player itself wouldn't also open. */
  thumbnailVideoUrl: string | null;
  videoKind: ThumbnailVideoKind;
  /** Source time -> `thumbnailVideoUrl`-local time offset (studio-shell.tsx's
   *  `activeOffsetSec`). Subtracted from every seek target before it reaches
   *  the hidden scrub `<video>` — see `sourceTimeToVideoTime`. */
  offsetSec: number;
  sourcePreviewId: string;
  clipStartSec: number;
  /** Fix 6 (Phase B hardening): this block's own EDITED-timeline span —
   *  exactly what it's drawn at (see TimelineSegmentBlock's `x`/`w`), not
   *  the segment's raw uncut source span. A segment straddling a cut is
   *  drawn narrower than its full source range; sampling must walk THIS
   *  span through `editedTimeMap` so every thumbnail frame comes from kept
   *  footage, matching what the block's own width already implies. */
  editedStartSec: number;
  editedEndSec: number;
  editedTimeMap: EditedTimeMap;
  /** Short signature of the clip's current `deletedRanges` — part of the
   *  thumbnail cache key (see timeline-preview-manager.ts's `cacheKeyFor`)
   *  so a strip captured under one cut layout can't be handed back once
   *  the cuts change. */
  cutsSignature: string;
  width: number;
  height: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");

  const renderWidth = Math.max(1, Math.round(width));
  const renderHeight = Math.max(1, Math.round(height));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || height <= 0) return;

    canvas.width = renderWidth;
    canvas.height = renderHeight;

    const cachedRefined = getCachedTimelineThumbnail({
      sourcePreviewId,
      videoKind,
      clipStartSec,
      editedStartSec,
      editedEndSec,
      cutsSignature,
      width: renderWidth,
      height: renderHeight,
      quality: "refined",
    });
    const cachedCoarse = getCachedTimelineThumbnail({
      sourcePreviewId,
      videoKind,
      clipStartSec,
      editedStartSec,
      editedEndSec,
      cutsSignature,
      width: renderWidth,
      height: renderHeight,
      quality: "coarse",
    });
    const cached = cachedRefined ?? cachedCoarse;

    if (cached) {
      drawCachedStrip(canvas, cached, renderWidth, renderHeight);
      setStatus("ready");
      if (cachedRefined) return;
    } else {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.clearRect(0, 0, renderWidth, renderHeight);
      // Canvas can't consume theme tokens — literal matches studio.subtle.
      ctx.fillStyle = "#14171C";
      ctx.fillRect(0, 0, renderWidth, renderHeight);
      ctx.fillStyle = "rgba(255,255,255,0.04)";
      for (let x = 0; x < renderWidth; x += 42) {
        ctx.fillRect(x, 0, 18, renderHeight);
      }
    }

    setStatus(thumbnailVideoUrl ? (cached ? "ready" : "loading") : "idle");

    if (!thumbnailVideoUrl) return;

    const editedDuration = editedEndSec - editedStartSec;
    if (editedDuration <= 0) return;

    let cancelled = false;
    const drawStrip = (strip: HTMLCanvasElement, isComplete: boolean) => {
      if (cancelled) return;
      const target = canvasRef.current;
      if (!target) return;
      drawCachedStrip(target, strip, renderWidth, renderHeight);
      if (isComplete) setStatus("ready");
    };

    const cancelCoarse =
      cachedCoarse || cachedRefined
        ? () => {}
        : requestTimelineThumbnail({
            sourcePreviewId,
            sourceVideoUrl: thumbnailVideoUrl,
            videoKind,
            offsetSec,
            clipStartSec,
            editedStartSec,
            editedEndSec,
            editedTimeMap,
            cutsSignature,
            width: renderWidth,
            height: renderHeight,
            quality: "coarse",
            onFrame: drawStrip,
            onError: () => {
              if (!cancelled) setStatus("error");
            },
          });

    let cancelRefined = () => {};
    const refinedTimer = window.setTimeout(() => {
      if (cancelled || cachedRefined) return;
      cancelRefined = requestTimelineThumbnail({
        sourcePreviewId,
        sourceVideoUrl: thumbnailVideoUrl,
        videoKind,
        offsetSec,
        clipStartSec,
        editedStartSec,
        editedEndSec,
        editedTimeMap,
        cutsSignature,
        width: renderWidth,
        height: renderHeight,
        quality: "refined",
        onFrame: drawStrip,
        onError: () => {
          if (!cancelled) setStatus(cachedCoarse ? "ready" : "error");
        },
      });
    }, cachedCoarse ? 60 : 180);

    return () => {
      cancelled = true;
      window.clearTimeout(refinedTimer);
      cancelCoarse();
      cancelRefined();
    };
  }, [
    clipStartSec,
    cutsSignature,
    editedEndSec,
    editedStartSec,
    editedTimeMap,
    height,
    offsetSec,
    renderHeight,
    renderWidth,
    sourcePreviewId,
    thumbnailVideoUrl,
    videoKind,
    width,
  ]);

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        // Literals match studio.surface / studio.subtle (canvas strip chrome).
        background:
          status === "ready"
            ? "#171B21"
            : "linear-gradient(90deg, #171B21 0%, #1B2027 45%, #14171C 100%)",
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: "100%",
          height: "100%",
          display: "block",
          opacity: status === "ready" ? 1 : 0.55,
          transition: "opacity 120ms ease",
        }}
      />
    </div>
  );
});

// ─── Waveform canvas ──────────────────────────────────────────────────────────

// Keep the waveform crisp at word-level zoom. The previous 2,400px cap was
// stretched across 25k+ CSS pixels, turning individual peaks into a blurred
// band. 16,384 stays within conservative canvas limits while keeping the
// high-zoom waveform readable and the draw loop inexpensive.
const MAX_WAVEFORM_CANVAS_WIDTH = 16_384;
/** Quiet bars: 2px mirrored bars every 4px, inset 6px top and bottom; a pause draws as a 2px dot. */
const WAVE_BAR_WIDTH = 2;
const WAVE_BAR_STEP = 4;
const WAVE_BAR_PAD_Y = 6;
/** Unplayed audio is grey; what has played is accent. Pause dots draw at half their bars' strength. */
const WAVE_UNPLAYED_ALPHA = { bar: 0.24, dot: 0.12 } as const;
const WAVE_PLAYED_ALPHA = { bar: 1, dot: 0.5 } as const;

const WaveformCanvas = memo(function WaveformCanvas({
  utterances,
  editedTimeMap,
  duration,
  width,
  height,
  waveformPeaksUrl,
  compositeToBaseEdited,
  isInsertedSceneTime,
  playedRef,
}: {
  utterances: TranscriptUtterance[];
  /** Vizard-parity Phase B step 8: pixel positions on this canvas are
   *  EDITED-timeline seconds (the ruler's own unit) — converted through the
   *  map to absolute source seconds before matching speech/word ranges, so
   *  the waveform's "loud" regions line up with the transcript even once
   *  cuts exist. Identity map (no deletions) makes this pixel-for-pixel the
   *  same computation as before ripple existed. */
  editedTimeMap: EditedTimeMap;
  duration: number;
  width: number;
  height: number;
  /** API-relative authenticated endpoint for validated real amplitude data. */
  waveformPeaksUrl: string | null;
  compositeToBaseEdited: (timeSec: number) => number;
  isInsertedSceneTime: (timeSec: number) => boolean;
  /** The played layer's clip box. TimelinePlayhead slides it (and counter-slides its canvas) by
   *  transform, so the played/unplayed split moves every frame without a redraw. */
  playedRef: RefObject<HTMLDivElement | null>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playedCanvasRef = useRef<HTMLCanvasElement>(null);
  // Drawn in CSS pixels, stored at up to 2x device pixels so 2px bars stay crisp on retina.
  const logicalWidth = Math.max(1, Math.ceil(width));
  const pixelRatio = typeof window === "undefined" ? 1 : Math.min(2, window.devicePixelRatio || 1);
  const canvasWidth = Math.max(1, Math.min(MAX_WAVEFORM_CANVAS_WIDTH, Math.ceil(width * pixelRatio)));
  const canvasHeight = Math.max(1, Math.round(height * pixelRatio));
  const timingIndex = useMemo(() => {
    const speechRanges = utterances
      .map((u) => ({ startSec: u.startSec, endSec: u.endSec }))
      .sort((a, b) => a.startSec - b.startSec);
    const wordRanges = utterances
      .flatMap((u) =>
        u.words.map((w) => ({ startSec: w.startSec, endSec: w.endSec })),
      )
      .sort((a, b) => a.startSec - b.startSec);

    return { speechRanges, wordRanges };
  }, [utterances]);

  // Stable seed for consistent random-looking waveform
  const seedRef = useRef<number[]>([]);
  if (seedRef.current.length !== logicalWidth) {
    seedRef.current = Array.from({ length: logicalWidth }, () =>
      Math.random(),
    );
  }

  const [peaksData, setPeaksData] = useState<ClipPreviewPeaks | null>(null);
  const { reads } = useStudio("reads");
  useEffect(() => {
    if (!waveformPeaksUrl) {
      setPeaksData(null);
      return;
    }
    let cancelled = false;
    loadClipPreviewPeaks(waveformPeaksUrl, reads).then((data) => {
      if (!cancelled) setPeaksData(data);
    });
    return () => {
      cancelled = true;
    };
  }, [waveformPeaksUrl, reads]);

  useEffect(() => {
    const unplayed = canvasRef.current;
    const played = playedCanvasRef.current;
    if (!unplayed || !played || duration <= 0) return;

    const secPerPx = duration / logicalWidth;
    const seeds = seedRef.current;
    const speechRanges = timingIndex.speechRanges;
    const wordRanges = timingIndex.wordRanges;
    let speechIndex = 0;
    let wordIndex = 0;
    const hasRealPeaks = peaksData !== null && peaksData.peaks.length > 0;
    const amplitudes = new Float32Array(logicalWidth);
    for (let px = 0; px < logicalWidth; px++) {
      // px is an EDITED-timeline position; editedToSource is monotonic
      // non-decreasing (segments stay in source order), so the speechIndex/
      // wordIndex cursors below can keep advancing left-to-right exactly as
      // they did before ripple existed.
      const compositeTime = px * secPerPx;
      const absoluteTime = editedToSource(editedTimeMap, compositeToBaseEdited(compositeTime));

      let amplitude: number;
      if (isInsertedSceneTime(compositeTime)) {
        amplitude = 0.03;
      } else if (hasRealPeaks) {
        // Real waveform: same floor as the synthetic silence baseline below
        // so a genuinely-silent stretch of real audio still reads as a
        // visible flatline rather than vanishing entirely.
        amplitude = Math.max(
          0.03,
          sampleAmplitudeAtSourceTime(peaksData!, absoluteTime),
        );
      } else {
        amplitude = 0.03;
        while (speechRanges[speechIndex] && speechRanges[speechIndex]!.endSec < absoluteTime) {
          speechIndex += 1;
        }
        while (wordRanges[wordIndex] && wordRanges[wordIndex]!.endSec < absoluteTime) {
          wordIndex += 1;
        }

        const speech = speechRanges[speechIndex];
        if (speech && absoluteTime >= speech.startSec && absoluteTime <= speech.endSec) {
          const word = wordRanges[wordIndex];
          const inWord =
            word && absoluteTime >= word.startSec && absoluteTime <= word.endSec;
          amplitude = inWord
            ? 0.35 + (seeds[px] ?? 0.5) * 0.55
            : 0.08 + (seeds[px] ?? 0.5) * 0.12;
        }
      }

      amplitudes[px] = amplitude;
    }

    // Bars take the loudest pixel in their step, scaled to the clip's 95th-percentile bar and shaped
    // with a 1.4 power, so loud speech keeps its height range instead of pinning to the top.
    const peaks: number[] = [];
    for (let x = 0; x < logicalWidth; x += WAVE_BAR_STEP) {
      let peak = 0;
      for (let px = x; px < Math.min(logicalWidth, x + WAVE_BAR_STEP); px++) peak = Math.max(peak, amplitudes[px]!);
      peaks.push(peak);
    }
    const loud = peaks.filter((peak) => peak > 0.05).sort((a, b) => a - b);
    const reference = loud[Math.floor((loud.length - 1) * 0.95)] ?? 1;
    // A step that is mostly below this is a pause: it draws as a dot, so pauses still read when zoomed out.
    const quietBelow = reference * 0.15;
    const midY = height / 2;
    const reach = midY - WAVE_BAR_PAD_Y;
    const dots = new Path2D();
    const bars = new Path2D();
    peaks.forEach((peak, index) => {
      const x = index * WAVE_BAR_STEP;
      const end = Math.min(logicalWidth, x + WAVE_BAR_STEP);
      let quiet = 0;
      for (let px = x; px < end; px++) if (amplitudes[px]! < quietBelow) quiet += 1;
      if (quiet * 2 >= end - x) {
        dots.roundRect(x, midY - 1, WAVE_BAR_WIDTH, 2, 1);
        return;
      }
      const half = Math.max(1, Math.min(1, peak / reference) ** 1.4 * reach);
      bars.roundRect(x, midY - half, WAVE_BAR_WIDTH, half * 2, 1);
    });

    // The same shapes twice: grey for what is still to play, accent for what has played.
    for (const [canvas, alpha] of [[unplayed, WAVE_UNPLAYED_ALPHA], [played, WAVE_PLAYED_ALPHA]] as const) {
      canvas.width = canvasWidth;
      canvas.height = canvasHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      ctx.setTransform(canvasWidth / logicalWidth, 0, 0, canvasHeight / height, 0, 0);
      ctx.clearRect(0, 0, logicalWidth, height);
      ctx.fillStyle = getComputedStyle(canvas).color;
      ctx.globalAlpha = alpha.dot;
      ctx.fill(dots);
      ctx.globalAlpha = alpha.bar;
      ctx.fill(bars);
    }
  }, [timingIndex, editedTimeMap, duration, logicalWidth, canvasWidth, canvasHeight, height, peaksData, compositeToBaseEdited, isInsertedSceneTime]);

  return (
    <>
      <canvas
        ref={canvasRef}
        style={{ width: `${width}px`, height: `${height}px`, display: "block", color: "var(--chakra-colors-studio-fg)" }}
      />
      {/* What has played, in accent: starts fully off-lane until the playhead places it. */}
      <Box
        ref={playedRef}
        position="absolute"
        top="0"
        left="0"
        overflow="hidden"
        pointerEvents="none"
        style={{ width: `${width}px`, height: `${height}px`, transform: "translate3d(-100%, 0, 0)", willChange: "transform" }}
        aria-hidden="true"
      >
        <canvas
          ref={playedCanvasRef}
          style={{
            width: `${width}px`,
            height: `${height}px`,
            display: "block",
            color: "var(--chakra-colors-studio-accent)",
            transform: "translate3d(100%, 0, 0)",
            willChange: "transform",
          }}
        />
      </Box>
    </>
  );
});

function SceneGapMasks({ scenes, pxPerSec }: { scenes: readonly { id: string; anchorSec: number; durationSec: number }[]; pxPerSec: number }) {
  return scenes.map((scene) => (
    <Box
      key={`scene-gap-${scene.id}`}
      position="absolute"
      top="0"
      bottom="0"
      bg="studio.canvas"
      borderLeftWidth="1px"
      borderRightWidth="1px"
      borderColor="studio.border"
      pointerEvents="none"
      zIndex={8}
      style={{ left: `${scene.anchorSec * pxPerSec}px`, width: `${Math.max(2, scene.durationSec * pxPerSec)}px` }}
      aria-hidden="true"
    />
  ));
}

// ─── Control button ───────────────────────────────────────────────────────────

/** A soft group of related controls on the bar (tools, playback speed, fit, zoom). */
function CtrlGroup({ children }: { children: React.ReactNode }) {
  return (
    <Flex align="center" gap="1px" p="2px" bg="studio.subtle" borderRadius="9px" flexShrink={0}>
      {children}
    </Flex>
  );
}

function CtrlBtn({
  icon,
  onClick,
  label,
  active,
  title,
  disabled = false,
  compactLabel = false,
}: {
  icon?: React.ReactNode;
  onClick?: () => void;
  label?: string;
  active?: boolean;
  title?: string;
  disabled?: boolean;
  /** Hide the label below xl, leaving the icon (and the title as the name). */
  compactLabel?: boolean;
}) {
  return (
    <Flex
      as="button"
      align="center"
      gap="5px"
      px={label ? "10px" : "8px"}
      h="34px"
      borderRadius="l2"
      bg={active ? "studio.raised" : "transparent"}
      borderWidth="0"
      color={active ? "studio.accentFg" : "studio.fgMuted"}
      cursor={disabled ? "not-allowed" : "pointer"}
      fontSize="13px"
      fontWeight="500"
      title={title ?? label}
      aria-label={title ?? label}
      aria-disabled={disabled}
      aria-pressed={active}
      tabIndex={disabled ? -1 : undefined}
      onClick={disabled ? undefined : onClick}
      transition="background 120ms ease, border-color 120ms ease, color 120ms ease"
      opacity={disabled ? 0.38 : 1}
      _hover={disabled ? undefined : { bg: "studio.raised", color: "studio.fg" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
    >
      {icon}
      {label && (
        <Text fontSize="11px" display={compactLabel ? { base: "none", xl: "inline" } : undefined}>
          {label}
        </Text>
      )}
    </Flex>
  );
}

// ─── Remove silence (vizard-parity.md Phase B step 12) ────────────────────────
//
// Seeded from the pause-marker UX above (same underlying signal — gaps
// between words — surfaced as an on-demand batch action instead of just an
// inline chip): a small popover recomputes `detectSilenceRanges` (pure, from
// packages/validators) on every slider move for a live "N silences · −X.Xs"
// line, with no dispatch until Apply. Apply hands the CURRENT preview's
// exact ranges to `applyDetectedCuts`, which unions them with the existing
// manual `deletedRanges` and dispatches one undoable `setDeletedRanges`.

const SILENCE_MIN_SEC_RANGE = { min: 0.3, max: 3.0, step: 0.1 };
const SILENCE_PAD_SEC_RANGE = { min: 0, max: 0.5, step: 0.05 };

function RemoveSilencePopover() {
  const { utterances, clipWindow, deletedRanges, applyDetectedCuts, quietRanges } = useStudio("utterances", "clipWindow", "deletedRanges", "applyDetectedCuts", "quietRanges");
  const [open, setOpen] = useState(false);
  const [minSilenceSec, setMinSilenceSec] = useState(REMOVE_SILENCE_DEFAULTS.minSilenceSec);
  const [padSec, setPadSec] = useState(REMOVE_SILENCE_DEFAULTS.padSec);

  // Defaults reset per open — no persistence across sessions of the popover,
  // keeping the scope tight (design doc §2).
  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    if (next) {
      setMinSilenceSec(REMOVE_SILENCE_DEFAULTS.minSilenceSec);
      setPadSec(REMOVE_SILENCE_DEFAULTS.padSec);
    }
  }, []);

  const cuts = useMemo(
    () => (open ? silenceCuts({ utterances, clipWindow, deletedRanges, quietRanges }, { minSilenceSec, padSec }) : null),
    [open, utterances, clipWindow, minSilenceSec, padSec, deletedRanges, quietRanges],
  );
  const detected = cuts?.ranges ?? [];
  const totalRemovedSec = cuts?.removedSec ?? 0;

  const handleApply = useCallback(() => {
    if (applyDetectedCuts(detected)) setOpen(false);
  }, [applyDetectedCuts, detected]);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(e) => handleOpenChange(e.open)}
      positioning={{ placement: "top-start" }}
    >
      <Popover.Trigger asChild>
        <Box>
          <CtrlBtn icon={<AudioLines size={14} />} title="Remove silence" active={open} />
        </Box>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content
            w="300px"
            p="5"
            bg="studio.surface"
            color="studio.fg"
            borderWidth="0"
            borderRadius="14px"
            boxShadow="none"
            aria-label="Remove silence settings"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                handleOpenChange(false);
              }
            }}
          >
            <Stack gap="4">
              <Text fontSize="16px" fontWeight="500">
                Remove silence
              </Text>

              <Stack gap="1.5">
                <Flex justify="space-between" align="baseline">
                  <Text fontSize="13px" color="studio.fgMuted">
                    Min silence
                  </Text>
                  <Text fontSize="13px" color="studio.fg" fontVariantNumeric="tabular-nums">
                    {minSilenceSec.toFixed(1)}s
                  </Text>
                </Flex>
                <Slider.Root
                  value={[minSilenceSec]}
                  min={SILENCE_MIN_SEC_RANGE.min}
                  max={SILENCE_MIN_SEC_RANGE.max}
                  step={SILENCE_MIN_SEC_RANGE.step}
                  onValueChange={(e) => setMinSilenceSec(e.value[0]!)}
                  size="sm"
                  css={studioSliderCss}
                  aria-label={["Minimum silence duration"]}
                  getAriaValueText={({ value }) => `${value.toFixed(1)} seconds`}
                >
                  <Slider.Control>
                    <Slider.Track>
                      <Slider.Range />
                    </Slider.Track>
                    <Slider.Thumbs />
                  </Slider.Control>
                </Slider.Root>
              </Stack>

              <Stack gap="1.5">
                <Flex justify="space-between" align="baseline">
                  <Text fontSize="13px" color="studio.fgMuted">
                    Keep padding
                  </Text>
                  <Text fontSize="13px" color="studio.fg" fontVariantNumeric="tabular-nums">
                    {padSec === 0 ? "0s" : `${padSec.toFixed(2)}s · ${silenceLeadInSec(padSec).toFixed(2)}s before speech`}
                  </Text>
                </Flex>
                <Slider.Root
                  value={[padSec]}
                  min={SILENCE_PAD_SEC_RANGE.min}
                  max={SILENCE_PAD_SEC_RANGE.max}
                  step={SILENCE_PAD_SEC_RANGE.step}
                  onValueChange={(e) => setPadSec(e.value[0]!)}
                  size="sm"
                  css={studioSliderCss}
                  aria-label={["Silence padding"]}
                  getAriaValueText={({ value }) => value === 0 ? "No padding" : `${value.toFixed(2)} seconds after speech, ${silenceLeadInSec(value).toFixed(2)} before`}
                >
                  <Slider.Control>
                    <Slider.Track>
                      <Slider.Range />
                    </Slider.Track>
                    <Slider.Thumbs />
                  </Slider.Control>
                </Slider.Root>
              </Stack>

              <Text fontSize="13px" color="studio.fgMuted">
                {detected.length === 0
                  ? `No silences ≥ ${minSilenceSec.toFixed(1)}s`
                  : `${detected.length} silence${detected.length === 1 ? "" : "s"} · −${totalRemovedSec.toFixed(1)}s`}
              </Text>

              <Flex justify="flex-end" gap="2" pt="1">
                <Button
                  h="36px"
                  px="3.5"
                  borderRadius="8px"
                  variant="ghost"
                  color="studio.fgMuted"
                  fontSize="13px"
                  _hover={{ bg: "studio.raised", color: "studio.fg" }}
                  onClick={() => handleOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button
                  h="36px"
                  px="3.5"
                  borderRadius="8px"
                  bg="studio.fg"
                  color="studio.canvas"
                  fontSize="13px"
                  _hover={{ opacity: 0.9 }}
                  disabled={detected.length === 0}
                  onClick={handleApply}
                >
                  Apply
                </Button>
              </Flex>
            </Stack>
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}

// ─── Timeline ─────────────────────────────────────────────────────────────────

const TRACK_HEIGHT = 64;
const SCENE_TRACK_HEIGHT = 28;
const BROLL_TRACK_HEIGHT = 28;
const WAVEFORM_HEIGHT = 40;
const RULER_HEIGHT = 24;
// Lead-in before edited-time 0 — room for the start trim grip, no lane names.
// Room for the fixed track rail (one icon per lane) left of edited-time 0.
const LEFT_GUTTER = 40;
const TRACK_RAIL_WIDTH = 30;
const CONTROL_BAR_HEIGHT = 52;
const TIMELINE_OVERSCAN_PX = 900;
const PAUSE_MARKER_THRESHOLD_SEC = 0.4;
const TEXT_TRACK_HEIGHT = 26;
const TEXT_ROW_GAP = 3;

function useTimelineViewport(ref: RefObject<HTMLDivElement | null>) {
  const [viewport, setViewport] = useState({ scrollLeft: 0, clientWidth: 0 });
  const frameRef = useRef(0);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;

    setViewport((prev) => {
      if (prev.scrollLeft === el.scrollLeft && prev.clientWidth === el.clientWidth) {
        return prev;
      }
      return { scrollLeft: el.scrollLeft, clientWidth: el.clientWidth };
    });
  }, [ref]);

  const onScroll = useCallback(() => {
    if (frameRef.current) return;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = 0;
      measure();
    });
  }, [measure]);

  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return;

    const observer = new ResizeObserver(measure);
    observer.observe(el);

    return () => {
      if (frameRef.current) window.cancelAnimationFrame(frameRef.current);
      observer.disconnect();
    };
  }, [measure, ref]);

  return { viewport, onScroll };
}

const TimelineSegmentBlock = memo(function TimelineSegmentBlock({
  id,
  label,
  editedStartSec,
  editedEndSec,
  sampleStartSec,
  sampleEndSec,
  isSelected,
  pxPerSec,
  thumbnailVideoUrl,
  videoKind,
  offsetSec,
  sourcePreviewId,
  clipStartSec,
  editedTimeMap,
  cutsSignature,
  setSelectedSegmentId,
}: {
  id: string;
  label: string;
  /** Where the block is DRAWN — edited-timeline seconds (post Vizard-parity
   *  Phase B step 8's "collapsed" convention: a deleted span never occupies
   *  ruler width, so this is always continuous with neighboring segments).
   *  Fix 6 (Phase B hardening): also now where the thumbnail strip SAMPLES
   *  from — walked through `editedTimeMap` to real source seconds — instead
   *  of the segment's raw uncut source span, which a straddling cut could
   *  make wider than what's actually drawn/kept. */
  editedStartSec: number;
  editedEndSec: number;
  sampleStartSec: number;
  sampleEndSec: number;
  isSelected: boolean;
  pxPerSec: number;
  thumbnailVideoUrl: string | null;
  videoKind: ThumbnailVideoKind;
  offsetSec: number;
  sourcePreviewId: string;
  clipStartSec: number;
  editedTimeMap: EditedTimeMap;
  cutsSignature: string;
  setSelectedSegmentId: (id: string | null) => void;
}) {
  const x = editedStartSec * pxPerSec;
  const w = (editedEndSec - editedStartSec) * pxPerSec;

  // Selects the segment; the click still reaches the track, which moves the playhead to it.
  const handleClick = useCallback(
    () => {
      setSelectedSegmentId(isSelected ? null : id);
    },
    [id, isSelected, setSelectedSegmentId],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      e.stopPropagation();
      setSelectedSegmentId(isSelected ? null : id);
    },
    [id, isSelected, setSelectedSegmentId],
  );

  return (
    <Box
      position="absolute"
      style={{ left: `${x}px`, width: `${Math.max(w - 1, 4)}px` }}
      top="0"
      bottom="0"
      borderRadius="8px"
      overflow="hidden"
      border="2px solid"
      borderColor={isSelected ? "studio.accent" : "transparent"}
      bg="studio.surface"
      cursor="pointer"
      transition="border-color 120ms ease"
      _hover={{
        borderColor: isSelected ? "studio.accent" : "studio.borderStrong",
      }}
      // One outline at a time: a selected segment's border already marks it, so its focus ring
      // (which shows once a key such as Space is pressed after a click) would draw a second one.
      _focusVisible={isSelected ? { outline: "none" } : { outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      aria-label={`Segment "${label}", ${formatTimecode(editedStartSec)} to ${formatTimecode(editedEndSec)}`}
      contain="layout paint"
    >
      <Box opacity={isSelected ? 1 : 0.88} transition="opacity 120ms ease">
        <SegmentThumbnails
          thumbnailVideoUrl={thumbnailVideoUrl}
          videoKind={videoKind}
          offsetSec={offsetSec}
          sourcePreviewId={sourcePreviewId}
          clipStartSec={clipStartSec}
          editedStartSec={sampleStartSec}
          editedEndSec={sampleEndSec}
          editedTimeMap={editedTimeMap}
          cutsSignature={cutsSignature}
          width={Math.max(w - 4, 4)}
          height={TRACK_HEIGHT - 4}
        />
      </Box>

      {/* Utterance label and length as small pills floating over the
          thumbnails, so the footage stays visible behind them. */}
      <Flex
        position="absolute"
        top="4px"
        left="4px"
        right="4px"
        align="center"
        justify="space-between"
        gap="6px"
        pointerEvents="none"
      >
        <Text
          minW="0"
          h="16px"
          px="5px"
          borderRadius="4px"
          bg="studio.scrimStrong"
          fontSize="10px"
          lineHeight="16px"
          fontWeight="500"
          color={isSelected ? "studio.fg" : "studio.fgMuted"}
          whiteSpace="nowrap"
          overflow="hidden"
          textOverflow="ellipsis"
        >
          {label}
        </Text>
        {w >= 110 && (
          <Text textStyle="data" h="16px" px="5px" borderRadius="4px" bg="studio.scrimStrong" fontSize="9px" lineHeight="16px" color="studio.timecode" flexShrink={0}>
            {(editedEndSec - editedStartSec).toFixed(1)}s
          </Text>
        )}
      </Flex>
    </Box>
  );
});

// ─── Cut marker (Vizard-parity Phase B step 9) ────────────────────────────────
//
// The "collapsed + cut markers" decision (see report): a deleted span never
// occupies width on the edited-timeline ruler — it collapses to a single
// point where the kept content before and after it now meet. This is the
// ONLY on-timeline trace of a deletion, and it doubles as the Revert
// affordance Vizard's recoverable-delete model relies on. A click reverts
// immediately (single, obviously-reversible action; the delete itself is
// already one click behind Backspace and lives on the undo stack too, so
// there's no destructive-action asymmetry to guard against here).
const CutMarkerBlock = memo(function CutMarkerBlock({
  marker,
  x,
  onRevert,
}: {
  marker: CutMarker;
  x: number;
  onRevert: (range: SourceRange) => void;
}) {
  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onRevert(marker.range);
    },
    [marker.range, onRevert],
  );

  return (
    <Flex
      as="button"
      position="absolute"
      top="0"
      bottom="0"
      style={{ left: `${x}px`, transform: "translateX(-50%)" }}
      w="16px"
      align="center"
      justify="center"
      border="none"
      bg="transparent"
      cursor="pointer"
      zIndex={8}
      title={`${marker.durationSec.toFixed(1)}s cut — click to revert`}
      aria-label={`${marker.durationSec.toFixed(1)} second cut — click to revert`}
      onClick={handleClick}
      role="group"
    >
      <Box
        w="2px"
        h="100%"
        bg="studio.dangerBorder"
        borderRadius="full"
        transition="width 120ms ease, background 120ms ease"
        _groupHover={{ w: "3px", bg: "studio.danger" }}
      />
      <Flex
        position="absolute"
        top="2px"
        align="center"
        justify="center"
        w="16px"
        h="16px"
        borderRadius="full"
        bg="studio.danger"
        // Fix 11: white-on-studio.danger (#F26D6D) is only ~2.9:1 — below
        // the WCAG 1.4.11 3:1 floor for a graphical glyph, and off-token
        // besides (studio chrome never leaves graphite; see the theme's
        // own doc comment on studio.danger). studio.canvas is dark enough
        // against this coral to clear the floor comfortably while staying
        // inside the studio.* palette.
        color="studio.canvas"
        opacity={0}
        transition="opacity 120ms ease"
        _groupHover={{ opacity: 1 }}
        pointerEvents="none"
      >
        <Undo2 size={9} strokeWidth={2.5} />
      </Flex>
    </Flex>
  );
});

const TimelineTimecode = memo(function TimelineTimecode({
  duration,
}: {
  duration: number;
}) {
  const { playbackClock } = useStudio("playbackClock");
  const currentTime = usePlaybackTime(playbackClock);
  const safeCurrentTime = Math.min(duration, Math.max(0, currentTime));

  return (
    <Text
      textStyle="data"
      fontSize="15px"
      color="studio.fg"
      ml="2"
      whiteSpace="nowrap"
    >
      {formatTimecode(safeCurrentTime)}
      <Box as="span" color="studio.fgSubtle" mx="6px">
        /
      </Box>
      <Box as="span" color="studio.fgMuted">
        {formatTimecode(duration)}
      </Box>
    </Text>
  );
});

/** A lane icon's name on hover, in the Studio's dark tooltip bubble, to the icon's right. */
function LaneTooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip.Root openDelay={300} closeDelay={0} positioning={{ placement: "right" }}>
      <Tooltip.Trigger asChild>
        <Flex
          align="center"
          justify="center"
          w="22px"
          h="22px"
          borderRadius="6px"
          pointerEvents="auto"
          cursor="default"
          _hover={{ color: "studio.fg" }}
          aria-label={label}
          role="img"
        >
          {children}
        </Flex>
      </Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner className="dark" data-theme="dark">
          <Tooltip.Content bg="studio.raised" color="studio.fg" px="2.5" py="1.5" borderRadius="8px" fontSize="12px" fontWeight="500" boxShadow="none" css={{ "--tooltip-bg": "var(--chakra-colors-studio-raised)" }}>
            <Tooltip.Arrow>
              <Tooltip.ArrowTip />
            </Tooltip.Arrow>
            {label}
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}

/** The scrub gesture's pointer handlers, shared by the ruler and the playhead's head. */
interface ScrubHandlers {
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: React.PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: React.PointerEvent<HTMLElement>) => void;
  onLostPointerCapture: (event: React.PointerEvent<HTMLElement>) => void;
}

const TimelinePlayhead = memo(function TimelinePlayhead({
  duration,
  isPlaying,
  timeToX,
  scrollRootRef,
  scrub,
  playedWaveRef,
}: {
  duration: number;
  isPlaying: boolean;
  timeToX: (time: number) => number;
  scrollRootRef: RefObject<HTMLDivElement | null>;
  /** Pointer handlers that drag the playhead (the Timeline's scrub gesture), bound to the head. */
  scrub: ScrubHandlers;
  /** The waveform's played layer (WaveformCanvas): its clip box slides so its right edge sits at the
   *  playhead while its canvas slides back the other way, so what has played shows in accent. Both
   *  are transform writes, the same as the playhead's own. */
  playedWaveRef: RefObject<HTMLDivElement | null>;
}) {
  const { playbackClock } = useStudio("playbackClock");
  const playheadRef = useRef<HTMLDivElement>(null);
  const lastAutoScrollAtRef = useRef(0);

  const updatePlayhead = useCallback(() => {
    const el = playheadRef.current;
    const currentTime = Math.min(duration, Math.max(0, playbackClock.getSnapshot()));
    const playheadX = timeToX(currentTime);

    if (el) {
      el.style.transform = `translate3d(${playheadX}px, 0, 0)`;
    }
    // The waveform lane starts at LEFT_GUTTER.
    const playedWave = playedWaveRef.current;
    if (playedWave) {
      const laneX = playheadX - LEFT_GUTTER;
      playedWave.style.transform = `translate3d(-100%, 0, 0) translate3d(${laneX}px, 0, 0)`;
      const playedCanvas = playedWave.firstElementChild;
      if (playedCanvas instanceof HTMLElement) {
        playedCanvas.style.transform = `translate3d(100%, 0, 0) translate3d(${-laneX}px, 0, 0)`;
      }
    }

    const scrollRoot = scrollRootRef.current;
    if (!scrollRoot || !isPlaying) return;

    const now = performance.now();
    if (now - lastAutoScrollAtRef.current < 250) return;

    const { scrollLeft, clientWidth } = scrollRoot;
    if (
      playheadX < scrollLeft + 60 ||
      playheadX > scrollLeft + clientWidth - 60
    ) {
      scrollRoot.scrollLeft = playheadX - clientWidth / 2;
      lastAutoScrollAtRef.current = now;
    }
  }, [playedWaveRef, duration, isPlaying, playbackClock, scrollRootRef, timeToX]);

  useEffect(() => {
    updatePlayhead();
    return playbackClock.subscribe(updatePlayhead);
  }, [playbackClock, updatePlayhead]);

  return (
    <Box
      ref={playheadRef}
      position="absolute"
      top="0"
      bottom="0"
      w="1px"
      style={{
        left: 0,
        transform: `translate3d(${timeToX(Math.min(duration, Math.max(0, playbackClock.getSnapshot())))}px, 0, 0)`,
        pointerEvents: "none",
        willChange: "transform",
      }}
      // Above the trim frame and the dim layer, below the lane-icon rail (15) so it never crosses the icons.
      zIndex={14}
      css={{
        "&:has([data-playhead-grab]:hover) .playhead-thumb": {
          boxShadow: "0 0 0 2px var(--chakra-colors-studio-canvas), 0 0 0 3px var(--chakra-colors-studio-accent)",
        },
        "&:has([data-playhead-grab]:active) .playhead-thumb": {
          width: "6px",
          boxShadow: "0 0 0 2px var(--chakra-colors-studio-canvas), 0 0 0 4px var(--chakra-colors-studio-accent)",
        },
      }}
    >
      {/* The head's hit area: grabbing it drags the playhead, as in OpusClip. */}
      <Box
        position="absolute"
        top="0"
        left="50%"
        transform="translateX(-50%)"
        w="20px"
        style={{ height: `${RULER_HEIGHT}px`, pointerEvents: "auto", touchAction: "none" }}
        cursor="grab"
        _active={{ cursor: "grabbing" }}
        data-playhead-head
        data-playhead-grab
        aria-hidden="true"
        {...scrub}
      />
      {/* The line is draggable too, as in OpusClip: a narrow strip below the ruler, so clips beside it stay clickable. */}
      <Box
        position="absolute"
        bottom="0"
        left="50%"
        transform="translateX(-50%)"
        w="7px"
        style={{ top: `${RULER_HEIGHT}px`, pointerEvents: "auto", touchAction: "none" }}
        cursor="grab"
        _active={{ cursor: "grabbing" }}
        data-playhead-grab
        aria-hidden="true"
        {...scrub}
      />
      {/* The line starts under the thumb, so nothing pokes out above it. A dark keyline keeps the
          hairline readable over light frames and the waveform. */}
      <Box
        position="absolute"
        top="21px"
        bottom="0"
        left="0"
        w="1px"
        bg="studio.accent"
        boxShadow="0 0 0 1px rgba(8, 8, 8, 0.45)"
        pointerEvents="none"
      />
      {/* The thumb: a slim upright white pill in the ruler, ringed in canvas and a soft accent. */}
      <Box
        className="playhead-thumb"
        position="absolute"
        // Inset so its ring (3px, 4px while dragging) stays inside the strip's top edge.
        top="5px"
        left="50%"
        transform="translateX(-50%)"
        w="5px"
        h="16px"
        borderRadius="3px"
        bg="studio.fg"
        boxShadow="0 0 0 2px var(--chakra-colors-studio-canvas), 0 0 0 3px color-mix(in srgb, var(--chakra-colors-studio-accent) 50%, transparent)"
        transition="width 100ms ease, box-shadow 100ms ease"
        pointerEvents="none"
      />
    </Box>
  );
});

// ─── Clip trim frame (in-studio trim, OpusClip-style) ──────────────────────
//
// Hovering the video track frames the clip in a white rounded outline with a
// grip inside each end; there are no standing edge lines. Dragging a grip
// moves the clip's own [clipStartSec, clipEndSec) window in absolute SOURCE
// seconds by the raw POINTER delta (edited time 0 is always the window's own
// start, so there is no ruler space "before" it to drag into): dragging the
// start grip left extends earlier, dragging the end grip right extends later.
//
// The grabbed edge follows the pointer (snapped to words), a bubble shows the
// edge's ruler time, footage being trimmed away dims and an extension shows as
// a dashed box. PERFORMANCE CONTRACT (matches the Trim/Extend dialog's own
// drag): all of that is painted IMPERATIVELY on pointermove — no React state,
// no segment rebuild. React state changes once, on commit (pointerup), via
// `commitTrim`.
const TRIM_COMMIT_EPSILON_SEC = 0.05;
const TRIM_GRIP_WIDTH = 14;
const TRIM_DRAG_THRESHOLD_PX = 4;
/** Half the time bubble plus the strip gutter the track rail leaves visible. */
const TRIM_BUBBLE_MIN_LEFT_PX = 20;

/** A ruler position as OpusClip writes it on a dragged edge: `01:04.0`; before 0:00 it is signed. */
function formatEdgeTime(sec: number): string {
  const tenths = Math.round(Math.abs(sec) * 10);
  const minutes = Math.floor(tenths / 600);
  const seconds = (tenths % 600) / 10;
  const sign = sec < 0 && tenths > 0 ? "−" : "";
  return `${sign}${String(minutes).padStart(2, "0")}:${seconds.toFixed(1).padStart(4, "0")}`;
}

interface TrimDragState {
  side: "start" | "end";
  startClientX: number;
  grabStartSec: number;
  grabEndSec: number;
  /** Live candidate for the side being dragged — the OTHER bound stays at
   *  its grab value. Updated on every pointermove, read once on pointerup. */
  candidateSec: number;  /** False until the pointer travels past the drag threshold: a click (or a wobble) on a grip trims nothing. */
  moved: boolean;
}

/** Two short bars, the grip mark OpusClip draws inside a selected piece's ends. */
function GripBars() {
  return (
    <Flex className="trim-grip-bars" gap="2px" pointerEvents="none" aria-hidden>
      <Box w="1.5px" h="12px" borderRadius="full" bg="currentColor" />
      <Box w="1.5px" h="12px" borderRadius="full" bg="currentColor" />
    </Flex>
  );
}

const ClipTrimFrame = memo(function ClipTrimFrame({ width, pxPerSec }: { width: number; pxPerSec: number }) {
  const { clipInfo, clipStartSec, clipEndSec, commitTrim, trimHandlesDisabled, reads, editedTimeMap, baseEditedToComposite, compositeToBaseEdited } = useStudio("clipInfo", "clipStartSec", "clipEndSec", "commitTrim", "trimHandlesDisabled", "reads", "editedTimeMap", "baseEditedToComposite", "compositeToBaseEdited");
  // The track shows edited time with cuts closed and scenes inserted, so a source edge is placed (and the
  // pointer read) through the edit map; beyond the clip's ends the footage is uncut and maps one to one.
  const trackSec = width / pxPerSec;
  const sourceToTrackSec = useCallback(
    (sec: number, drag: TrimDragState) =>
      sec < drag.grabStartSec ? sec - drag.grabStartSec
        : sec > drag.grabEndSec ? trackSec + (sec - drag.grabEndSec)
          : baseEditedToComposite(sourceToEdited(editedTimeMap, sec)),
    [baseEditedToComposite, editedTimeMap, trackSec],
  );
  const trackToSourceSec = useCallback(
    (sec: number, drag: TrimDragState) =>
      sec <= 0 ? drag.grabStartSec + sec
        : sec >= trackSec ? drag.grabEndSec + (sec - trackSec)
          : editedToSource(editedTimeMap, compositeToBaseEdited(sec)),
    [compositeToBaseEdited, editedTimeMap, trackSec],
  );
  // Stable between renders: the pointer handler's deps must not churn with clipInfo.
  const trimClip = useMemo(
    () => ({ wholeSource: clipInfo.wholeSource, sourceEdgeSec: clipInfo.sourceEdgeSec }),
    [clipInfo.wholeSource, clipInfo.sourceEdgeSec],
  );

  const dragRef = useRef<TrimDragState | null>(null);
  // Whether the last press on a grip became a drag, read by its click.
  const gripDraggedRef = useRef(false);
  const transcriptRef = useRef<TrimTranscript | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const changeRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);

  const paint = useCallback((drag: TrimDragState | null) => {
    const frame = frameRef.current;
    const change = changeRef.current;
    const bubble = bubbleRef.current;
    if (!frame || !change || !bubble) return;
    if (!drag) {
      frame.classList.remove("trimming");
      frame.style.left = "0px";
      frame.style.right = "0px";
      change.style.display = "none";
      bubble.style.display = "none";
      return;
    }
    const edgePx = sourceToTrackSec(drag.candidateSec, drag) * pxPerSec;
    const restPx = drag.side === "start" ? 0 : width;
    frame.classList.add("trimming");
    if (drag.side === "start") frame.style.left = `${edgePx}px`;
    else frame.style.right = `${width - edgePx}px`;
    // Trimming in dims the footage leaving the clip; extending out shows the new span as a dashed box.
    const trimsIn = drag.side === "start" ? edgePx > restPx : edgePx < restPx;
    change.style.display = Math.abs(edgePx - restPx) < 1 ? "none" : "block";
    change.style.left = `${Math.min(edgePx, restPx)}px`;
    change.style.width = `${Math.abs(edgePx - restPx)}px`;
    change.dataset.kind = trimsIn ? "trim" : "extend";
    bubble.style.display = "block";
    // An extension past the start runs under the track rail; the time bubble stays in view.
    bubble.style.left = `${Math.max(edgePx, TRIM_BUBBLE_MIN_LEFT_PX)}px`;
    bubble.textContent = formatEdgeTime(drag.candidateSec);
  }, [pxPerSec, width, sourceToTrackSec]);

  // Warm the full-project transcript on grab (not on hover/mount): it is session-cached
  // (trim-transcript-cache.ts), so a second grab in the same tab is instant.
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (trimHandlesDisabled || e.button !== 0) return;
      const side = e.currentTarget.dataset.side === "start" ? "start" : "end";
      e.preventDefault();
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // non-capturable pointer; bubbling still delivers move/up
      }

      prefetchTrimTranscript(clipInfo.projectId, reads);
      loadTrimTranscript(clipInfo.projectId, reads)
        .then((t) => {
          transcriptRef.current = t;
        })
        .catch(() => {
          // No transcript available — dragging still works, just unsnapped;
          // the min-duration/zero clamps below still apply regardless.
        });

      dragRef.current = {
        side,
        startClientX: e.clientX,
        grabStartSec: clipStartSec,
        grabEndSec: clipEndSec,
        candidateSec: side === "start" ? clipStartSec : clipEndSec,
        moved: false,
      };
      gripDraggedRef.current = false;
    },
    [trimHandlesDisabled, clipInfo.projectId, clipStartSec, clipEndSec, reads],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (!drag.moved && Math.abs(e.clientX - drag.startClientX) < TRIM_DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      gripDraggedRef.current = true;
      const pointerTrackSec = (drag.side === "start" ? 0 : trackSec) + (e.clientX - drag.startClientX) / pxPerSec;
      const transcript = transcriptRef.current;
      const sourceCeilingSec = trimSourceCeilingSec(trimClip, transcript ? transcript.sourceDurationSec : Number.POSITIVE_INFINITY);

      drag.candidateSec = resolveTrimPosition({
        side: drag.side, startSec: drag.grabStartSec, endSec: drag.grabEndSec,
        candidateSec: trackToSourceSec(pointerTrackSec, drag),
        sourceDurationSec: sourceCeilingSec, wholeSource: clipInfo.wholeSource, words: transcript?.words,
      });
      paint(drag);
    },
    [pxPerSec, paint, clipInfo.wholeSource, trimClip, trackSec, trackToSourceSec],
  );

  const endDrag = useCallback(() => {
    const drag = dragRef.current;
    dragRef.current = null;
    paint(null);
    if (!drag?.moved) return;

    const newStartSec = drag.side === "start" ? drag.candidateSec : drag.grabStartSec;
    const newEndSec = drag.side === "end" ? drag.candidateSec : drag.grabEndSec;
    const changed =
      Math.abs(newStartSec - drag.grabStartSec) > TRIM_COMMIT_EPSILON_SEC / 2 ||
      Math.abs(newEndSec - drag.grabEndSec) > TRIM_COMMIT_EPSILON_SEC / 2;
    if (!changed) return;
    // commitTrim awaits the full-project transcript fetch before dispatching; a rejection
    // there (offline, a transient network error) would otherwise drop the trim silently.
    commitTrim(newStartSec, newEndSec).catch(() => {
      toaster.create({
        type: "error",
        title: "Trim failed",
        description: "Couldn't load the transcript for this trim. Try again.",
      });
    });
  }, [commitTrim, paint]);

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      endDrag();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // already released
      }
    },
    [endDrag],
  );

  const cancelDrag = useCallback(() => {
    dragRef.current = null;
    paint(null);
  }, [paint]);

  const keyboardTrimPending = useRef(false);
  const handleKeyDown = async (event: React.KeyboardEvent<HTMLDivElement>) => {
    const side = event.currentTarget.dataset.side === "start" ? "start" : "end";
    const direction = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : 0;
    if (!direction || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (trimHandlesDisabled || keyboardTrimPending.current || dragRef.current) return;
    keyboardTrimPending.current = true;
    try {
      const transcript = await loadTrimTranscript(clipInfo.projectId, reads);
      transcriptRef.current = transcript;
      const current = side === "start" ? clipStartSec : clipEndSec;
      const next = resolveTrimPosition({ side, startSec: clipStartSec, endSec: clipEndSec,
        candidateSec: current + direction * (event.shiftKey ? 1 : 0.1),
        sourceDurationSec: trimSourceCeilingSec(trimClip, transcript.sourceDurationSec), wholeSource: clipInfo.wholeSource,
      });
      if (Math.abs(next - current) < TRIM_COMMIT_EPSILON_SEC / 2) return;
      await commitTrim(side === "start" ? next : clipStartSec, side === "end" ? next : clipEndSec);
    } catch {
      toaster.create({ type: "error", title: "Trim failed",
        description: "Couldn't load the transcript for this trim. Try again." });
    } finally {
      keyboardTrimPending.current = false;
    }
  };

  const grip = (side: "start" | "end") => {
    const limits = trimLimits({
      side, startSec: clipStartSec, endSec: clipEndSec, wholeSource: clipInfo.wholeSource,
      sourceDurationSec: trimSourceCeilingSec(trimClip, transcriptRef.current?.sourceDurationSec ?? Number.POSITIVE_INFINITY),
    });
    const valueSec = side === "start" ? clipStartSec : clipEndSec;
    return (
      <Flex
        data-side={side}
        role="slider"
        tabIndex={trimHandlesDisabled ? -1 : 0}
        aria-label={side === "start" ? "Trim clip start" : "Trim clip end"}
        aria-disabled={trimHandlesDisabled}
        aria-orientation="horizontal"
        aria-valuemin={limits.minimum}
        aria-valuemax={limits.maximum}
        aria-valuenow={valueSec}
        aria-valuetext={`${valueSec.toFixed(2)} seconds`}
        title="Drag to trim. Arrow keys trim by 0.1 seconds; Shift + arrow by 1 second"
        position="absolute"
        top="0"
        bottom="0"
        align="center"
        justify="center"
        style={{
          [side === "start" ? "left" : "right"]: 0,
          width: `${TRIM_GRIP_WIDTH}px`,
          pointerEvents: "auto",
          touchAction: "none",
          cursor: trimHandlesDisabled ? "default" : "ew-resize",
          opacity: trimHandlesDisabled ? 0.4 : 1,
        }}
        borderRadius="6px"
        _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "-2px" }}
        onKeyDown={handleKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={cancelDrag}
        onLostPointerCapture={cancelDrag}
        // A drag of the grip is not a seek; a plain click on it seeks like the rest of the track.
        onClick={(event) => {
          if (gripDraggedRef.current) event.stopPropagation();
          gripDraggedRef.current = false;
        }}
      >
        <GripBars />
      </Flex>
    );
  };

  return (
    <>
      <Box
        ref={changeRef}
        position="absolute"
        top="0"
        bottom="0"
        borderRadius="8px"
        pointerEvents="none"
        zIndex={9}
        style={{ display: "none" }}
        css={{
          "&[data-kind=trim]": { background: "color-mix(in srgb, var(--chakra-colors-studio-canvas) 72%, transparent)" },
          "&[data-kind=extend]": { border: "1.5px dashed var(--chakra-colors-studio-fg-muted)", background: "var(--chakra-colors-studio-subtle)" },
        }}
      />
      <Box
        ref={frameRef}
        position="absolute"
        top="0"
        bottom="0"
        borderRadius="8px"
        pointerEvents="none"
        zIndex={10}
        style={{ left: 0, right: 0 }}
        // The frame shows while the track is hovered, a grip has keyboard focus, or a trim is under way.
        css={{
          // Subtle on hover (a thin, faint outline and soft grips); clearer while a trim is under way.
          boxShadow: "inset 0 0 0 1px color-mix(in srgb, var(--chakra-colors-studio-fg) 32%, transparent)",
          color: "color-mix(in srgb, var(--chakra-colors-studio-fg) 55%, transparent)",
          opacity: 0,
          transition: "opacity 120ms ease, box-shadow 120ms ease, color 120ms ease",
          "[data-trim-track]:hover > &, &.trimming, &:has(:focus-visible)": { opacity: 1 },
          "&.trimming": {
            boxShadow: "inset 0 0 0 1.5px color-mix(in srgb, var(--chakra-colors-studio-fg) 70%, transparent)",
            color: "var(--chakra-colors-studio-fg)",
          },
        }}
      >
        {grip("start")}
        {grip("end")}
      </Box>
      <Box
        ref={bubbleRef}
        position="absolute"
        top="-24px"
        transform="translateX(-50%)"
        whiteSpace="nowrap"
        px="6px"
        py="2px"
        borderRadius="6px"
        bg="studio.raised"
        textStyle="data"
        fontSize="11px"
        color="studio.fg"
        pointerEvents="none"
        zIndex={17}
        style={{ display: "none" }}
      />
    </>
  );
});

// ─── Scene lane blocks (OpusClip-style move and trim) ──────────────────────
//
// A click seeks to the scene. Dragging the block moves it: a dashed slot holds
// its place and the insert line marks where it lands (a clip, segment or scene
// edge). Dragging its right edge sets its length. Both paint imperatively
// while the pointer moves and dispatch one document edit on release.
const SCENE_DRAG_THRESHOLD_PX = 4;

interface SceneDragState {
  mode: "move" | "trim";
  startClientX: number;
  moved: boolean;
  targetSec: number | null;
  durationSec: number;
}

const SceneLaneBlock = memo(function SceneLaneBlock({
  scene,
  pxPerSec,
  editable,
  dropBoundaries,
  scenes,
  insertLineRef,
  seekTo,
  moveSceneBlock,
  trimSceneBlock,
}: {
  scene: SceneBlock;
  pxPerSec: number;
  /** False when the plan cannot edit this scene: it still seeks, but does not move or trim. */
  editable: boolean;
  dropBoundaries: readonly number[];
  scenes: readonly SceneBlock[];
  insertLineRef: RefObject<HTMLDivElement | null>;
  seekTo: (time: number) => void;
  moveSceneBlock: (id: string, anchorSec: number) => void;
  trimSceneBlock: (id: string, durationSec: number) => void;
}) {
  const blockRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const lengthRef = useRef<HTMLParagraphElement>(null);
  const dragRef = useRef<SceneDragState | null>(null);
  const suppressClickRef = useRef(false);
  const label = scene.content.kind === "text" ? scene.content.text : `${scene.content.kind} scene`;

  const showInsertLine = useCallback((sec: number | null) => {
    const line = insertLineRef.current;
    if (!line) return;
    line.style.display = sec === null ? "none" : "block";
    if (sec !== null) line.style.transform = `translate3d(${LEFT_GUTTER + sec * pxPerSec - 1}px, 0, 0)`;
  }, [insertLineRef, pxPerSec]);

  const reset = useCallback(() => {
    const block = blockRef.current;
    if (block) {
      block.style.transform = "";
      block.style.width = "";
      block.classList.remove("dragging", "trimming");
    }
    if (slotRef.current) slotRef.current.style.display = "none";
    if (lengthRef.current) lengthRef.current.style.display = "none";
    showInsertLine(null);
  }, [showInsertLine]);

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    suppressClickRef.current = false;
    if (event.button !== 0 || !editable) return;
    const mode = (event.target as HTMLElement).closest("[data-scene-trim]") ? "trim" : "move";
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // non-capturable pointer; bubbling still delivers move/up
    }
    dragRef.current = { mode, startClientX: event.clientX, moved: false, targetSec: null, durationSec: scene.durationSec };
  }, [editable, scene.durationSec]);

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const block = blockRef.current;
    if (!drag || !block) return;
    const dx = event.clientX - drag.startClientX;
    if (!drag.moved && Math.abs(dx) < SCENE_DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    if (drag.mode === "move") {
      block.classList.add("dragging");
      block.style.transform = `translate3d(${dx}px, 0, 0)`;
      if (slotRef.current) slotRef.current.style.display = "block";
      drag.targetSec = nearestSceneDropSec(dropBoundaries, scenes, scene.id, scene.anchorSec + dx / pxPerSec);
      showInsertLine(drag.targetSec !== null && sceneMoveAnchor(scene, drag.targetSec) !== null ? drag.targetSec : null);
      return;
    }
    const { min, max } = sceneDurationRange(scene.content);
    drag.durationSec = Math.min(max, Math.max(min, Math.round((scene.durationSec + dx / pxPerSec) * 10) / 10));
    block.classList.add("trimming");
    block.style.width = `${Math.max(3, drag.durationSec * pxPerSec)}px`;
    if (lengthRef.current) {
      lengthRef.current.style.display = "inline";
      lengthRef.current.textContent = `${drag.durationSec.toFixed(1)}s`;
    }
  }, [dropBoundaries, pxPerSec, scene, scenes, showInsertLine]);

  const handlePointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // already released
    }
    reset();
    if (!drag?.moved) return;
    // The click that follows this release is the end of a drag, not a seek.
    suppressClickRef.current = true;
    if (drag.mode === "move") {
      const anchorSec = drag.targetSec === null ? null : sceneMoveAnchor(scene, drag.targetSec);
      if (anchorSec !== null) moveSceneBlock(scene.id, anchorSec);
    } else if (Math.abs(drag.durationSec - scene.durationSec) >= 0.05) {
      trimSceneBlock(scene.id, drag.durationSec);
    }
  }, [moveSceneBlock, reset, scene, trimSceneBlock]);

  const handlePointerCancel = useCallback(() => {
    dragRef.current = null;
    reset();
  }, [reset]);

  return (
    <Box
      position="absolute"
      top="2px"
      bottom="2px"
      style={{
        left: `${scene.anchorSec * pxPerSec}px`,
        width: `${Math.max(3, scene.durationSec * pxPerSec)}px`,
      }}
    >
      {/* The scene's place while it is dragged elsewhere. */}
      <Box
        ref={slotRef}
        position="absolute"
        inset="0"
        borderRadius="6px"
        border="1.5px dashed"
        borderColor="studio.fgSubtle"
        pointerEvents="none"
        style={{ display: "none" }}
      />
      <Box
        ref={blockRef}
        position="absolute"
        top="0"
        bottom="0"
        left="0"
        w="100%"
        bg="studio.raised"
        borderRadius="6px"
        px="2"
        cursor={editable ? "grab" : "pointer"}
        style={{ touchAction: editable ? "none" : undefined }}
        userSelect="none"
        css={{
          transition: "background 100ms ease, box-shadow 100ms ease",
          "&:hover, &.dragging, &.trimming": { boxShadow: "inset 0 0 0 2px var(--chakra-colors-studio-fg)" },
          "&:hover": { background: "var(--chakra-colors-studio-border-strong)" },
          "&.dragging": { cursor: "grabbing", zIndex: 2, opacity: 0.92 },
          "&:hover [data-scene-trim], &.trimming [data-scene-trim]": { opacity: 1 },
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        role="button"
        tabIndex={0}
        aria-label={`${label}, ${scene.durationSec.toFixed(1)} seconds. ${editable ? "Use left and right arrows to move between clip boundaries." : "Press Enter to preview."}`}
        _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
        onKeyDown={(event) => {
          if ((event.target as Element).closest("[data-scene-trim]")) return;
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            seekTo(scene.anchorSec);
          } else if (editable && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
            event.preventDefault();
            event.stopPropagation();
            const edge = event.key === "ArrowLeft" ? scene.anchorSec : scene.anchorSec + scene.durationSec;
            const targets = dropBoundaries.filter((sec) => event.key === "ArrowLeft" ? sec < edge : sec > edge);
            const target = event.key === "ArrowLeft" ? targets.at(-1) : targets[0];
            if (target === undefined) return;
            const drop = nearestSceneDropSec([target], scenes, scene.id, target);
            const anchor = drop === null ? null : sceneMoveAnchor(scene, drop);
            if (anchor !== null) moveSceneBlock(scene.id, anchor);
          }
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          seekTo(scene.anchorSec);
        }}
        title={`${scene.content.kind} scene · ${scene.durationSec.toFixed(1)}s${editable ? " · drag to move, drag its right edge to trim" : ""}`}
      >
        <Flex align="center" gap="1.5" h="22px" minW="0" pr={editable ? "10px" : undefined}>
          <Flex flexShrink={0} color="studio.fgMuted" aria-hidden>
            <Clapperboard size={11} />
          </Flex>
          <Text fontSize="11px" fontWeight="500" color="studio.fg" truncate>
            {label}
          </Text>
          <Text ref={lengthRef} textStyle="data" fontSize="10px" color="studio.timecode" flexShrink={0} style={{ display: "none" }} />
        </Flex>
        {editable ? (
          <Flex
            data-scene-trim=""
            position="absolute"
            top="0"
            bottom="0"
            right="0"
            w="12px"
            align="center"
            justify="center"
            cursor="ew-resize"
            opacity={0}
            transition="opacity 100ms ease"
            role="slider"
            tabIndex={0}
            aria-label={`Trim ${label} duration`}
            aria-orientation="horizontal"
            aria-valuemin={sceneDurationRange(scene.content).min}
            aria-valuemax={sceneDurationRange(scene.content).max}
            aria-valuenow={scene.durationSec}
            aria-valuetext={`${scene.durationSec.toFixed(1)} seconds`}
            _focusVisible={{ opacity: 1, outline: "2px solid", outlineColor: "studio.ring" }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              if (event.altKey || event.ctrlKey || event.metaKey) return;
              event.preventDefault();
              event.stopPropagation();
              const { min, max } = sceneDurationRange(scene.content);
              const step = (event.shiftKey ? 1 : 0.1) * (event.key === "ArrowRight" ? 1 : -1);
              const next = Math.min(max, Math.max(min, Math.round((scene.durationSec + step) * 10) / 10));
              if (next !== scene.durationSec) trimSceneBlock(scene.id, next);
            }}
          >
            <Flex gap="2px" pointerEvents="none">
              <Box w="2px" h="10px" borderRadius="full" bg="studio.fg" />
              <Box w="2px" h="10px" borderRadius="full" bg="studio.fg" />
            </Flex>
          </Flex>
        ) : null}
      </Box>
    </Box>
  );
});

// ─── Text overlay track (Vizard-parity Phase C step 1) ────────────────────
//
// One chip per `studioEdits.textLayers` entry, positioned/sized by
// startSec/endSec on the EDITED timeline (same convention the video/
// waveform tracks already draw in — see the module doc comment on
// StudioContextValue.editedTimeMap — so no source<->edited mapping is
// needed here). A plain React-state drag (not ClipTrimFrame's imperative paint)
// is fine here: a handful of small chips, not a filmstrip.
interface TextLayerDragState {
  startClientX: number;
  grabStartSec: number;
  grabEndSec: number | null;
  mode: "move" | "resize-start" | "resize-end";
  moved: boolean;
  /** Where the chip's edges snap, fixed at grab time; null while Snap is off. */
  snap: { targetsSec: number[]; thresholdSec: number } | null;
}

/** How close (in screen pixels) a dragged text chip edge must come to a target to snap, as for music and graphics. */
const TEXT_SNAP_THRESHOLD_PX = 8;

export const TextLayerChip = memo(function TextLayerChip({
  id,
  row,
  role,
  text,
  startSec,
  endSec,
  isSelected,
  pxPerSec,
  duration,
  baseEditedToComposite,
  compositeToBaseEdited,
}: {
  id: string;
  /** The row of the text lane it sits on (`textChipRows`): overlapping chips never cover each other. */
  row: number;
  role: "title" | "body";
  text: string;
  startSec: number;
  endSec: number | null;
  isSelected: boolean;
  pxPerSec: number;
  duration: number;
  baseEditedToComposite: (timeSec: number) => number;
  compositeToBaseEdited: (timeSec: number) => number;
}) {
  const { setStudioEdits, endCoalesce, selectTextLayer, seekTo, playbackClock, baseEditedRangeToComposite, timelineSnapping, studioEdits, isInsertedSceneTime } = useStudio("setStudioEdits", "endCoalesce", "selectTextLayer", "seekTo", "playbackClock", "baseEditedRangeToComposite", "timelineSnapping", "studioEdits", "isInsertedSceneTime");
  const dragRef = useRef<TextLayerDragState | null>(null);

  /** Selects the layer, opens its Settings, and seeks to its first visible frame when the playhead does not show it. */
  const chooseAndShow = useCallback(() => {
    selectTextLayer(id);
    showTextPanelTab("settings");
    const target = textLayerSeekTarget(baseEditedRangeToComposite(startSec, endSec ?? duration), playbackClock.getSnapshot());
    if (target !== null) seekTo(target);
  }, [id, startSec, endSec, duration, selectTextLayer, baseEditedRangeToComposite, playbackClock, seekTo]);

  const displayStartSec = baseEditedToComposite(startSec);
  const displayEndSec = baseEditedToComposite(endSec ?? duration);
  const x = displayStartSec * pxPerSec;
  const w = Math.max((displayEndSec - displayStartSec) * pxPerSec, 10);

  const patch = useCallback(
    (fields: { startSec?: number; endSec?: number | null }) => {
      setStudioEdits((prev) => ({
        ...prev,
        textLayers: prev.textLayers.map((l) => (l.id === id ? { ...l, ...fields } : l)),
      }), `text-layer-retime-${id}`);
    },
    [id, setStudioEdits],
  );

  const handlePointerDown = useCallback(
    (mode: TextLayerDragState["mode"]) => (e: React.PointerEvent<HTMLDivElement>) => {
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // non-capturable pointer; bubbling still delivers move/up
      }
      const playhead = playbackClock.getSnapshot();
      dragRef.current = {
        startClientX: e.clientX,
        grabStartSec: startSec,
        grabEndSec: endSec,
        mode,
        moved: false,
        snap: timelineSnapping
          ? {
              // A playhead inside an inserted scene shows no edited time, so it is no snap target.
              targetsSec: textLayerSnapTargets(studioEdits.textLayers, id, isInsertedSceneTime(playhead) ? null : compositeToBaseEdited(playhead), duration),
              thresholdSec: TEXT_SNAP_THRESHOLD_PX / pxPerSec,
            }
          : null,
      };
      selectTextLayer(id);
      showTextPanelTab("settings");
    },
    [id, startSec, endSec, selectTextLayer, playbackClock, timelineSnapping, studioEdits.textLayers, isInsertedSceneTime, compositeToBaseEdited, duration, pxPerSec],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      if (e.buttons === 0) {
        // Belt-and-braces: a pointerup/pointercancel we somehow missed
        // shouldn't leave the drag stuck open — bail and close the
        // coalesce chain the same way a cancel would.
        dragRef.current = null;
        endCoalesce();
        return;
      }
      const dxPx = e.clientX - drag.startClientX;
      if (Math.abs(dxPx) > 3) drag.moved = true;
      // A press that wobbles a pixel or two is a click: nothing is written until the drag is real.
      if (!drag.moved) return;
      const deltaSec = dxPx / pxPerSec;
      const grabEndOrDuration = drag.grabEndSec ?? duration;

      // With Snap on, the dragged edge (or a moved chip's nearer edge) pulls onto a target within reach.
      const snapEdge = (sec: number) => snapTextLayerMove(sec, null, drag.snap);
      if (drag.mode === "move") {
        const rawStart = compositeToBaseEdited(baseEditedToComposite(drag.grabStartSec) + deltaSec);
        if (drag.grabEndSec == null) {
          // An open-ended layer dragged to the clip's end keeps the minimum visible length.
          const newStart = Math.max(0, Math.min(snapEdge(rawStart), duration - MIN_TEXT_LAYER_DURATION_SEC));
          patch({ startSec: newStart });
        } else {
          const layerDur = drag.grabEndSec - drag.grabStartSec;
          const newStart = Math.max(0, Math.min(snapTextLayerMove(rawStart, layerDur, drag.snap), duration - layerDur));
          patch({ startSec: newStart, endSec: newStart + layerDur });
        }
      } else if (drag.mode === "resize-start") {
        const newStart = Math.max(
          0,
          Math.min(snapEdge(compositeToBaseEdited(baseEditedToComposite(drag.grabStartSec) + deltaSec)), grabEndOrDuration - MIN_TEXT_LAYER_DURATION_SEC),
        );
        patch({ startSec: newStart });
      } else {
        // On a clip shorter than the minimum the footage wins: never past the clip's end.
        const newEnd = Math.max(
          Math.min(drag.grabStartSec + MIN_TEXT_LAYER_DURATION_SEC, duration),
          Math.min(snapEdge(compositeToBaseEdited(baseEditedToComposite(grabEndOrDuration) + deltaSec)), duration),
        );
        if (!(newEnd > drag.grabStartSec)) return;
        patch({ endSec: newEnd });
      }
    },
    [pxPerSec, duration, patch, endCoalesce, baseEditedToComposite, compositeToBaseEdited],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // already released
      }
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag && !drag.moved) chooseAndShow();
      if (drag) endCoalesce();
    },
    [chooseAndShow, endCoalesce],
  );

  // Mirrors ClipTrimFrame's onPointerCancel: without it, a canceled pointer
  // (e.g. the OS interrupts the gesture) leaves dragRef set and the
  // per-layer coalesce chain open — the next drag would merge into the
  // stale undo frame, and a stray hover/move could resume a "dead" drag.
  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // already released
      }
      const drag = dragRef.current;
      dragRef.current = null;
      if (drag) endCoalesce();
    },
    [endCoalesce],
  );

  return (
    <Box
      position="absolute"
      style={{ left: `${x}px`, top: `${row * (TEXT_TRACK_HEIGHT + TEXT_ROW_GAP)}px`, width: `${w}px`, touchAction: "none" }}
      data-text-chip={id}
      data-row={row}
      h={`${TEXT_TRACK_HEIGHT}px`}
      borderRadius="6px"
      bg={isSelected ? "studio.accentSubtle" : "studio.raised"}
      cursor="grab"
      overflow="hidden"
      tabIndex={0}
      outline="none"
      _focusVisible={{ boxShadow: "inset 0 0 0 1.5px var(--chakra-colors-studio-border-focus)" }}
      onKeyDown={(event) => {
        // Space plays from here like anywhere (the Studio takes it first); Enter selects the layer.
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
        chooseAndShow();
      }}
      role="button"
      aria-label={`${role === "title" ? "Title" : "Text"} "${text}", ${startSec.toFixed(1)} to ${endSec != null ? `${endSec.toFixed(1)} seconds` : "the clip end"}`}
      aria-pressed={isSelected}
      onPointerDown={handlePointerDown("move")}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      transition="background 120ms"
      _hover={{ bg: isSelected ? "studio.accentSubtle" : "studio.borderStrong" }}
    >
      <Text
        display="flex"
        alignItems="center"
        gap="5px"
        fontSize="11px"
        fontWeight="500"
        color={isSelected ? "studio.accentFg" : "studio.fgMuted"}
        px="8px"
        lineHeight={`${TEXT_TRACK_HEIGHT}px`}
        whiteSpace="nowrap"
        overflow="hidden"
        textOverflow="ellipsis"
        userSelect="none"
      >
        {role === "title" ? <Heading size={11} style={{ flexShrink: 0 }} aria-hidden /> : <Type size={11} style={{ flexShrink: 0 }} aria-hidden />}
        <Box as="span" overflow="hidden" textOverflow="ellipsis">{text}</Box>
      </Text>

      {/* Edge grips — retime start/end independently, same pattern as the
          clip-level TrimHandle above (pointer capture + delta drag). */}
      <Box
        position="absolute"
        top="0"
        bottom="0"
        left="0"
        w="6px"
        cursor="ew-resize"
        style={{ touchAction: "none" }}
        onPointerDown={handlePointerDown("resize-start")}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      />
      <Box
        position="absolute"
        top="0"
        bottom="0"
        right="0"
        w="6px"
        cursor="ew-resize"
        style={{ touchAction: "none" }}
        onPointerDown={handlePointerDown("resize-end")}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      />
    </Box>
  );
});

/**
 * React bubbles events from portalled popovers (the music block menu) through
 * the component tree. Timeline handlers act only on events that started in
 * their own DOM; the menu's events must still reach `document` untouched, or
 * its sliders stop dragging.
 */
function isOwnDomEvent(event: { currentTarget: EventTarget; target: EventTarget }) {
  return (event.currentTarget as Node).contains(event.target as Node);
}

export function Timeline() {
  const {
    isPlaying,
    playbackRate,
    setPlaybackRate,
    togglePlay,
    duration,
    seekTo,
    showTimeline,
    setShowTimeline,
    timelineSnapping,
    setTimelineSnapping,
    timelineZoom,
    setTimelineZoom,
    segments,
    selectedSegmentId,
    setSelectedSegmentId,
    splitAtPlayhead,
    deleteSelectedSegment,
    activeVideoUrl,
    activeOffsetSec,
    activeVideoKind,
    sourcePreviewId,
    clipStartSec,
    editedTimeMap,
    deletedRanges,
    revertDeletedRange,
    utterances,
    transcriptSelectionRange,
    exportState,
    waveformPeaksUrl,
    studioEdits,
    selectedTextLayerId,
    clipInfo,
    brollUrl,
    brollPreviewAsset,
    sceneBlocks,
    baseEditedToComposite,
		baseEditedRangeToComposite,
    compositeToBaseEdited,
    isInsertedSceneTime,
    layoutTrack,
    activeTool,
    moveSceneBlock,
    trimSceneBlock,
    sceneWriteCapabilities,
  } = useStudio("isPlaying", "playbackRate", "setPlaybackRate", "togglePlay", "duration", "seekTo", "showTimeline", "setShowTimeline", "timelineSnapping", "setTimelineSnapping", "timelineZoom", "setTimelineZoom", "segments", "selectedSegmentId", "setSelectedSegmentId", "splitAtPlayhead", "deleteSelectedSegment", "activeVideoUrl", "activeOffsetSec", "activeVideoKind", "sourcePreviewId", "clipStartSec", "editedTimeMap", "deletedRanges", "revertDeletedRange", "utterances", "transcriptSelectionRange", "exportState", "waveformPeaksUrl", "studioEdits", "selectedTextLayerId", "clipInfo", "brollUrl", "brollPreviewAsset", "sceneBlocks", "baseEditedToComposite", "baseEditedRangeToComposite", "compositeToBaseEdited", "isInsertedSceneTime", "layoutTrack", "activeTool", "moveSceneBlock", "trimSceneBlock", "sceneWriteCapabilities");

  const stripRef = useRef<HTMLDivElement>(null);
  // The scrolled content: its left edge is time 0 minus LEFT_GUTTER, wherever the strip is scrolled.
  const contentRef = useRef<HTMLDivElement>(null);
  // The waveform lane's dimmed layer right of the playhead; TimelinePlayhead moves it.
  const playedWaveRef = useRef<HTMLDivElement>(null);
  // Where a dragged scene will land; SceneLaneBlock moves it.
  const insertLineRef = useRef<HTMLDivElement>(null);
  // The hover line follows the pointer by direct DOM writes, like the playhead.
  const hoverLineRef = useRef<HTMLDivElement>(null);
  const hoverLabelRef = useRef<HTMLDivElement>(null);
  const { viewport, onScroll } = useTimelineViewport(stripRef);

  const safeDuration = Math.max(0, duration);
  const baseDuration = editedTimeMap.editedDurationSec;
  const TIMELINE_PX_PER_SEC = 80 * timelineZoom;
  const totalWidth = safeDuration * TIMELINE_PX_PER_SEC;
  const activeBrollAsset =
    brollPreviewAsset?.url === brollUrl ? brollPreviewAsset : null;
  const manualBrollWindow = useMemo(
    () =>
      brollUrl
        ? manualBrollPreviewWindow(baseDuration, activeBrollAsset?.durationSec)
        : null,
    [activeBrollAsset?.durationSec, baseDuration, brollUrl],
  );
  const automaticBrollCutaways = useMemo(() => {
    if (brollUrl) return [];
    const fallbackQuery =
      clipInfo.brollCues[0]?.query.trim() ||
      brollQueryForClip(clipInfo.title, null);
    return planBrollCutaways(
      baseDuration,
      clipInfo.brollCues,
      fallbackQuery,
    );
  }, [baseDuration, brollUrl, clipInfo.brollCues, clipInfo.title]);
	const brollTimelineCutaways = manualBrollWindow
    ? [{ ...manualBrollWindow, query: "Selected stock clip", manual: true }]
    : automaticBrollCutaways.map((cutaway) => ({ ...cutaway, manual: false }));
	const brollTimelineFragments = brollTimelineCutaways.flatMap((cutaway, cutawayIndex) =>
		baseEditedRangeToComposite(cutaway.startSec, cutaway.endSec).map((range, rangeIndex) => ({
			...cutaway,
			baseStartSec: range.baseStartSec,
			baseEndSec: range.baseEndSec,
			compositeStartSec: range.startSec,
			compositeEndSec: range.endSec,
			renderId: `${cutawayIndex}:${rangeIndex}`,
		})));
	const hasBrollLane = brollTimelineFragments.length > 0;

  useEffect(() => {
    setTimelineThumbnailPlaybackActive(isPlaying);
    return () => setTimelineThumbnailPlaybackActive(false);
  }, [isPlaying]);

  // Ruler ticks — adaptive intervals
  const tickInterval = useMemo(() => {
    if (timelineZoom < TIMELINE_ZOOM_MIN) return 60;
    if (timelineZoom < 0.7) return 10;
    if (timelineZoom < 1.5) return 5;
    if (timelineZoom < 3) return 2;
    return 1;
  }, [timelineZoom]);

  const subTickCount = tickInterval >= 5 ? 5 : 2;

  const ticks = useMemo(() => {
    const result: { time: number; major: boolean }[] = [];
    const subInterval = tickInterval / subTickCount;
    for (let t = 0; t <= safeDuration + 0.01; t += subInterval) {
      const rounded = Math.round(t * 100) / 100;
      const isMajor = Math.abs(rounded % tickInterval) < 0.01;
      result.push({ time: rounded, major: isMajor });
    }
    return result;
  }, [safeDuration, tickInterval, subTickCount]);

  const visibleRange = useMemo(() => {
    const startX = Math.max(0, viewport.scrollLeft - TIMELINE_OVERSCAN_PX);
    const endX =
      viewport.scrollLeft + Math.max(1, viewport.clientWidth) + TIMELINE_OVERSCAN_PX;

    return {
      startSec: Math.max(0, (startX - LEFT_GUTTER) / TIMELINE_PX_PER_SEC),
      endSec: Math.min(
        safeDuration,
        Math.max(0, (endX - LEFT_GUTTER) / TIMELINE_PX_PER_SEC),
      ),
    };
  }, [TIMELINE_PX_PER_SEC, safeDuration, viewport.clientWidth, viewport.scrollLeft]);

  const visibleTicks = useMemo(
    () =>
      ticks.filter(
        ({ time }) =>
          time >= visibleRange.startSec - tickInterval &&
          time <= visibleRange.endSec + tickInterval,
      ),
    [ticks, visibleRange.endSec, visibleRange.startSec, tickInterval],
  );

  // Vizard-parity Phase B step 9: `segments` is still stored source-
  // relative-to-`clipStartSec` (split stays client-only — see
  // studio-shell.tsx's `splitAtPlayhead`/`deleteSelectedSegment`); this
  // projects each one onto the edited timeline for DRAWING. A segment
  // that's been fully deleted (`deleteSelectedSegment` dispatches
  // `deleteRange` but never removes it from `segments` — see that
  // function's doc comment) projects to null here and simply stops being
  // drawn, with no separate "segments" undo step needed to make it
  // reappear on Revert.
  const projectedSegments = useMemo(() => {
    return segments.flatMap((seg) => {
      const edited = projectSegmentToEdited(seg, clipStartSec, editedTimeMap);
      if (!edited) return [];
			return baseEditedRangeToComposite(edited.startSec, edited.endSec).map((range, index) => ({
        id: seg.id,
				renderId: `${seg.id}:${index}`,
        label: labelForTimelineSegment(
          utterances,
          clipStartSec,
          seg.startSec,
          seg.endSec,
          seg.label,
        ),
				baseEditedStartSec: range.baseStartSec,
				baseEditedEndSec: range.baseEndSec,
				editedStartSec: range.startSec,
				editedEndSec: range.endSec,
			}));
    });
	}, [baseEditedRangeToComposite, segments, clipStartSec, editedTimeMap, utterances]);

  // Where a dragged scene may land: scene edges (exact), then the clip's ends and segment edges.
  const sceneDropBoundaries = useMemo(
    () => sceneDropBoundariesFrom(
      sceneBlocks.flatMap((scene) => [scene.anchorSec, scene.anchorSec + scene.durationSec]),
      [0, safeDuration, ...projectedSegments.flatMap((seg) => [seg.editedStartSec, seg.editedEndSec])],
    ),
    [projectedSegments, safeDuration, sceneBlocks],
  );

  const transcriptSelectionEdited = useMemo(
    () =>
      transcriptSelectionRange
        ? sourceRangeToEdited(editedTimeMap, transcriptSelectionRange)
        : null,
    [editedTimeMap, transcriptSelectionRange],
  );
	const transcriptSelectionCompositeRanges = transcriptSelectionEdited
		? baseEditedRangeToComposite(transcriptSelectionEdited.startSec, transcriptSelectionEdited.endSec)
		: [];

  const visibleSegments = useMemo(
    () =>
      projectedSegments.filter(
        (seg) =>
          seg.editedEndSec >= visibleRange.startSec &&
          seg.editedStartSec <= visibleRange.endSec,
      ),
    [projectedSegments, visibleRange.endSec, visibleRange.startSec],
  );

  // Fix 6 (Phase B hardening): a compact signature of the current cut
  // layout, folded into the thumbnail cache key (timeline-preview-manager.ts)
  // so a strip captured under one set of deletedRanges is never handed back
  // once the cuts change — even in the (rare) case where a block's own
  // editedStartSec/editedEndSec happen not to move.
  const cutsSignature = useMemo(() => JSON.stringify(deletedRanges), [deletedRanges]);

  // One collapsed marker per deleted range (the "collapsed + cut markers"
  // timeline convention — see the Phase B step 9 report for why deleted
  // spans never occupy ruler width). Each marker's own click reverts it.
  const cutMarkers = useMemo(
    () => deletedRangesToCutMarkers(deletedRanges, editedTimeMap),
    [deletedRanges, editedTimeMap],
  );

  const visibleCutMarkers = useMemo(
    () =>
      cutMarkers.filter(
        (marker) =>
          baseEditedToComposite(marker.editedSec) >= visibleRange.startSec - 0.5 &&
          baseEditedToComposite(marker.editedSec) <= visibleRange.endSec + 0.5,
      ),
    [baseEditedToComposite, cutMarkers, visibleRange.endSec, visibleRange.startSec],
  );

  const visiblePauseMarkers = useMemo(() => {
    const markers: { id: string; startSec: number; endSec: number; duration: number }[] = [];

    for (let i = 0; i < utterances.length - 1; i++) {
      const current = utterances[i]!;
      const next = utterances[i + 1]!;
      const gap = next.startSec - current.endSec;

      if (gap < PAUSE_MARKER_THRESHOLD_SEC) continue;

      // A pause that now sits (partly or wholly) inside a cut collapses or
      // shrinks with it — sourceRangeToEdited returns null when the whole
      // gap was deleted, in which case there's nothing left to mark.
      const edited = sourceRangeToEdited(editedTimeMap, {
        startSec: current.endSec,
        endSec: next.startSec,
      });
      if (!edited) continue;

			for (const [rangeIndex, range] of baseEditedRangeToComposite(Math.max(0, edited.startSec), Math.min(baseDuration, edited.endSec)).entries()) {
				if (range.endSec <= visibleRange.startSec || range.startSec >= visibleRange.endSec) continue;
				markers.push({
				id: `pause-${i}:${rangeIndex}`,
				startSec: range.startSec,
				endSec: range.endSec,
        // Fix 10: the LABEL must match what's actually drawn (the edited/
        // projected width, `endSec - startSec`) rather than the raw source
        // `gap` — if a cut has eaten part of this pause, the marker's own
        // width already shrank to reflect that, but the label used to keep
        // quoting the pre-cut duration.
					duration: range.endSec - range.startSec,
				});
			}
    }

    return markers;
	}, [baseDuration, baseEditedRangeToComposite, editedTimeMap, utterances, visibleRange.endSec, visibleRange.startSec]);

  const handleFitToWord = useCallback(() => {
    setTimelineZoom(zoomForFitToWord(utterances));
  }, [setTimelineZoom, utterances]);

  const handleFitToSentence = useCallback(() => {
    const viewportPx = Math.max(
      1,
      (stripRef.current?.clientWidth ?? window.innerWidth) - LEFT_GUTTER - 60,
    );
    setTimelineZoom(zoomForFitToSentence(safeDuration, viewportPx));
    stripRef.current?.scrollTo({ left: 0, behavior: "smooth" });
  }, [safeDuration, setTimelineZoom]);

  // "\\" fits the whole clip, the same as the Fit · Clip button. It lives here,
  // not in the shell's shortcut handler, because the fit needs the strip's
  // measured width.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "\\" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable
      ) return;
      handleFitToSentence();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleFitToSentence]);

  // Open with the whole clip filling the timeline, once the strip has a
  // width; after that the zoom is the user's.
  const autoFitDone = useRef(false);
  useEffect(() => {
    if (autoFitDone.current || safeDuration <= 0 || viewport.clientWidth <= 0) return;
    autoFitDone.current = true;
    const viewportPx = Math.max(1, viewport.clientWidth - LEFT_GUTTER - 60);
    setTimelineZoom(zoomForFitToSentence(safeDuration, viewportPx));
  }, [safeDuration, viewport.clientWidth, setTimelineZoom]);

  const timeToX = useCallback(
    (t: number) => LEFT_GUTTER + t * TIMELINE_PX_PER_SEC,
    [TIMELINE_PX_PER_SEC],
  );

  const xToTime = useCallback(
    (x: number) => (x - LEFT_GUTTER) / TIMELINE_PX_PER_SEC,
    [TIMELINE_PX_PER_SEC],
  );

  // The time under a pointer, measured from the scrolled content (which already moves with the
  // scroll), so the scroll offset and the left gutter each count once.
  const timeAtClientX = useCallback(
    (clientX: number) => {
      const left = contentRef.current?.getBoundingClientRect().left ?? 0;
      return Math.min(safeDuration, Math.max(0, xToTime(clientX - left)));
    },
    [safeDuration, xToTime],
  );

  const zoomAnchorRef = useRef<{ time: number; viewportX: number } | null>(null);
  // Before paint, so a pinch step never shows a frame at the old scroll position.
  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    const strip = stripRef.current;
    if (anchor && strip) {
      strip.scrollLeft = LEFT_GUTTER + anchor.time * TIMELINE_PX_PER_SEC - anchor.viewportX;
      zoomAnchorRef.current = null;
    }
  }, [TIMELINE_PX_PER_SEC]);

  useEffect(() => {
    const strip = stripRef.current;
    if (!showTimeline || !strip) return;
    const wheel = (event: WheelEvent) => {
      // Trackpad scrolling stays native. Browsers expose pinch as Ctrl-wheel; it never zooms the page.
      if (!event.ctrlKey) return;
      event.preventDefault();
      // Mid-drag the scale stays put, so the dragged edge keeps its place under the pointer.
      if (strip.querySelector(".trimming, .dragging")) return;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientHeight : 1);
      const next = zoomForWheel(timelineZoom, delta, safeDuration);
      if (next === timelineZoom) return;
      zoomAnchorRef.current = {
        time: timeAtClientX(event.clientX),
        viewportX: event.clientX - strip.getBoundingClientRect().left,
      };
      setTimelineZoom(next);
    };
    // React's wheel listener is passive, which cannot prevent browser page zoom.
    strip.addEventListener("wheel", wheel, { passive: false });
    return () => strip.removeEventListener("wheel", wheel);
  }, [safeDuration, setTimelineZoom, showTimeline, timeAtClientX, timelineZoom]);

  const handleStripClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      seekTo(timeAtClientX(e.clientX));
    },
    [seekTo, timeAtClientX],
  );

  // Scrubbing, as in OpusClip: press the ruler or the playhead's head and drag; the playhead and the
  // preview follow the pointer, and the playhead stays where it is let go. Playback pauses for the
  // drag. Seeks are written at most once a frame.
  const scrubRef = useRef<{ pointerId: number; clientX: number; frame: number | null } | null>(null);
  const flushScrub = useCallback(() => {
    const scrub = scrubRef.current;
    if (!scrub) return;
    if (scrub.frame !== null) cancelAnimationFrame(scrub.frame);
    scrub.frame = null;
    seekTo(timeAtClientX(scrub.clientX));
  }, [seekTo, timeAtClientX]);
  const endScrub = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const scrub = scrubRef.current;
      if (!scrub || scrub.pointerId !== e.pointerId) return;
      scrub.clientX = e.clientX;
      flushScrub();
      scrubRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // already released
      }
    },
    [flushScrub],
  );
  const cancelScrub = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const scrub = scrubRef.current;
    if (!scrub || scrub.pointerId !== e.pointerId) return;
    if (scrub.frame !== null) cancelAnimationFrame(scrub.frame);
    scrubRef.current = null;
  }, []);
  const scrubHandlers = useMemo<ScrubHandlers>(
    () => ({
      onPointerDown: (e) => {
        if (e.button !== 0 || scrubRef.current) return;
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // non-capturable pointer; bubbling still delivers move/up
        }
        if (hoverLineRef.current) hoverLineRef.current.style.opacity = "0";
        if (isPlaying) togglePlay();
        scrubRef.current = { pointerId: e.pointerId, clientX: e.clientX, frame: null };
        flushScrub();
      },
      onPointerMove: (e) => {
        const scrub = scrubRef.current;
        if (!scrub || scrub.pointerId !== e.pointerId) return;
        // The release was missed (the button let go in another app, or the strip was hidden mid-drag).
        if (e.buttons === 0) {
          cancelScrub(e);
          return;
        }
        scrub.clientX = e.clientX;
        if (scrub.frame === null) scrub.frame = requestAnimationFrame(flushScrub);
      },
      onPointerUp: endScrub,
      onPointerCancel: cancelScrub,
      onLostPointerCapture: cancelScrub,
    }),
    [cancelScrub, endScrub, flushScrub, isPlaying, togglePlay],
  );
  // A scrub still running when the timeline hides or unmounts leaves no frame behind and no stuck scrub.
  // biome-ignore lint/correctness/useExhaustiveDependencies: hiding the timeline unmounts the ruler mid-scrub.
  useEffect(() => () => {
    const frame = scrubRef.current?.frame;
    if (frame != null) cancelAnimationFrame(frame);
    scrubRef.current = null;
  }, [showTimeline]);

  const cyclePlaybackRate = useCallback(() => {
    const rates: readonly number[] = [1, 1.25, 1.5, 2, 0.5, 0.75];
    const index = rates.indexOf(playbackRate);
    setPlaybackRate(rates[(index + 1 + rates.length) % rates.length]!);
  }, [playbackRate, setPlaybackRate]);

  const hasTextLayers = studioEdits.textLayers.length > 0;
  const textRows = useMemo(() => textChipRows(studioEdits.textLayers, editedTimeMap.editedDurationSec), [studioEdits.textLayers, editedTimeMap.editedDurationSec]);
  const textLaneHeight = textRows.count * TEXT_TRACK_HEIGHT + Math.max(0, textRows.count - 1) * TEXT_ROW_GAP;
  const hasSceneBlocks = sceneBlocks.length > 0;
  // The layout lane labels each scene's layout right above the video strip, as OpusClip's does.
  const showLayoutLane = hasLayoutLane(layoutTrack);
  // The animation lane sits above the layouts, as OpusClip's does: while the clip has a block, or the Animation tab is open.
  const transitionsTab = useTransitionsPanelTab();
  const showAnimationLane = studioEdits.animations.blocks.length > 0 || (activeTool === "transitions" && transitionsTab === "animation");
  const layoutLaneTop = RULER_HEIGHT + (showAnimationLane ? ANIMATION_LANE_HEIGHT + 3 : 0);
  const videoTrackTop = layoutLaneTop + (showLayoutLane ? LAYOUT_LANE_HEIGHT + 3 : 0);
  const sceneTrackTop = videoTrackTop + TRACK_HEIGHT + 4;
  const brollTrackTop = sceneTrackTop + (hasSceneBlocks ? SCENE_TRACK_HEIGHT + 4 : 0);
  // ── Media lane (Asset Library plan §5.4): between B-roll and Graphics, shown while overlays exist.
  // `showMediaLane`, `mediaLaneTop` and `mediaLaneHeightPx` are the lane's layout; a tile drag (ticket 23) shows it as a drop row.
  // While a visual library tile is dragged (ticket 23) the lane shows as a drop row even with no overlay yet.
  const libraryDragKind = useLibraryDragKind();
  const showMediaLane = studioEdits.mediaOverlays.length > 0 || libraryDragKind === "visual";
  const mediaRows = useMemo(() => mediaOverlayRows(studioEdits.mediaOverlays, baseDuration), [studioEdits.mediaOverlays, baseDuration]);
  const mediaLaneHeightPx = mediaLaneHeight(mediaRows.count);
  const mediaLaneTop = brollTrackTop + (hasBrollLane ? BROLL_TRACK_HEIGHT + 4 : 0);
  // ── Graphics lane (motion-graphics spec 2.9): above the text lane, as graphics paint above text.
  const hasGraphics = studioEdits.motionGraphics.length > 0;
  const graphicRows = useMemo(() => motionGraphicRows(studioEdits.motionGraphics, baseDuration), [studioEdits.motionGraphics, baseDuration]);
  const graphicsLaneHeightPx = graphicsLaneHeight(graphicRows.count);
  const graphicsTrackTop = mediaLaneTop + (showMediaLane ? mediaLaneHeightPx + 4 : 0);
  // ── end Graphics lane geometry
  // The text lane sits right above the audio waveform; the timeline has no captions lane.
  const textTrackTop =
    graphicsTrackTop + (hasGraphics ? graphicsLaneHeightPx + 4 : 0);
  const waveformTrackTop = textTrackTop + (hasTextLayers ? textLaneHeight + 4 : 0);
  // The music lane is always there: a slim "Add music" slot until a block exists.
  const musicLaneHeight =
    studioEdits.music.blocks.length > 0 ? MUSIC_LANE_HEIGHT : MUSIC_LANE_EMPTY_HEIGHT;
  const musicTrackTop = waveformTrackTop + WAVEFORM_HEIGHT + 6;
  const trackAreaHeight =
    waveformTrackTop + WAVEFORM_HEIGHT + 8 +
    (musicLaneHeight + 6);
  // ── Library tile drops (ticket 23): the lanes a tile can land on, read at each pointer move, never re-rendered for it.
  const libraryDropLayout: DropLayout = {
    leftGutter: LEFT_GUTTER,
    pxPerSec: TIMELINE_PX_PER_SEC,
    durationSec: safeDuration,
    width: totalWidth,
    snapping: timelineSnapping,
    bands: [
      { lane: "video", top: videoTrackTop, height: TRACK_HEIGHT },
      ...(hasSceneBlocks ? [{ lane: "scenes" as const, top: sceneTrackTop, height: SCENE_TRACK_HEIGHT }] : []),
      ...(showMediaLane ? [{ lane: "media" as const, top: mediaLaneTop, height: mediaLaneHeightPx }] : []),
      { lane: "music", top: musicTrackTop, height: musicLaneHeight },
    ],
  };
  const libraryDropLayer = useLibraryDropSurface({ stripRef, contentRef, layout: libraryDropLayout });

  return (
    <Box
      flexShrink={0}
      bg="studio.canvas"
      borderRadius="12px"
      style={{
        height: showTimeline
          ? `${CONTROL_BAR_HEIGHT + trackAreaHeight}px`
          : `${CONTROL_BAR_HEIGHT}px`,
      }}
      transition="height 200ms ease"
      overflow="hidden"
      position="relative"
      // Nothing on the timeline is text to select: a double-click or drag on a caption chip
      // must not leave a browser selection on its words, as in OpusClip.
      userSelect="none"
    >
      {/* Render-in-flight — 3px indeterminate meter along the top edge */}
      {exportState !== "idle" && (
        <Box
          position="absolute"
          top="0"
          left="0"
          right="0"
          h="3px"
          overflow="hidden"
          zIndex={20}
          role="progressbar"
          aria-label="Queueing render"
        >
          <Box
            h="full"
            backgroundImage="linear-gradient(90deg, transparent 20%, {colors.studio.accent} 50%, transparent 80%)"
            backgroundSize="200% 100%"
            animation="shimmer"
          />
        </Box>
      )}

      {/* ── Control bar ───────────────────────────────────────────────── */}
      <Flex
        h={`${CONTROL_BAR_HEIGHT}px`}
        align="center"
        px="4"
        bg="studio.canvas"
        flexShrink={0}
        gap="2px"
      >
        {/* Left group */}
        <Flex align="center" gap="2" flex="1" minW="0">
          <CtrlGroup>
          <CtrlBtn
            icon={showTimeline ? <PanelBottomClose size={17} /> : <PanelBottomOpen size={17} />}
            onClick={() => setShowTimeline(!showTimeline)}
            label={showTimeline ? "Hide timeline" : "Show timeline"}
            compactLabel
          />
          <CtrlBtn
            icon={<Scissors size={17} />}
            onClick={splitAtPlayhead}
            title="Split clips (D)"
            disabled={!showTimeline}
          />
          <CtrlBtn
            icon={<Trash2 size={17} />}
            onClick={deleteSelectedSegment}
            active={!!selectedSegmentId}
            title="Delete selected clip (Backspace)"
            disabled={!showTimeline}
          />
          {showTimeline && <RemoveSilencePopover />}
          </CtrlGroup>
        </Flex>

        {/* Center: Playback controls */}
        <Flex align="center" gap="2" flex="0">
          <CtrlBtn
            icon={<SkipBack size={18} />}
            onClick={() => seekTo(0)}
            title="Back to start (1)"
          />
          <Flex
            as="button"
            align="center"
            justify="center"
            w="40px"
            h="40px"
            borderRadius="l2"
            bg="transparent"
            borderWidth="0"
            cursor="pointer"
            color="studio.fg"
            aria-label={isPlaying ? "Pause" : "Play"}
            onClick={togglePlay}
            transition="background 120ms ease"
            _hover={{ bg: "studio.raised" }}
          >
            {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          </Flex>
          <CtrlBtn
            icon={<SkipForward size={18} />}
            onClick={() => seekTo(safeDuration)}
            title="Go to end"
          />
          <TimelineTimecode duration={safeDuration} />
        </Flex>

        {/* Right: view controls */}
        <Flex align="center" gap="2" flex="1" justify="flex-end" minW="0">
          <CtrlGroup>
          <CtrlBtn
            icon={<Magnet size={16} />}
            onClick={() => setTimelineSnapping(!timelineSnapping)}
            active={timelineSnapping}
            label="Snap"
            title={`${timelineSnapping ? "Turn off" : "Turn on"} snapping (N)`}
          />
          <CtrlBtn label={`${playbackRate}x`} onClick={cyclePlaybackRate} title="Playback speed" />
          </CtrlGroup>
          <CtrlGroup>
          <Text fontSize="11px" color="studio.fgSubtle" px="2" display={{ base: "none", xl: "block" }}>
            Fit
          </Text>
          <CtrlBtn label="Word" onClick={handleFitToWord} title="Fit to word" disabled={!showTimeline} />
          <CtrlBtn label="Clip" onClick={handleFitToSentence} title="Fit to sentence" disabled={!showTimeline} />
          </CtrlGroup>
          <CtrlGroup>
          <CtrlBtn
            icon={<ZoomOut size={16} />}
            onClick={() =>
              setTimelineZoom(zoomOutStep(timelineZoom, safeDuration))
            }
            title="Zoom out (-)"
            disabled={!showTimeline}
          />
          <Slider.Root
            value={[timelineZoom]}
            min={timelineZoomMin(safeDuration)}
            max={TIMELINE_ZOOM_MAX}
            step={0.05}
            onValueChange={(e) => setTimelineZoom(e.value[0]!)}
            size="sm"
            css={studioSliderCss}
            w={{ base: "56px", xl: "72px" }}
            disabled={!showTimeline}
            aria-label={["Timeline zoom"]}
            getAriaValueText={({ value }) => `${value.toFixed(2)} times`}
          >
            <Slider.Control>
              <Slider.Track>
                <Slider.Range />
              </Slider.Track>
              <Slider.Thumbs />
            </Slider.Control>
          </Slider.Root>
          <CtrlBtn
            icon={<ZoomIn size={16} />}
            onClick={() =>
              setTimelineZoom(Math.min(TIMELINE_ZOOM_MAX, timelineZoom + 0.25))
            }
            title="Zoom in (+)"
            disabled={!showTimeline}
          />
          <Text
            textStyle="data"
            fontSize="10px"
            color="studio.timecode"
            minW="34px"
            textAlign="right"
            pe="2"
            display={{ base: "none", xl: "block" }}
          >
            {Math.round(timelineZoom * 100)}%
          </Text>
          </CtrlGroup>
        </Flex>
      </Flex>

      {/* ── Track rail: one icon per lane, fixed while the tracks scroll ── */}
      {showTimeline && (
        <Box
          position="absolute"
          left="0"
          w={`${TRACK_RAIL_WIDTH}px`}
          style={{ top: `${CONTROL_BAR_HEIGHT + RULER_HEIGHT}px`, height: `${trackAreaHeight - RULER_HEIGHT}px` }}
          bg="studio.canvas"
          zIndex={15}
          pointerEvents="none"
        >
          {[
            ...(showAnimationLane ? [{ top: RULER_HEIGHT, height: ANIMATION_LANE_HEIGHT, label: "Animations", icon: <Wand2 size={12} /> }] : []),
            ...(showLayoutLane ? [{ top: layoutLaneTop, height: LAYOUT_LANE_HEIGHT, label: layoutLaneLabel(layoutTrack), icon: <LayoutPanelTop size={11} /> }] : []),
            { top: videoTrackTop, height: TRACK_HEIGHT, label: "Video", icon: <Film size={13} /> },
            ...(hasSceneBlocks ? [{ top: sceneTrackTop, height: SCENE_TRACK_HEIGHT, label: "Scenes", icon: <Clapperboard size={13} /> }] : []),
            ...(hasBrollLane ? [{ top: brollTrackTop, height: BROLL_TRACK_HEIGHT, label: "B-roll", icon: <ImageIcon size={13} /> }] : []),
            ...(showMediaLane ? [{ top: mediaLaneTop, height: mediaLaneHeightPx, label: "Media", icon: <Images size={13} /> }] : []),
            ...(hasGraphics ? [{ top: graphicsTrackTop, height: graphicsLaneHeightPx, label: "Graphics", icon: <Blend size={13} /> }] : []),
            ...(hasTextLayers ? [{ top: textTrackTop, height: textLaneHeight, label: "Text", icon: <Type size={13} /> }] : []),
            { top: waveformTrackTop, height: WAVEFORM_HEIGHT, label: "Audio", icon: <AudioLines size={13} /> },
            { top: musicTrackTop, height: musicLaneHeight, label: "Music", icon: <Music size={13} /> },
          ].map((lane) => (
            <Flex
              key={lane.top}
              position="absolute"
              left="0"
              right="0"
              align="center"
              justify="center"
              color="studio.fgSubtle"
              style={{ top: `${lane.top - RULER_HEIGHT}px`, height: `${lane.height}px` }}
            >
              <LaneTooltip label={lane.label}>{lane.icon}</LaneTooltip>
            </Flex>
          ))}
        </Box>
      )}

      {/* ── Track area ────────────────────────────────────────────────── */}
      {showTimeline && (
          <Box
            ref={stripRef}
            data-timeline-scroll-root
            overflowX="auto"
            overflowY="hidden"
            style={{ height: `${trackAreaHeight}px` }}
            position="relative"
            onScroll={onScroll}
            css={{
              // A two-finger swipe scrolls; pinch/Ctrl-wheel zooms. At
              // either end it never turns into the browser's back/forward swipe.
              overscrollBehaviorX: "contain",
              "&::-webkit-scrollbar": { height: "7px" },
              "&::-webkit-scrollbar-track": { background: "var(--chakra-colors-studio-canvas)" },
              "&::-webkit-scrollbar-thumb": {
                background: "var(--chakra-colors-studio-borderStrong)",
                borderRadius: "4px",
              },
              "&::-webkit-scrollbar-thumb:hover": {
                background: "var(--chakra-colors-studio-fgSubtle)",
              },
            }}
          >
            <Box
              ref={contentRef}
              position="relative"
              style={{ width: `${totalWidth + LEFT_GUTTER + 60}px` }}
              h="100%"
              onPointerMove={(event) => {
                const line = hoverLineRef.current;
                if (!line || scrubRef.current || event.pointerType === "touch" || !isOwnDomEvent(event)) return;
                // A trim or scene drag shows its own edge time; the hover line would sit on top of it.
                if ((event.target as Element).closest?.(".trimming, .dragging")) {
                  line.style.opacity = "0";
                  return;
                }
                const x = Math.min(LEFT_GUTTER + totalWidth, Math.max(LEFT_GUTTER, event.clientX - event.currentTarget.getBoundingClientRect().left));
                line.style.opacity = "1";
                line.style.transform = `translate3d(${x}px, 0, 0)`;
                if (hoverLabelRef.current) hoverLabelRef.current.textContent = formatTimecode((x - LEFT_GUTTER) / TIMELINE_PX_PER_SEC);
              }}
              onPointerLeave={() => {
                if (hoverLineRef.current) hoverLineRef.current.style.opacity = "0";
              }}
            >
            <LibraryDropLayer handle={libraryDropLayer} />
            <Box
              ref={insertLineRef}
              position="absolute"
              top={`${RULER_HEIGHT}px`}
              bottom="0"
              left="0"
              w="2px"
              borderRadius="full"
              bg="studio.accent"
              pointerEvents="none"
              zIndex={14}
              style={{ display: "none" }}
              aria-hidden="true"
            />
            {/* Where a click lands: a faint line with its time at the ruler */}
            <Box
              ref={hoverLineRef}
              position="absolute"
              top="0"
              // Only in the ruler band, above the first lane: it marks the time without crossing the tracks.
              style={{ height: `${RULER_HEIGHT}px` }}
              left="0"
              w="1px"
              bg="studio.fg/25"
              opacity={0}
              pointerEvents="none"
              zIndex={9}
              transition="opacity 120ms ease"
              aria-hidden="true"
            >
              <Box
                ref={hoverLabelRef}
                position="absolute"
                top="3px"
                left="6px"
                px="1.5"
                borderRadius="4px"
                bg="studio.raised"
                color="studio.fg"
                textStyle="data"
                fontSize="10px"
                lineHeight="16px"
                whiteSpace="nowrap"
              />
            </Box>
            {/* ── Ruler ───────────────────────────────────────────── */}
            <Box
              position="absolute"
              top="0"
              left="0"
              right="0"
              style={{ height: `${RULER_HEIGHT}px`, touchAction: "none" }}
              {...scrubHandlers}
              cursor="pointer"
            >
              {visibleTicks.map(({ time, major }) => (
                <Box
                  key={time}
                  position="absolute"
                  style={{ left: `${timeToX(time)}px` }}
                  top="0"
                  h="100%"
                >
                  {major ? (
                    <>
                      <Text
                        position="absolute"
                        top="2px"
                        fontSize="10px"
                        textStyle="data"
                        color="studio.timecode"
                        style={{ transform: "translateX(-50%)" }}
                        whiteSpace="nowrap"
                        userSelect="none"
                      >
                        {formatRulerLabel(time)}
                      </Text>
                      <Box
                        w="1px"
                        h="8px"
                        bg="studio.fgSubtle"
                        opacity={0.6}
                        position="absolute"
                        bottom="0"
                      />
                    </>
                  ) : (
                    <Box
                      w="1px"
                      h="4px"
                      bg="studio.borderStrong"
                      position="absolute"
                      bottom="0"
                      style={{ transform: "translateX(-0.5px)" }}
                    />
                  )}
                </Box>
              ))}
            </Box>

            {/* ── Layout lane: each scene's layout ─────────────── */}
            <LayoutLane left={LEFT_GUTTER} top={layoutLaneTop} width={totalWidth} pxPerSec={TIMELINE_PX_PER_SEC} />

            {/* ── Animation lane: Animation Blocks (move, resize, delete) ── */}
            {showAnimationLane && (
              <AnimationLane
                left={LEFT_GUTTER}
                top={RULER_HEIGHT}
                width={totalWidth}
                height={ANIMATION_LANE_HEIGHT}
                pxPerSec={TIMELINE_PX_PER_SEC}
                clipDurationSec={baseDuration}
                timelineDurationSec={safeDuration}
                visibleRange={visibleRange}
              />
            )}

            {/* ── Video track (thumbnails) ─────────────────────── */}
            <Box
              position="absolute"
              top={`${videoTrackTop}px`}
              left={`${LEFT_GUTTER}px`}
              style={{
                width: `${totalWidth}px`,
                height: `${TRACK_HEIGHT}px`,
              }}
              onClick={handleStripClick}
              cursor="pointer"
              data-trim-track=""
            >

              {visibleSegments.map((seg) => (
                <TimelineSegmentBlock
							key={seg.renderId}
                  id={seg.id}
                  label={seg.label}
                  editedStartSec={seg.editedStartSec}
                  editedEndSec={seg.editedEndSec}
                  sampleStartSec={seg.baseEditedStartSec}
                  sampleEndSec={seg.baseEditedEndSec}
                  isSelected={selectedSegmentId === seg.id}
                  pxPerSec={TIMELINE_PX_PER_SEC}
                  thumbnailVideoUrl={activeVideoUrl}
                  videoKind={activeVideoKind}
                  offsetSec={activeOffsetSec}
                  sourcePreviewId={sourcePreviewId}
                  clipStartSec={clipStartSec}
                  editedTimeMap={editedTimeMap}
                  cutsSignature={cutsSignature}
                  setSelectedSegmentId={setSelectedSegmentId}
                />
              ))}

              {visibleCutMarkers.map((marker) => (
                <CutMarkerBlock
                  key={marker.id}
                  marker={marker}
                  x={baseEditedToComposite(marker.editedSec) * TIMELINE_PX_PER_SEC}
                  onRevert={revertDeletedRange}
                />
              ))}

              {visiblePauseMarkers.map((marker) => {
                const left = marker.startSec * TIMELINE_PX_PER_SEC;
                const width = Math.max(
                  2,
                  (marker.endSec - marker.startSec) * TIMELINE_PX_PER_SEC,
                );

                // A rounded pill inset from the clips on either side, so it
                // never squares off their corners; its length shows when it fits.
                return (
                  <Flex
                    key={marker.id}
                    position="absolute"
                    top="8px"
                    bottom="8px"
                    style={{ left: `${left + 2}px`, width: `${Math.max(2, width - 4)}px` }}
                    align="center"
                    justify="center"
                    overflow="hidden"
                    borderRadius="6px"
                    bg="rgba(255,255,255,0.05)"
                    pointerEvents="none"
                    title={`${marker.duration.toFixed(1)}s pause`}
                    zIndex={6}
                  >
                    {width >= 40 ? (
                      <Text textStyle="data" fontSize="9px" color="studio.fgSubtle" whiteSpace="nowrap">
                        {marker.duration.toFixed(1)}s
                      </Text>
                    ) : null}
                  </Flex>
                );
              })}

              <SceneGapMasks scenes={sceneBlocks} pxPerSec={TIMELINE_PX_PER_SEC} />

              <ClipTrimFrame width={totalWidth} pxPerSec={TIMELINE_PX_PER_SEC} />
            </Box>

            {hasSceneBlocks ? (
              <Box
                position="absolute"
                top={`${sceneTrackTop}px`}
                left={`${LEFT_GUTTER}px`}
                style={{ width: `${totalWidth}px`, height: `${SCENE_TRACK_HEIGHT}px` }}
                bg="studio.subtle"
                borderRadius="8px"
                onClick={handleStripClick}
              >
                {sceneBlocks.map((scene) => (
                  <SceneLaneBlock
                    key={scene.id}
                    scene={scene}
                    pxPerSec={TIMELINE_PX_PER_SEC}
                    editable={canWriteSceneBlock(scene, sceneWriteCapabilities)}
                    dropBoundaries={sceneDropBoundaries}
                    scenes={sceneBlocks}
                    insertLineRef={insertLineRef}
                    seekTo={seekTo}
                    moveSceneBlock={moveSceneBlock}
                    trimSceneBlock={trimSceneBlock}
                  />
                ))}
              </Box>
            ) : null}

            {hasBrollLane ? (
              <Box
                position="absolute"
                top={`${brollTrackTop}px`}
                left={`${LEFT_GUTTER}px`}
                style={{
                  width: `${totalWidth}px`,
                  height: `${BROLL_TRACK_HEIGHT}px`,
                }}
                bg="studio.subtle"
                borderRadius="8px"
                overflow="hidden"
                onClick={handleStripClick}
                cursor="pointer"
              >
				{brollTimelineFragments.map((cutaway, index) => {
					const left = cutaway.compositeStartSec * TIMELINE_PX_PER_SEC;
                  const width = Math.max(
                    2,
							(cutaway.compositeEndSec - cutaway.compositeStartSec) * TIMELINE_PX_PER_SEC,
                  );
						const durationLabel = `${(cutaway.baseEndSec - cutaway.baseStartSec).toFixed(1)}s`;
                  return (
                    <Flex
							key={cutaway.renderId}
                      as="button"
							aria-label={`${cutaway.manual ? "B-roll" : `Automatic B-roll ${index + 1}`}, ${formatTimecode(cutaway.compositeStartSec)} to ${formatTimecode(cutaway.compositeEndSec)}`}
                      title={cutaway.query}
                      position="absolute"
                      top="2px"
                      bottom="2px"
                      style={{ left: `${left}px`, width: `${width}px` }}
                      align="center"
                      gap="8px"
                      px="8px"
                      minW="0"
                      overflow="hidden"
                      borderRadius="6px"
                      bg="studio.accentSubtle"
                      border="none"
                      color="studio.accentFg"
                      cursor="pointer"
                      _hover={{ bg: "studio.accent/30" }}
                      transition="background 120ms ease"
                      onClick={(event) => {
                        event.stopPropagation();
								seekTo(cutaway.compositeStartSec);
                      }}
                    >
                      <Flex flexShrink={0} opacity={0.8} aria-hidden>
                        <ImageIcon size={12} />
                      </Flex>
                      <Text fontSize="11px" fontWeight="500" truncate minW="0" flex="1">
                        {cutaway.manual ? cutaway.query : `${index + 1} · ${cutaway.query}`}
                      </Text>
                      <Text textStyle="data" fontSize="10px" opacity={0.75} flexShrink={0}>
                        {durationLabel}
                      </Text>
                    </Flex>
                  );
                })}
                <SceneGapMasks scenes={sceneBlocks} pxPerSec={TIMELINE_PX_PER_SEC} />
              </Box>
            ) : null}

            {/* ── Waveform track ───────────────────────────────── */}
            <Box
              position="absolute"
              top={`${waveformTrackTop}px`}
              left={`${LEFT_GUTTER}px`}
              style={{
                width: `${totalWidth}px`,
                height: `${WAVEFORM_HEIGHT}px`,
              }}
              bg="studio.subtle"
              borderRadius="8px"
              overflow="hidden"
              onClick={handleStripClick}
              cursor="pointer"
            >
              <WaveformCanvas
                utterances={utterances}
                editedTimeMap={editedTimeMap}
                duration={safeDuration}
                width={totalWidth}
                height={WAVEFORM_HEIGHT}
                waveformPeaksUrl={waveformPeaksUrl}
                compositeToBaseEdited={compositeToBaseEdited}
                isInsertedSceneTime={isInsertedSceneTime}
                playedRef={playedWaveRef}
              />
              <SceneGapMasks scenes={sceneBlocks} pxPerSec={TIMELINE_PX_PER_SEC} />
							{transcriptSelectionCompositeRanges.map((selection, index) => (
                <Box
								key={`waveform-selection:${index}`}
                  position="absolute"
                  top="3px"
                  bottom="3px"
                  pointerEvents="none"
                  zIndex={12}
                  bg="studio.accent/16"
                  borderRadius="4px"
                  style={{
									left: `${selection.startSec * TIMELINE_PX_PER_SEC}px`,
                    width: `${Math.max(
                      2,
										(selection.endSec - selection.startSec) *
                        TIMELINE_PX_PER_SEC,
                    )}px`,
                  }}
                  aria-hidden="true"
                />
							))}
            </Box>

            {/* ── Music lane: Music Blocks (move, trim, split, fades) ── */}
            <MusicLane
              left={LEFT_GUTTER}
              top={musicTrackTop}
              width={totalWidth}
              height={musicLaneHeight}
              pxPerSec={TIMELINE_PX_PER_SEC}
              clipDurationSec={baseDuration}
              timelineDurationSec={safeDuration}
              visibleRange={visibleRange}
              guideTop={RULER_HEIGHT - musicTrackTop}
              guideHeight={trackAreaHeight - RULER_HEIGHT}
            />

            {/* ── Media lane: Media Overlays (move, trim, select, delete) ── */}
            {showMediaLane && (
              <MediaLane
                left={LEFT_GUTTER}
                top={mediaLaneTop}
                width={totalWidth}
                height={mediaLaneHeightPx}
                rows={mediaRows.rows}
                pxPerSec={TIMELINE_PX_PER_SEC}
                guideTop={RULER_HEIGHT - mediaLaneTop}
                guideHeight={trackAreaHeight - RULER_HEIGHT}
              >
                <SceneGapMasks scenes={sceneBlocks} pxPerSec={TIMELINE_PX_PER_SEC} />
              </MediaLane>
            )}

            {/* ── Graphics lane: Motion Graphics (move, trim, duplicate, delete) ── */}
            {hasGraphics && (
              <GraphicsLane
                left={LEFT_GUTTER}
                top={graphicsTrackTop}
                width={totalWidth}
                height={graphicsLaneHeightPx}
                rows={graphicRows.rows}
                pxPerSec={TIMELINE_PX_PER_SEC}
                guideTop={RULER_HEIGHT - graphicsTrackTop}
                guideHeight={trackAreaHeight - RULER_HEIGHT}
              >
                <SceneGapMasks scenes={sceneBlocks} pxPerSec={TIMELINE_PX_PER_SEC} />
              </GraphicsLane>
            )}

            {/* ── Text overlay track (Vizard-parity Phase C step 1) ── */}
            {hasTextLayers && (
              <Box
                position="absolute"
                top={`${textTrackTop}px`}
                left={`${LEFT_GUTTER}px`}
                style={{
                  width: `${totalWidth}px`,
                  height: `${textLaneHeight}px`,
                }}
              >
                {studioEdits.textLayers.map((layer) => (
                  <TextLayerChip
                    key={layer.id}
                    id={layer.id}
                    row={textRows.rows.get(layer.id) ?? 0}
                    role={layer.role}
                    text={layer.text}
                    startSec={layer.startSec}
                    endSec={layer.endSec ?? null}
                    isSelected={selectedTextLayerId === layer.id}
                    pxPerSec={TIMELINE_PX_PER_SEC}
                    duration={baseDuration}
                    baseEditedToComposite={baseEditedToComposite}
                    compositeToBaseEdited={compositeToBaseEdited}
                  />
                ))}
                <SceneGapMasks scenes={sceneBlocks} pxPerSec={TIMELINE_PX_PER_SEC} />
              </Box>
            )}

            {/* ── Playhead ─────────────────────────────────────── */}
            <TimelinePlayhead
              duration={safeDuration}
              isPlaying={isPlaying}
              timeToX={timeToX}
              scrollRootRef={stripRef}
              scrub={scrubHandlers}
              playedWaveRef={playedWaveRef}
            />

            </Box>
          </Box>
      )}
    </Box>
  );
}
