"use client";

import { memo, useCallback, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Box, Flex, Popover, Portal, Stack, Text } from "@chakra-ui/react";
import { Blend, Copy, Trash2 } from "lucide-react";
import { findMotionGraphicTemplate, type StudioMotionGraphic } from "@narriflow/validators";
import { useStudio } from "./studio-shell";
import { useMotionGraphicCommands } from "./use-motion-graphic-commands";
import { dragMotionGraphic, graphicSnapTargets, type GraphicsLaneGesture } from "./graphics-lane-model";
import { MenuAction } from "./music-lane";

/**
 * The timeline's Graphics lane (motion-graphics spec 2.9): one block per Motion Graphic on packed
 * rows (`motionGraphicRows`). Drag to move, drag an end to trim, click to select (canvas and
 * settings follow), right-click for Duplicate and Delete. A drag writes through `retime` with a
 * coalesce key and ends the burst on release, so each gesture is one undo step.
 */

export const GRAPHICS_ROW_HEIGHT = 26;
export const GRAPHICS_ROW_GAP = 3;

/** The lane's height for `rowCount` rows. */
export function graphicsLaneHeight(rowCount: number): number {
  return rowCount * GRAPHICS_ROW_HEIGHT + Math.max(0, rowCount - 1) * GRAPHICS_ROW_GAP;
}

const MOVE_THRESHOLD_PX = 3;
const SNAP_THRESHOLD_PX = 8;
const GRIP_WIDTH_PX = 7;
const MIN_BLOCK_WIDTH_PX = 14;

interface Gesture {
  id: string;
  mode: GraphicsLaneGesture;
  startClientX: number;
  grab: Pick<StudioMotionGraphic, "startSec" | "endSec">;
  snapTargetsSec: number[];
  moved: boolean;
}

export interface GraphicsLaneProps {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Each graphic's row, from `motionGraphicRows`. */
  rows: ReadonlyMap<string, number>;
  pxPerSec: number;
  /** Offsets that stretch the snap guide over every lane, from this lane's top. */
  guideTop: number;
  guideHeight: number;
  /** Drawn over the blocks (the inserted-scene masks). */
  children?: ReactNode;
}

export function GraphicsLane({ left, top, width, height, rows, pxPerSec, guideTop, guideHeight, children }: GraphicsLaneProps) {
  const { graphics, selectedId, clipDurationSec, select, duplicate, remove, retime, endCoalesce } = useMotionGraphicCommands();
  const { baseEditedToComposite, compositeToBaseEdited, timelineSnapping, playbackClock, seekTo, deselectMotionGraphic } = useStudio(
    "baseEditedToComposite", "compositeToBaseEdited", "timelineSnapping", "playbackClock", "seekTo", "deselectMotionGraphic",
  );
  const gestureRef = useRef<Gesture | null>(null);
  const [guideSec, setGuideSec] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);

  const endGesture = useCallback(() => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    setGuideSec(null);
    if (gesture?.moved) endCoalesce();
    return gesture;
  }, [endCoalesce]);

  const beginGesture = useCallback(
    (event: ReactPointerEvent<HTMLElement>, graphic: StudioMotionGraphic, mode: GraphicsLaneGesture) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // A non-capturable pointer still delivers move and up by bubbling.
      }
      gestureRef.current = {
        id: graphic.id,
        mode,
        startClientX: event.clientX,
        grab: { startSec: graphic.startSec, endSec: graphic.endSec },
        snapTargetsSec: graphicSnapTargets(graphics, graphic.id, compositeToBaseEdited(playbackClock.getSnapshot()), clipDurationSec),
        moved: false,
      };
      select(graphic.id);
    },
    [graphics, compositeToBaseEdited, playbackClock, clipDurationSec, select],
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
      // A press that wobbles a pixel or two is a click: nothing is written until the drag is real.
      if (!gesture.moved && Math.abs(dxPx) <= MOVE_THRESHOLD_PX) return;
      gesture.moved = true;
      const grabbedSec = gesture.mode === "end" ? gesture.grab.endSec : gesture.grab.startSec;
      const desiredSec = compositeToBaseEdited(baseEditedToComposite(grabbedSec) + dxPx / pxPerSec);
      const snap = timelineSnapping ? { targetsSec: gesture.snapTargetsSec, thresholdSec: SNAP_THRESHOLD_PX / pxPerSec } : null;
      const result = dragMotionGraphic(gesture.grab, gesture.mode, desiredSec, clipDurationSec, snap);
      retime(gesture.id, result.change, gesture.mode);
      setGuideSec(result.guideSec);
    },
    [baseEditedToComposite, compositeToBaseEdited, clipDurationSec, endGesture, pxPerSec, retime, timelineSnapping],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        // Already released.
      }
      const gesture = endGesture();
      // A plain click brings the graphic on screen when the playhead is outside it.
      if (gesture && !gesture.moved) select(gesture.id, { seek: true });
    },
    [endGesture, select],
  );

  const openMenu = useCallback(
    (event: { clientX: number; clientY: number }, graphic: StudioMotionGraphic) => {
      select(graphic.id, { seek: true });
      setMenu({ id: graphic.id, x: event.clientX, y: event.clientY });
    },
    [select],
  );

  const menuGraphic = menu ? graphics.find((graphic) => graphic.id === menu.id) ?? null : null;
  const menuPositioning = useMemo(
    () => ({
      placement: "top-start" as const,
      getAnchorRect: () => ({ x: menu?.x ?? 0, y: menu?.y ?? 0, width: 0, height: 0 }),
    }),
    [menu?.x, menu?.y],
  );

  return (
    <Box
      position="absolute"
      data-graphics-lane
      style={{ top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px` }}
      onClick={(event) => {
        // Empty lane space seeks and deselects, like the music lane.
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        seekTo(Math.max(0, (event.clientX - rect.left) / pxPerSec));
        deselectMotionGraphic();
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
      {graphics.map((graphic) => {
        const startX = baseEditedToComposite(graphic.startSec) * pxPerSec;
        const endX = baseEditedToComposite(graphic.endSec) * pxPerSec;
        return (
          <GraphicBlock
            key={graphic.id}
            graphic={graphic}
            row={rows.get(graphic.id) ?? 0}
            selected={selectedId === graphic.id}
            x={startX}
            widthPx={Math.max(MIN_BLOCK_WIDTH_PX, endX - startX)}
            onBegin={beginGesture}
            onSelect={(id) => select(id, { seek: true })}
            onMenu={openMenu}
          />
        );
      })}

      {children}

      {guideSec !== null ? (
        <Box
          position="absolute"
          w="1px"
          bg="studio.accent"
          pointerEvents="none"
          zIndex={11}
          aria-hidden="true"
          style={{ left: `${baseEditedToComposite(guideSec) * pxPerSec}px`, top: `${guideTop}px`, height: `${guideHeight}px` }}
        />
      ) : null}

      <GraphicMenu
        graphic={menuGraphic}
        positioning={menuPositioning}
        onClose={() => setMenu(null)}
        onDuplicate={(id) => {
          setMenu(null);
          duplicate(id);
        }}
        onDelete={(id) => {
          setMenu(null);
          remove(id);
        }}
      />
    </Box>
  );
}

// ─── One block ───────────────────────────────────────────────────────────────

const GraphicBlock = memo(function GraphicBlock({
  graphic,
  row,
  selected,
  x,
  widthPx,
  onBegin,
  onSelect,
  onMenu,
}: {
  graphic: StudioMotionGraphic;
  row: number;
  selected: boolean;
  x: number;
  widthPx: number;
  onBegin: (event: ReactPointerEvent<HTMLElement>, graphic: StudioMotionGraphic, mode: GraphicsLaneGesture) => void;
  onSelect: (id: string) => void;
  onMenu: (event: { clientX: number; clientY: number }, graphic: StudioMotionGraphic) => void;
}) {
  const template = findMotionGraphicTemplate(graphic.templateId);
  const label = template?.name ?? "Template unavailable";
  const fg = !template ? "studio.fgSubtle" : selected ? "studio.accentFg" : "studio.fgMuted";

  return (
    <Box
      role="button"
      tabIndex={0}
      aria-label={`${label}, motion graphic, ${graphic.startSec.toFixed(1)} to ${graphic.endSec.toFixed(1)} seconds`}
      aria-pressed={selected}
      data-graphic-block={graphic.id}
      data-row={row}
      position="absolute"
      overflow="hidden"
      borderRadius="6px"
      bg={!template ? "studio.subtle" : selected ? "studio.accentSubtle" : "studio.raised"}
      color={fg}
      cursor="grab"
      outline="none"
      zIndex={selected ? 5 : 1}
      boxShadow={selected ? "inset 0 0 0 2px {colors.studio.accent}" : "none"}
      transition="background 120ms ease"
      _hover={selected ? undefined : { bg: "studio.borderStrong" }}
      _focusVisible={{ boxShadow: "inset 0 0 0 2px {colors.studio.accent}" }}
      style={{
        left: `${x}px`,
        top: `${row * (GRAPHICS_ROW_HEIGHT + GRAPHICS_ROW_GAP)}px`,
        width: `${widthPx}px`,
        height: `${GRAPHICS_ROW_HEIGHT}px`,
        touchAction: "none",
      }}
      onPointerDown={(event) => onBegin(event, graphic, "move")}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event, graphic);
      }}
      onKeyDown={(event) => {
        if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          onMenu({ clientX: rect.left, clientY: rect.top }, graphic);
          return;
        }
        if (event.key !== "Enter" && event.key !== " ") return;
        // The Studio's shortcuts listen on the window: Space here selects the graphic, it does not play.
        event.preventDefault();
        event.stopPropagation();
        onSelect(graphic.id);
      }}
    >
      <Flex
        position="absolute"
        inset="0"
        align="center"
        gap="5px"
        minW="0"
        pointerEvents="none"
        style={{ paddingLeft: `${GRIP_WIDTH_PX + 2}px`, paddingRight: `${GRIP_WIDTH_PX + 2}px` }}
      >
        <Blend size={11} style={{ flexShrink: 0 }} aria-hidden />
        {widthPx > 44 ? (
          <Text fontSize="11px" fontWeight="500" truncate minW="0" userSelect="none">
            {label}
          </Text>
        ) : null}
      </Flex>
      <Grip side="left" selected={selected} onPointerDown={(event) => onBegin(event, graphic, "start")} />
      <Grip side="right" selected={selected} onPointerDown={(event) => onBegin(event, graphic, "end")} />
    </Box>
  );
});

/** A trim handle; shown in the accent only on the selected block, but always draggable. */
function Grip({ side, selected, onPointerDown }: { side: "left" | "right"; selected: boolean; onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void }) {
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
      style={{ [side]: 0, width: `${GRIP_WIDTH_PX}px`, touchAction: "none" }}
      onPointerDown={onPointerDown}
    >
      {selected ? <Box w="2px" h="10px" borderRadius="full" bg="white" opacity={0.9} /> : null}
    </Flex>
  );
}

// ─── Right-click menu ────────────────────────────────────────────────────────

function GraphicMenu({
  graphic,
  positioning,
  onClose,
  onDuplicate,
  onDelete,
}: {
  graphic: StudioMotionGraphic | null;
  positioning: { placement: "top-start"; getAnchorRect: () => { x: number; y: number; width: number; height: number } };
  onClose: () => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const template = graphic ? findMotionGraphicTemplate(graphic.templateId) : undefined;
  return (
    <Popover.Root
      open={graphic !== null}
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
            aria-label="Motion graphic actions"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                onClose();
              }
            }}
          >
            {graphic ? (
              <Stack gap="3">
                <Flex align="center" gap="2" minW="0" color="studio.fgMuted">
                  <Blend size={14} aria-hidden />
                  <Text fontSize="13px" fontWeight="500" color="studio.fg" truncate>
                    {template?.name ?? "Template unavailable"}
                  </Text>
                </Flex>
                <Flex gap="2">
                  {template ? <MenuAction icon={<Copy size={13} />} label="Duplicate" onClick={() => onDuplicate(graphic.id)} /> : null}
                  <MenuAction icon={<Trash2 size={13} />} label="Delete" hint="⌫" danger onClick={() => onDelete(graphic.id)} />
                </Flex>
              </Stack>
            ) : null}
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
