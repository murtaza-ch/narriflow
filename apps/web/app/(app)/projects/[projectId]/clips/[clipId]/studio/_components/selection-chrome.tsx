"use client";

import { useCallback } from "react";
import { Box, Flex } from "@chakra-ui/react";
import type { SnapGuide } from "./snap-guides";
import { PREVIEW_Z } from "./preview-stacking";

/**
 * The canvas selection chrome: snap guide lines, the accent frame around a
 * hovered or selected object and its eight resize handles. Shared by the
 * Studio's overlays and the brand studio's preview, so both look and feel alike.
 */

// ─── Constants ───────────────────────────────────────────────────────────────

// Handles sit on the selection frame's edge: `left`/`top` are the frame box's
// own edges, centred on the line by the handle's translate(-50%, -50%).
const HANDLE_POSITIONS = [
  { cursor: "nw-resize", style: { top: 0, left: 0 } },
  { cursor: "n-resize", style: { top: 0, left: "50%" } },
  { cursor: "ne-resize", style: { top: 0, left: "100%" } },
  { cursor: "e-resize", style: { top: "50%", left: "100%" } },
  { cursor: "se-resize", style: { top: "100%", left: "100%" } },
  { cursor: "s-resize", style: { top: "100%", left: "50%" } },
  { cursor: "sw-resize", style: { top: "100%", left: 0 } },
  { cursor: "w-resize", style: { top: "50%", left: 0 } },
] as const;

// The frame is a 1.5px line drawn 2px outside the object; the handles' box is
// inset to the middle of that line (-2px + half its width).
const FRAME_INSET = "-2px";
const HANDLE_BOX_INSET = "-1.25px";

// ─── Snap Guide Lines ────────────────────────────────────────────────────────

export function SnapGuideLines({ guides }: { guides: SnapGuide[] }) {
  if (guides.length === 0) return null;

  return (
    <>
      {guides.map((g, i) => (
        <Box
          key={`${g.axis}-${g.position}-${i}`}
          position="absolute"
          {...(g.axis === "x"
            ? { left: `${g.position}%`, top: 0, bottom: 0, width: "1px" }
            : { top: `${g.position}%`, left: 0, right: 0, height: "1px" }
          )}
          backgroundImage={
            g.axis === "x"
              ? "repeating-linear-gradient(to bottom, {colors.studio.accent} 0px, {colors.studio.accent} 4px, transparent 4px, transparent 8px)"
              : "repeating-linear-gradient(to right, {colors.studio.accent} 0px, {colors.studio.accent} 4px, transparent 4px, transparent 8px)"
          }
          pointerEvents="none"
          zIndex={PREVIEW_Z.snapGuides}
        />
      ))}
    </>
  );
}

// ─── Selection frame ─────────────────────────────────────────────────────────

/**
 * The thin accent frame around a canvas object: a faint hairline while hovered,
 * a solid line once selected. Shared by captions and text layers.
 */
export function SelectionFrame({
  selected,
  hovered,
  inset = FRAME_INSET,
}: {
  selected: boolean;
  hovered: boolean;
  /** Where the frame's line sits relative to the object; "0" draws it inside, for objects that touch a clipped edge. */
  inset?: string;
}) {
  if (!selected && !hovered) return null;
  return (
    <Box
      position="absolute"
      inset={inset}
      borderWidth={selected ? "1.5px" : "1px"}
      borderColor="studio.accent"
      opacity={selected ? 1 : 0.6}
      borderRadius="6px"
      pointerEvents="none"
      aria-hidden
    />
  );
}

// ─── Rotate handle ───────────────────────────────────────────────────────────

/** How far the rotate grip's centre sits above the frame's top edge. */
export const ROTATE_HANDLE_OFFSET_PX = 24;

/**
 * The round rotate grip above the middle of a frame's top edge, with a hairline stem down to the
 * edge. Place it inside the object's frame box: when that box is turned, the grip turns with it.
 * The caller runs the gesture (its pointer capture, cancel and commit rules); this only draws.
 */
export function RotateHandle({
  onPointerDown,
  onDoubleClick,
}: {
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  /** Resets the angle (0°). */
  onDoubleClick?: (event: React.MouseEvent<HTMLElement>) => void;
}) {
  return (
    <>
      <Box
        aria-hidden
        position="absolute"
        left="50%"
        width="1.5px"
        bg="studio.accent"
        pointerEvents="none"
        style={{ top: `-${ROTATE_HANDLE_OFFSET_PX}px`, height: `${ROTATE_HANDLE_OFFSET_PX}px`, transform: "translateX(-50%)" }}
      />
      {/* A 24px hit area around a 12px dot. */}
      <Flex
        data-rotate-handle=""
        aria-hidden
        position="absolute"
        left="50%"
        boxSize="24px"
        align="center"
        justify="center"
        cursor="grab"
        pointerEvents="auto"
        style={{ top: `-${ROTATE_HANDLE_OFFSET_PX}px`, transform: "translate(-50%, -50%)", touchAction: "none" }}
        onPointerDown={onPointerDown}
        onDoubleClick={onDoubleClick}
        css={{
          "& > span": { transition: "background 120ms ease, transform 120ms ease" },
          "&:hover > span": { background: "var(--chakra-colors-studio-accent)", transform: "scale(1.2)" },
          "@media (prefers-reduced-motion: reduce)": { "& > span": { transition: "none" } },
        }}
      >
        <Box as="span" boxSize="12px" borderRadius="full" bg="studio.fg" borderWidth="1.5px" borderColor="studio.accent" />
      </Flex>
    </>
  );
}

// ─── Resize Handles ──────────────────────────────────────────────────────────

export function DragResizeHandles({
  onResizeStart,
  onResize,
  onResizeEnd,
  onHandlePointerDown,
}: {
  onResizeStart?: () => void;
  onResize?: (scale: number) => void;
  onResizeEnd?: () => void;
  /**
   * Takes the press over instead: the caller runs the gesture itself (its own pointer capture, cancel and
   * multi-touch rules), and these handles only draw. Used by the brand studio's preview.
   */
  onHandlePointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
}) {
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (onHandlePointerDown) {
        onHandlePointerDown(e);
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      const captionRect =
        (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect();
      const centerX = captionRect.left + captionRect.width / 2;
      const centerY = captionRect.top + captionRect.height / 2;
      const initialDist = Math.hypot(
        e.clientX - centerX,
        e.clientY - centerY,
      );

      onResizeStart?.();

      const handleMove = (me: PointerEvent) => {
        const currentDist = Math.hypot(
          me.clientX - centerX,
          me.clientY - centerY,
        );
        const scale = currentDist / Math.max(initialDist, 1);
        onResize?.(scale);
      };

      const handleUp = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        onResizeEnd?.();
      };

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
    },
    [onResizeStart, onResize, onResizeEnd, onHandlePointerDown],
  );

  return (
    <Box position="absolute" inset={HANDLE_BOX_INSET} pointerEvents="none" zIndex={10}>
      {HANDLE_POSITIONS.map((hp, i) => (
        // A 20px hit area around a 9px dot: easy to grab, quiet to look at.
        <Flex
          key={i}
          position="absolute"
          boxSize="20px"
          align="center"
          justify="center"
          pointerEvents="auto"
          cursor={hp.cursor}
          style={{ ...hp.style, transform: "translate(-50%, -50%)" }}
          onPointerDown={handlePointerDown}
          css={{
            "& > span": { transition: "background 120ms ease, transform 120ms ease" },
            "&:hover > span": { background: "var(--chakra-colors-studio-accent)", transform: "scale(1.25)" },
            "@media (prefers-reduced-motion: reduce)": { "& > span": { transition: "none" } },
          }}
        >
          <Box as="span" boxSize="9px" borderRadius="full" bg="studio.fg" borderWidth="1.5px" borderColor="studio.accent" />
        </Flex>
      ))}
    </Box>
  );
}

