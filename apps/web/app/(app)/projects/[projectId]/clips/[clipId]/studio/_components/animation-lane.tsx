"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Box, Flex, Popover, Portal, Stack, Text } from "@chakra-ui/react";
import { ZoomIn, Trash2, Wand2 } from "lucide-react";
import { AUTO_ZOOM_STYLES, type AnimationBlock, type AutoZoomStyle } from "@narriflow/validators";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import {
  ANIMATION_LABELS,
  type AnimationRange,
  moveAnimationBlock,
  resizeAnimationBlock,
  retypeAnimationBlock,
  setAnimationBlockRange,
} from "./animation-commands";
import { MenuAction } from "./music-lane";
import { useStudio } from "./studio-shell";

/**
 * The timeline's animation lane, above the layouts as OpusClip draws it: one block per Animation Block, named for its
 * effect; one that spans an inserted Scene Block is drawn in pieces around it, as the plan slices its effect, with its
 * resize handles on the true ends. A block drags into the free gap nearest the pointer (across a neighbour it lands on the far side, and it
 * snaps back when no gap fits), resizes from either edge, and one gesture is one undo step written on pointer up. All
 * geometry is `animation-commands.ts`; this file only maps pointers to base edited seconds and paints.
 */

export const ANIMATION_LANE_HEIGHT = 24;

const MOVE_THRESHOLD_PX = 3;
const GRIP_WIDTH_PX = 8;
const MIN_BLOCK_WIDTH_PX = 14;

/** A grip never takes more than a third of its piece, so a short block keeps a body to press and drag. */
const gripWidthPx = (widthPx: number): number => Math.min(GRIP_WIDTH_PX, Math.floor(widthPx / 3));

/** The pieces of one block on the composition clock (`baseEditedRangeToComposite`), as pixels: "x:width,x:width". */
const fragmentKey = (ranges: readonly { startSec: number; endSec: number }[], pxPerSec: number): string =>
  ranges.map((range) => `${range.startSec * pxPerSec}:${(range.endSec - range.startSec) * pxPerSec}`).join(",");

function parseFragments(key: string): { x: number; widthPx: number }[] {
  const pieces = key.split(",").map((piece) => {
    const [x, widthPx] = piece.split(":").map(Number);
    return { x: x ?? 0, widthPx: widthPx ?? 0 };
  });
  // One piece keeps a body to press at any zoom; the pieces of a split block only need to be seen.
  return pieces.length === 1 ? pieces.map((piece) => ({ ...piece, widthPx: Math.max(MIN_BLOCK_WIDTH_PX, piece.widthPx) })) : pieces.map((piece) => ({ ...piece, widthPx: Math.max(2, piece.widthPx) }));
}

type GestureMode = "move" | "start" | "end";

interface Gesture {
  id: string;
  mode: GestureMode;
  startClientX: number;
  grab: AnimationRange;
  /** The block's ends on the composition clock when the gesture began: the first piece's start, the last piece's end. */
  grabComposite: AnimationRange;
  blocks: readonly AnimationBlock[];
  moved: boolean;
}

interface GesturePreview extends AnimationRange {
  id: string;
}

export interface AnimationLaneProps {
  left: number;
  top: number;
  width: number;
  height: number;
  pxPerSec: number;
  /** Edited-timeline length of the clip, the unit every block is stored in. */
  clipDurationSec: number;
  /** Composite timeline length, for clamping pointer times. */
  timelineDurationSec: number;
  visibleRange: { startSec: number; endSec: number };
}

const blockLabel = (block: AnimationBlock): string => ANIMATION_LABELS[block.type];

export function AnimationLane({ left, top, width, height, pxPerSec, clipDurationSec, timelineDurationSec, visibleRange }: AnimationLaneProps) {
  const {
    studioEdits,
    selectedAnimationBlockId,
    selectAnimationBlock,
    deleteSelectedAnimationBlock,
    setStudioEdits,
    endCoalesce,
    seekTo,
    baseEditedRangeToComposite,
    compositeToBaseEdited,
    clipInfo,
    upgradePrompts,
  } = useStudio(
    "studioEdits",
    "selectedAnimationBlockId",
    "selectAnimationBlock",
    "deleteSelectedAnimationBlock",
    "setStudioEdits",
    "endCoalesce",
    "seekTo",
    "baseEditedRangeToComposite",
    "compositeToBaseEdited",
    "clipInfo",
    "upgradePrompts",
  );
  const { openUpgrade } = useUpgrade();
  const blocks = studioEdits.animations.blocks;
  const laneRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const latestPreviewRef = useRef<GesturePreview | null>(null);
  const [preview, setPreview] = useState<GesturePreview | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);

  const timeAtClientX = useCallback(
    (clientX: number) => {
      const rect = laneRef.current?.getBoundingClientRect();
      if (!rect) return 0;
      return Math.max(0, Math.min(timelineDurationSec, (clientX - rect.left) / pxPerSec));
    },
    [pxPerSec, timelineDurationSec],
  );

  const endGesture = useCallback(() => {
    gestureRef.current = null;
    latestPreviewRef.current = null;
    setPreview(null);
  }, []);

  const beginGesture = useCallback(
    (event: ReactPointerEvent<HTMLElement>, block: AnimationBlock, mode: GestureMode) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // A non-capturable pointer still delivers move and up by bubbling.
      }
      const pieces = baseEditedRangeToComposite(block.startSec, block.endSec);
      gestureRef.current = {
        id: block.id,
        mode,
        startClientX: event.clientX,
        grab: { startSec: block.startSec, endSec: block.endSec },
        grabComposite: { startSec: pieces[0]?.startSec ?? block.startSec, endSec: pieces[pieces.length - 1]?.endSec ?? block.endSec },
        blocks,
        moved: false,
      };
      selectAnimationBlock(block.id);
    },
    [baseEditedRangeToComposite, blocks, selectAnimationBlock],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      if (event.buttons === 0) {
        endGesture();
        return;
      }
      const dxPx = event.clientX - gesture.startClientX;
      if (!gesture.moved && Math.abs(dxPx) <= MOVE_THRESHOLD_PX) return;
      gesture.moved = true;
      const deltaSec = dxPx / pxPerSec;
      // Pointer times go composition -> base edited through the one mapping the tab's insert uses: a time inside an
      // inserted Scene Block is its anchor. Each edge starts from its own composition time (an end at an anchor is
      // before the scene, a start at one is after it).
      const shifted = (compositeSec: number) => compositeToBaseEdited(compositeSec + deltaSec);
      const range =
        gesture.mode === "move"
          ? moveAnimationBlock(gesture.blocks, gesture.id, shifted(gesture.grabComposite.startSec), compositeToBaseEdited(timeAtClientX(event.clientX)), clipDurationSec)
          : resizeAnimationBlock(
              gesture.blocks,
              gesture.id,
              gesture.mode,
              shifted(gesture.mode === "start" ? gesture.grabComposite.startSec : gesture.grabComposite.endSec),
              clipDurationSec,
            );
      if (!range) return;
      // The block shows where it would land; the lane re-renders only when that changes.
      const last = latestPreviewRef.current;
      if (last && last.startSec === range.startSec && last.endSec === range.endSec) return;
      const next = { id: gesture.id, ...range };
      latestPreviewRef.current = next;
      setPreview(next);
    },
    [clipDurationSec, compositeToBaseEdited, endGesture, pxPerSec, timeAtClientX],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Already released.
      }
      const gesture = gestureRef.current;
      const result = latestPreviewRef.current;
      endGesture();
      if (!gesture) return;
      if (!gesture.moved) {
        // A plain click on the body seeks to where it landed (the block is already selected).
        if (gesture.mode === "move") seekTo(timeAtClientX(event.clientX));
        return;
      }
      // One store write per gesture is one undo step; a drop that snapped back writes nothing.
      if (result && (result.startSec !== gesture.grab.startSec || result.endSec !== gesture.grab.endSec)) {
        setStudioEdits((prev) => {
          const next = setAnimationBlockRange(prev.animations.blocks, result.id, result);
          return next === prev.animations.blocks ? prev : { ...prev, animations: { ...prev.animations, blocks: next } };
        });
      }
      endCoalesce();
    },
    [endCoalesce, endGesture, seekTo, setStudioEdits, timeAtClientX],
  );

  // Escape abandons a drag in flight; nothing was stored, so there is nothing to undo.
  const dragging = preview !== null;
  useEffect(() => {
    if (!dragging) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      endGesture();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dragging, endGesture]);

  const openMenu = useCallback(
    (event: { clientX: number; clientY: number }, block: AnimationBlock) => {
      selectAnimationBlock(block.id);
      seekTo(timeAtClientX(event.clientX));
      setMenu({ id: block.id, x: event.clientX, y: event.clientY });
    },
    [seekTo, selectAnimationBlock, timeAtClientX],
  );

  const menuBlock = menu ? (blocks.find((block) => block.id === menu.id) ?? null) : null;
  const menuPositioning = useMemo(
    () => ({
      placement: "top-start" as const,
      getAnchorRect: () => ({ x: menu?.x ?? 0, y: menu?.y ?? 0, width: 0, height: 0 }),
    }),
    [menu?.x, menu?.y],
  );

  /** Retyping an auto block is a block change, which a plan without transitions cannot make. */
  const retype = (id: string, style: AutoZoomStyle) => {
    setMenu(null);
    if (!clipInfo.canUseTransitions && upgradePrompts.transitions) {
      openUpgrade(upgradePrompts.transitions);
      return;
    }
    setStudioEdits((prev) => {
      const next = retypeAnimationBlock(prev.animations.blocks, id, style);
      return next === prev.animations.blocks ? prev : { ...prev, animations: { ...prev.animations, blocks: next } };
    });
  };

  return (
    <Box
      ref={laneRef}
      position="absolute"
      data-animation-lane
      style={{ top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px` }}
      onClick={(event) => {
        // Empty lane space seeks and deselects, like the music lane.
        if (event.target !== event.currentTarget) return;
        seekTo(timeAtClientX(event.clientX));
        selectAnimationBlock(null);
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={(event) => {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          // Already released.
        }
        endGesture();
      }}
    >
      {blocks.length === 0 ? (
        <Flex
          position="absolute"
          inset="0"
          align="center"
          gap="1.5"
          px="2.5"
          borderRadius="8px"
          bg="studio.subtle"
          color="studio.fgSubtle"
          fontSize="11px"
          fontWeight="500"
          pointerEvents="none"
          aria-hidden="true"
        >
          <Wand2 size={12} />
          Pick an animation to add it at the playhead
        </Flex>
      ) : null}

      {blocks.map((block) => {
        const view = preview?.id === block.id ? { ...block, ...preview } : block;
        // Read per render, not memoised: an inserted Scene Block moves the pieces without touching the blocks.
        const pieces = baseEditedRangeToComposite(view.startSec, view.endSec);
        const first = pieces[0];
        const last = pieces[pieces.length - 1];
        if (!first || !last || last.endSec < visibleRange.startSec || first.startSec > visibleRange.endSec) return null;
        return (
          <AnimationBlockView
            key={block.id}
            block={view}
            selected={selectedAnimationBlockId === block.id}
            gesturing={preview?.id === block.id}
            fragments={fragmentKey(pieces, pxPerSec)}
            height={height}
            onBegin={beginGesture}
            onContextMenu={openMenu}
            onActivate={selectAnimationBlock}
          />
        );
      })}

      <AnimationBlockMenu
        block={menuBlock}
        positioning={menuPositioning}
        onClose={() => setMenu(null)}
        onRetype={retype}
        onDelete={() => {
          setMenu(null);
          deleteSelectedAnimationBlock();
        }}
      />
    </Box>
  );
}

// ─── One block ───────────────────────────────────────────────────────────────

const AnimationBlockView = memo(function AnimationBlockView({
  block,
  selected,
  gesturing,
  fragments,
  height,
  onBegin,
  onContextMenu,
  onActivate,
}: {
  block: AnimationBlock;
  selected: boolean;
  gesturing: boolean;
  /** `fragmentKey` of the block's pieces: a string, so an unchanged block does not redraw. */
  fragments: string;
  height: number;
  onBegin: (event: ReactPointerEvent<HTMLElement>, block: AnimationBlock, mode: GestureMode) => void;
  onContextMenu: (event: { clientX: number; clientY: number }, block: AnimationBlock) => void;
  onActivate: (id: string) => void;
}) {
  const pieces = useMemo(() => parseFragments(fragments), [fragments]);
  const label = blockLabel(block);
  const durationSec = block.endSec - block.startSec;
  return (
    <>
      {pieces.map((piece, index) => {
        const isFirst = index === 0;
        const isLast = index === pieces.length - 1;
        const grip = gripWidthPx(piece.widthPx);
        return (
          <Box
            // Only the first piece is the block for assistive tech and the keyboard; the others are its drawn remainder.
            key={index}
            {...(isFirst
              ? {
                  role: "button",
                  tabIndex: 0,
                  "aria-label": `${label}, ${block.auto ? "auto zoom" : "animation"}, ${durationSec.toFixed(1)} seconds`,
                  "aria-pressed": selected,
                  "data-animation-block": block.id,
                  "data-animation-auto": block.auto ? "" : undefined,
                }
              : { "aria-hidden": true, "data-animation-fragment": block.id })}
            position="absolute"
            top="0"
            overflow="hidden"
            borderRadius="6px"
            outline="none"
            bg={selected ? "studio.accentSubtle" : "studio.raised"}
            cursor={gesturing ? "grabbing" : "grab"}
            color={selected ? "studio.accentFg" : "studio.fgMuted"}
            transition={gesturing ? "none" : "background 120ms ease"}
            zIndex={gesturing ? 12 : selected ? 5 : 1}
            boxShadow={selected ? "inset 0 0 0 2px {colors.studio.accent}" : "none"}
            _hover={selected ? undefined : { bg: "studio.borderStrong" }}
            _focusVisible={{ boxShadow: "inset 0 0 0 2px {colors.studio.accent}" }}
            style={{ left: `${piece.x}px`, width: `${piece.widthPx}px`, height: `${height}px`, touchAction: "none", willChange: gesturing ? "left, width" : undefined }}
            onPointerDown={(event) => onBegin(event, block, "move")}
            onContextMenu={(event) => {
              event.preventDefault();
              onContextMenu(event, block);
            }}
            onKeyDown={
              isFirst
                ? (event) => {
                    // Enter selects, which shows the Animation tab. Space stays the Studio's play and pause.
                    if (event.key !== "Enter" || event.target !== event.currentTarget) return;
                    event.preventDefault();
                    onActivate(block.id);
                  }
                : undefined
            }
          >
            {isFirst ? (
              <Flex
                position="absolute"
                inset="0"
                align="center"
                gap="1.5"
                minW="0"
                pointerEvents="none"
                style={{ paddingLeft: `${grip + 2}px`, paddingRight: `${grip + 2}px` }}
              >
                {block.auto ? (
                  <Flex flexShrink={0} title="Placed by Auto zoom" data-animation-auto-mark="">
                    <ZoomIn size={12} aria-hidden />
                  </Flex>
                ) : null}
                {piece.widthPx > 56 ? (
                  <Text fontSize="11px" fontWeight="500" color="studio.fg" truncate minW="0" flex="1" userSelect="none">
                    {label}
                  </Text>
                ) : null}
              </Flex>
            ) : null}
            {isFirst ? <Grip side="left" widthPx={grip} selected={selected} onPointerDown={(event) => onBegin(event, block, "start")} /> : null}
            {isLast ? <Grip side="right" widthPx={grip} selected={selected} onPointerDown={(event) => onBegin(event, block, "end")} /> : null}
          </Box>
        );
      })}
    </>
  );
});

function Grip({ side, widthPx, selected, onPointerDown }: { side: "left" | "right"; widthPx: number; selected: boolean; onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void }) {
  return (
    <Flex
      position="absolute"
      top="0"
      bottom="0"
      align="center"
      justify="center"
      cursor="ew-resize"
      bg={selected ? "studio.accent" : "transparent"}
      data-animation-grip={side}
      style={{ [side]: 0, width: `${widthPx}px`, touchAction: "none" }}
      onPointerDown={onPointerDown}
    >
      {selected && widthPx >= 6 ? <Box w="2px" h="12px" borderRadius="full" bg="white" opacity={0.9} /> : null}
    </Flex>
  );
}

// ─── Right-click menu ────────────────────────────────────────────────────────

function AnimationBlockMenu({
  block,
  positioning,
  onClose,
  onRetype,
  onDelete,
}: {
  block: AnimationBlock | null;
  positioning: { placement: "top-start"; getAnchorRect: () => { x: number; y: number; width: number; height: number } };
  onClose: () => void;
  onRetype: (id: string, style: AutoZoomStyle) => void;
  onDelete: () => void;
}) {
  return (
    <Popover.Root
      open={block !== null}
      onOpenChange={(event) => {
        if (!event.open) onClose();
      }}
      positioning={positioning}
      lazyMount
      unmountOnExit
    >
      <Portal>
        <Popover.Positioner>
          <Popover.Content
            w="240px"
            p="3"
            bg="studio.surface"
            color="studio.fg"
            borderWidth="0"
            borderRadius="14px"
            boxShadow="none"
            aria-label="Animation block actions"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                onClose();
              }
            }}
          >
            {block ? (
              <Stack gap="3">
                <Flex align="center" gap="2" minW="0" color="studio.fgMuted">
                  {block.auto ? <ZoomIn size={14} aria-hidden /> : <Wand2 size={14} aria-hidden />}
                  <Text fontSize="13px" fontWeight="500" color="studio.fg" truncate>
                    {blockLabel(block)}
                  </Text>
                </Flex>
                {block.auto ? (
                  <Flex gap="2" role="group" aria-label="Auto zoom style">
                    {AUTO_ZOOM_STYLES.map((style) => (
                      <MenuAction
                        key={style}
                        icon={<ZoomIn size={13} />}
                        label={ANIMATION_LABELS[style]}
                        pressed={block.type === style}
                        onClick={() => (block.type === style ? onClose() : onRetype(block.id, style))}
                      />
                    ))}
                  </Flex>
                ) : null}
                <Flex gap="2">
                  <MenuAction icon={<Trash2 size={13} />} label="Delete" hint="⌫" danger onClick={onDelete} />
                </Flex>
              </Stack>
            ) : null}
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
