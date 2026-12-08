"use client";

import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { Box, Dialog, Flex, Portal, Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { Spinner } from "@narriflow/ui/components/spinner";
import {
  type ClipAspectRatio,
  FIT_CROP_RATIO_LABELS,
  type FitCropRatio,
  fitCropRatiosForAspect,
  type LayoutKind,
  type NormalizedRect,
} from "@narriflow/validators";
import { X } from "lucide-react";
import { FitCropThumb } from "@/app/_components/layout-art";
import {
  CROP_HANDLES,
  type CropFrame,
  type CropHandle,
  type CropRect,
  cropRatioLabel,
  cropRectShares,
  cropRectToNormalized,
  cropRectWithRatio,
  fitCropPixelRatio,
  moveCropRect,
  resizeCropRect,
} from "./tile-crop-model";

const HANDLE_PLACEMENT: Record<CropHandle, { left: string; top: string; cursor: string }> = {
  nw: { left: "0%", top: "0%", cursor: "nwse-resize" },
  n: { left: "50%", top: "0%", cursor: "ns-resize" },
  ne: { left: "100%", top: "0%", cursor: "nesw-resize" },
  e: { left: "100%", top: "50%", cursor: "ew-resize" },
  se: { left: "100%", top: "100%", cursor: "nwse-resize" },
  s: { left: "50%", top: "100%", cursor: "ns-resize" },
  sw: { left: "0%", top: "100%", cursor: "nesw-resize" },
  w: { left: "0%", top: "50%", cursor: "ew-resize" },
};

const actionProps = {
  h: "40px",
  px: "4",
  borderRadius: "10px",
  fontSize: "14px",
  fontWeight: "500",
} as const;

type Drag = { target: "move" | CropHandle; startX: number; startY: number; start: CropRect };

/**
 * The Crop dialog for one layout tile: the source frame at the playhead with one rectangle locked to the tile's
 * shape (Fit also offers its crop-ratio presets), draggable and resizable. Apply hands back the normalized rect
 * (and Fit's ratio); Reset hands the tile back to automatic framing. Mount it only while it is open.
 */
export function TileCropDialog({
  videoUrl,
  sourceTimeSec,
  frame,
  kind,
  aspect,
  tileRatio,
  fitCrop: initialFitCrop,
  initialRect,
  canReset,
  onApply,
  onReset,
  onClose,
}: {
  /** The preview's source video and the file-local second to show. */
  videoUrl: string;
  sourceTimeSec: number;
  /** The source's size in pixels; `initialRect` is in the same pixels. */
  frame: CropFrame;
  kind: LayoutKind;
  aspect: ClipAspectRatio;
  /** The tile's width over its height on the canvas. */
  tileRatio: number;
  /** The ratio's Fit crop preference (used while `kind` is Fit). */
  fitCrop: FitCropRatio;
  /** What the tile shows now. */
  initialRect: CropRect;
  canReset: boolean;
  onApply: (rect: NormalizedRect, fitCrop: FitCropRatio | null) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const isFit = kind === "fit";
  const [fitCrop, setFitCrop] = useState(initialFitCrop);
  const ratio = isFit ? fitCropPixelRatio(fitCrop, frame) : tileRatio;
  const [rect, setRect] = useState(() => cropRectWithRatio(initialRect, ratio, frame));
  const [frameReady, setFrameReady] = useState(false);
  const [frameFailed, setFrameFailed] = useState(false);
  const frameSettled = frameReady || frameFailed;
  const frameRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  const pickFitCrop = (next: FitCropRatio) => {
    setFitCrop(next);
    setRect((current) => cropRectWithRatio(current, fitCropPixelRatio(next, frame), frame));
  };

  const framePoint = (event: ReactPointerEvent) => {
    const bounds = frameRef.current?.getBoundingClientRect();
    if (!bounds || bounds.width === 0) return null;
    const scale = frame.width / bounds.width;
    return { x: (event.clientX - bounds.left) * scale, y: (event.clientY - bounds.top) * scale };
  };
  const startDrag = (target: Drag["target"]) => (event: ReactPointerEvent<HTMLElement>) => {
    const point = framePoint(event);
    if (!point) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { target, startX: point.x, startY: point.y, start: rect };
  };
  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const active = drag.current;
    const point = framePoint(event);
    if (!active || !point) return;
    setRect(
      active.target === "move"
        ? moveCropRect(active.start, point.x - active.startX, point.y - active.startY, frame)
        : resizeCropRect(active.start, active.target, point, ratio, frame),
    );
  };
  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <Dialog.Root open={useOpenAfterMount(true)} onOpenChange={(event) => !event.open && onClose()} placement="center">
      <Portal>
        <Dialog.Backdrop zIndex={300} />
        <Dialog.Positioner zIndex={310}>
          <Dialog.Content
            w="min(720px, 92vw)"
            maxW="min(720px, 92vw)"
            maxH="92vh"
            overflow="auto"
            bg="studio.surface"
            color="studio.fg"
            borderRadius="14px"
            p="6"
          >
            <Flex align="center" justify="space-between" mb="4">
              <Dialog.Title asChild>
                <Text fontSize="17px" fontWeight="500" letterSpacing="-0.01em" color="studio.fg">
                  Crop
                </Text>
              </Dialog.Title>
              <Dialog.CloseTrigger asChild>
                <Flex
                  as="button"
                  aria-label="Close crop"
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

            <Flex align="center" justify="space-between" gap="4" mb="4" minH="44px">
              <Dialog.Description asChild>
                <Text fontSize="14px" fontWeight="500" color="studio.fg">
                  Aspect ratio:
                </Text>
              </Dialog.Description>
              {isFit ? (
                <Flex role="radiogroup" aria-label="Aspect ratio" gap="2.5">
                  {fitCropRatiosForAspect(aspect).map((crop) => (
                    <Box key={crop} w="44px">
                      <FitCropThumb
                        crop={crop}
                        label={FIT_CROP_RATIO_LABELS[crop]}
                        aspect={aspect}
                        selected={fitCrop === crop}
                        onSelect={() => pickFitCrop(crop)}
                      />
                    </Box>
                  ))}
                </Flex>
              ) : (
                <Text fontSize="14px" color="studio.fgMuted" fontVariantNumeric="tabular-nums" title="This tile's shape">
                  {cropRatioLabel(ratio)}
                </Text>
              )}
            </Flex>

            <Box
              ref={frameRef}
              position="relative"
              mx="auto"
              overflow="hidden"
              borderRadius="8px"
              bg="studio.canvas"
              style={{ aspectRatio: `${frame.width} / ${frame.height}`, height: "min(46vh, 420px)", maxWidth: "100%", touchAction: "none" }}
            >
              <video
                crossOrigin="anonymous"
                src={videoUrl}
                muted
                playsInline
                preload="auto"
                onLoadedMetadata={(event) => {
                  const video = event.currentTarget;
                  video.currentTime = Math.min(Math.max(sourceTimeSec, 0), Math.max(video.duration - 0.05, 0));
                }}
                onSeeked={() => setFrameReady(true)}
                onError={() => setFrameFailed(true)}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  objectFit: "fill",
                  opacity: frameReady ? 1 : 0,
                }}
              />
              {!frameReady ? (
                <Flex position="absolute" inset="0" align="center" justify="center" color="studio.fgMuted" fontSize="13px" gap="2">
                  {frameFailed ? (
                    "This frame couldn't load, but you can still set the crop."
                  ) : (
                    <>
                      <Spinner size="xs" color="studio.fgMuted" />
                      Loading frame…
                    </>
                  )}
                </Flex>
              ) : null}
              {frameSettled ? (
                <Box
                  role="group"
                  aria-label="Crop area"
                  position="absolute"
                  cursor="move"
                  style={{
                    ...cropRectShares(rect, frame),
                    boxShadow: "0 0 0 1.5px var(--chakra-colors-studio-accent), 0 0 0 9999px rgba(0, 0, 0, 0.5)",
                  }}
                  onPointerDown={startDrag("move")}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                >
                  {CROP_HANDLES.map((handle) => {
                    const place = HANDLE_PLACEMENT[handle];
                    return (
                      // A 20px hit area around a 9px dot, as the canvas selection handles are.
                      <Flex
                        key={handle}
                        position="absolute"
                        boxSize="20px"
                        align="center"
                        justify="center"
                        data-crop-handle={handle}
                        style={{ left: place.left, top: place.top, cursor: place.cursor, transform: "translate(-50%, -50%)" }}
                        onPointerDown={startDrag(handle)}
                        onPointerMove={moveDrag}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                      >
                        <Box as="span" boxSize="9px" borderRadius="full" bg="studio.fg" borderWidth="1.5px" borderColor="studio.accent" />
                      </Flex>
                    );
                  })}
                </Box>
              ) : null}
            </Box>

            <Flex justify="flex-end" gap="2" mt="6">
              {canReset ? (
                <Button {...actionProps} bg="studio.raised" color="studio.fg" _hover={{ bg: "studio.borderStrong" }} onClick={onReset}>
                  Reset
                </Button>
              ) : null}
              <Button
                {...actionProps}
                bg="studio.fg"
                color="studio.canvas"
                _hover={{ opacity: 0.9 }}
                disabled={!frameSettled}
                onClick={() => onApply(cropRectToNormalized(rect, frame), isFit ? fitCrop : null)}
              >
                Apply
              </Button>
            </Flex>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
