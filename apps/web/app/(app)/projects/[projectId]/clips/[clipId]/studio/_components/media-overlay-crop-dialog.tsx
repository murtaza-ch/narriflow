"use client";

/**
 * The Crop dialog of a Media Overlay (plan §5.4 "Crop"; OpusClip's crop mode is the reference): the
 * whole picture, unrotated, with a crop box that has four round corner handles and four pill edge
 * handles and can be dragged by its inside. Outside the box the picture is dimmed. "Aspect ratio"
 * fits the largest box of a ratio and locks the handles to it; Custom frees them. Reset returns the
 * box to the whole picture without saving; Apply hands back the box once; Close, Escape or a click
 * outside discards.
 *
 * A drag paints the box straight onto its element and commits once on release (no React render per
 * pointer move). From the keyboard, arrows on the box move it and arrows on a focused edge or corner
 * handle resize from there, through the same model (aspect lock, minimum, bounds). The dialog keeps
 * its keys from the Studio's shortcuts underneath. Mount it only while it is open.
 */

import { type CSSProperties, type PointerEvent as ReactPointerEvent, useMemo, useRef, useState } from "react";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { Box, Dialog, Flex, Portal, Select, Text, createListCollection } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { X } from "lucide-react";
import { AnimatedImageCanvas } from "@/lib/animated-image/animated-image-canvas";
import { MEDIA_OVERLAY_COPY } from "./media-overlay-layer";
import {
  type AspectPreset,
  CROP_HANDLES,
  CROP_PRESETS,
  type CropHandle,
  type CropPresetChoice,
  type CropRect,
  type PictureSize,
  WHOLE_PICTURE,
  availableAspects,
  fitAspect,
  matchingPreset,
  moveCrop,
  presetRatio,
  resizeCrop,
  sameCrop,
  unavailableAspectHint,
} from "./media-overlay-crop-model";

export const MEDIA_OVERLAY_CROP_COPY = {
  title: "Crop",
  aspect: "Aspect ratio",
  reset: "Reset",
  apply: "Apply",
  close: "Close crop",
  box: "Crop area. Arrow keys move it.",
  handle: {
    nw: "Resize from the top-left corner. Arrow keys resize.",
    n: "Resize from the top edge. Arrow keys resize.",
    ne: "Resize from the top-right corner. Arrow keys resize.",
    e: "Resize from the right edge. Arrow keys resize.",
    se: "Resize from the bottom-right corner. Arrow keys resize.",
    s: "Resize from the bottom edge. Arrow keys resize.",
    sw: "Resize from the bottom-left corner. Arrow keys resize.",
    w: "Resize from the left edge. Arrow keys resize.",
  } satisfies Record<CropHandle, string>,
  previewUnavailable: "Preview unavailable in this browser.",
} as const;

/** What the dialog shows: the overlay's whole file at the playhead. */
export interface CropPicture {
  readonly kind: "image" | "animated-image" | "video";
  /** The displayed (upright, square-pixel) size, the plan's `geometry.source`. */
  readonly source: PictureSize;
  /** Null while the URL is being resolved (the thumbnail shows) or after it failed. */
  readonly url: string | null;
  /** The URL could not be fetched (ticket 18's resolver): "Couldn't load this file". */
  readonly accessFailed: boolean;
  readonly thumbnailUrl: string | null;
  /** `<assetId>:<fingerprint>`, for the animated player. */
  readonly assetKey: string;
  /** A video's media time at the playhead. */
  readonly mediaSec: number;
  /** An animated image's media time at the playhead, integer microseconds. */
  readonly mediaUs: number;
}

export interface MediaOverlayCropDialogProps {
  readonly picture: CropPicture;
  /** The overlay's saved crop. */
  readonly initialCrop: CropRect;
  /** Called once with a changed box; an unchanged box only closes. */
  readonly onApply: (crop: CropRect) => void;
  readonly onClose: () => void;
  /** Where focus returns on close (the canvas's Crop button). */
  readonly finalFocusEl?: () => HTMLElement | null;
  /** Fetches the file's URL again after a failure; "Try again" shows only when given. */
  readonly onRetryAccess?: () => void;
}

const HANDLE_PLACEMENT: Record<CropHandle, { left: string; top: string; cursor: string; pill: "x" | "y" | null }> = {
  nw: { left: "0%", top: "0%", cursor: "nwse-resize", pill: null },
  n: { left: "50%", top: "0%", cursor: "ns-resize", pill: "x" },
  ne: { left: "100%", top: "0%", cursor: "nesw-resize", pill: null },
  e: { left: "100%", top: "50%", cursor: "ew-resize", pill: "y" },
  se: { left: "100%", top: "100%", cursor: "nwse-resize", pill: null },
  s: { left: "50%", top: "100%", cursor: "ns-resize", pill: "x" },
  sw: { left: "0%", top: "100%", cursor: "nesw-resize", pill: null },
  w: { left: "0%", top: "50%", cursor: "ew-resize", pill: "y" },
};

/** One arrow key moves the box, or a handle, by 1% of the picture. */
const KEY_STEP = 0.01;
const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** The picture's stage is at most this tall; a wide picture takes the dialog's width. */
const STAGE_MAX_HEIGHT = "min(56vh, 460px)";

const percent = (value: number) => `${value * 100}%`;

function boxStyle(rect: CropRect): CSSProperties {
  return { left: percent(rect.x), top: percent(rect.y), width: percent(rect.width), height: percent(rect.height) };
}

/** Writes a box straight onto its element, the way React's style would. */
function paintBox(element: HTMLElement | null, rect: CropRect) {
  if (!element) return;
  const style = boxStyle(rect);
  element.style.left = String(style.left);
  element.style.top = String(style.top);
  element.style.width = String(style.width);
  element.style.height = String(style.height);
}

type Drag = {
  readonly pointerId: number;
  readonly target: "move" | CropHandle;
  readonly origin: { readonly x: number; readonly y: number };
  readonly stage: { readonly width: number; readonly height: number };
  readonly start: CropRect;
  latest: CropRect;
};

export function MediaOverlayCropDialog({ picture, initialCrop, onApply, onClose, finalFocusEl, onRetryAccess }: MediaOverlayCropDialogProps) {
  const { source } = picture;
  const [rect, setRect] = useState<CropRect>(initialCrop);
  const [preset, setPreset] = useState<CropPresetChoice>(() => matchingPreset(initialCrop, source));
  const aspects = useMemo(() => availableAspects(source), [source]);
  const lock = preset === "custom" ? null : presetRatio(preset, source);
  const stageRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  const collection = useMemo(
    () =>
      createListCollection({
        items: CROP_PRESETS.map((entry) => {
          const availability = entry.id === "custom" ? null : aspects.find((candidate) => candidate.preset === entry.id);
          const hint = availability && !availability.available && availability.reason ? unavailableAspectHint(entry.id as AspectPreset, availability.reason) : null;
          return { value: entry.id, label: entry.label, disabled: hint !== null, hint };
        }),
        isItemDisabled: (item) => item.disabled,
      }),
    [aspects],
  );

  const choose = (next: CropPresetChoice) => {
    if (next === preset) return;
    if (next !== "custom" && !aspects.some((entry) => entry.preset === next && entry.available)) return;
    setPreset(next);
    if (next !== "custom") setRect((current) => fitAspect(current, presetRatio(next, source), source));
  };

  const startDrag = (target: Drag["target"]) => (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || drag.current) return;
    const stage = stageRef.current?.getBoundingClientRect();
    if (!stage || stage.width === 0 || stage.height === 0) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone: the move and up handlers still end the drag.
    }
    if (target === "move") boxRef.current?.focus({ preventScroll: true });
    drag.current = {
      pointerId: event.pointerId,
      target,
      origin: { x: event.clientX, y: event.clientY },
      stage: { width: stage.width, height: stage.height },
      start: rect,
      latest: rect,
    };
  };
  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const delta = { dx: (event.clientX - active.origin.x) / active.stage.width, dy: (event.clientY - active.origin.y) / active.stage.height };
    active.latest = active.target === "move" ? moveCrop(active.start, delta) : resizeCrop(active.start, active.target, delta, { aspect: lock, source });
    paintBox(boxRef.current, active.latest);
  };
  const endDrag = (commit: boolean) => (event: ReactPointerEvent<HTMLElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    drag.current = null;
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Already released.
    }
    if (commit) setRect(active.latest);
    else paintBox(boxRef.current, rect);
  };
  const dragHandlers = (target: Drag["target"]) => ({
    onPointerDown: startDrag(target),
    onPointerMove: moveDrag,
    onPointerUp: endDrag(true),
    onPointerCancel: endDrag(false),
    onLostPointerCapture: endDrag(true),
  });

  const apply = () => {
    if (sameCrop(rect, initialCrop)) onClose();
    else onApply(rect);
  };

  return (
    <Dialog.Root
      open={useOpenAfterMount(true)}
      onOpenChange={(event) => {
        if (!event.open) onClose();
      }}
      placement="center"
      {...(finalFocusEl ? { finalFocusEl } : {})}
    >
      <Portal>
        <Dialog.Backdrop zIndex={300} />
        <Dialog.Positioner zIndex={310}>
          <Dialog.Content
            data-media-overlay-crop-dialog=""
            w="min(680px, 92vw)"
            maxW="min(680px, 92vw)"
            maxH="92vh"
            overflow="auto"
            bg="studio.surface"
            color="studio.fg"
            borderRadius="14px"
            p="6"
            onKeyDown={(event) => {
              // The dialog owns its keys: none reaches the Studio's window shortcuts (which would deselect,
              // remove, nudge, split or undo underneath). Save still works: it listens in the capture phase,
              // before this. Tab, Enter, Space and chords keep their default (focus moves, buttons press).
              event.stopPropagation();
              if (event.ctrlKey || event.metaKey || event.key === "Tab" || event.key === "Enter" || event.key === " ") return;
              event.preventDefault();
            }}
          >
            <Flex align="center" justify="space-between" mb="4">
              <Dialog.Title asChild>
                <Text fontSize="17px" fontWeight="500" letterSpacing="-0.01em" color="studio.fg">
                  {MEDIA_OVERLAY_CROP_COPY.title}
                </Text>
              </Dialog.Title>
              <Dialog.CloseTrigger asChild>
                <Flex
                  as="button"
                  aria-label={MEDIA_OVERLAY_CROP_COPY.close}
                  title="Close (Esc)"
                  align="center"
                  justify="center"
                  boxSize="32px"
                  borderRadius="8px"
                  bg="transparent"
                  border="none"
                  color="studio.fgMuted"
                  cursor="pointer"
                  _hover={{ color: "studio.fg", bg: "studio.raised" }}
                  _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
                  transition="background 120ms ease, color 120ms ease"
                >
                  <X size={16} />
                </Flex>
              </Dialog.CloseTrigger>
            </Flex>

            <Flex align="center" gap="3" mb="4">
              <Text as="label" id="media-overlay-crop-aspect" fontSize="14px" fontWeight="500" color="studio.fg" flexShrink={0}>
                {MEDIA_OVERLAY_CROP_COPY.aspect}:
              </Text>
              <Select.Root
                collection={collection}
                value={[preset]}
                onValueChange={(details) => {
                  const next = details.value[0];
                  if (next) choose(next as CropPresetChoice);
                }}
                positioning={{ sameWidth: true }}
                size="sm"
                width="160px"
              >
                <Select.HiddenSelect aria-labelledby="media-overlay-crop-aspect" data-testid="media-overlay-crop-aspect" />
                <Select.Control>
                  <Select.Trigger
                    aria-labelledby="media-overlay-crop-aspect"
                    bg="studio.raised"
                    color="studio.fg"
                    borderWidth="0"
                    borderRadius="8px"
                    h="36px"
                    _hover={{ bg: "studio.borderStrong" }}
                    _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
                  >
                    <Select.ValueText />
                    <Select.IndicatorGroup>
                      <Select.Indicator color="studio.fgMuted" />
                    </Select.IndicatorGroup>
                  </Select.Trigger>
                </Select.Control>
                <Portal>
                  <Select.Positioner zIndex={320}>
                    <Select.Content bg="studio.raised" color="studio.fg" borderRadius="10px" boxShadow="none" p="1">
                      {collection.items.map((item) => (
                        <Select.Item
                          key={item.value}
                          item={item}
                          title={item.hint ?? undefined}
                          minH="36px"
                          borderRadius="6px"
                          color="studio.fg"
                          _highlighted={{ bg: "studio.borderStrong" }}
                          _disabled={{ color: "studio.fgMuted", cursor: "not-allowed", opacity: 0.6 }}
                        >
                          <Flex direction="column" minW="0">
                            <Select.ItemText>{item.label}</Select.ItemText>
                            {item.hint ? (
                              <Text as="span" fontSize="11px" color="studio.fgMuted">
                                {item.hint}
                              </Text>
                            ) : null}
                          </Flex>
                          <Select.ItemIndicator color="studio.accent" />
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select.Positioner>
                </Portal>
              </Select.Root>
            </Flex>

            <Box
              ref={stageRef}
              data-media-overlay-crop-stage=""
              position="relative"
              mx="auto"
              overflow="hidden"
              borderRadius="8px"
              bg="studio.canvas"
              style={{
                aspectRatio: `${source.width} / ${source.height}`,
                width: `min(100%, calc(${STAGE_MAX_HEIGHT} * ${source.width / source.height}))`,
                touchAction: "none",
              }}
            >
              <CropPictureView picture={picture} />
              <Box
                ref={boxRef}
                data-media-overlay-crop-box=""
                role="group"
                tabIndex={0}
                aria-label={MEDIA_OVERLAY_CROP_COPY.box}
                position="absolute"
                cursor="move"
                outline="none"
                _focusVisible={{ outline: "2px solid", outlineColor: "studio.accent", outlineOffset: "2px" }}
                style={{
                  ...boxStyle(rect),
                  boxShadow: "0 0 0 1.5px rgba(255, 255, 255, 0.95), 0 0 0 9999px rgba(0, 0, 0, 0.55)",
                  // Rule-of-thirds guides inside the box.
                  backgroundImage:
                    "linear-gradient(to right, transparent calc(33.333% - 0.5px), rgba(255,255,255,0.35) calc(33.333% - 0.5px), rgba(255,255,255,0.35) calc(33.333% + 0.5px), transparent calc(33.333% + 0.5px), transparent calc(66.667% - 0.5px), rgba(255,255,255,0.35) calc(66.667% - 0.5px), rgba(255,255,255,0.35) calc(66.667% + 0.5px), transparent calc(66.667% + 0.5px)), linear-gradient(to bottom, transparent calc(33.333% - 0.5px), rgba(255,255,255,0.35) calc(33.333% - 0.5px), rgba(255,255,255,0.35) calc(33.333% + 0.5px), transparent calc(33.333% + 0.5px), transparent calc(66.667% - 0.5px), rgba(255,255,255,0.35) calc(66.667% - 0.5px), rgba(255,255,255,0.35) calc(66.667% + 0.5px), transparent calc(66.667% + 0.5px))",
                }}
                {...dragHandlers("move")}
                onKeyDown={(event) => {
                  const arrow = ARROWS[event.key];
                  if (!arrow) return;
                  event.preventDefault();
                  const delta = { dx: arrow[0] * KEY_STEP, dy: arrow[1] * KEY_STEP };
                  // A focused handle resizes from its edge or corner; the box itself moves.
                  const handle = (event.target as HTMLElement).dataset.cropHandle as CropHandle | undefined;
                  setRect((current) => (handle ? resizeCrop(current, handle, delta, { aspect: lock, source }) : moveCrop(current, delta)));
                }}
              >
                {CROP_HANDLES.map((handle) => {
                  const place = HANDLE_PLACEMENT[handle];
                  return (
                    // A 24px hit area around a small white dot (corner) or pill (edge).
                    <Flex
                      key={handle}
                      data-crop-handle={handle}
                      role="button"
                      aria-roledescription="resize handle"
                      aria-label={MEDIA_OVERLAY_CROP_COPY.handle[handle]}
                      tabIndex={0}
                      position="absolute"
                      boxSize="24px"
                      align="center"
                      justify="center"
                      outline="none"
                      style={{ left: place.left, top: place.top, cursor: place.cursor, transform: "translate(-50%, -50%)", touchAction: "none" }}
                      css={{
                        "& > span": { transition: "background 120ms ease" },
                        "&:hover > span, &:focus-visible > span": { background: "var(--chakra-colors-studio-accent)" },
                        "&:focus-visible": { outline: "2px solid var(--chakra-colors-studio-accent)", outlineOffset: "1px", borderRadius: "999px" },
                        "@media (prefers-reduced-motion: reduce)": { "& > span": { transition: "none" } },
                      }}
                      {...dragHandlers(handle)}
                    >
                      <Box
                        as="span"
                        bg="white"
                        borderRadius="full"
                        style={place.pill === "x" ? { width: "20px", height: "6px" } : place.pill === "y" ? { width: "6px", height: "20px" } : { width: "12px", height: "12px" }}
                      />
                    </Flex>
                  );
                })}
              </Box>
            </Box>
            {picture.accessFailed ? (
              // Outside the stage, so the crop box (which can cover the whole picture) never sits over it.
              <Flex
                data-media-overlay-crop-recovery=""
                align="center"
                justify="center"
                gap="3"
                mt="3"
                color="studio.fg"
                fontSize="13px"
                role="status"
              >
                {MEDIA_OVERLAY_COPY.accessFailed}
                {onRetryAccess ? (
                  <Button size="xs" h="28px" px="3" borderRadius="8px" bg="studio.raised" color="studio.fg" _hover={{ bg: "studio.borderStrong" }} onClick={onRetryAccess}>
                    {MEDIA_OVERLAY_COPY.retry}
                  </Button>
                ) : null}
              </Flex>
            ) : null}

            <Flex justify="flex-end" gap="2" mt="6">
              <Button
                h="40px"
                px="4"
                borderRadius="10px"
                fontSize="14px"
                fontWeight="500"
                bg="studio.raised"
                color="studio.fg"
                _hover={{ bg: "studio.borderStrong" }}
                onClick={() => {
                  setRect(WHOLE_PICTURE);
                  setPreset("original");
                }}
              >
                {MEDIA_OVERLAY_CROP_COPY.reset}
              </Button>
              <Button h="40px" px="4" borderRadius="10px" fontSize="14px" fontWeight="500" bg="studio.fg" color="studio.canvas" _hover={{ opacity: 0.9 }} onClick={apply}>
                {MEDIA_OVERLAY_CROP_COPY.apply}
              </Button>
            </Flex>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

const FILL: CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", display: "block", maxWidth: "none" };

/** The whole picture, unrotated, filling the stage (which already has the picture's shape). */
function CropPictureView({ picture }: { picture: CropPicture }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [seekedUrl, setSeekedUrl] = useState<string | null>(null);
  const failed = picture.url !== null && failedUrl === picture.url;
  const thumbnail = picture.thumbnailUrl ? <img src={picture.thumbnailUrl} alt="" draggable={false} style={FILL} /> : null;

  // The URL could not be fetched: the thumbnail, dimmed. The note and "Try again" sit under the stage,
  // out of the crop box's way; a URL that arrives after a retry replaces this with the picture.
  if (picture.accessFailed) {
    return (
      <>
        {thumbnail}
        <Box position="absolute" inset="0" bg="studio.scrim" />
      </>
    );
  }

  if (picture.kind === "animated-image") {
    return <AnimatedImageCanvas assetKey={picture.assetKey} url={picture.url} mediaUs={picture.mediaUs} fallbackUrl={picture.thumbnailUrl} style={FILL} />;
  }
  if (picture.kind === "image") {
    return (
      <>
        {thumbnail}
        {picture.url && !failed ? <img src={picture.url} alt="" draggable={false} style={FILL} onError={() => setFailedUrl(picture.url)} /> : null}
      </>
    );
  }
  if (failed) {
    return (
      <Flex position="absolute" inset="0" align="center" justify="center" bg="studio.raised" color="studio.fgMuted" fontSize="13px" p="3" textAlign="center">
        {MEDIA_OVERLAY_CROP_COPY.previewUnavailable}
      </Flex>
    );
  }
  const url = picture.url;
  return (
    <>
      {url === null || seekedUrl !== url ? thumbnail : null}
      {url ? (
        <video
          key={url}
          src={url}
          muted
          playsInline
          preload="auto"
          disablePictureInPicture
          style={{ ...FILL, objectFit: "fill", visibility: seekedUrl === url ? "visible" : "hidden" }}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            // Metadata with no picture: this browser has no decoder for the video.
            if (video.videoWidth === 0 || video.videoHeight === 0) {
              setFailedUrl(url);
              return;
            }
            const end = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.001) : Number.POSITIVE_INFINITY;
            video.currentTime = Math.min(Math.max(0, picture.mediaSec), end);
          }}
          onSeeked={() => setSeekedUrl(url)}
          onError={() => setFailedUrl(url)}
        />
      ) : null}
    </>
  );
}
