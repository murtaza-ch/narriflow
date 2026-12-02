"use client";

/**
 * Motion Graphics on the canvas (motion-graphics spec 2.9): the target's planned graphics painted by
 * the Scene painter from the playback clock (`motion-graphic-scene.ts`) and a hit area per graphic on
 * screen from its build's rest `box`. Hovering a graphic outlines it; the selected graphic stays
 * outlined. Pressing it on the canvas makes it active there: a selection frame with four corner grips
 * (uniform scale about its centre) and a floating toolbar (Duplicate, Delete). A graphic selected from
 * the timeline or the Graphics panel is only outlined until it is pressed on the canvas. A press
 * elsewhere on the video ends the active state and leaves the graphic outlined; a press on the background
 * around the video deselects it (`video-preview.tsx`), as losing the selection (Escape) does.
 *
 * While a gesture runs the graphic is drawn from a local draft (it moves on the frame it is dragged,
 * without a document change per pointer move); the gesture's end commits once. A graphic takes the
 * pointer only while the playhead is inside it and outside every inserted scene. The arrow keys,
 * Delete and Escape are the Studio's shortcuts (`motionGraphicKeyAction` in `studio-shell.tsx`).
 */

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Flex, Text, chakra } from "@chakra-ui/react";
import { Copy, Trash2 } from "lucide-react";
import type { SceneWindow } from "@narriflow/caption-scene";
import type { CompositionActiveRange, CompositionMotionGraphicVisualLayer } from "@narriflow/composition-plan";
import { type PricingTier, type StudioMotionGraphic, findMotionGraphicTemplate } from "@narriflow/validators";
import type { CaptionTimeSource } from "./caption-block-painter";
import { CaptionSceneLayers } from "./caption-scene-painter";
import { SnapGuideLines } from "./interactive-caption-overlay";
import { cornerScaleMotionGraphic, dragMotionGraphic, interactiveMotionGraphics } from "./motion-graphic-gestures";
import { type MotionGraphicProgramsLoader, type MotionGraphicSceneEntry, type MotionGraphicSceneStatus, motionGraphicSceneWindows, useMotionGraphicScene } from "./motion-graphic-scene";
import { PREVIEW_Z } from "./preview-stacking";
import type { SnapGuide } from "./snap-guides";
import { useStudio } from "./studio-shell";
import { StudioLockGem } from "./studio-lock-gem";
import { FloatingToolbar } from "./text-layer-canvas";
import { motionGraphicImageUrls } from "./motion-graphic-images";
import { useMotionGraphicCommands } from "./use-motion-graphic-commands";

/** What a canvas gesture changed. */
export type MotionGraphicGesturePatch = Partial<Pick<StudioMotionGraphic, "centerX" | "centerY" | "scale">>;
export type MotionGraphicGesture = "move" | "corner";

export interface MotionGraphicCanvasProps {
  readonly entries: readonly MotionGraphicSceneEntry[];
  /** The target's inserted scenes: nothing is drawn or pressable inside them. */
  readonly insertedWindows: readonly SceneWindow[];
  readonly canvas: { readonly width: number; readonly height: number };
  /** Display px per canvas px. */
  readonly scale: number;
  readonly timeSource: CaptionTimeSource;
  /** The time hit areas and the frame are shown for (seconds, the composition clock). */
  readonly timeSec: number;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  /** One call at the end of each gesture. */
  readonly onCommit: (id: string, patch: MotionGraphicGesturePatch, gesture: MotionGraphicGesture) => void;
  /** The floating toolbar's content for the selected graphic (positioned here). */
  readonly toolbar?: (graphic: StudioMotionGraphic) => ReactNode;
  /** The element the toolbar stays inside (the preview area); the viewport when absent. */
  readonly toolbarBoundsRef?: React.RefObject<HTMLElement | null>;
  /** Stacking: the painted graphics and their hit areas, and the selected graphic's frame above other canvas objects. */
  readonly zIndex?: { readonly paint: number; readonly frame: number };
  /** Where the family programs come from (the page's lazy loader when absent). */
  readonly loader?: MotionGraphicProgramsLoader;
  /** Picture URLs of the uploads in image slots, by `id:fingerprint`. */
  readonly imageUrls?: ReadonlyMap<string, string>;
}

interface Draft {
  readonly id: string;
  readonly patch: MotionGraphicGesturePatch;
}

const CORNERS = [
  { id: "nw", cursor: "nwse-resize", left: "0%", top: "0%", label: "top left" },
  { id: "ne", cursor: "nesw-resize", left: "100%", top: "0%", label: "top right" },
  { id: "se", cursor: "nwse-resize", left: "100%", top: "100%", label: "bottom right" },
  { id: "sw", cursor: "nesw-resize", left: "0%", top: "100%", label: "bottom left" },
] as const;

/** The graphic's name in labels: its template's, or a generic one for a template that left the catalogue. */
function motionGraphicName(graphic: Pick<StudioMotionGraphic, "templateId">): string {
  return findMotionGraphicTemplate(graphic.templateId)?.name ?? "Motion graphic";
}

export function MotionGraphicCanvas({ entries, insertedWindows, canvas, scale, timeSource, timeSec, selectedId, onSelect, onCommit, toolbar, toolbarBoundsRef, zIndex = { paint: PREVIEW_Z.motionGraphic, frame: PREVIEW_Z.motionGraphicFrame }, loader, imageUrls }: MotionGraphicCanvasProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  // The graphic pressed on the canvas: only it shows the grips and the toolbar. Local to the canvas, not the document.
  const [activeId, setActiveId] = useState<string | null>(null);
  const frameRef = useRef<HTMLDivElement>(null);

  const drawn = useMemo(
    () => (draft ? entries.map((entry) => (entry.graphic.id === draft.id ? { ...entry, graphic: { ...entry.graphic, ...draft.patch } } : entry)) : entries),
    [entries, draft],
  );
  const { status, built, retry } = useMotionGraphicScene(drawn, canvas, insertedWindows, loader);
  const hits = built ? interactiveMotionGraphics(drawn, built.boxes, timeSec * 1000, insertedWindows) : [];
  const selected = hits.find((hit) => hit.entry.graphic.id === selectedId) ?? null;
  const active = selected && activeId === selectedId ? selected : null;

  // Another selection (or none) ends the active state: a graphic selected elsewhere is only outlined.
  const lastSelectedId = useRef(selectedId);
  useEffect(() => {
    if (lastSelectedId.current === selectedId) return;
    lastSelectedId.current = selectedId;
    setActiveId((current) => (current === selectedId ? current : null));
  }, [selectedId]);
  // A press elsewhere on the video ends it too (the toolbar is portalled outside the preview, so its buttons keep it).
  useEffect(() => {
    if (activeId === null) return;
    const press = (event: PointerEvent) => {
      const target = event.target as Node | null;
      const bounds = toolbarBoundsRef?.current ?? null;
      if (!target || !bounds?.contains(target)) return;
      if (rootRef.current?.contains(target) || frameRef.current?.contains(target)) return;
      setActiveId(null);
    };
    window.addEventListener("pointerdown", press, true);
    return () => window.removeEventListener("pointerdown", press, true);
  }, [activeId, toolbarBoundsRef]);

  // The gesture in progress: one at a time, owned by the pointer that started it. It ends exactly once:
  // a release commits it; a cancel, lost capture, window blur, unmount or another selection drops it.
  const gestureRef = useRef<{ readonly id: string; readonly finish: (commit: boolean) => void } | null>(null);
  useEffect(() => () => gestureRef.current?.finish(false), []);
  useEffect(() => {
    const gesture = gestureRef.current;
    if (gesture && gesture.id !== selectedId) gesture.finish(false);
  }, [selectedId]);

  // A gesture: pointer down on a hit area or a grip, captured by it, followed on the window until it ends.
  const startGesture = useCallback(
    (event: React.PointerEvent<HTMLElement>, entry: MotionGraphicSceneEntry, kind: MotionGraphicGesture) => {
      const root = rootRef.current;
      if (!root || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      // A second finger or button never takes over (or ends) the gesture in progress.
      if (gestureRef.current) return;
      const { graphic } = entry;
      const { pointerId } = event;
      const target = event.currentTarget;
      // Preventing the pointer's default also stops the focus a press gives: focus the hit area, so a
      // field that had focus no longer takes the arrow keys meant for the graphic.
      if (kind === "move") target.focus({ preventScroll: true });
      try {
        target.setPointerCapture(pointerId);
      } catch {
        // No capture (the pointer is already gone): the window listeners still follow it.
      }
      const rect = root.getBoundingClientRect();
      const widthPx = canvas.width * scale;
      const heightPx = canvas.height * scale;
      const start = { centerX: graphic.centerX, centerY: graphic.centerY, scale: graphic.scale };
      const centre = { x: rect.left + (start.centerX / 100) * widthPx, y: rect.top + (start.centerY / 100) * heightPx };
      const startDistance = Math.max(1, Math.hypot(event.clientX - centre.x, event.clientY - centre.y));
      const origin = { x: event.clientX, y: event.clientY };
      let moved = false;
      let latest: MotionGraphicGesturePatch | null = null;
      const ours = (pointer: PointerEvent) => pointer.pointerId === pointerId;
      const move = (pointer: PointerEvent) => {
        if (!ours(pointer)) return;
        if (!moved && Math.hypot(pointer.clientX - origin.x, pointer.clientY - origin.y) < 3) return;
        moved = true;
        if (kind === "move") {
          const next = dragMotionGraphic(start, ((pointer.clientX - origin.x) / widthPx) * 100, ((pointer.clientY - origin.y) / heightPx) * 100);
          latest = { centerX: next.centerX, centerY: next.centerY };
          setGuides(next.guides);
        } else {
          latest = { scale: cornerScaleMotionGraphic(start.scale, Math.hypot(pointer.clientX - centre.x, pointer.clientY - centre.y) / startDistance) };
        }
        setDraft({ id: graphic.id, patch: latest });
      };
      const up = (pointer: PointerEvent) => {
        if (ours(pointer)) gesture.finish(true);
      };
      const drop = (pointer: PointerEvent) => {
        if (ours(pointer)) gesture.finish(false);
      };
      const blur = () => gesture.finish(false);
      const gesture = {
        id: graphic.id,
        finish(commit: boolean) {
          if (gestureRef.current !== gesture) return;
          gestureRef.current = null;
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", drop);
          window.removeEventListener("blur", blur);
          target.removeEventListener("lostpointercapture", drop);
          try {
            if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
          } catch {
            // Already released.
          }
          setGuides([]);
          setDraft(null);
          if (commit && moved && latest) onCommit(graphic.id, latest, kind);
        },
      };
      gestureRef.current = gesture;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", drop);
      window.addEventListener("blur", blur);
      target.addEventListener("lostpointercapture", drop);
      setActiveId(graphic.id);
      onSelect(graphic.id);
    },
    [canvas.width, canvas.height, scale, onSelect, onCommit],
  );

  if (!built) return <MotionGraphicStatus status={status} onRetry={retry} />;
  const place = (box: { x1: number; y1: number; x2: number; y2: number }) => ({
    left: `${box.x1 * scale}px`,
    top: `${box.y1 * scale}px`,
    width: `${(box.x2 - box.x1) * scale}px`,
    height: `${(box.y2 - box.y1) * scale}px`,
  });
  const layerStyle = { position: "absolute", left: 0, top: 0, width: `${canvas.width * scale}px`, height: `${canvas.height * scale}px`, pointerEvents: "none" } as const;

  return (
    <>
      <SnapGuideLines guides={guides} />
      <div ref={rootRef} data-motion-graphic-layer="" style={{ ...layerStyle, zIndex: zIndex.paint }}>
        <CaptionSceneLayers built={built.built} canvas={canvas} scale={scale} timeSource={timeSource} {...(imageUrls ? { imageUrls } : {})} />
        {/* Hit areas in document order: where graphics overlap, the later (drawn on top) takes the press. */}
        {hits.map(({ entry, box }) => {
          const { graphic } = entry;
          const isSelected = graphic.id === selectedId;
          const isActive = isSelected && active !== null;
          const outlined = !isActive && (isSelected || hoveredId === graphic.id);
          const name = motionGraphicName(graphic);
          return (
            <Box
              key={entry.key}
              data-motion-graphic-hit={graphic.id}
              role="button"
              tabIndex={0}
              aria-label={isSelected ? `${name}, selected. Arrow keys move it; Delete removes it` : `Select ${name}`}
              aria-pressed={isSelected}
              position="absolute"
              style={{ ...place(box), touchAction: "none" }}
              pointerEvents="auto"
              cursor={isActive ? "move" : "pointer"}
              outline="none"
              _focusVisible={{ boxShadow: "0 0 0 1.5px var(--chakra-colors-studio-border-focus)", borderRadius: "4px" }}
              onPointerDown={(event) => startGesture(event, entry, "move")}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  // The Studio's shortcuts listen on the window: Space here selects, it does not play.
                  event.preventDefault();
                  event.stopPropagation();
                  setActiveId(graphic.id);
                  onSelect(graphic.id);
                }
              }}
              onPointerEnter={() => setHoveredId(graphic.id)}
              onPointerLeave={() => setHoveredId((current) => (current === graphic.id ? null : current))}
            >
              {outlined ? (
                <Box
                  data-motion-graphic-outline={graphic.id}
                  position="absolute"
                  inset="-2px"
                  borderRadius="4px"
                  boxShadow="0 0 0 1px var(--chakra-colors-studio-accent)"
                  opacity={isSelected ? 1 : 0.6}
                  pointerEvents="none"
                />
              ) : null}
            </Box>
          );
        })}
      </div>
      {active ? (
        <div ref={frameRef} style={{ ...layerStyle, zIndex: zIndex.frame }}>
          {/* Not a pointer target itself: only the grips are, so a press inside goes to the hit areas below. */}
          <Box position="absolute" style={place(active.box)} pointerEvents="none" data-motion-graphic-frame={active.entry.graphic.id}>
            <Box position="absolute" inset="-2px" borderRadius="3px" boxShadow="0 0 0 1.5px var(--chakra-colors-studio-accent)" pointerEvents="none" aria-hidden />
            {CORNERS.map((corner) => (
              <Box
                key={corner.id}
                role="presentation"
                aria-label={`Resize from the ${corner.label} corner`}
                data-motion-graphic-grip={corner.id}
                position="absolute"
                boxSize="20px"
                display="flex"
                alignItems="center"
                justifyContent="center"
                cursor={corner.cursor}
                pointerEvents="auto"
                style={{ left: corner.left, top: corner.top, transform: "translate(-50%, -50%)", touchAction: "none" }}
                onPointerDown={(event) => startGesture(event, active.entry, "corner")}
              >
                <Box boxSize="10px" borderRadius="full" bg="studio.fg" boxShadow="0 0 0 1.5px var(--chakra-colors-studio-accent)" />
              </Box>
            ))}
          </Box>
          {toolbar && !draft ? (
            <FloatingToolbar
              rootRef={rootRef}
              boundsRef={toolbarBoundsRef}
              label="Motion graphic"
              frame={{ left: active.box.x1 * scale, top: active.box.y1 * scale, right: active.box.x2 * scale, bottom: active.box.y2 * scale }}
            >
              {() => toolbar(active.entry.graphic)}
            </FloatingToolbar>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/**
 * The graphics' state while they are not drawn: a quiet note while the programs download (shown only
 * if it takes a moment), and when the download failed a notice with Try again, so a clip never
 * looks as if its graphics were gone. The export is not affected.
 */
function MotionGraphicStatus({ status, onRetry }: { status: MotionGraphicSceneStatus; onRetry: () => void }) {
  if (status === "ready") return null;
  const failed = status === "failed";
  return (
    <Flex
      position="absolute"
      bottom="8px"
      left="50%"
      transform="translateX(-50%)"
      zIndex={PREVIEW_Z.status}
      align="center"
      gap="2"
      px="10px"
      py="6px"
      bg="studio.surface/92"
      borderRadius="10px"
      color="studio.fgMuted"
      fontSize="12px"
      whiteSpace="nowrap"
      role={failed ? "alert" : "status"}
      aria-live="polite"
      data-motion-graphic-status={status}
      // A slow download says so after a moment; a quick one never flashes the note.
      css={failed ? undefined : { animation: "mgStatusIn 160ms ease 600ms both", "@keyframes mgStatusIn": { from: { opacity: 0 }, to: { opacity: 1 } } }}
    >
      <Text>{failed ? "Couldn't load the motion graphics preview. The export still includes them." : "Loading motion graphics…"}</Text>
      {failed ? (
        <chakra.button type="button" h="24px" px="2" display="flex" alignItems="center" borderRadius="6px" bg="studio.raised" color="studio.fg" fontWeight="500" cursor="pointer" _hover={{ bg: "studio.borderStrong" }} onClick={onRetry}>
          Try again
        </chakra.button>
      ) : null}
    </Flex>
  );
}

const toolbarButton = {
  as: "button",
  type: "button",
  h: "32px",
  px: "2.5",
  gap: "1.5",
  align: "center",
  borderRadius: "8px",
  color: "studio.fgMuted",
  cursor: "pointer",
  transition: "background 120ms ease, color 120ms ease",
  _hover: { bg: "studio.raised", color: "studio.fg" },
  _focusVisible: { outline: "none", boxShadow: "0 0 0 1.5px var(--chakra-colors-studio-border-focus)" },
} as const;

/** The selected graphic's floating toolbar: Duplicate (opens the upgrade on a plan without graphics) and Delete. */
export function MotionGraphicToolbar({ onDuplicate, onDelete, duplicateLockTier = null }: { onDuplicate: () => void; onDelete: () => void; duplicateLockTier?: PricingTier | null }) {
  return (
    <Flex align="center" gap="0.5" p="1" bg="studio.surface" borderRadius="12px" color="studio.fg">
      <Flex {...toolbarButton} aria-haspopup={duplicateLockTier ? "dialog" : undefined} onClick={onDuplicate}>
        <Copy size={15} />
        <Text fontSize="13px">Duplicate</Text>
        {duplicateLockTier ? <StudioLockGem tier={duplicateLockTier} size={12} /> : null}
      </Flex>
      <Flex {...toolbarButton} onClick={onDelete}>
        <Trash2 size={15} />
        <Text fontSize="13px">Delete</Text>
      </Flex>
    </Flex>
  );
}

/**
 * The Studio's Motion Graphics on the preview: `MotionGraphicCanvas` wired to the editor document.
 * A canvas gesture is one undo step (one write with a coalesce key, then `endCoalesce`).
 */
export function StudioMotionGraphics({
  layers,
  insertedScenes,
  canvas,
  scale,
  currentTime,
  boundsRef,
}: {
  /** The target's motion graphic layers from the composition plan (their clamped active ranges). */
  layers: readonly CompositionMotionGraphicVisualLayer[];
  /** The target's inserted scenes (`insertedSceneRanges`), where graphics are cut. */
  insertedScenes: readonly CompositionActiveRange[];
  canvas: { width: number; height: number };
  /** Display px per canvas px. */
  scale: number;
  /** The playhead, the composition clock. */
  currentTime: number;
  /** The preview area the toolbar stays inside. */
  boundsRef: React.RefObject<HTMLElement | null>;
}) {
  const { playbackClock, visualAssets } = useStudio("playbackClock", "visualAssets");
  const { selectedId, select, update, endCoalesce, duplicate, remove, locked, upgradePrompt } = useMotionGraphicCommands();
  // The plan keeps only uploads the Studio can show (`motionGraphicImageAvailability`); these are their pictures.
  const imageUrls = useMemo(() => motionGraphicImageUrls(visualAssets), [visualAssets]);
  const entries = useMemo(
    () => layers.map((layer) => ({ key: layer.id, graphic: layer.value, window: { fromMs: Math.round(layer.activeRange.startSec * 1000), toMs: Math.round(layer.activeRange.endSec * 1000) } })),
    [layers],
  );
  const insertedWindows = useMemo(() => motionGraphicSceneWindows(insertedScenes), [insertedScenes]);
  const commit = useCallback(
    (id: string, patch: MotionGraphicGesturePatch, gesture: MotionGraphicGesture) => {
      update(id, patch, `canvas-${gesture}`);
      endCoalesce();
    },
    [update, endCoalesce],
  );

  return (
    <MotionGraphicCanvas
      entries={entries}
      insertedWindows={insertedWindows}
      canvas={canvas}
      scale={scale}
      timeSource={playbackClock}
      imageUrls={imageUrls}
      timeSec={currentTime}
      selectedId={selectedId}
      onSelect={select}
      onCommit={commit}
      toolbarBoundsRef={boundsRef}
      toolbar={(graphic) => (
        <MotionGraphicToolbar
          onDuplicate={() => void duplicate(graphic.id)}
          onDelete={() => remove(graphic.id)}
          duplicateLockTier={locked ? (upgradePrompt?.tier ?? null) : null}
        />
      )}
    />
  );
}
