"use client";

import { memo, useRef, useCallback, useEffect, useMemo, useState, type RefObject } from "react";
import { Box, Flex, Text, Slider, Popover, Portal, Stack } from "@chakra-ui/react";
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
  Captions,
  Clapperboard,
  Type,
  Heading,
  Music,
  Blend,
  LayoutPanelTop,
} from "lucide-react";
import {
  editedToSource,
  sourceRangeToEdited,
  brollQueryForClip,
  planBrollCutaways,
  silenceLeadInSec,
} from "@narriflow/validators";
import type { EditedTimeMap, SourceRange, TranscriptUtterance } from "@narriflow/validators";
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
  averageWordDurationSec,
  findActiveWordId,
  projectWordsToEdited,
  pxPerWordForZoom,
  selectVisibleWordChips,
  shouldRenderWordChips,
  TIMELINE_ZOOM_MAX,
  TIMELINE_ZOOM_MIN,
  zoomForFitToSentence,
  zoomForFitToWord,
  type WordChipDatum,
} from "./word-chips";
import { labelForTimelineSegment } from "./subtitle-lines";
import { manualBrollPreviewWindow } from "./broll-preview";
import { studioSliderCss } from "./tool-panels/panel-ui";
import { MUSIC_LANE_EMPTY_HEIGHT, MUSIC_LANE_HEIGHT, MusicLane } from "./music-lane";
// The Text panel's timing fields use the same floor, so a chip retime cannot collapse a layer to a sliver.
import { MIN_TEXT_LAYER_DURATION_SEC, textChipRows, textLayerSeekTarget } from "./text-layer-commands";
import { showTextPanelTab } from "./text-panel-tab";
import { GraphicsLane, graphicsLaneHeight } from "./graphics-lane";
import { hasLayoutLane, LAYOUT_LANE_HEIGHT, LayoutLane } from "./layout/layout-lane";
import { motionGraphicRows } from "./graphics-lane-model";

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

const WaveformCanvas = memo(function WaveformCanvas({
  utterances,
  editedTimeMap,
  duration,
  width,
  height,
  waveformPeaksUrl,
  compositeToBaseEdited,
  isInsertedSceneTime,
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
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvasWidth = Math.max(
    1,
    Math.min(MAX_WAVEFORM_CANVAS_WIDTH, Math.ceil(width)),
  );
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
  if (seedRef.current.length !== canvasWidth) {
    seedRef.current = Array.from({ length: canvasWidth }, () =>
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
    const canvas = canvasRef.current;
    if (!canvas || canvasWidth <= 0 || duration <= 0) return;

    canvas.width = canvasWidth;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const secPerPx = duration / canvas.width;
    const midY = canvas.height / 2;
    const seeds = seedRef.current;
    const speechRanges = timingIndex.speechRanges;
    const wordRanges = timingIndex.wordRanges;
    let speechIndex = 0;
    let wordIndex = 0;
    ctx.fillStyle = getComputedStyle(canvas).color;

    const hasRealPeaks = peaksData !== null && peaksData.peaks.length > 0;
    // Drawn as rounded bars with a gap between them (each bar takes the
    // loudest sample in its step), which reads as audio rather than a fill.
    const BAR = 2;
    const STEP = 3;
    let bucketPeak = 0;

    for (let px = 0; px < canvas.width; px++) {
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

      bucketPeak = Math.max(bucketPeak, amplitude);
      if (px % STEP !== STEP - 1 && px !== canvas.width - 1) continue;
      const barH = Math.max(1, bucketPeak * (midY - 2));
      const barX = px - (px % STEP);
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(barX, midY - barH, BAR, barH * 2, 1);
      else ctx.rect(barX, midY - barH, BAR, barH * 2);
      ctx.fill();
      bucketPeak = 0;
    }
  }, [timingIndex, editedTimeMap, duration, canvasWidth, height, peaksData, compositeToBaseEdited, isInsertedSceneTime]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        display: "block",
        color: "var(--chakra-colors-studio-accent)",
        opacity: 0.9,
      }}
    />
  );
});

// ─── Word chips (Vizard-parity Phase B step 15) ───────────────────────────────
//
// One chip per timed word, drawn on a thin row of its own. Words already
// come fully timed off the selected Studio `utterances` field (the transcript panel's own
// data source) — nothing new to fetch, so this stays cheap by construction.
// `words` here is the FULL projected list (word-chips.ts's
// `projectWordsToEdited`, computed once per utterances/editedTimeMap
// change); this component only ever renders the caller-windowed subset
// (`selectVisibleWordChips`), and paints the active word by direct DOM
// mutation (mirrors TrimHandle/TimelinePlayhead's imperative-paint contract
// above) so a 60fps playback-clock tick never forces a React re-render of
// every mounted chip.
const WordChipsRow = memo(function WordChipsRow({
  words,
  pxPerSec,
  height,
  editedTimeMap,
  compositeToBaseEdited,
  onSeek,
}: {
  words: WordChipDatum[];
  pxPerSec: number;
  height: number;
  editedTimeMap: EditedTimeMap;
  compositeToBaseEdited: (timeSec: number) => number;
  onSeek: (t: number) => void;
}) {
  const { playbackClock } = useStudio("playbackClock");
  const elementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const activeIdRef = useRef<string | null>(null);

  const paintActive = useCallback((id: string | null, active: boolean) => {
    if (!id) return;
    const el = elementsRef.current.get(id);
    if (!el) return;
    el.style.color = active
      ? "var(--chakra-colors-studio-canvas)"
      : "var(--chakra-colors-studio-fg)";
    el.style.background = active
      ? "var(--chakra-colors-studio-accent)"
      : "var(--chakra-colors-studio-raised)";
  }, []);

  const updateActive = useCallback(() => {
    const editedTime = playbackClock.getSnapshot();
    const sourceTime = editedToSource(editedTimeMap, compositeToBaseEdited(editedTime));
    const nextId = findActiveWordId(words, sourceTime);
    if (nextId === activeIdRef.current) return;
    paintActive(activeIdRef.current, false);
    paintActive(nextId, true);
    activeIdRef.current = nextId;
  }, [words, editedTimeMap, compositeToBaseEdited, playbackClock, paintActive]);

  useEffect(() => {
    return playbackClock.subscribe(updateActive);
  }, [playbackClock, updateActive]);

  // The mounted chip set just changed (scroll/zoom swapped which words are
  // in the window) — re-run once so a freshly-mounted active chip gets its
  // paint without waiting for the next clock tick.
  // biome-ignore lint/correctness/useExhaustiveDependencies: words intentionally repaints newly mounted word chips.
  useEffect(() => {
    activeIdRef.current = null;
    updateActive();
  }, [words, updateActive]);

  return (
    <>
      {words.map((chip) => {
        const left = chip.editedStartSec * pxPerSec;
        const width = Math.max(chip.editedEndSec * pxPerSec - left - 2, 6);
        return (
          <Box
            key={chip.id}
            ref={(el: HTMLDivElement | null) => {
              if (el) elementsRef.current.set(chip.id, el);
              else elementsRef.current.delete(chip.id);
            }}
            as="button"
            position="absolute"
            top="1px"
            style={{ left: `${left}px`, width: `${width}px`, height: `${height - 2}px` }}
            display="flex"
            alignItems="center"
            justifyContent="center"
            overflow="hidden"
            px="4px"
            borderRadius="6px"
            borderWidth="0"
            bg="studio.raised"
            color="studio.fg"
            fontSize="11px"
            fontWeight="500"
            whiteSpace="nowrap"
            textOverflow="ellipsis"
            cursor="pointer"
            transition="background 100ms ease, color 100ms ease, filter 100ms ease"
            // Hover can't set bg: paintActive writes it inline.
            _hover={{ filter: "brightness(1.3)" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
            title={chip.text}
            aria-label={`Word "${chip.text}" at ${formatTimecode(chip.editedStartSec)}`}
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              onSeek(chip.editedStartSec);
            }}
          >
            {chip.text}
          </Box>
        );
      })}
    </>
  );
});

type CaptionLaneChip = {
  id: string;
	renderId?: string;
  text: string;
  editedStartSec: number;
  editedEndSec: number;
};

const CaptionChipsRow = memo(function CaptionChipsRow({
  chips,
  pxPerSec,
  height,
  onSeek,
}: {
  chips: CaptionLaneChip[];
  pxPerSec: number;
  height: number;
  onSeek: (t: number) => void;
}) {
  return (
    <>
      {chips.map((chip) => {
        const left = chip.editedStartSec * pxPerSec;
        const width = Math.max((chip.editedEndSec - chip.editedStartSec) * pxPerSec - 2, 8);
        return (
          <Box
						key={chip.renderId ?? chip.id}
            as="button"
            position="absolute"
            top="1px"
            style={{ left: `${left}px`, width: `${width}px`, height: `${height - 2}px` }}
            display="flex"
            alignItems="center"
            overflow="hidden"
            px="8px"
            borderRadius="6px"
            borderWidth="0"
            bg="studio.surface"
            color="studio.fgMuted"
            fontSize="11px"
            fontWeight="500"
            whiteSpace="nowrap"
            textOverflow="ellipsis"
            cursor="pointer"
            title={chip.text}
            aria-label={`Caption "${chip.text}" at ${formatTimecode(chip.editedStartSec)}`}
            onClick={(event: React.MouseEvent) => {
              event.stopPropagation();
              onSeek(chip.editedStartSec);
            }}
            transition="background 100ms ease, color 100ms ease"
            _hover={{ bg: "studio.raised", color: "studio.fg" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
          >
            {chip.text}
          </Box>
        );
      })}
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
const WORD_CHIPS_HEIGHT = 24;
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

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      setSelectedSegmentId(isSelected ? null : id);
    },
    [id, isSelected, setSelectedSegmentId],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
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
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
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

const TimelinePlayhead = memo(function TimelinePlayhead({
  duration,
  isPlaying,
  timeToX,
  scrollRootRef,
  aheadLane,
}: {
  duration: number;
  isPlaying: boolean;
  timeToX: (time: number) => number;
  scrollRootRef: RefObject<HTMLDivElement | null>;
  /** The waveform lane: everything right of the playhead on it is dimmed, so
   *  what has played reads brighter. A child of the playhead, it moves with
   *  the playhead's own transform — no extra paint work per tick. */
  aheadLane: { top: number; height: number; width: number };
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
  }, [duration, isPlaying, playbackClock, scrollRootRef, timeToX]);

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
      w="2px"
      bg="studio.accent"
      style={{
        left: 0,
        transform: `translate3d(${timeToX(Math.min(duration, Math.max(0, playbackClock.getSnapshot())))}px, 0, 0)`,
        pointerEvents: "none",
        willChange: "transform",
      }}
      zIndex={10}
    >
      <Box
        position="absolute"
        left="2px"
        bg="studio.canvas/55"
        style={{ top: `${aheadLane.top}px`, height: `${aheadLane.height}px`, width: `${aheadLane.width}px` }}
        aria-hidden="true"
      />
      {/* Grip at the ruler: a rounded head with a point */}
      <Box
        position="absolute"
        top="2px"
        left="50%"
        transform="translateX(-50%)"
        w="13px"
        h="14px"
        borderRadius="4px 4px 2px 2px"
        bg="studio.accent"
      />
      <Box
        position="absolute"
        top="12px"
        left="50%"
        w="9px"
        h="9px"
        bg="studio.accent"
        borderRadius="1px"
        style={{ transform: "translateX(-50%) rotate(45deg)" }}
      />
      <Box
        position="absolute"
        bottom="-1px"
        left="50%"
        transform="translateX(-50%)"
        w="5px"
        h="5px"
        borderRadius="full"
        bg="studio.fg"
      />
    </Box>
  );
});

// ─── Trim handles (vizard-parity.md Phase B step 13, in-studio trim) ─────────
//
// Draggable edge grips at the far left/right of the track area. Dragging
// moves the clip's own [clipStartSec, clipEndSec) window in absolute SOURCE
// seconds — NOT a position on the edited-timeline ruler, which always starts
// at edited-time 0 by definition (the window's own start), so there's no
// pixel space "before" it to drag into. Instead this reads raw POINTER pixel
// delta (independent of where edited-time-0 happens to be drawn) and applies
// it directly to the grabbed boundary: dragging the start handle left
// (negative delta) decreases clipStartSec (extends earlier); dragging the
// end handle right (positive delta) increases clipEndSec (extends later).
//
// PERFORMANCE CONTRACT (matches the Trim/Extend dialog's own drag): the
// candidate boundary and its floating delta label are painted IMPERATIVELY
// via direct DOM mutation on every pointermove — no React state, no segment
// rebuild — because a full re-render (let alone a segment rebuild) per
// mousemove is exactly what this file's constraints forbid. React state
// updates only once, on commit (pointerup), via `commitTrim`.
const TRIM_COMMIT_EPSILON_SEC = 0.05;

function formatTrimDelta(deltaSec: number): string {
  if (Math.abs(deltaSec) < 0.05) return "0.0s";
  const sign = deltaSec > 0 ? "+" : "−";
  return `${sign}${Math.abs(deltaSec).toFixed(1)}s`;
}

interface TrimDragState {
  startClientX: number;
  grabStartSec: number;
  grabEndSec: number;
  /** Live candidate for the side being dragged — the OTHER bound stays at
   *  its grab value. Updated on every pointermove, read once on pointerup. */
  candidateSec: number;
}

const TrimHandle = memo(function TrimHandle({
  side,
  anchorPx,
  pxPerSec,
  trackHeight,
}: {
  side: "start" | "end";
  /** The handle's fixed anchor in track-area-local pixels — `LEFT_GUTTER`
   *  for the start handle (edited-time 0), `LEFT_GUTTER + totalWidth` for
   *  the end handle (edited-time `duration`). The grip itself is centered
   *  on this via `translateX(-50%)` and never moves during a drag (see the
   *  module doc comment above) — only the floating delta label slides. */
  anchorPx: number;
  pxPerSec: number;
  trackHeight: number;
}) {
  const { clipInfo, clipStartSec, clipEndSec, commitTrim, trimHandlesDisabled, reads } = useStudio("clipInfo", "clipStartSec", "clipEndSec", "commitTrim", "trimHandlesDisabled", "reads");
  // Stable between renders: the pointer handler's deps must not churn with clipInfo.
  const trimClip = useMemo(
    () => ({ wholeSource: clipInfo.wholeSource, sourceEdgeSec: clipInfo.sourceEdgeSec }),
    [clipInfo.wholeSource, clipInfo.sourceEdgeSec],
  );

  const dragRef = useRef<TrimDragState | null>(null);
  const transcriptRef = useRef<TrimTranscript | null>(null);
  const gripRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);

  // Warm the full-project transcript on grab (not on hover/mount) — a trim
  // handle is grabbed far less often than the Trim/Extend dialog is opened, and
  // fetching ~1-2MB of transcript for every studio session regardless of
  // whether trim is ever used would be wasteful. Session-cached (see
  // trim-transcript-cache.ts), so a second grab in the same tab is instant.
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (trimHandlesDisabled) return;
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
        startClientX: e.clientX,
        grabStartSec: clipStartSec,
        grabEndSec: clipEndSec,
        candidateSec: side === "start" ? clipStartSec : clipEndSec,
      };
      gripRef.current?.classList.add("trimming");
      if (labelRef.current) labelRef.current.style.opacity = "1";
    },
    [trimHandlesDisabled, clipInfo.projectId, clipStartSec, clipEndSec, side, reads],
  );

  const paintDrag = useCallback((dxPx: number, drag: TrimDragState) => {
    if (labelRef.current) {
      const deltaSec = drag.candidateSec - (side === "start" ? drag.grabStartSec : drag.grabEndSec);
      labelRef.current.textContent = formatTrimDelta(deltaSec);
      labelRef.current.style.transform = `translate3d(${dxPx}px, 0, 0)`;
    }
  }, [side]);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dxPx = e.clientX - drag.startClientX;
      const deltaSec = dxPx / pxPerSec;
      const transcript = transcriptRef.current;
      const sourceCeilingSec = trimSourceCeilingSec(trimClip, transcript ? transcript.sourceDurationSec : Number.POSITIVE_INFINITY);

      drag.candidateSec = resolveTrimPosition({
        side, startSec: drag.grabStartSec, endSec: drag.grabEndSec,
        candidateSec: (side === "start" ? drag.grabStartSec : drag.grabEndSec) + deltaSec,
        sourceDurationSec: sourceCeilingSec, wholeSource: clipInfo.wholeSource, words: transcript?.words,
      });

      paintDrag(dxPx, drag);
    },
    [pxPerSec, side, paintDrag, clipInfo.wholeSource, trimClip],
  );

  const endDrag = useCallback(() => {
    const drag = dragRef.current;
    dragRef.current = null;
    gripRef.current?.classList.remove("trimming");
    if (labelRef.current) {
      labelRef.current.style.opacity = "0";
      labelRef.current.style.transform = "translate3d(0, 0, 0)";
    }
    if (!drag) return;

    const newStartSec = side === "start" ? drag.candidateSec : drag.grabStartSec;
    const newEndSec = side === "end" ? drag.candidateSec : drag.grabEndSec;
    const changed =
      Math.abs(newStartSec - drag.grabStartSec) > TRIM_COMMIT_EPSILON_SEC / 2 ||
      Math.abs(newEndSec - drag.grabEndSec) > TRIM_COMMIT_EPSILON_SEC / 2;
    if (!changed) return;
    // Finding 6 (Phase B closing review): commitTrim awaits the full-project
    // transcript fetch before dispatching — a rejection there (offline, a
    // transient network error) used to be an unhandled promise rejection
    // that silently dropped the trim with no feedback and no re-enabled
    // handles. `trimHandlesDisabled` only reflects an in-flight AUTOSAVE, not
    // this fetch, so nothing else surfaces the failure either.
    commitTrim(newStartSec, newEndSec).catch(() => {
      toaster.create({
        type: "error",
        title: "Trim failed",
        description: "Couldn't load the transcript for this trim. Try again.",
      });
    });
  }, [side, commitTrim]);

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // already released
      }
      endDrag();
    },
    [endDrag],
  );

  const handlePointerCancel = useCallback(() => {
    endDrag();
  }, [endDrag]);

  const keyboardTrimPending = useRef(false);
  const handleKeyDown = async (event: React.KeyboardEvent<HTMLDivElement>) => {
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

  const ariaLimits = trimLimits({
    side, startSec: clipStartSec, endSec: clipEndSec, wholeSource: clipInfo.wholeSource,
    sourceDurationSec: trimSourceCeilingSec(trimClip, transcriptRef.current?.sourceDurationSec ?? Number.POSITIVE_INFINITY),
  });

  return (
    <Box
      ref={gripRef}
      role="slider"
      tabIndex={trimHandlesDisabled ? -1 : 0}
      aria-label={side === "start" ? "Trim clip start" : "Trim clip end"}
      aria-disabled={trimHandlesDisabled}
      aria-orientation="horizontal"
      aria-valuemin={ariaLimits.minimum}
      aria-valuemax={ariaLimits.maximum}
      aria-valuenow={side === "start" ? clipStartSec : clipEndSec}
      aria-valuetext={`${(side === "start" ? clipStartSec : clipEndSec).toFixed(2)} seconds`}
      title="Arrow keys trim by 0.1 seconds; Shift + arrow trims by 1 second"
      onKeyDown={handleKeyDown}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.accent", outlineOffset: "2px" }}
      position="absolute"
      top="0"
      style={{
        left: `${anchorPx}px`,
        transform: "translateX(-50%)",
        height: `${trackHeight}px`,
        width: "10px",
        cursor: trimHandlesDisabled ? "default" : "col-resize",
        opacity: trimHandlesDisabled ? 0.4 : 1,
        touchAction: "none",
      }}
      zIndex={15}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      css={{
        "&.trimming": { "& > .trim-grip-stripe": { background: "var(--chakra-colors-accent-solid)" } },
      }}
    >
      <Box
        className="trim-grip-stripe"
        position="absolute"
        top="0"
        bottom="0"
        left="50%"
        transform="translateX(-50%)"
        w="3px"
        borderRadius="full"
        bg="studio.borderStrong"
        transition="background 100ms ease"
      />
      <Box
        ref={labelRef}
        position="absolute"
        top="-22px"
        left="50%"
        style={{ transform: "translate3d(0, 0, 0)", opacity: 0 }}
        transformOrigin="center"
        whiteSpace="nowrap"
        px="6px"
        py="2px"
        borderRadius="l1"
        bg="studio.raised"
        borderWidth="1px"
        borderColor="studio.borderStrong"
        textStyle="data"
        fontSize="10px"
        color="fg.timecode"
        pointerEvents="none"
        willChange="transform"
        css={{ marginLeft: "-16px" }}
      >
        0.0s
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
// needed here). A plain React-state drag (not TrimHandle's imperative paint)
// is fine here: a handful of small chips, not a filmstrip.
interface TextLayerDragState {
  startClientX: number;
  grabStartSec: number;
  grabEndSec: number | null;
  mode: "move" | "resize-start" | "resize-end";
  moved: boolean;
}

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
  const { setStudioEdits, endCoalesce, selectTextLayer, seekTo, playbackClock, baseEditedRangeToComposite } = useStudio("setStudioEdits", "endCoalesce", "selectTextLayer", "seekTo", "playbackClock", "baseEditedRangeToComposite");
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
      dragRef.current = {
        startClientX: e.clientX,
        grabStartSec: startSec,
        grabEndSec: endSec,
        mode,
        moved: false,
      };
      selectTextLayer(id);
      showTextPanelTab("settings");
    },
    [id, startSec, endSec, selectTextLayer],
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

      if (drag.mode === "move") {
        if (drag.grabEndSec == null) {
          // An open-ended layer dragged to the clip's end keeps the minimum visible length.
          const newStart = Math.max(0, Math.min(compositeToBaseEdited(baseEditedToComposite(drag.grabStartSec) + deltaSec), duration - MIN_TEXT_LAYER_DURATION_SEC));
          patch({ startSec: newStart });
        } else {
          const layerDur = drag.grabEndSec - drag.grabStartSec;
          const newStart = Math.max(0, Math.min(compositeToBaseEdited(baseEditedToComposite(drag.grabStartSec) + deltaSec), duration - layerDur));
          patch({ startSec: newStart, endSec: newStart + layerDur });
        }
      } else if (drag.mode === "resize-start") {
        const newStart = Math.max(
          0,
          Math.min(compositeToBaseEdited(baseEditedToComposite(drag.grabStartSec) + deltaSec), grabEndOrDuration - MIN_TEXT_LAYER_DURATION_SEC),
        );
        patch({ startSec: newStart });
      } else {
        // On a clip shorter than the minimum the footage wins: never past the clip's end.
        const newEnd = Math.max(
          Math.min(drag.grabStartSec + MIN_TEXT_LAYER_DURATION_SEC, duration),
          Math.min(compositeToBaseEdited(baseEditedToComposite(grabEndOrDuration) + deltaSec), duration),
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

  // Mirrors TrimHandle's onPointerCancel: without it, a canceled pointer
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
        if (event.key !== "Enter" && event.key !== " ") return;
        // The Studio's shortcuts listen on the window: Space here selects the layer, it does not play.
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
  } = useStudio("isPlaying", "playbackRate", "setPlaybackRate", "togglePlay", "duration", "seekTo", "showTimeline", "setShowTimeline", "timelineSnapping", "setTimelineSnapping", "timelineZoom", "setTimelineZoom", "segments", "selectedSegmentId", "setSelectedSegmentId", "splitAtPlayhead", "deleteSelectedSegment", "activeVideoUrl", "activeOffsetSec", "activeVideoKind", "sourcePreviewId", "clipStartSec", "editedTimeMap", "deletedRanges", "revertDeletedRange", "utterances", "transcriptSelectionRange", "exportState", "waveformPeaksUrl", "studioEdits", "selectedTextLayerId", "clipInfo", "brollUrl", "brollPreviewAsset", "sceneBlocks", "baseEditedToComposite", "baseEditedRangeToComposite", "compositeToBaseEdited", "isInsertedSceneTime", "layoutTrack");

  const stripRef = useRef<HTMLDivElement>(null);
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

  // Vizard-parity Phase B step 15: word chips. `allWordChips` projects every
  // timed word once per utterances/editedTimeMap change (cheap — the words
  // are already loaded); `showWordChips` is the legibility gate (avg
  // px-per-word >= WORD_CHIP_MIN_PX_PER_WORD); `visibleWordChips` re-windows
  // on every scroll/zoom tick via a binary search, not a full re-derive.
  const allWordChips = useMemo(
		() => projectWordsToEdited(utterances, editedTimeMap).flatMap((chip) =>
			baseEditedRangeToComposite(chip.editedStartSec, chip.editedEndSec).map((range, index) => ({
				...chip,
				id: `${chip.id}:${index}`,
				editedStartSec: range.startSec,
				editedEndSec: range.endSec,
			}))),
		[baseEditedRangeToComposite, utterances, editedTimeMap],
  );

  const avgWordDurationSec = useMemo(() => averageWordDurationSec(utterances), [utterances]);

  const showWordChips = shouldRenderWordChips(
    pxPerWordForZoom(timelineZoom, avgWordDurationSec),
  );

  const visibleWordChips = useMemo(
    () => (showWordChips ? selectVisibleWordChips(allWordChips, visibleRange) : []),
    [showWordChips, allWordChips, visibleRange],
  );

  const captionLaneChips = useMemo(
    () =>
      utterances.flatMap((utterance, index) => {
        const edited = sourceRangeToEdited(editedTimeMap, {
          startSec: utterance.startSec,
          endSec: utterance.endSec,
        });
        if (!edited) return [];
				return baseEditedRangeToComposite(edited.startSec, edited.endSec).map((range, rangeIndex) => ({
          id: `caption-${index}-${utterance.startSec}`,
					renderId: `caption-${index}-${utterance.startSec}:${rangeIndex}`,
          text: utterance.text,
					editedStartSec: range.startSec,
					editedEndSec: range.endSec,
				} satisfies CaptionLaneChip & { renderId: string }));
      }),
		[baseEditedRangeToComposite, editedTimeMap, utterances],
  );

  const visibleCaptionLaneChips = useMemo(
    () =>
      captionLaneChips.filter(
        (chip) =>
          chip.editedEndSec >= visibleRange.startSec &&
          chip.editedStartSec <= visibleRange.endSec,
      ),
    [captionLaneChips, visibleRange.endSec, visibleRange.startSec],
  );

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

  const handleStripClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left + (stripRef.current?.scrollLeft ?? 0);
      const t = xToTime(x);
      if (t >= 0 && t <= safeDuration) seekTo(t);
    },
    [seekTo, xToTime, safeDuration],
  );

  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      if (!isOwnDomEvent(e)) return;
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.15 : 0.15;
      setTimelineZoom((prev: number) =>
        Math.max(TIMELINE_ZOOM_MIN, Math.min(TIMELINE_ZOOM_MAX, prev + delta)),
      );
    },
    [setTimelineZoom],
  );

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
  const videoTrackTop = RULER_HEIGHT + (showLayoutLane ? LAYOUT_LANE_HEIGHT + 3 : 0);
  const sceneTrackTop = videoTrackTop + TRACK_HEIGHT + 4;
  const brollTrackTop = sceneTrackTop + (hasSceneBlocks ? SCENE_TRACK_HEIGHT + 4 : 0);
  // ── Graphics lane (motion-graphics spec 2.9): above the text lane, as graphics paint above text.
  const hasGraphics = studioEdits.motionGraphics.length > 0;
  const graphicRows = useMemo(() => motionGraphicRows(studioEdits.motionGraphics, baseDuration), [studioEdits.motionGraphics, baseDuration]);
  const graphicsLaneHeightPx = graphicsLaneHeight(graphicRows.count);
  const graphicsTrackTop = brollTrackTop + (hasBrollLane ? BROLL_TRACK_HEIGHT + 4 : 0);
  // ── end Graphics lane geometry
  // The text lane sits right above the subtitle lane (title-text spec section 6), as in Vizard.
  const textTrackTop =
    graphicsTrackTop + (hasGraphics ? graphicsLaneHeightPx + 4 : 0);
  const wordTrackTop = textTrackTop + (hasTextLayers ? textLaneHeight + 4 : 0);
  const waveformTrackTop = wordTrackTop + WORD_CHIPS_HEIGHT + 4;
  // The music lane is always there: a slim "Add music" slot until a block exists.
  const musicLaneHeight =
    studioEdits.music.blocks.length > 0 ? MUSIC_LANE_HEIGHT : MUSIC_LANE_EMPTY_HEIGHT;
  const musicTrackTop = waveformTrackTop + WAVEFORM_HEIGHT + 6;
  const trackAreaHeight =
    waveformTrackTop + WAVEFORM_HEIGHT + 8 +
    (musicLaneHeight + 6);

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
              setTimelineZoom(Math.max(TIMELINE_ZOOM_MIN, timelineZoom - 0.25))
            }
            title="Zoom out (-)"
            disabled={!showTimeline}
          />
          <Slider.Root
            value={[timelineZoom]}
            min={TIMELINE_ZOOM_MIN}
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
          aria-hidden="true"
        >
          {[
            ...(showLayoutLane ? [{ top: RULER_HEIGHT, height: LAYOUT_LANE_HEIGHT, icon: <LayoutPanelTop size={11} /> }] : []),
            { top: videoTrackTop, height: TRACK_HEIGHT, icon: <Film size={13} /> },
            ...(hasSceneBlocks ? [{ top: sceneTrackTop, height: SCENE_TRACK_HEIGHT, icon: <Clapperboard size={13} /> }] : []),
            ...(hasBrollLane ? [{ top: brollTrackTop, height: BROLL_TRACK_HEIGHT, icon: <ImageIcon size={13} /> }] : []),
            ...(hasGraphics ? [{ top: graphicsTrackTop, height: graphicsLaneHeightPx, icon: <Blend size={13} /> }] : []),
            ...(hasTextLayers ? [{ top: textTrackTop, height: textLaneHeight, icon: <Type size={13} /> }] : []),
            { top: wordTrackTop, height: WORD_CHIPS_HEIGHT, icon: <Captions size={13} /> },
            { top: waveformTrackTop, height: WAVEFORM_HEIGHT, icon: <AudioLines size={13} /> },
            { top: musicTrackTop, height: musicLaneHeight, icon: <Music size={13} /> },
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
              {lane.icon}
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
            onWheel={handleWheel}
            onScroll={onScroll}
            css={{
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
              position="relative"
              style={{ width: `${totalWidth + LEFT_GUTTER + 60}px` }}
              h="100%"
              onPointerMove={(event) => {
                const line = hoverLineRef.current;
                if (!line || event.pointerType === "touch" || !isOwnDomEvent(event)) return;
                const x = Math.min(LEFT_GUTTER + totalWidth, Math.max(LEFT_GUTTER, event.clientX - event.currentTarget.getBoundingClientRect().left));
                line.style.opacity = "1";
                line.style.transform = `translate3d(${x}px, 0, 0)`;
                if (hoverLabelRef.current) hoverLabelRef.current.textContent = formatTimecode((x - LEFT_GUTTER) / TIMELINE_PX_PER_SEC);
              }}
              onPointerLeave={() => {
                if (hoverLineRef.current) hoverLineRef.current.style.opacity = "0";
              }}
            >
            {/* Where a click lands: a faint line with its time at the ruler */}
            <Box
              ref={hoverLineRef}
              position="absolute"
              top="0"
              bottom="0"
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
              style={{ height: `${RULER_HEIGHT}px` }}
              onClick={handleStripClick}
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
                        // 0:00 sits right of the start trim grip instead of under it.
                        style={{ transform: time === 0 ? "translateX(8px)" : "translateX(-50%)" }}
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
            <LayoutLane left={LEFT_GUTTER} top={RULER_HEIGHT} width={totalWidth} pxPerSec={TIMELINE_PX_PER_SEC} />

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

            </Box>

            {hasSceneBlocks ? (
              <Box
                position="absolute"
                top={`${sceneTrackTop}px`}
                left={`${LEFT_GUTTER}px`}
                style={{ width: `${totalWidth}px`, height: `${SCENE_TRACK_HEIGHT}px` }}
                bg="studio.subtle"
                borderRadius="8px"
                overflow="hidden"
                onClick={handleStripClick}
              >
                {sceneBlocks.map((scene) => (
                  <Box
                    key={scene.id}
                    position="absolute"
                    top="2px"
                    bottom="2px"
                    style={{
                      left: `${scene.anchorSec * TIMELINE_PX_PER_SEC}px`,
                      width: `${Math.max(3, scene.durationSec * TIMELINE_PX_PER_SEC)}px`,
                    }}
                    bg="studio.raised"
                    borderRadius="6px"
                    px="2"
                    cursor="pointer"
                    transition="background 100ms ease"
                    _hover={{ bg: "studio.borderStrong" }}
                    onClick={(event) => {
                      event.stopPropagation();
                      seekTo(scene.anchorSec);
                    }}
                    title={`${scene.content.kind} scene · ${scene.durationSec.toFixed(1)}s`}
                  >
                    <Flex align="center" gap="1.5" h="22px" minW="0">
                      <Flex flexShrink={0} color="studio.fgMuted" aria-hidden>
                        <Clapperboard size={11} />
                      </Flex>
                      <Text fontSize="11px" fontWeight="500" color="studio.fg" truncate>
                        {scene.content.kind === "text" ? scene.content.text : `${scene.content.kind} scene`}
                      </Text>
                    </Flex>
                  </Box>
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

            {/* ── Word chips (Vizard-parity Phase B step 15) ────── */}
            <Box
              position="absolute"
              top={`${wordTrackTop}px`}
              left={`${LEFT_GUTTER}px`}
              style={{
                width: `${totalWidth}px`,
                height: `${WORD_CHIPS_HEIGHT}px`,
              }}
            >
              {showWordChips && (
                <WordChipsRow
                  words={visibleWordChips}
                  pxPerSec={TIMELINE_PX_PER_SEC}
                  height={WORD_CHIPS_HEIGHT}
                  editedTimeMap={editedTimeMap}
                  compositeToBaseEdited={compositeToBaseEdited}
                  onSeek={seekTo}
                />
              )}
              {!showWordChips && (
                <CaptionChipsRow
                  chips={visibleCaptionLaneChips}
                  pxPerSec={TIMELINE_PX_PER_SEC}
                  height={WORD_CHIPS_HEIGHT}
                  onSeek={seekTo}
                />
              )}
              <SceneGapMasks scenes={sceneBlocks} pxPerSec={TIMELINE_PX_PER_SEC} />
							{transcriptSelectionCompositeRanges.map((selection, index) => (
                <Box
								key={`word-selection:${index}`}
                  position="absolute"
                  top="0"
                  bottom="0"
                  pointerEvents="none"
                  zIndex={12}
                  bg="studio.accent/18"
                  borderWidth="1px"
                  borderColor="studio.accent"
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
              />
              <Box
                position="absolute"
                left="0"
                right="0"
                top="50%"
                h="1px"
                bg="studio.borderStrong"
                opacity={0.7}
                pointerEvents="none"
                aria-hidden="true"
              />
              <SceneGapMasks scenes={sceneBlocks} pxPerSec={TIMELINE_PX_PER_SEC} />
							{transcriptSelectionCompositeRanges.map((selection, index) => (
                <Box
								key={`waveform-selection:${index}`}
                  position="absolute"
                  top="0"
                  bottom="0"
                  pointerEvents="none"
                  zIndex={12}
                  bg="studio.accent/12"
                  borderLeftWidth="1px"
                  borderRightWidth="1px"
                  borderColor="studio.accent"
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
              aheadLane={{ top: waveformTrackTop, height: WAVEFORM_HEIGHT, width: totalWidth + 60 }}
            />

            {/* ── Trim handles (vizard-parity.md Phase B step 13) ─ */}
            <TrimHandle
              side="start"
              anchorPx={LEFT_GUTTER}
              pxPerSec={TIMELINE_PX_PER_SEC}
              trackHeight={trackAreaHeight}
            />
            <TrimHandle
              side="end"
              anchorPx={LEFT_GUTTER + totalWidth}
              pxPerSec={TIMELINE_PX_PER_SEC}
              trackHeight={trackAreaHeight}
            />
            </Box>
          </Box>
      )}
    </Box>
  );
}
