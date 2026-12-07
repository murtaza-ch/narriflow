"use client";

/**
 * Media Overlays on the canvas, the editing half (asset library ticket 20; plan §5.4 "On the canvas"):
 * a hit area over every overlay on screen, and for the selected one a frame that turns with it, four
 * corner grips (uniform scale about the centre), a round rotate grip above the top edge, and a
 * floating Crop button that stays upright and inside the preview.
 *
 * - Pressing an overlay (or its "Missing file" placeholder) selects it; a press anywhere else on the
 *   video deselects it. The canvas owns every pointer surface over the painted layer, one overlay after
 *   another in document order: an overlay's hit area, then its recovery when the painter reports its
 *   file could not load ("Couldn't load this file" with "Try again" under it, the only copy of the note:
 *   the painter just dims the overlay). A later overlay therefore covers everything of an earlier one,
 *   its recovery included. "Try again" selects nothing and works read-only too (it changes no document). A
 *   read-only Studio still selects (the lane block highlights) but shows no grips and no Crop button.
 * - A gesture paints straight onto the painted wrappers (`data-media-overlay-id`, ticket 19), the hit
 *   area and the frame while the pointer moves, and commits once on release through ticket 18's
 *   command (one undo step). Each proposed pose goes through the shared `mediaOverlayGeometry`, so
 *   what is drawn while dragging is exactly what the committed plan draws. Escape, a cancelled or lost pointer, or a window blur drops it with no
 *   document change. The math is `media-overlay-gestures.ts`.
 * - Crop opens `MediaOverlayCropDialog` on the whole file at the playhead; Apply is one
 *   `cropMediaOverlay`. The dialog closes by itself if the overlay goes away. The file's URL is read
 *   on every render, so one that resolves, refreshes or fails while Crop is open reaches it.
 * - Arrow keys, Delete and Escape on a selected overlay are the Studio shell's shortcuts.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, chakra } from "@chakra-ui/react";
import {
  type CompositionMediaOverlayPlaceholder,
  type CompositionMediaOverlayVisualLayer,
  type MediaOverlayGeometry,
  mediaOverlayGeometry,
} from "@narriflow/composition-plan";
import type { StudioMediaOverlay } from "@narriflow/validators";
import { Crop } from "lucide-react";
import {
  type MediaOverlayPreviewBox,
  mediaOverlayMediaSec,
  mediaOverlayMediaUs,
  mediaOverlayPreviewBox,
  mediaOverlayPreviewSlices,
} from "./composition-preview-adapter";
import { type CropPicture, MediaOverlayCropDialog } from "./media-overlay-crop-dialog";
import type { CropRect } from "./media-overlay-crop-model";
import {
  type CanvasPoint,
  OVERLAY_CORNERS,
  type OverlayCorner,
  cornerCursor,
  cornerScaleOverlay,
  cropButtonPlacement,
  dragOverlay,
  overlayFrame,
  rotateOverlay,
} from "./media-overlay-gestures";
import { MEDIA_OVERLAY_COPY, type MediaOverlayFile, MediaOverlayRetryButton, PlaceholderFill } from "./media-overlay-layer";
import { PREVIEW_Z } from "./preview-stacking";
import { RotateHandle, SelectionFrame, SnapGuideLines } from "./selection-chrome";
import type { SnapGuide } from "./snap-guides";
import { useStudio } from "./studio-shell";
import { type MediaOverlayCommands, useMediaOverlayCommands } from "./use-media-overlay-commands";

export const MEDIA_OVERLAY_CANVAS_COPY = {
  crop: "Crop",
  select: "Select overlay",
  selected: "Overlay, selected. Arrow keys move it; Delete removes it",
  missing: "Overlay with a missing file",
} as const;

/** The commands the canvas uses; null in a read-only Studio. */
export type MediaOverlayCanvasCommands = Pick<MediaOverlayCommands, "move" | "scale" | "rotate" | "crop" | "endCoalesce">;

export interface MediaOverlayCanvasProps {
  readonly layers: readonly CompositionMediaOverlayVisualLayer[];
  readonly placeholders: readonly CompositionMediaOverlayPlaceholder[];
  readonly canvas: { readonly width: number; readonly height: number };
  /** Preview px per canvas px. */
  readonly scale: number;
  /** The composition clock, seconds. */
  readonly currentTime: number;
  readonly editedDurationSec: number;
  readonly fileFor: (sourceRef: string) => MediaOverlayFile | null;
  /** The document's overlays: a gesture starts from these values. */
  readonly overlays: readonly StudioMediaOverlay[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly commands: MediaOverlayCanvasCommands | null;
  /** Called as Crop opens (the Studio pauses playback). */
  readonly onOpenCrop?: () => void;
  /** Fetches a file's URL again after a failure (the painter's own resolver); "Try again" shows only when given. */
  readonly onRetryAccess?: (assetId: string) => void;
  /** Slice keys whose file the painter could not show (`useUnreachableOverlaySlices`): these get the recovery. */
  readonly unreachable?: ReadonlySet<string>;
}

const NOTHING_UNREACHABLE: ReadonlySet<string> = new Set();

/**
 * Which painted slices could not show their file: the painter reports them (`onUnreachableChange`) and
 * dims them; the canvas draws their note and "Try again" in its own pointer order.
 */
export function useUnreachableOverlaySlices() {
  const [unreachable, setUnreachable] = useState<ReadonlySet<string>>(NOTHING_UNREACHABLE);
  const report = useCallback((sliceKey: string, isUnreachable: boolean) => {
    setUnreachable((current) => {
      if (current.has(sliceKey) === isUnreachable) return current;
      const next = new Set(current);
      if (isUnreachable) next.add(sliceKey);
      else next.delete(sliceKey);
      return next;
    });
  }, []);
  return { unreachable, report } as const;
}

/** One overlay on screen now: a plan slice, or a placeholder slice (`layer` null: no Crop). */
interface OnScreen {
  readonly key: string;
  readonly overlayId: string;
  readonly geometry: MediaOverlayGeometry;
  readonly layer: CompositionMediaOverlayVisualLayer | null;
}

type GestureKind = "move" | "corner" | "rotate";

/** The document values a gesture proposes. */
interface Proposal {
  readonly centerXPct: number;
  readonly centerYPct: number;
  readonly scale: number;
  readonly rotationDeg: number;
}

type PreviewWrapper = MediaOverlayPreviewBox["wrapper"];

/** What Crop keeps while open: the overlay, its saved crop and the playhead it opened at. The file is read live. */
interface CropSession {
  readonly overlayId: string;
  readonly sourceRef: string;
  readonly kind: CropPicture["kind"];
  readonly initialCrop: CropRect;
  readonly source: { readonly width: number; readonly height: number };
  readonly mediaSec: number;
  readonly mediaUs: number;
}

/** Pointer travel (px) before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 3;
const CROP_BUTTON = { width: 72, height: 28 } as const;
const CROP_BUTTON_GAP_PX = 12;
/**
 * The hit areas' layer: the painted overlays' own level, mounted after them so it is on top. Over B-roll
 * and inserted scenes, under text, graphics and captions.
 */
const HIT_Z = PREVIEW_Z.mediaOverlay;
/** Snaps are on unless Alt is held. */
const snapsOn = (event: PointerEvent) => !event.altKey;

const guidesKey = (guides: readonly SnapGuide[]) => guides.map((guide) => `${guide.axis}${guide.position}`).join(",");

/** Writes a preview box onto a hit area or the frame, the way their React style does. */
function placeBox(element: HTMLElement | null, box: PreviewWrapper | undefined) {
  if (!element || !box) return;
  element.style.left = `${box.left}px`;
  element.style.top = `${box.top}px`;
  element.style.width = `${box.width}px`;
  element.style.height = `${box.height}px`;
  element.style.transform = box.rotationDeg === 0 ? "" : `rotate(${box.rotationDeg}deg)`;
}

export function MediaOverlayCanvas(props: MediaOverlayCanvasProps) {
  const { layers, placeholders, canvas, scale, currentTime, editedDurationSec, fileFor, overlays, selectedId, onSelect, commands, onOpenCrop, onRetryAccess } = props;
  const unreachable = props.unreachable ?? NOTHING_UNREACHABLE;
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const cropButtonRef = useRef<HTMLButtonElement>(null);
  const readoutRef = useRef<HTMLDivElement>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [session, setSession] = useState<CropSession | null>(null);

  const onScreen = useMemo<OnScreen[]>(() => {
    const { slices, placeholders: boxes } = mediaOverlayPreviewSlices({ layers, placeholders, timeSec: currentTime, editedDurationSec });
    return [
      ...slices.filter((slice) => slice.active).map((slice) => ({ key: slice.key, overlayId: slice.layer.overlayId, geometry: slice.layer.geometry, layer: slice.layer })),
      ...boxes.filter((box) => box.active).map((box) => ({ key: box.key, overlayId: box.overlayId, geometry: box.geometry, layer: null })),
    ];
  }, [layers, placeholders, currentTime, editedDurationSec]);
  const selected = onScreen.find((item) => item.overlayId === selectedId) ?? null;
  const writable = commands !== null;

  // Read through refs so a gesture in flight sees the latest without restarting.
  const latest = useRef({ overlays, commands, onSelect, scale, canvas });
  latest.current = { overlays, commands, onSelect, scale, canvas };
  // Every overlay's resting box as last rendered: an ending gesture puts its hit area and the frame
  // back from these, whichever overlay the frame shows by then.
  const restBoxes = useRef(new Map<string, PreviewWrapper>());
  restBoxes.current = new Map(onScreen.map((item) => [item.overlayId, mediaOverlayPreviewBox(item.geometry, scale).wrapper]));

  // A press anywhere else on the video (outside our hit areas and chrome) deselects.
  useEffect(() => {
    if (selectedId === null) return;
    const press = (event: PointerEvent) => {
      const target = event.target as Element | null;
      const stage = rootRef.current?.parentElement;
      if (!target || !stage?.contains(target)) return;
      if (target.closest("[data-media-overlay-hit], [data-media-overlay-retry], [data-media-overlay-chrome]")) return;
      latest.current.onSelect(null);
    };
    window.addEventListener("pointerdown", press, true);
    return () => window.removeEventListener("pointerdown", press, true);
  }, [selectedId]);

  // The gesture in progress: one at a time, owned by the pointer that started it, ending exactly once.
  const gestureRef = useRef<{ readonly id: string; readonly finish: (commit: boolean) => void } | null>(null);
  useEffect(() => () => gestureRef.current?.finish(false), []);
  useEffect(() => {
    const gesture = gestureRef.current;
    if (gesture && gesture.id !== selectedId) gesture.finish(false);
  }, [selectedId]);
  useEffect(() => {
    if (!writable) gestureRef.current?.finish(false);
  }, [writable]);

  const startGesture = useCallback(
    (event: React.PointerEvent<HTMLElement>, item: OnScreen, kind: GestureKind, corner?: OverlayCorner) => {
      const root = rootRef.current;
      if (!root || event.button !== 0) return;
      event.stopPropagation();
      const id = item.overlayId;
      const target = event.currentTarget;
      if (kind === "move") {
        // The overlay takes focus, so the Studio's arrow keys and Delete act on it.
        target.focus({ preventScroll: true });
        latest.current.onSelect(id);
      }
      const { commands: bound, overlays: current, scale: px, canvas: size } = latest.current;
      const overlay = current.find((candidate) => candidate.id === id);
      if (!bound || !overlay || gestureRef.current) return;
      event.preventDefault();
      const { pointerId } = event;
      try {
        target.setPointerCapture(pointerId);
      } catch {
        // No capture (the pointer is already gone): the window listeners still follow it.
      }

      const stage = root.parentElement ?? root;
      const rect = root.getBoundingClientRect();
      const toCanvas = (pointer: { clientX: number; clientY: number }): CanvasPoint => ({ x: (pointer.clientX - rect.left) / px, y: (pointer.clientY - rect.top) / px });
      const origin = toCanvas(event);
      const originClient = { x: event.clientX, y: event.clientY };
      const { geometry } = item;
      const frame = overlayFrame(geometry);
      const base = mediaOverlayPreviewBox(geometry, px).wrapper;
      const painted = [...stage.querySelectorAll<HTMLElement>("[data-media-overlay-id]")].filter((element) => element.dataset.mediaOverlayId === id);
      const paintedTransforms = painted.map((element) => element.style.transform);
      const hit = [...root.querySelectorAll<HTMLElement>("[data-media-overlay-hit]")].find((element) => element.dataset.mediaOverlayHit === id) ?? null;
      const retryFill = [...root.querySelectorAll<HTMLElement>("[data-media-overlay-retry]")].find((element) => element.dataset.mediaOverlayRetry === id) ?? null;

      // The box the committed plan will draw for these values: the shared geometry, never a magnified copy of the rounded start.
      const proposedBox = (next: Proposal): PreviewWrapper =>
        mediaOverlayPreviewBox(mediaOverlayGeometry({ canvas: size, source: geometry.source, crop: overlay.crop, ...next }), px).wrapper;
      const paint = (next: Proposal) => {
        const box = proposedBox(next);
        // The painted wrapper's picture scales with its window on each axis (the plan's media rect is
        // proportional to `size`), so one transform about the old centre lands it on the new box exactly.
        const dx = box.left + box.width / 2 - (base.left + base.width / 2);
        const dy = box.top + box.height / 2 - (base.top + base.height / 2);
        const transform = `translate(${dx}px, ${dy}px) rotate(${box.rotationDeg}deg) scale(${box.width / base.width}, ${box.height / base.height})`;
        for (const element of painted) element.style.transform = transform;
        placeBox(hit, box);
        placeBox(retryFill, box);
        placeBox(frameRef.current, box);
        if (cropButtonRef.current) cropButtonRef.current.style.visibility = "hidden";
      };
      const restore = () => {
        painted.forEach((element, index) => {
          element.style.transform = paintedTransforms[index] ?? "";
        });
        const rest = restBoxes.current;
        if (hit?.dataset.mediaOverlayHit === id) placeBox(hit, rest.get(id));
        if (retryFill?.dataset.mediaOverlayRetry === id) placeBox(retryFill, rest.get(id));
        // By now the frame may show another overlay (the selection changed): put back whichever it shows.
        const frameEl = frameRef.current;
        const frameId = frameEl?.dataset.mediaOverlayFrame;
        if (frameEl && frameId) placeBox(frameEl, rest.get(frameId));
        if (cropButtonRef.current) cropButtonRef.current.style.visibility = "";
        if (readoutRef.current) readoutRef.current.style.display = "none";
      };
      const at0: Proposal = { centerXPct: overlay.centerXPct, centerYPct: overlay.centerYPct, scale: overlay.scale, rotationDeg: overlay.rotationDeg };

      let moved = false;
      let shownGuides = "";
      let commit: (() => void) | null = null;
      const ours = (pointer: PointerEvent) => pointer.pointerId === pointerId;
      const move = (pointer: PointerEvent) => {
        if (!ours(pointer)) return;
        if (!moved && Math.hypot(pointer.clientX - originClient.x, pointer.clientY - originClient.y) < DRAG_THRESHOLD_PX) return;
        moved = true;
        const at = toCanvas(pointer);
        if (kind === "move") {
          const next = dragOverlay({ centerXPct: overlay.centerXPct, centerYPct: overlay.centerYPct, canvas: size }, { x: at.x - origin.x, y: at.y - origin.y }, snapsOn(pointer));
          paint({ ...at0, centerXPct: next.centerXPct, centerYPct: next.centerYPct });
          // Only a change of guides renders, never a pointer move.
          const key = guidesKey(next.guides);
          if (key !== shownGuides) {
            shownGuides = key;
            setGuides(next.guides);
          }
          commit = () => bound.move(id, { centerXPct: next.centerXPct, centerYPct: next.centerYPct }, "canvas");
        } else if (kind === "corner" && corner) {
          const value = cornerScaleOverlay({ scale: overlay.scale, center: frame.center, corner: frame.corners[corner] }, at);
          paint({ ...at0, scale: value });
          commit = () => bound.scale(id, value, "canvas");
        } else {
          const degrees = rotateOverlay(frame.center, at, { shift: pointer.shiftKey });
          paint({ ...at0, rotationDeg: degrees });
          const readout = readoutRef.current;
          if (readout) {
            readout.textContent = `${degrees}°`;
            readout.style.display = "block";
            readout.style.left = `${pointer.clientX - rect.left + 14}px`;
            readout.style.top = `${pointer.clientY - rect.top + 14}px`;
          }
          commit = () => bound.rotate(id, degrees, "canvas");
        }
      };
      const up = (pointer: PointerEvent) => {
        if (ours(pointer)) gesture.finish(true);
      };
      const drop = (pointer: PointerEvent) => {
        if (ours(pointer)) gesture.finish(false);
      };
      const blur = () => gesture.finish(false);
      const cancelOnEscape = (key: KeyboardEvent) => {
        if (key.key !== "Escape") return;
        // The Studio would deselect on this Escape; here it only cancels the drag.
        key.preventDefault();
        key.stopPropagation();
        gesture.finish(false);
      };
      const gesture = {
        id,
        finish(commitIt: boolean) {
          if (gestureRef.current !== gesture) return;
          gestureRef.current = null;
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", drop);
          window.removeEventListener("blur", blur);
          window.removeEventListener("keydown", cancelOnEscape, true);
          target.removeEventListener("lostpointercapture", drop);
          try {
            if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
          } catch {
            // Already released.
          }
          target.style.cursor = "";
          restore();
          if (shownGuides) setGuides([]);
          if (commitIt && moved && commit) {
            commit();
            bound.endCoalesce();
          }
        },
      };
      gestureRef.current = gesture;
      if (kind === "rotate") target.style.cursor = "grabbing";
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", drop);
      window.addEventListener("blur", blur);
      window.addEventListener("keydown", cancelOnEscape, true);
      // A release outside the preview, or a lost capture, still ends the gesture.
      target.addEventListener("lostpointercapture", drop);
    },
    [],
  );

  const resetRotation = (id: string) => {
    const overlay = overlays.find((candidate) => candidate.id === id);
    if (!commands || !overlay || overlay.rotationDeg === 0) return;
    commands.rotate(id, 0);
    commands.endCoalesce();
  };

  const openCrop = (item: OnScreen) => {
    const overlay = overlays.find((candidate) => candidate.id === item.overlayId);
    if (!commands || !item.layer || !overlay) return;
    onOpenCrop?.();
    setSession({
      overlayId: item.overlayId,
      sourceRef: item.layer.sourceRef,
      kind: item.layer.mediaKind,
      source: item.geometry.source,
      initialCrop: overlay.crop,
      mediaSec: mediaOverlayMediaSec(item.layer, currentTime),
      mediaUs: mediaOverlayMediaUs(item.layer, currentTime),
    });
  };

  // The overlay went away while Crop was open (undo, a remote change), or the Studio turned read-only: close it.
  const sessionAlive = session !== null && commands !== null && overlays.some((overlay) => overlay.id === session.overlayId);
  useEffect(() => {
    if (session && !sessionAlive) setSession(null);
  }, [session, sessionAlive]);
  // The file as it is now: a URL that resolves, refreshes or fails while Crop is open reaches the dialog.
  const sessionFile = session ? fileFor(session.sourceRef) : null;
  const cropPicture: CropPicture | null = session
    ? {
        kind: session.kind,
        source: session.source,
        url: sessionFile && !sessionFile.accessFailed ? sessionFile.url : null,
        thumbnailUrl: sessionFile?.thumbnailUrl ?? null,
        assetKey: sessionFile?.assetKey ?? session.sourceRef,
        accessFailed: sessionFile?.accessFailed ?? false,
        mediaSec: session.mediaSec,
        mediaUs: session.mediaUs,
      }
    : null;
  const retryCropFile = sessionFile && onRetryAccess ? () => onRetryAccess(sessionFile.assetId) : undefined;

  const previewSize = { width: canvas.width * scale, height: canvas.height * scale };
  const layerStyle = { position: "absolute", left: 0, top: 0, width: `${previewSize.width}px`, height: `${previewSize.height}px`, pointerEvents: "none" } as const;
  const selectedBox = selected ? mediaOverlayPreviewBox(selected.geometry, scale).wrapper : null;
  const cropPlace =
    selected && selected.layer && writable
      ? cropButtonPlacement({
          box: {
            left: selected.geometry.box.x * scale,
            top: selected.geometry.box.y * scale,
            width: selected.geometry.box.width * scale,
            height: selected.geometry.box.height * scale,
          },
          preview: previewSize,
          button: CROP_BUTTON,
          rotationDeg: selected.geometry.rotationDeg,
          gap: CROP_BUTTON_GAP_PX,
        })
      : null;

  return (
    <>
      <SnapGuideLines guides={guides} />
      <div ref={rootRef} data-media-overlay-canvas="" style={{ ...layerStyle, zIndex: HIT_Z }}>
        {/* Each overlay's pointer surfaces in document order (hit area, then its recovery): where overlays
            overlap, the later (drawn on top) takes the press, over every surface of the earlier one. */}
        {onScreen.map((item) => {
          const box = mediaOverlayPreviewBox(item.geometry, scale).wrapper;
          const isSelected = item.overlayId === selectedId;
          const placed = {
            left: `${box.left}px`,
            top: `${box.top}px`,
            width: `${box.width}px`,
            height: `${box.height}px`,
            transform: box.rotationDeg === 0 ? undefined : `rotate(${box.rotationDeg}deg)`,
            transformOrigin: "center",
          } as const;
          const recovering = item.layer !== null && unreachable.has(item.key);
          const file = item.layer && recovering ? fileFor(item.layer.sourceRef) : null;
          return (
            <Fragment key={item.key}>
              <Box
                data-media-overlay-hit={item.overlayId}
                role="button"
                tabIndex={0}
                aria-label={isSelected ? MEDIA_OVERLAY_CANVAS_COPY.selected : item.layer ? MEDIA_OVERLAY_CANVAS_COPY.select : MEDIA_OVERLAY_CANVAS_COPY.missing}
                aria-pressed={isSelected}
                position="absolute"
                pointerEvents="auto"
                cursor={writable ? "move" : "pointer"}
                outline="none"
                _focusVisible={{ boxShadow: "0 0 0 1.5px var(--chakra-colors-studio-border-focus)" }}
                style={{ ...placed, touchAction: "none" }}
                onPointerDown={(event) => startGesture(event, item, "move")}
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  onSelect(item.overlayId);
                }}
                onPointerEnter={() => setHoveredId(item.overlayId)}
                onPointerLeave={() => setHoveredId((current) => (current === item.overlayId ? null : current))}
              >
                <SelectionFrame selected={false} hovered={hoveredId === item.overlayId && !isSelected} />
              </Box>
              {recovering ? (
                // The one recovery layout, over the painter's dimmed overlay and clipped to its window as the
                // painter clips. Only the button takes the pointer; the rest of the box stays the hit area's.
                <Box
                  data-media-overlay-retry={item.overlayId}
                  position="absolute"
                  overflow="hidden"
                  pointerEvents="none"
                  style={placed}
                  onClick={(event) => event.stopPropagation()}
                >
                  <PlaceholderFill
                    fill={false}
                    action={file && onRetryAccess ? <MediaOverlayRetryButton onClick={() => onRetryAccess(file.assetId)} /> : undefined}
                  >
                    {MEDIA_OVERLAY_COPY.accessFailed}
                  </PlaceholderFill>
                </Box>
              ) : null}
            </Fragment>
          );
        })}
      </div>
      {selected && selectedBox ? (
        <div data-media-overlay-chrome="" style={{ ...layerStyle, zIndex: PREVIEW_Z.mediaOverlayFrame }}>
          {/* The frame turns with the overlay; only its grips take the pointer, so a press inside goes to the hit area. */}
          <Box
            ref={frameRef}
            data-media-overlay-frame={selected.overlayId}
            position="absolute"
            pointerEvents="none"
            style={{
              left: `${selectedBox.left}px`,
              top: `${selectedBox.top}px`,
              width: `${selectedBox.width}px`,
              height: `${selectedBox.height}px`,
              transform: selectedBox.rotationDeg === 0 ? undefined : `rotate(${selectedBox.rotationDeg}deg)`,
              transformOrigin: "center",
            }}
          >
            <SelectionFrame selected hovered={false} />
            {writable ? (
              <>
                {OVERLAY_CORNERS.map((corner) => (
                  <Box
                    key={corner}
                    data-media-overlay-grip={corner}
                    aria-hidden
                    position="absolute"
                    boxSize="20px"
                    display="flex"
                    alignItems="center"
                    justifyContent="center"
                    pointerEvents="auto"
                    cursor={cornerCursor(corner, selected.geometry.rotationDeg)}
                    style={{
                      left: corner === "nw" || corner === "sw" ? "0%" : "100%",
                      top: corner === "nw" || corner === "ne" ? "0%" : "100%",
                      transform: "translate(-50%, -50%)",
                      touchAction: "none",
                    }}
                    onPointerDown={(event) => startGesture(event, selected, "corner", corner)}
                  >
                    <Box boxSize="10px" borderRadius="full" bg="studio.fg" borderWidth="1.5px" borderColor="studio.accent" />
                  </Box>
                ))}
                <RotateHandle
                  onPointerDown={(event) => startGesture(event, selected, "rotate")}
                  onDoubleClick={() => resetRotation(selected.overlayId)}
                />
              </>
            ) : null}
          </Box>
          {cropPlace ? (
            <chakra.button
              ref={cropButtonRef}
              type="button"
              data-media-overlay-crop-button=""
              aria-label={MEDIA_OVERLAY_CANVAS_COPY.crop}
              position="absolute"
              display="flex"
              alignItems="center"
              justifyContent="center"
              gap="1.5"
              h={`${CROP_BUTTON.height}px`}
              w={`${CROP_BUTTON.width}px`}
              borderRadius="l2"
              bg="studio.surface"
              color="studio.fg"
              fontSize="12px"
              fontWeight="500"
              cursor="pointer"
              pointerEvents="auto"
              transition="background 120ms ease"
              _hover={{ bg: "studio.raised" }}
              _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
              style={{ left: `${cropPlace.left}px`, top: `${cropPlace.top}px` }}
              onClick={(event) => {
                event.stopPropagation();
                openCrop(selected);
              }}
            >
              <Crop size={14} aria-hidden />
              {MEDIA_OVERLAY_CANVAS_COPY.crop}
            </chakra.button>
          ) : null}
          {/* The angle while the rotate grip is dragged: placed and written by the gesture. */}
          <Box
            ref={readoutRef}
            data-media-overlay-angle=""
            aria-hidden
            position="absolute"
            display="none"
            px="1.5"
            py="0.5"
            borderRadius="6px"
            bg="studio.surface"
            color="studio.fg"
            fontSize="11px"
            fontVariantNumeric="tabular-nums"
            pointerEvents="none"
            whiteSpace="nowrap"
          />
        </div>
      ) : null}
      {session && sessionAlive && commands && cropPicture ? (
        <MediaOverlayCropDialog
          picture={cropPicture}
          {...(retryCropFile ? { onRetryAccess: retryCropFile } : {})}
          initialCrop={session.initialCrop}
          finalFocusEl={() => cropButtonRef.current}
          onClose={() => setSession(null)}
          onApply={(crop) => {
            commands.crop(session.overlayId, crop, { canvas, source: session.source });
            setSession(null);
          }}
        />
      ) : null}
    </>
  );
}

/** `MediaOverlayCanvas` wired to the Studio: the document's overlays, the selection and ticket 18's commands. */
export function StudioMediaOverlayCanvas(
  props: Omit<MediaOverlayCanvasProps, "overlays" | "selectedId" | "onSelect" | "commands" | "onOpenCrop">,
) {
  const { overlays, selectedId, select, commands } = useMediaOverlayCommands();
  const { isPlaying, togglePlay } = useStudio("isPlaying", "togglePlay");
  const pause = useCallback(() => {
    if (isPlaying) togglePlay();
  }, [isPlaying, togglePlay]);
  return <MediaOverlayCanvas {...props} overlays={overlays} selectedId={selectedId} onSelect={select} commands={commands} onOpenCrop={pause} />;
}
