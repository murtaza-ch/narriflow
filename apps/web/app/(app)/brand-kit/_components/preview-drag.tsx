"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { chakra } from "@chakra-ui/react";
import type { LogoPosition } from "@narriflow/validators";
import { LOGO_GRID, type PreviewBoxes, type PreviewElement } from "@/lib/brand-preview-collisions";
import type { FrameRect } from "@/lib/platform-safe-zones";

/** What a drag can change: a vertical anchor (whole percent of the frame) or the logo's grid cell. */
export interface DragTargets {
  captions?: { positionY: number; move: (positionY: number) => void };
  title?: { positionY: number; move: (positionY: number) => void };
  logo?: { position: LogoPosition; move: (position: LogoPosition) => void };
}

const LABEL: Record<PreviewElement, string> = { captions: "captions", title: "title", logo: "logo" };

interface Drag {
  element: PreviewElement;
  pointerId: number;
  startY: number;
  startValue: number;
  startBox: FrameRect;
  value: number;
}

const clampPct = (value: number) => Math.min(100, Math.max(0, Math.round(value)));

/** The grid cell under a point of the frame, in fractions. */
function cellAt(x: number, y: number): LogoPosition {
  const column = x < 1 / 3 ? 0 : x < 2 / 3 ? 1 : 2;
  const row = y < 1 / 3 ? 0 : y < 2 / 3 ? 1 : 2;
  return LOGO_GRID[row * 3 + column]!;
}

/**
 * Grab handles over the measured caption, title and logo boxes of the sample
 * (fractions of `frameRef`'s 9:16 frame). Captions and the title move up and
 * down by whole percents of the frame; the logo snaps to the grid cell under
 * the pointer. Arrow keys do the same from the keyboard. Each move goes
 * through the same setters as Fix, so the draft and the warnings follow live.
 */
export function PreviewDragHandles({ frameRef, boxes, targets }: { frameRef: RefObject<HTMLDivElement | null>; boxes: PreviewBoxes; targets: DragTargets }) {
  // The live gesture sits in a ref, updated as events arrive, so moves faster than React renders compare
  // against the last position actually sent; the state copy only draws the handle.
  const gesture = useRef<Drag | null>(null);
  const lastCell = useRef<LogoPosition | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const finish = () => {
    gesture.current = null;
    setDrag(null);
  };

  // A handle whose target goes away (a look starts saving, the logo is removed) ends its gesture.
  const dragged = drag?.element;
  const draggable = dragged ? Boolean(targets[dragged]) : true;
  useEffect(() => {
    if (draggable) return;
    gesture.current = null;
    setDrag(null);
  }, [draggable]);

  const frameRect = () => frameRef.current?.getBoundingClientRect() ?? null;

  const begin = (element: PreviewElement, box: FrameRect) => (event: PointerEvent<HTMLButtonElement>) => {
    // One gesture at a time: a second finger or button does not take over.
    if (event.button !== 0 || gesture.current) return;
    const startValue = element === "logo" ? 0 : (targets[element]?.positionY ?? 0);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
    lastCell.current = targets.logo?.position ?? null;
    gesture.current = { element, pointerId: event.pointerId, startY: event.clientY, startValue, startBox: box, value: startValue };
    setDrag(gesture.current);
  };

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    const rect = frameRect();
    if (!rect || rect.height <= 0) return;
    if (current.element === "logo") {
      const cell = cellAt((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
      if (cell !== lastCell.current) {
        lastCell.current = cell;
        targets.logo?.move(cell);
      }
      return;
    }
    const value = clampPct(current.startValue + ((event.clientY - current.startY) / rect.height) * 100);
    if (value === current.value) return;
    gesture.current = { ...current, value };
    setDrag(gesture.current);
    targets[current.element]?.move(value);
  };

  const end = (event: PointerEvent<HTMLButtonElement>) => {
    if (gesture.current && event.pointerId === gesture.current.pointerId) finish();
  };

  const nudge = (element: PreviewElement) => (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? 5 : 1;
    if (element === "logo") {
      const logo = targets.logo;
      if (!logo) return;
      const index = LOGO_GRID.indexOf(logo.position);
      const [row, column] = [Math.floor(index / 3), index % 3];
      const next =
        event.key === "ArrowUp" ? [Math.max(0, row - 1), column] :
        event.key === "ArrowDown" ? [Math.min(2, row + 1), column] :
        event.key === "ArrowLeft" ? [row, Math.max(0, column - 1)] :
        event.key === "ArrowRight" ? [row, Math.min(2, column + 1)] : null;
      if (!next) return;
      event.preventDefault();
      const cell = LOGO_GRID[next[0]! * 3 + next[1]!]!;
      if (cell !== logo.position) logo.move(cell);
      return;
    }
    const target = targets[element];
    if (!target || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const value = clampPct(target.positionY + (event.key === "ArrowUp" ? -step : step));
    if (value !== target.positionY) target.move(value);
  };

  return (
    <>
      {(["captions", "title", "logo"] as const).map((element) => {
        if (!targets[element]) return null;
        const dragging = drag?.element === element;
        // While a caption or title drags, its handle follows the pointer from where it started, since the
        // measured box restarts when the look changes. The logo's measured box tracks its cell.
        const measured = boxes[element];
        const box = dragging && element !== "logo" ? { ...drag.startBox, y: drag.startBox.y + (drag.value - drag.startValue) / 100 } : measured;
        if (!box) return null;
        return (
          <chakra.button
            key={element}
            type="button"
            aria-label={
              element === "logo"
                ? `Move the logo, now ${targets.logo?.position.replace("bot", "bottom").replace("-", " ")}: drag, or use the arrow keys`
                : `Move the ${LABEL[element]}, now at ${targets[element]?.positionY} % of the height: drag, or use the up and down arrow keys`
            }
            title="Drag to move"
            position="absolute"
            borderRadius="6px"
            bg="transparent"
            cursor={dragging ? "grabbing" : "grab"}
            touchAction="none"
            outline="1.5px dashed"
            outlineColor={dragging ? "accent.solid" : "transparent"}
            outlineOffset="2px"
            transition="outline-color 120ms ease"
            _hover={{ outlineColor: "accent.solid" }}
            _focusVisible={{ outlineColor: "accent.solid", outlineStyle: "solid" }}
            style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}
            onPointerDown={begin(element, box)}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={end}
            onKeyDown={nudge(element)}
          />
        );
      })}
    </>
  );
}
