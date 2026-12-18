"use client";

import { useRef, useState, useCallback, useEffect, useMemo } from "react";
import { motion, useMotionValue, useReducedMotion } from "framer-motion";
import { useStudio } from "./studio-shell";
import { computeSnap, type SnapGuide } from "./snap-guides";
import { PREVIEW_Z } from "./preview-stacking";
import {
  captionDynamicStyle,
  clipAspectRatioOptions,
} from "@narriflow/validators";
import { CaptionCue } from "./caption-style-engine";
import { CaptionBlockWords, useCaptionBlockPaint, type CaptionBlockCueInput } from "./caption-block-painter";
import { captionBlockDragPoint, captionBlockDroppedPosition, captionCueWordsAt } from "./caption-cue-at";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import { BlockCaptionEmojis, ClassicCaptionEmojis } from "./emoji/cue-caption-emojis";
import type { ClassicLineSize } from "./emoji/cue-emoji-boxes";
import type { EmojiFollowingCue } from "./emoji/held-cue-boxes";

// The selection frame, resize handles and snap guides live in `selection-chrome.tsx`, shared with the
// brand studio's preview; re-exported here for the Studio's other overlays.
import { DragResizeHandles, SelectionFrame, SnapGuideLines } from "./selection-chrome";
export { DragResizeHandles, SelectionFrame, SnapGuideLines };

// ─── Main Interactive Overlay ────────────────────────────────────────────────

export function InteractiveCaptionOverlay({
  videoContainerRef,
  layer,
  currentTime,
  emojiFollowing,
}: {
  videoContainerRef: React.RefObject<HTMLDivElement | null>;
  layer: CompositionCaptionVisualLayer;
  currentTime: number;
  /** The cue after this one, whose text and emoji this cue's held emoji gives way to. */
  emojiFollowing?: EmojiFollowingCue;
}) {
  const {
    setCaptionPreset,
    captionSelected,
    selectCaption,
    deselectCaption,
    aspectRatio,
    endCoalesce,
    playbackClock,
    clipInfo,
  } = useStudio("setCaptionPreset", "captionSelected", "selectCaption", "deselectCaption", "aspectRatio", "endCoalesce", "playbackClock", "clipInfo");
  const fps = clipInfo.renderFrameRate.numerator / clipInfo.renderFrameRate.denominator;
  const captionPreset = layer.preset;

  // Vizard-parity Phase C subtitle visibility toggle — hidden captions must
  // also be unselectable: if the caption was selected when the toggle flips
  // off (from this panel or bulk apply-to-all), drop the selection so the
  // resize/drag handles and selection frame can't linger on an invisible
  // overlay.
  const isVisible = captionPreset.visible !== false;
  useEffect(() => {
    if (!isVisible && captionSelected) {
      deselectCaption();
    }
  }, [isVisible, captionSelected, deselectCaption]);

  const caption = {
    visibleWords: captionCueWordsAt(layer, currentTime),
    utteranceIndex: layer.cueIndex,
  };
  const reducedMotion = useReducedMotion() ?? false;

  // A Dynamic Style cue: words measured, placed by the shared geometry and
  // posed from the playback clock by the block painter (no per-frame state).
  const blockCue = layer.block ? (layer as CaptionBlockCueInput) : null;
  const blockCanvas = useMemo(
    () => ({ width: layer.destination.width, height: layer.destination.height }),
    [layer.destination.width, layer.destination.height],
  );
  const blockPaint = useCaptionBlockPaint(blockCue, blockCanvas);
  const blockBounds = blockPaint?.layout.bounds ?? null;
  const blockOrigin = useMemo(
    () => ({ x: blockBounds?.x ?? 0, y: blockBounds?.y ?? 0 }),
    [blockBounds?.x, blockBounds?.y],
  );

  const [hovered, setHovered] = useState(false);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const [isResizing, setIsResizing] = useState(false);
  const initialFontSizeRef = useRef(captionPreset.fontSize);
  const motionX = useMotionValue(0);
  const motionY = useMotionValue(0);
  const dragOffset = useMemo(() => ({ x: motionX, y: motionY }), [motionX, motionY]);

  // Compute render resolution for font scaling
  const arOption = clipAspectRatioOptions.find(
    (o) => o.value === aspectRatio,
  );
  const renderWidth = arOption?.width ?? 1080;

  // Measure preview container width for proportional font scaling
  const [containerWidth, setContainerWidth] = useState(0);
  useEffect(() => {
    const el = videoContainerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setContainerWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [videoContainerRef]);

  // Display px per canvas px — the cue renders at true export scale.
  const displayScale = containerWidth > 0 ? containerWidth / renderWidth : 0.35;

  // The classic line's advance width, as `CaptionCue` reports it once per cue and on a resize: the emoji layer's cue box.
  const [lineSize, setLineSize] = useState<(ClassicLineSize & { readonly cueId: string }) | null>(null);
  const reportLineSize = (width: number) =>
    setLineSize((previous) =>
      previous?.cueId === layer.id && previous.width === width && previous.scale === displayScale ? previous : { cueId: layer.id, width, scale: displayScale },
    );
  const lineBox = lineSize?.cueId === layer.id ? lineSize : null;

  // The point a drag moves. A classic line drags its stored anchor. A block
  // drags its drawn centre, or its left edge for a left style (right edge for
  // an RTL cue), including the safe-area shift, so a dropped block is stored
  // where the user put it; the shift is reapplied only when rendering.
  const blockMirrored = layer.block
    ? captionDynamicStyle(layer.block.style).align === "left" && blockPaint?.direction === "rtl"
    : false;
  const dragPoint = blockPaint
    ? captionBlockDragPoint({ anchor: layer.anchor, shift: blockPaint.layout.shift, canvas: blockCanvas, mirrored: blockMirrored })
    : layer.anchor;
  const posX = dragPoint.xPct;
  const posY = dragPoint.yPct;
  const isBlock = blockPaint !== null;

  // Click handler
  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!captionSelected) {
        selectCaption();
      }
    },
    [captionSelected, selectCaption],
  );

  // Drag handlers
  const handleDrag = useCallback(() => {
    const el = videoContainerRef.current;
    if (!el) return;

    const parentRect = el.getBoundingClientRect();
    // Get current position from CSS + motion offset
    const currentLeft = (posX / 100) * parentRect.width + motionX.get();
    const currentTop = (posY / 100) * parentRect.height + motionY.get();

    const centerXPct = (currentLeft / parentRect.width) * 100;
    const centerYPct = (currentTop / parentRect.height) * 100;

    const { guides } = computeSnap(centerXPct, centerYPct);
    setSnapGuides(guides);
  }, [videoContainerRef, posX, posY, motionX, motionY]);

  const handleDragEnd = useCallback(() => {
    const el = videoContainerRef.current;
    if (!el) return;

    const parentRect = el.getBoundingClientRect();
    const currentLeft = (posX / 100) * parentRect.width + motionX.get();
    const currentTop = (posY / 100) * parentRect.height + motionY.get();

    const rawXPct = (currentLeft / parentRect.width) * 100;
    const rawYPct = (currentTop / parentRect.height) * 100;

    const snapped = computeSnap(
      Math.max(0, Math.min(100, rawXPct)),
      Math.max(0, Math.min(100, rawYPct)),
    );

    // Reset motion values and update preset position
    motionX.set(0);
    motionY.set(0);

    const position = isBlock
      ? captionBlockDroppedPosition({ xPct: snapped.x, yPct: snapped.y }, blockMirrored)
      : { positionX: snapped.x, positionY: snapped.y };
    setCaptionPreset((p) => ({ ...p, ...position }));

    setSnapGuides([]);
  }, [videoContainerRef, posX, posY, motionX, motionY, setCaptionPreset, isBlock, blockMirrored]);

  // Resize handlers
  const handleResizeStart = useCallback(() => {
    initialFontSizeRef.current = captionPreset.fontSize;
    setIsResizing(true);
  }, [captionPreset.fontSize]);

  const handleResize = useCallback(
    (scale: number) => {
      const newSize = Math.round(
        Math.max(16, Math.min(200, initialFontSizeRef.current * scale)),
      );
      // coalesceKey collapses every tick of one resize gesture into a single
      // undo step (vizard-parity.md Phase A step 3).
      setCaptionPreset((p) => ({ ...p, fontSize: newSize }), "caption-resize");
    },
    [setCaptionPreset],
  );

  const handleResizeEnd = useCallback(() => {
    setIsResizing(false);
    // Fix 8b: break the coalesce chain on gesture end so a later resize
    // that happens to reuse "caption-resize" doesn't merge into this one.
    endCoalesce();
  }, [endCoalesce]);

  // Subtitle display off (vizard-parity Phase C) — hide the overlay AND make
  // it unselectable; style controls in the panel stay live regardless (they
  // just have nothing on-video to preview until this flips back on).
  if (!isVisible) return null;

  // Don't render if no caption to show
  if (!caption || caption.visibleWords.length === 0) return null;

  const showHoverBorder = hovered && !captionSelected;
  const showSelection = captionSelected;

  if (layer.block) {
    // The block's bounds (rest ink, strokes and reserved entrance travel) are
    // the hit area; resizing changes `fontSize`, which scales the whole block.
    if (!blockPaint || !blockBounds) return null;
    const blockScale = containerWidth > 0 ? containerWidth / layer.destination.width : displayScale;
    return (
      <>
        <SnapGuideLines guides={snapGuides} />
        <BlockCaptionEmojis layer={layer} paint={blockPaint} following={emojiFollowing} scale={blockScale} timeSource={playbackClock} fps={fps} dragOffset={dragOffset} />
        <div
          style={{
            position: "absolute",
            left: `${blockBounds.x * blockScale}px`,
            top: `${blockBounds.y * blockScale}px`,
            width: `${blockBounds.width * blockScale}px`,
            height: `${blockBounds.height * blockScale}px`,
            zIndex: PREVIEW_Z.caption,
          }}
        >
          <motion.div
            style={{
              x: motionX,
              y: motionY,
              position: "absolute",
              inset: 0,
              cursor: captionSelected ? (isResizing ? "nwse-resize" : "move") : "pointer",
            }}
            drag={captionSelected && !isResizing}
            dragConstraints={videoContainerRef}
            dragMomentum={false}
            dragElastic={0}
            onDrag={handleDrag}
            onDragEnd={handleDragEnd}
            onClick={handleClick}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
          >
            <SelectionFrame selected={showSelection} hovered={showHoverBorder} />
            {showSelection && (
              <DragResizeHandles
                onResizeStart={handleResizeStart}
                onResize={handleResize}
                onResizeEnd={handleResizeEnd}
              />
            )}
            <CaptionBlockWords
              paint={blockPaint}
              scale={blockScale}
              origin={blockOrigin}
              timeSource={playbackClock}
              reducedMotion={reducedMotion}
            />
          </motion.div>
        </div>
      </>
    );
  }

  return (
    <>
      {/* Snap guide lines rendered at video container level */}
      <SnapGuideLines guides={snapGuides} />
      <ClassicCaptionEmojis
        layer={layer}
        line={lineBox}
        following={emojiFollowing}
        scale={containerWidth > 0 ? containerWidth / layer.destination.width : displayScale}
        timeSource={playbackClock}
        fps={fps}
        dragOffset={dragOffset}
      />

      {/* Wrapper owns the center-anchor offset so Framer Motion's
          x/y-driven transform on the inner motion.div can't clobber it. */}
      <div
        style={{
          position: "absolute",
          left: `${posX}%`,
          top: `${posY}%`,
          transform: "translate(-50%, -50%)",
          width: "max-content",
          zIndex: PREVIEW_Z.caption,
        }}
      >
        <motion.div
          style={{
            x: motionX,
            y: motionY,
            position: "relative",
            padding: "8px 12px",
            cursor: captionSelected
              ? isResizing
                ? "nwse-resize"
                : "move"
              : "pointer",
          }}
          drag={captionSelected && !isResizing}
          dragConstraints={videoContainerRef}
          dragMomentum={false}
          dragElastic={0}
          onDrag={handleDrag}
          onDragEnd={handleDragEnd}
          onClick={handleClick}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          {/* A draggable/selected object earns the accent frame */}
          <SelectionFrame selected={showSelection} hovered={showHoverBorder} />

          {/* Resize handles */}
          {showSelection && (
            <DragResizeHandles
              onResizeStart={handleResizeStart}
              onResize={handleResize}
              onResizeEnd={handleResizeEnd}
            />
          )}

          {/* Caption text — rendered by the one shared caption-style engine */}
          <CaptionCue
            preset={captionPreset}
            words={caption.visibleWords}
            scale={displayScale}
            frameWidth={containerWidth > 0 ? containerWidth : undefined}
            cueKey={layer.id}
            lookIndex={layer.lookIndex}
            reducedMotion={reducedMotion}
            preformatted
            language={layer.language}
            onLineSize={reportLineSize}
          />
        </motion.div>
      </div>
    </>
  );
}
