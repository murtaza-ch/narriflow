"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { chakra } from "@chakra-ui/react";
import type { LogoPosition } from "@narriflow/validators";
import type { PreviewBoxes, PreviewElement } from "@/lib/brand-preview-collisions";
import type { FrameRect } from "@/lib/platform-safe-zones";
import { DragResizeHandles, SelectionFrame, SnapGuideLines } from "../../projects/[projectId]/clips/[clipId]/studio/_components/selection-chrome";
import { computeSnap, type SnapGuide } from "../../projects/[projectId]/clips/[clipId]/studio/_components/snap-guides";
import { cornerResizeTextLayer } from "../../projects/[projectId]/clips/[clipId]/studio/_components/text-layer-gestures";

/** Where captions sit and how big they are: the anchor in percent of the frame, the body size in export px. */
export interface CaptionGeometry {
  positionX: number;
  positionY: number;
  fontSize: number;
}

/** Where the title sits (its centre) and how big it is: wrap width in percent of the frame, size in export px. */
export interface TitleGeometry {
  positionX: number;
  positionY: number;
  widthPct: number;
  fontSize: number;
}

/** The logo's centre in percent of the frame. */
export interface LogoCenter {
  xPct: number;
  yPct: number;
}

/** Where the logo sits: a grid cell, or a free centre that overrides it; and its width in percent of the export. */
export interface LogoGeometry {
  position: LogoPosition;
  center: LogoCenter | null;
  scalePct: number;
}

/**
 * What the preview's gestures may change; each `move` takes the fields that changed. The logo saves to the
 * brand, so a gesture shows it through `preview` while it runs and commits once with `move` on release.
 */
export interface DragTargets {
  captions?: { geometry: CaptionGeometry; move: (patch: Partial<CaptionGeometry>) => void };
  title?: { geometry: TitleGeometry; move: (patch: Partial<TitleGeometry>) => void };
  logo?: { geometry: LogoGeometry; move: (patch: Partial<LogoGeometry>) => void; preview: (patch: Partial<LogoGeometry> | null) => void };
}

/** The caption body size range (the preset schema's). */
const CAPTION_FONT = { min: 16, max: 200 } as const;
/** The logo's width range in percent of the export (the logo schema's). */
const LOGO_SCALE = { min: 5, max: 40 } as const;
/** How much of an element stays inside the frame while it drags, in preview px, so it can always be grabbed again. */
const KEEP_PX = 24;

const NAME: Record<PreviewElement, string> = { captions: "Captions", title: "Title", logo: "Logo" };

interface Gesture {
  element: PreviewElement;
  kind: "move" | "resize";
  pointerId: number;
  startX: number;
  startY: number;
  /** The element's box when the gesture began, in fractions of the frame. */
  startBox: FrameRect;
  /** Pointer distance from the box's centre when a resize began, in client px. */
  startDistance: number;
  /** The box as drawn now: shifted by a move, scaled about its centre by a resize. */
  box: FrameRect;
  guides: SnapGuide[];
  /** The last change sent (or, for the logo, previewed), so a repeat of it is not sent again. */
  last: string;
  /** The logo's pending change, committed on release. */
  logoPatch: Partial<LogoGeometry> | null;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round2 = (value: number) => Math.round(value * 100) / 100;

/** Scales `box` by `factor` about the point `origin` of it (fractions of the box: 0 left/top, 1 right/bottom). */
function scaleBox(box: FrameRect, factor: number, origin: { x: number; y: number }): FrameRect {
  const ox = box.x + box.w * origin.x;
  const oy = box.y + box.h * origin.y;
  return { x: ox - box.w * factor * origin.x, y: oy - box.h * factor * origin.y, w: box.w * factor, h: box.h * factor };
}

/** The point of a logo that stays put while it resizes in a grid cell: the cell's corner, edge or centre. */
function cellOrigin(position: LogoPosition): { x: number; y: number } {
  const [vertical, horizontal] = position.split("-");
  return { x: horizontal === "left" ? 0 : horizontal === "right" ? 1 : 0.5, y: vertical === "top" ? 0 : vertical === "bot" ? 1 : 0.5 };
}

/**
 * Grab handles over the measured caption, title and logo boxes of the sample (fractions of `frameRef`'s 9:16
 * frame), working like the Studio canvas: each drags anywhere, snapping its anchor to the frame's centre and
 * thirds, and a corner grip resizes it (the caption size, the title's size and width together, the logo's
 * width). A drag keeps part of the element inside the frame so it can be grabbed again. With one focused, the
 * arrow keys move it and + and − resize it. Nothing stops an element in an unsafe place: the warnings say so.
 */
export function PreviewDragHandles({
  frameRef,
  boxes,
  targets,
  onGestureChange,
}: {
  frameRef: RefObject<HTMLDivElement | null>;
  boxes: PreviewBoxes;
  targets: DragTargets;
  /** Told when a gesture starts and ends, so the caller can hold its measurement steady meanwhile. */
  onGestureChange?: (active: boolean) => void;
}) {
  // The live gesture sits in a ref, updated as events arrive, so moves faster than React renders work from
  // the latest state; the state copy only draws the handle and the guides.
  const gesture = useRef<Gesture | null>(null);
  /** Each element's geometry when the gesture began; every move is measured from it. */
  const startGeometry = useRef<{ captions?: CaptionGeometry; title?: TitleGeometry; logo?: LogoGeometry }>({});
  const [view, setView] = useState<Gesture | null>(null);
  // As in the Studio: hovering shows a faint frame, selecting (a press or focus) a solid one with resize handles.
  const [selected, setSelected] = useState<PreviewElement | null>(null);
  const [hovered, setHovered] = useState<PreviewElement | null>(null);
  const reported = useRef(onGestureChange);
  reported.current = onGestureChange;

  const finish = (commit: boolean) => {
    const current = gesture.current;
    gesture.current = null;
    setView(null);
    if (current?.element === "logo") {
      targets.logo?.preview(null);
      if (commit && current.logoPatch) targets.logo?.move(current.logoPatch);
    }
    reported.current?.(false);
  };

  // A handle whose target goes away (a look starts saving, the logo is removed) ends its gesture unsaved.
  const active = view?.element;
  const available = active ? Boolean(targets[active]) : true;
  useEffect(() => {
    if (available || !gesture.current) return;
    gesture.current = null;
    setView(null);
    reported.current?.(false);
  }, [available]);

  // A press anywhere else, or Escape, drops the selection.
  useEffect(() => {
    if (!selected) return;
    const press = (event: globalThis.PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-preview-handle]")) setSelected(null);
    };
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setSelected(null);
    };
    document.addEventListener("pointerdown", press);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", press);
      document.removeEventListener("keydown", onEscape);
    };
  }, [selected]);
  // A selected element that can no longer move loses its selection.
  useEffect(() => {
    if (selected && !targets[selected]) setSelected(null);
  });

  const frameRect = () => frameRef.current?.getBoundingClientRect() ?? null;

  /**
   * A press on the element (a move) or on one of its handles (a resize). Both capture their own pointer, so its
   * moves, release and cancel come back here, and no other pointer can touch the gesture.
   */
  const begin = (element: PreviewElement, kind: Gesture["kind"], box: FrameRect) => (event: PointerEvent<HTMLElement>) => {
    // One gesture at a time: a second finger or button does not take over.
    if (event.button !== 0 || gesture.current) return;
    const rect = frameRect();
    if (!rect) return;
    event.stopPropagation();
    event.preventDefault();
    // The element takes focus for either gesture (a handle press too), so the keys edit what was just moved.
    const handle = event.currentTarget.closest<HTMLElement>("[data-preview-handle]");
    handle?.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    setSelected(element);
    const centre = { x: rect.left + (box.x + box.w / 2) * rect.width, y: rect.top + (box.y + box.h / 2) * rect.height };
    startGeometry.current = { captions: targets.captions?.geometry, title: targets.title?.geometry, logo: targets.logo?.geometry };
    gesture.current = {
      element,
      kind,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startBox: box,
      startDistance: Math.max(8, Math.hypot(event.clientX - centre.x, event.clientY - centre.y)),
      box,
      guides: [],
      last: "",
      logoPatch: null,
    };
    setView(gesture.current);
    reported.current?.(true);
  };

  /** Sends `patch` unless it repeats the last one; the logo previews it and keeps it for release. */
  const send = (element: PreviewElement, patch: Partial<CaptionGeometry & TitleGeometry & LogoGeometry>, next: Gesture) => {
    const signature = JSON.stringify(patch);
    if (signature === next.last) {
      gesture.current = next;
      return;
    }
    gesture.current = { ...next, last: signature, logoPatch: element === "logo" ? (patch as Partial<LogoGeometry>) : next.logoPatch };
    if (element === "captions") targets.captions?.move(patch);
    else if (element === "title") targets.title?.move(patch);
    else targets.logo?.preview(patch as Partial<LogoGeometry>);
  };

  const move = (event: PointerEvent<HTMLElement>) => {
    const current = gesture.current;
    if (!current || event.pointerId !== current.pointerId) return;
    const rect = frameRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const start = startGeometry.current;
    const { startBox } = current;

    if (current.kind === "resize") {
      // Resize by how much farther the pointer is from the box's centre than when it went down (the Studio's rule).
      const centre = { x: rect.left + (startBox.x + startBox.w / 2) * rect.width, y: rect.top + (startBox.y + startBox.h / 2) * rect.height };
      resize(Math.hypot(event.clientX - centre.x, event.clientY - centre.y) / current.startDistance);
      return;
    }
    // Part of the element stays inside the frame, whatever its alignment, so it can always be grabbed again.
    const keepX = Math.min(startBox.w, KEEP_PX / rect.width);
    const keepY = Math.min(startBox.h, KEEP_PX / rect.height);
    const dx = clamp((event.clientX - current.startX) / rect.width, keepX - startBox.x - startBox.w, 1 - keepX - startBox.x);
    const dy = clamp((event.clientY - current.startY) / rect.height, keepY - startBox.y - startBox.h, 1 - keepY - startBox.y);
    const anchor =
      current.element === "captions" && start.captions ? { x: start.captions.positionX, y: start.captions.positionY } :
      current.element === "title" && start.title ? { x: start.title.positionX, y: start.title.positionY } :
      current.element === "logo" && start.logo ? (start.logo.center ? { x: start.logo.center.xPct, y: start.logo.center.yPct } : { x: (startBox.x + startBox.w / 2) * 100, y: (startBox.y + startBox.h / 2) * 100 }) :
      null;
    if (!anchor) return;
    const snapped = computeSnap(anchor.x + dx * 100, anchor.y + dy * 100);
    const x = round2(clamp(snapped.x, 0, 100));
    const y = round2(clamp(snapped.y, 0, 100));
    const box = { ...startBox, x: startBox.x + (x - anchor.x) / 100, y: startBox.y + (y - anchor.y) / 100 };
    const next = { ...current, box, guides: snapped.guides };
    setView(next);
    send(current.element, current.element === "logo" ? { center: { xPct: x, yPct: y } } : { positionX: x, positionY: y }, next);
  };

  /** A resize by `factor` about the box's centre (the Studio handles measure it from the pointer's distance). */
  const resize = (factor: number) => {
    const current = gesture.current;
    if (!current || current.kind !== "resize") return;
    const start = startGeometry.current;
    const { startBox } = current;
    let applied = 1;
    let patch: Partial<CaptionGeometry & TitleGeometry & LogoGeometry> | null = null;
    if (current.element === "captions" && start.captions) {
      const fontSize = Math.round(clamp(start.captions.fontSize * factor, CAPTION_FONT.min, CAPTION_FONT.max));
      applied = fontSize / start.captions.fontSize;
      patch = { fontSize };
    } else if (current.element === "title" && start.title) {
      patch = cornerResizeTextLayer(start.title, factor);
      applied = (patch.fontSize ?? start.title.fontSize) / start.title.fontSize;
    } else if (current.element === "logo" && start.logo) {
      const scalePct = Math.round(clamp(start.logo.scalePct * factor, LOGO_SCALE.min, LOGO_SCALE.max));
      applied = scalePct / start.logo.scalePct;
      patch = { scalePct };
    }
    if (!patch) return;
    // A logo in a grid cell grows from that cell's corner or edge (its margin stays put); anything else from its centre.
    const logoCell = current.element === "logo" && !start.logo?.center ? start.logo?.position : null;
    const next = { ...current, box: scaleBox(startBox, applied, logoCell ? cellOrigin(logoCell) : { x: 0.5, y: 0.5 }) };
    setView(next);
    send(current.element, patch, next);
  };

  const end = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current && event.pointerId === gesture.current.pointerId) finish(event.type !== "pointercancel");
  };

  const keys = (element: PreviewElement) => (event: KeyboardEvent<HTMLElement>) => {
    // Only the selected element answers keys (Escape deselects); browser shortcuts (zoom, tab switching) pass through.
    if (selected !== element || event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? 5 : 1;
    const grow = event.key === "+" || event.key === "=" ? 1 : event.key === "-" || event.key === "_" ? -1 : 0;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    if (!grow && !dx && !dy) return;
    event.preventDefault();
    if (element === "logo") {
      const logo = targets.logo;
      const box = boxes.logo;
      if (!logo) return;
      if (grow) {
        logo.move({ scalePct: clamp(logo.geometry.scalePct + grow * step, LOGO_SCALE.min, LOGO_SCALE.max) });
        return;
      }
      const from = logo.geometry.center ?? (box ? { xPct: (box.x + box.w / 2) * 100, yPct: (box.y + box.h / 2) * 100 } : null);
      if (from) logo.move({ center: { xPct: round2(clamp(from.xPct + dx, 0, 100)), yPct: round2(clamp(from.yPct + dy, 0, 100)) } });
      return;
    }
    if (element === "captions") {
      const captions = targets.captions;
      if (!captions) return;
      const { positionX, positionY, fontSize } = captions.geometry;
      captions.move(grow ? { fontSize: clamp(fontSize + grow * step * 2, CAPTION_FONT.min, CAPTION_FONT.max) } : { positionX: clamp(positionX + dx, 0, 100), positionY: clamp(positionY + dy, 0, 100) });
      return;
    }
    const title = targets.title;
    if (!title) return;
    const { positionX, positionY, fontSize } = title.geometry;
    // A resize step of at least half a pixel of type, so the size never rounds back while the width grows.
    if (grow) title.move(cornerResizeTextLayer(title.geometry, (fontSize + grow * Math.max(0.5, step)) / fontSize));
    else title.move({ positionX: clamp(positionX + dx, 0, 100), positionY: clamp(positionY + dy, 0, 100) });
  };

  const describe = (element: PreviewElement) => {
    if (element === "logo") {
      const logo = targets.logo?.geometry;
      if (!logo) return NAME.logo;
      const at = logo.center ? `at ${Math.round(logo.center.xPct)} % across and ${Math.round(logo.center.yPct)} % down` : logo.position.replace("bot", "bottom").replace("-", " ");
      return `Logo, ${at}, ${logo.scalePct} % wide`;
    }
    const geometry = element === "captions" ? targets.captions?.geometry : targets.title?.geometry;
    return geometry ? `${NAME[element]} at ${Math.round(geometry.positionX)} % across and ${Math.round(geometry.positionY)} % down` : NAME[element];
  };

  return (
    <>
      <SnapGuideLines guides={view?.guides ?? []} />
      {(["captions", "title", "logo"] as const).map((element) => {
        if (!targets[element]) return null;
        const live = view?.element === element;
        const isSelected = selected === element || live;
        // While a gesture runs its box follows the pointer, since the measured box lags the change.
        const box = live ? view.box : boxes[element];
        if (!box) return null;
        return (
          <chakra.div
            key={element}
            role="group"
            aria-roledescription="movable item"
            tabIndex={0}
            aria-label={describe(element)}
            aria-description="Drag to move, drag a handle to resize. Arrow keys move it, plus and minus resize it."
            data-preview-handle={element}
            position="absolute"
            cursor={live && view.kind === "move" ? "grabbing" : "move"}
            touchAction="none"
            outline="none"
            style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}
            onPointerDown={begin(element, "move", box)}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={end}
            onPointerEnter={() => setHovered(element)}
            onPointerLeave={() => setHovered((current) => (current === element ? null : current))}
            onFocus={() => setSelected(element)}
            onKeyDown={keys(element)}
          >
            {/* The Studio's own frame and handles, so the brand preview behaves and looks the same. */}
            <SelectionFrame selected={isSelected} hovered={hovered === element} />
            {isSelected ? <DragResizeHandles onHandlePointerDown={begin(element, "resize", box)} /> : null}
          </chakra.div>
        );
      })}
    </>
  );
}
