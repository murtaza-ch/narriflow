"use client";

import { memo, useCallback, useMemo, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Box, Flex, Image, Text } from "@chakra-ui/react";
import { Clapperboard, Film, ImageIcon } from "lucide-react";
import type { EditorDocument, StudioMediaOverlay } from "@narriflow/validators";
import { toaster } from "@narriflow/ui/components/toaster";
import { useStudio, type StudioVisualAsset } from "./studio-shell";
import { overlayAssetFacts, useMediaOverlayCommands } from "./use-media-overlay-commands";
import { mediaOverlayRefusalToast, type MediaOverlayEdge } from "./media-overlay-commands";
import { overlayBaseTimeAt, overlayCompositeSpan } from "./media-overlay-clock";
import { dragMediaOverlay, formatLaneTime, mediaGripWidthPx, mediaSnapTargets, type MediaDragResult } from "./media-lane-model";

/**
 * The timeline's Media lane (plan §5.4 "On the timeline"): one block per Media Overlay on packed rows
 * (`mediaOverlayRows`). Drag to move, drag an end to trim, click or Enter to select (the canvas shows
 * its frame), Delete or Backspace to remove. A drag paints the block directly and writes once on
 * release through `commands.retime`, so the timeline does not re-render per pointer event and each
 * gesture is one undo step. A read-only Studio shows the blocks and selects them, nothing more.
 */

export const MEDIA_ROW_HEIGHT = 26;
export const MEDIA_ROW_GAP = 3;

/** The lane's height for `rowCount` rows (ticket 23 shows an empty lane as one row while a tile is dragged). */
export function mediaLaneHeight(rowCount: number): number {
  const rows = Math.max(1, rowCount);
  return rows * MEDIA_ROW_HEIGHT + (rows - 1) * MEDIA_ROW_GAP;
}

const MOVE_THRESHOLD_PX = 3;
/** The Graphics and Music lanes' snap reach. */
const SNAP_THRESHOLD_PX = 8;
const MIN_BLOCK_WIDTH_PX = 4;
const THUMB_MIN_BLOCK_PX = 26;
const LABEL_MIN_BLOCK_PX = 52;

interface Gesture {
  overlay: StudioMediaOverlay;
  pointerId: number;
  edge: MediaOverlayEdge;
  startClientX: number;
  /** Composite time of the grabbed edge as drawn: the drag's origin. */
  originSec: number;
  snapTargetsSec: number[];
  element: HTMLElement;
  /** The block's style before the drag, put back before the write so React's next render is the only source of truth. */
  restore: { left: string; width: string };
  moved: boolean;
  last: MediaDragResult | null;
}

export interface MediaLaneProps {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Each overlay's row, from `mediaOverlayRows`. */
  rows: ReadonlyMap<string, number>;
  pxPerSec: number;
  /** Offsets that stretch the snap guide over every lane, from this lane's top. */
  guideTop: number;
  guideHeight: number;
  /** Drawn over the blocks (the inserted-scene masks). */
  children?: ReactNode;
}

export function MediaLane({ left, top, width, height, rows, pxPerSec, guideTop, guideHeight, children }: MediaLaneProps) {
  const { overlays, selectedId, select, commands } = useMediaOverlayCommands();
  const { studioEdits, sceneBlocks, visualAssets, timelineSnapping, playbackClock, seekTo, isInsertedSceneTime, editedTimeMap } = useStudio(
    "studioEdits", "sceneBlocks", "visualAssets", "timelineSnapping", "playbackClock", "seekTo", "isInsertedSceneTime", "editedTimeMap",
  );
  const clipDurationSec = editedTimeMap.editedDurationSec;
  const gestureRef = useRef<Gesture | null>(null);
  const guideRef = useRef<HTMLDivElement | null>(null);
  // The clock helpers only read the scenes; the context hands them out readonly.
  const timing = useMemo(() => ({ sceneBlocks: sceneBlocks as EditorDocument["sceneBlocks"] }), [sceneBlocks]);

  /** Where a range shows on the composition clock: across an inserted scene, like a Text block. */
  const spanOf = useCallback(
    (range: { startSec: number; endSec: number }) => overlayCompositeSpan(timing, range) ?? range,
    [timing],
  );
  const paint = useCallback(
    (element: HTMLElement, range: { startSec: number; endSec: number }) => {
      const span = spanOf(range);
      element.style.left = `${span.startSec * pxPerSec}px`;
      element.style.width = `${Math.max(MIN_BLOCK_WIDTH_PX, (span.endSec - span.startSec) * pxPerSec)}px`;
    },
    [spanOf, pxPerSec],
  );
  const showGuide = useCallback(
    (result: MediaDragResult | null) => {
      const guide = guideRef.current;
      if (!guide) return;
      if (!result || result.guideSec === null) {
        guide.style.display = "none";
        return;
      }
      // The guide marks the snapped edge where it is drawn: an end meeting a scene stays before it.
      const span = spanOf(result.range);
      const x = Math.abs(result.guideSec - result.range.endSec) <= 1e-6 ? span.endSec : span.startSec;
      guide.style.left = `${x * pxPerSec}px`;
      guide.style.display = "block";
    },
    [spanOf, pxPerSec],
  );

  /**
   * Seeks to the overlay's first visible moment unless the playhead already shows it, so the canvas
   * shows the selected frame. The drawn span crosses inserted scenes where the overlay is hidden, so
   * only its visible slices count.
   */
  const selectAndShow = useCallback(
    (overlay: StudioMediaOverlay) => {
      select(overlay.id);
      const slices = overlayCompositeSpan(timing, overlay)?.slices ?? [{ startSec: overlay.startSec, endSec: overlay.endSec }];
      const playhead = playbackClock.getSnapshot();
      const showing = slices.some((slice) => playhead >= slice.startSec && playhead < slice.endSec);
      const first = slices[0];
      if (!showing && first) seekTo(first.startSec);
    },
    [select, timing, playbackClock, seekTo],
  );

  /**
   * Ends the gesture of `pointerId` (any when omitted). `commit` writes the last painted range as one
   * undo step; otherwise the block goes back. Idempotent: pointerup, pointercancel and
   * lostpointercapture may all arrive for one gesture.
   */
  const endGesture = useCallback(
    (commit: boolean, pointerId?: number) => {
      const gesture = gestureRef.current;
      if (!gesture || (pointerId !== undefined && gesture.pointerId !== pointerId)) return null;
      gestureRef.current = null;
      showGuide(null);
      gesture.element.style.left = gesture.restore.left;
      gesture.element.style.width = gesture.restore.width;
      delete gesture.element.dataset.stopped;
      const result = gesture.last;
      if (commit && gesture.moved && result && commands) {
        const changed = result.range.startSec !== gesture.overlay.startSec || result.range.endSec !== gesture.overlay.endSec;
        const outcome = changed ? commands.retime(gesture.overlay.id, result.range, result.edge) : null;
        if (outcome?.kind === "refused" || result.stopped) toaster.create({ type: "info", ...mediaOverlayRefusalToast("simultaneous") });
      }
      return gesture;
    },
    [commands, showGuide],
  );

  const beginGesture = useCallback(
    (event: ReactPointerEvent<HTMLElement>, overlay: StudioMediaOverlay, edge: MediaOverlayEdge) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      if (gestureRef.current) return;
      if (!commands) {
        // Read-only: a press still selects, nothing moves.
        selectAndShow(overlay);
        return;
      }
      const element = (event.currentTarget.closest("[data-media-block]") as HTMLElement | null) ?? event.currentTarget;
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // A non-capturable pointer still delivers move and up by bubbling.
      }
      const span = spanOf(overlay);
      const playhead = playbackClock.getSnapshot();
      gestureRef.current = {
        overlay,
        pointerId: event.pointerId,
        edge,
        startClientX: event.clientX,
        originSec: edge === "end" ? span.endSec : span.startSec,
        // A playhead inside an inserted scene shows no base time, so it is no snap target.
        snapTargetsSec: mediaSnapTargets(overlays, overlay.id, isInsertedSceneTime(playhead) ? null : overlayBaseTimeAt(timing, playhead), clipDurationSec),
        element,
        restore: { left: element.style.left, width: element.style.width },
        moved: false,
        last: null,
      };
      select(overlay.id);
    },
    [commands, overlays, spanOf, playbackClock, isInsertedSceneTime, timing, clipDurationSec, select, selectAndShow],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const gesture = gestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;
      if (event.buttons === 0) {
        // The release was missed (outside the window): keep what was painted.
        endGesture(true, event.pointerId);
        return;
      }
      const dxPx = event.clientX - gesture.startClientX;
      // A press that wobbles a pixel or two is a click.
      if (!gesture.moved && Math.abs(dxPx) <= MOVE_THRESHOLD_PX) return;
      gesture.moved = true;
      const desiredSec = overlayBaseTimeAt(timing, gesture.originSec + dxPx / pxPerSec);
      const snap = timelineSnapping ? { targetsSec: gesture.snapTargetsSec, thresholdSec: SNAP_THRESHOLD_PX / pxPerSec } : null;
      const result = dragMediaOverlay(
        gesture.overlay,
        gesture.edge,
        desiredSec,
        {
          edits: studioEdits,
          asset: overlayAssetFacts(visualAssets.find((asset) => asset.id === gesture.overlay.asset.id)),
          clipBaseDurationSec: clipDurationSec,
        },
        snap,
      );
      gesture.last = result;
      paint(gesture.element, result.range);
      if (result.stopped) gesture.element.dataset.stopped = "";
      else delete gesture.element.dataset.stopped;
      showGuide(result);
    },
    [endGesture, timing, pxPerSec, timelineSnapping, studioEdits, visualAssets, clipDurationSec, paint, showGuide],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      // End first: releasing capture may fire lostpointercapture, which must find nothing left to end.
      const gesture = endGesture(true, event.pointerId);
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Already released.
      }
      if (gesture && !gesture.moved) selectAndShow(gesture.overlay);
    },
    [endGesture, selectAndShow],
  );

  const remove = useCallback((id: string) => commands?.remove(id), [commands]);

  return (
    <Box
      position="absolute"
      data-media-lane
      style={{ top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px` }}
      onClick={(event) => {
        // Empty lane space seeks and deselects, like the other lanes.
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        seekTo(Math.max(0, (event.clientX - rect.left) / pxPerSec));
        select(null);
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={(event) => {
        endGesture(false, event.pointerId);
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // Already released.
        }
      }}
      // Capture lost without a release (the element went away, the browser dropped it): keep what was painted.
      onLostPointerCapture={(event) => endGesture(true, event.pointerId)}
    >
      {overlays.map((overlay) => {
        const span = spanOf(overlay);
        return (
          <MediaBlock
            key={overlay.id}
            overlay={overlay}
            file={visualAssets.find((asset) => asset.id === overlay.asset.id)}
            row={rows.get(overlay.id) ?? 0}
            selected={selectedId === overlay.id}
            editable={commands !== null}
            displayStartSec={span.startSec}
            displayEndSec={span.endSec}
            pxPerSec={pxPerSec}
            onBegin={beginGesture}
            onSelect={selectAndShow}
            onRemove={remove}
          />
        );
      })}

      {children}

      <Box
        ref={guideRef}
        position="absolute"
        w="1px"
        bg="studio.accent"
        pointerEvents="none"
        zIndex={11}
        aria-hidden="true"
        data-media-guide
        style={{ display: "none", left: "0px", top: `${guideTop}px`, height: `${guideHeight}px` }}
      />
    </Box>
  );
}

// ─── One block ───────────────────────────────────────────────────────────────

const MediaBlock = memo(function MediaBlock({
  overlay,
  file,
  row,
  selected,
  editable,
  displayStartSec,
  displayEndSec,
  pxPerSec,
  onBegin,
  onSelect,
  onRemove,
}: {
  overlay: StudioMediaOverlay;
  file: StudioVisualAsset | undefined;
  row: number;
  selected: boolean;
  editable: boolean;
  displayStartSec: number;
  displayEndSec: number;
  pxPerSec: number;
  onBegin: (event: ReactPointerEvent<HTMLElement>, overlay: StudioMediaOverlay, edge: MediaOverlayEdge) => void;
  onSelect: (overlay: StudioMediaOverlay) => void;
  onRemove: (id: string) => void;
}) {
  const missing = !file || file.missing;
  const name = missing ? "Missing file" : file.title;
  const kind = overlayAssetFacts(file).mediaKind;
  const thumbnailUrl = missing ? null : (file.thumbnailUrl ?? null);
  const x = displayStartSec * pxPerSec;
  const widthPx = Math.max(MIN_BLOCK_WIDTH_PX, (displayEndSec - displayStartSec) * pxPerSec);
  // Grips never cover the whole block: its middle always moves it, and a narrow block only moves.
  const gripPx = editable ? mediaGripWidthPx(widthPx) : 0;
  const insetPx = Math.max(gripPx + 2, 4);
  const KindIcon = kind === "video" ? Film : kind === "animated-image" ? Clapperboard : ImageIcon;

  return (
    <Box
      role="button"
      tabIndex={0}
      aria-label={`${name}, ${formatLaneTime(displayStartSec)} to ${formatLaneTime(displayEndSec)}`}
      aria-pressed={selected}
      data-media-block={overlay.id}
      data-row={row}
      position="absolute"
      overflow="hidden"
      borderRadius="6px"
      bg={missing ? "studio.subtle" : selected ? "studio.accentSubtle" : "studio.raised"}
      color={missing ? "studio.fgSubtle" : selected ? "studio.accentFg" : "studio.fgMuted"}
      cursor={editable ? "grab" : "pointer"}
      outline="none"
      zIndex={selected ? 5 : 1}
      boxShadow={selected ? "inset 0 0 0 2px {colors.studio.accent}" : "none"}
      transition="background 120ms ease"
      _hover={selected ? undefined : { bg: "studio.borderStrong" }}
      _focusVisible={{ boxShadow: "inset 0 0 0 2px {colors.studio.accent}" }}
      css={{
        // A drag held at the four-at-once limit: the danger tone until it moves back or ends.
        "&[data-stopped]": { boxShadow: "inset 0 0 0 2px {colors.studio.dangerBorder}", color: "studio.danger" },
      }}
      style={{
        left: `${x}px`,
        top: `${row * (MEDIA_ROW_HEIGHT + MEDIA_ROW_GAP)}px`,
        width: `${widthPx}px`,
        height: `${MEDIA_ROW_HEIGHT}px`,
        touchAction: "none",
      }}
      onPointerDown={(event) => onBegin(event, overlay, "move")}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          // The Studio's shortcuts listen on the window: Space here selects, it does not play.
          event.preventDefault();
          event.stopPropagation();
          onSelect(overlay);
          return;
        }
        if ((event.key === "Delete" || event.key === "Backspace") && selected && !event.ctrlKey && !event.metaKey && !event.altKey) {
          // Taken here (defaultPrevented), so the Studio's own Delete shortcut does not run twice.
          event.preventDefault();
          if (editable) onRemove(overlay.id);
        }
      }}
    >
      <Flex
        position="absolute"
        inset="0"
        align="center"
        gap="5px"
        minW="0"
        pointerEvents="none"
        style={{ paddingLeft: `${insetPx}px`, paddingRight: `${insetPx}px` }}
      >
        {widthPx >= THUMB_MIN_BLOCK_PX ? (
          thumbnailUrl ? (
            <Image
              src={thumbnailUrl}
              alt=""
              draggable={false}
              data-media-thumb
              w="18px"
              h="18px"
              borderRadius="4px"
              objectFit="cover"
              flexShrink={0}
            />
          ) : (
            <KindIcon size={12} style={{ flexShrink: 0 }} aria-hidden />
          )
        ) : null}
        {widthPx >= LABEL_MIN_BLOCK_PX ? (
          <Text fontSize="11px" fontWeight="500" truncate minW="0" userSelect="none">
            {name}
          </Text>
        ) : null}
        {kind === "animated-image" && !missing && widthPx >= LABEL_MIN_BLOCK_PX ? (
          <Text
            data-gif-mark
            as="span"
            flexShrink={0}
            px="4px"
            borderRadius="3px"
            bg="studio.scrimStrong"
            color="studio.fg"
            fontSize="8px"
            fontWeight="700"
            lineHeight="13px"
            letterSpacing="0.04em"
            userSelect="none"
          >
            GIF
          </Text>
        ) : null}
      </Flex>
      {gripPx > 0 ? (
        <>
          <Grip side="left" widthPx={gripPx} selected={selected} onPointerDown={(event) => onBegin(event, overlay, "start")} />
          <Grip side="right" widthPx={gripPx} selected={selected} onPointerDown={(event) => onBegin(event, overlay, "end")} />
        </>
      ) : null}
    </Box>
  );
});

/** A trim handle; shown in the accent only on the selected block, but always draggable. */
function Grip({
  side,
  widthPx,
  selected,
  onPointerDown,
}: {
  side: "left" | "right";
  widthPx: number;
  selected: boolean;
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
}) {
  return (
    <Flex
      data-grip={side}
      position="absolute"
      top="0"
      bottom="0"
      align="center"
      justify="center"
      cursor="ew-resize"
      bg={selected ? "studio.accent" : "transparent"}
      style={{ [side]: 0, width: `${widthPx}px`, touchAction: "none" }}
      onPointerDown={onPointerDown}
    >
      {selected ? <Box w="2px" h="10px" borderRadius="full" bg="white" opacity={0.9} /> : null}
    </Flex>
  );
}
