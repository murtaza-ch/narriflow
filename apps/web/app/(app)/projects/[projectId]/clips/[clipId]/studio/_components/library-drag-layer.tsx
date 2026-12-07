"use client";

import { Clapperboard, Film, Image as ImageIcon, Music } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  type DropBand,
  type DropLane,
  type DropView,
  laneAccepts,
  type LibraryDragChip,
  libraryDragKind,
  registerLibraryDragChip,
  registerLibraryDropSurface,
  subscribeLibraryDrag,
  type TileKind,
} from "./library-drag";
import { useStudio } from "./studio-shell";
import type { LibraryRow } from "./tool-panels/library-panel-model";

/**
 * What a library tile drag shows (plan §5.4): the chip that follows the pointer (`LibraryDragChipLayer`, mounted by
 * the panel), and on the timeline the lane tints, the ghost block and the polite announcement (`LibraryDropLayer`,
 * mounted by the timeline through `useLibraryDropSurface`). Everything here is painted by direct DOM writes; React
 * renders it once. Plain elements throughout, so every ref attaches.
 */

const color = (token: string) => `var(--chakra-colors-studio-${token})`;
const mix = (token: string, percent: number) => `color-mix(in srgb, ${color(token)} ${percent}%, transparent)`;

/** The kind of tile being dragged; changes only when a drag starts or ends. */
export function useLibraryDragKind(): TileKind | null {
  return useSyncExternalStore(subscribeLibraryDrag, libraryDragKind, () => null);
}

// ─── The timeline side ──────────────────────────────────────────────────────

/** The timeline's drop lanes and scale, in the scrolled content's coordinates. */
export interface DropLayout {
  leftGutter: number;
  pxPerSec: number;
  /** The composition length the strip shows. */
  durationSec: number;
  /** The lanes' width in pixels (the clip's length at this zoom). */
  width: number;
  snapping: boolean;
  bands: readonly DropBand[];
}

export interface DropLayerHandle {
  paint: (view: DropView | null, layout: DropLayout) => void;
  announce: (message: string) => void;
}

const LANES: readonly DropLane[] = ["video", "scenes", "media", "music"];

/** Paints a drag's tints and ghost onto the layer's elements (exported for the tests). */
export function paintDropLayer(
  elements: { tints: Map<DropLane, HTMLElement>; ghost: HTMLElement; label: HTMLElement },
  view: DropView | null,
  layout: DropLayout,
): void {
  const ghostEndX = view?.ghost ? layout.leftGutter + view.ghost.endSec * layout.pxPerSec : 0;
  for (const lane of LANES) {
    const tint = elements.tints.get(lane);
    if (!tint) continue;
    const band = layout.bands.find((candidate) => candidate.lane === lane);
    if (!view || !band || !laneAccepts(view.tileKind, lane)) {
      tint.style.display = "none";
      tint.removeAttribute("data-active");
      continue;
    }
    const active = view.active === lane;
    tint.style.display = "block";
    tint.style.top = `${band.top}px`;
    tint.style.height = `${band.height}px`;
    tint.style.left = `${layout.leftGutter}px`;
    // The main track's ghost sits past the clip end: the tint reaches it.
    tint.style.width = `${Math.max(layout.width, ghostEndX - layout.leftGutter)}px`;
    tint.style.background = mix("accent", active ? 18 : 9);
    if (active) tint.setAttribute("data-active", "");
    else tint.removeAttribute("data-active");
  }

  const { ghost, label } = elements;
  const placed = view?.ghost ?? null;
  const band = placed && layout.bands.find((candidate) => candidate.lane === placed.lane);
  if (!view || !placed || !band) {
    ghost.style.display = "none";
    ghost.removeAttribute("data-tone");
    label.textContent = "";
    return;
  }
  ghost.style.display = "flex";
  ghost.style.top = `${band.top + 2}px`;
  ghost.style.height = `${Math.max(8, band.height - 4)}px`;
  ghost.style.left = `${layout.leftGutter + placed.startSec * layout.pxPerSec}px`;
  ghost.style.width = `${Math.max(6, (placed.endSec - placed.startSec) * layout.pxPerSec)}px`;
  ghost.style.background = view.ok ? mix("accent", 42) : mix("dangerBorder", 30);
  ghost.style.color = view.ok ? color("fg") : color("danger");
  ghost.setAttribute("data-tone", view.ok ? "ok" : "danger");
  ghost.setAttribute("data-lane", placed.lane);
  if (placed.replaceBlockId) ghost.setAttribute("data-replace", placed.replaceBlockId);
  else ghost.removeAttribute("data-replace");
  label.textContent = placed.label;
}

/** The tints, the ghost and the live region, inside the timeline's scrolled content. */
export function LibraryDropLayer({ handle }: { handle: RefObject<DropLayerHandle | null> }) {
  const tintRefs = useRef(new Map<DropLane, HTMLElement>());
  const ghostRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    handle.current = {
      paint: (view, layout) => {
        if (!ghostRef.current || !labelRef.current) return;
        paintDropLayer({ tints: tintRefs.current, ghost: ghostRef.current, label: labelRef.current }, view, layout);
      },
      announce: (message) => {
        const status = statusRef.current;
        if (!status) return;
        // Emptied first, so the same message twice is said twice.
        status.textContent = "";
        status.textContent = message;
      },
    };
    return () => {
      handle.current = null;
    };
  }, [handle]);

  return (
    <>
      {LANES.map((lane) => (
        <div
          key={lane}
          ref={(element) => {
            if (element) tintRefs.current.set(lane, element);
            else tintRefs.current.delete(lane);
          }}
          data-drop-tint={lane}
          aria-hidden="true"
          style={{ display: "none", position: "absolute", borderRadius: 8, pointerEvents: "none", zIndex: 12 }}
        />
      ))}
      <div
        ref={ghostRef}
        data-drop-ghost=""
        aria-hidden="true"
        style={{
          display: "none",
          position: "absolute",
          alignItems: "center",
          padding: "0 6px",
          borderRadius: 6,
          overflow: "hidden",
          pointerEvents: "none",
          zIndex: 13,
          fontSize: 11,
          fontWeight: 600,
          whiteSpace: "nowrap",
        }}
      >
        <span ref={labelRef} />
      </div>
      <div
        ref={statusRef}
        role="status"
        aria-live="polite"
        data-library-drop-status=""
        style={{ position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 }}
      />
    </>
  );
}

/**
 * Registers the timeline as the drop surface while it is mounted. `layout` is read at each pointer move, so the
 * timeline re-renders only when its own state changes, never per move. Returns the handle `LibraryDropLayer` fills.
 */
export function useLibraryDropSurface({
  stripRef,
  contentRef,
  layout,
}: {
  stripRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLElement | null>;
  layout: DropLayout;
}): RefObject<DropLayerHandle | null> {
  const { getEditorDocument, playbackClock, editedTimeMap } = useStudio("getEditorDocument", "playbackClock", "editedTimeMap");
  const layer = useRef<DropLayerHandle | null>(null);
  const latest = useRef({ layout, getEditorDocument, playbackClock, clipBaseDurationSec: editedTimeMap.editedDurationSec });
  latest.current = { layout, getEditorDocument, playbackClock, clipBaseDurationSec: editedTimeMap.editedDurationSec };

  useEffect(
    () =>
      registerLibraryDropSurface({
        measure: () => {
          const strip = stripRef.current;
          const content = contentRef.current;
          if (!strip || !content) return null;
          const { layout: now } = latest.current;
          const visible = strip.getBoundingClientRect();
          const origin = content.getBoundingClientRect();
          return {
            lanes: {
              left: visible.left,
              right: visible.right,
              top: visible.top,
              bottom: visible.bottom,
              bands: now.bands.map((band) => ({ lane: band.lane, top: origin.top + band.top, height: band.height })),
            },
            zoom: { timeZeroX: origin.left + now.leftGutter, pxPerSec: now.pxPerSec, durationSec: now.durationSec, snapping: now.snapping },
          };
        },
        getDocument: () => latest.current.getEditorDocument(),
        playheadSec: () => latest.current.playbackClock.getSnapshot(),
        clipBaseDurationSec: () => latest.current.clipBaseDurationSec,
        paint: (view) => layer.current?.paint(view, latest.current.layout),
        scrollBy: (dx) => {
          if (stripRef.current) stripRef.current.scrollLeft += dx;
        },
        reveal: (compositeSec) => {
          const strip = stripRef.current;
          if (!strip) return;
          const { leftGutter, pxPerSec } = latest.current.layout;
          const x = leftGutter + compositeSec * pxPerSec;
          if (x > strip.scrollLeft + strip.clientWidth - 24) strip.scrollLeft = x - strip.clientWidth + 48;
          else if (x < strip.scrollLeft + leftGutter) strip.scrollLeft = Math.max(0, x - leftGutter - 48);
        },
        announce: (message) => layer.current?.announce(message),
      }),
    [stripRef, contentRef],
  );
  return layer;
}

// ─── The panel side ─────────────────────────────────────────────────────────

const CHIP_OFFSET = { x: 14, y: 10 };
const RETURN_MS = 160;

/** The chip that follows the pointer while a tile is dragged: thumbnail or kind icon, then the file name. */
export function LibraryDragChipLayer() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => setTarget(document.body), []);
  const chipRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLImageElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  const iconRefs = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    if (!target) return;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const place = (x: number, y: number) => {
      const chip = chipRef.current;
      if (chip) chip.style.transform = `translate3d(${x + CHIP_OFFSET.x}px, ${y + CHIP_OFFSET.y}px, 0)`;
    };
    const handle: LibraryDragChip = {
      show: (tile: LibraryRow, x: number, y: number) => {
        const chip = chipRef.current;
        if (!chip) return;
        if (hideTimer !== null) clearTimeout(hideTimer);
        hideTimer = null;
        const icon = tile.kind === "audio" ? "audio" : tile.kind === "video" ? "video" : tile.contentType === "image/gif" ? "animated" : "image";
        const thumb = thumbRef.current;
        if (thumb) {
          thumb.style.display = tile.thumbnailUrl ? "block" : "none";
          if (tile.thumbnailUrl) thumb.src = tile.thumbnailUrl;
          else thumb.removeAttribute("src");
        }
        for (const [kind, element] of iconRefs.current) element.style.display = !tile.thumbnailUrl && kind === icon ? "flex" : "none";
        if (nameRef.current) nameRef.current.textContent = tile.title;
        chip.style.transition = "none";
        chip.style.opacity = "1";
        chip.style.display = "flex";
        chip.setAttribute("data-dragging", "");
        place(x, y);
      },
      move: (x, y, allowed) => {
        place(x, y);
        chipRef.current?.setAttribute("data-allowed", allowed ? "true" : "false");
      },
      hide: (home) => {
        const chip = chipRef.current;
        if (!chip) return;
        chip.removeAttribute("data-dragging");
        chip.removeAttribute("data-allowed");
        if (!home) {
          chip.style.display = "none";
          return;
        }
        // Back to the tile it came from, fading as it goes.
        chip.style.transition = `transform ${RETURN_MS}ms ease, opacity ${RETURN_MS}ms ease`;
        chip.style.transform = `translate3d(${home.left}px, ${home.top}px, 0)`;
        chip.style.opacity = "0";
        hideTimer = setTimeout(() => {
          hideTimer = null;
          chip.style.display = "none";
        }, RETURN_MS);
      },
    };
    const unregister = registerLibraryDragChip(handle);
    return () => {
      if (hideTimer !== null) clearTimeout(hideTimer);
      unregister();
    };
  }, [target]);

  if (!target) return null;
  const iconBox = { display: "none", alignItems: "center", justifyContent: "center", width: 28, height: 20, borderRadius: 4, flexShrink: 0, background: color("subtle"), color: color("fgMuted") } as const;
  const icons: [string, ReactNode][] = [
    ["image", <ImageIcon key="image" size={13} />],
    ["animated", <Clapperboard key="animated" size={13} />],
    ["video", <Film key="video" size={13} />],
    ["audio", <Music key="audio" size={13} />],
  ];
  return createPortal(
    <div
      ref={chipRef}
      data-library-drag-chip=""
      aria-hidden="true"
      style={{
        display: "none",
        position: "fixed",
        left: 0,
        top: 0,
        zIndex: 2000,
        alignItems: "center",
        gap: 8,
        maxWidth: 220,
        padding: "5px 10px 5px 5px",
        borderRadius: 8,
        background: color("raised"),
        color: color("fg"),
        fontSize: 12,
        fontWeight: 500,
        pointerEvents: "none",
        willChange: "transform",
      }}
    >
      <img ref={thumbRef} alt="" style={{ display: "none", width: 28, height: 20, borderRadius: 4, objectFit: "cover", flexShrink: 0 }} />
      {icons.map(([kind, icon]) => (
        <span
          key={kind}
          ref={(element) => {
            if (element) iconRefs.current.set(kind, element);
            else iconRefs.current.delete(kind);
          }}
          style={iconBox}
        >
          {icon}
        </span>
      ))}
      <span ref={nameRef} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} />
    </div>,
    target,
  );
}
