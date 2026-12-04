"use client";

import { useEffect, useState } from "react";
import { Box, Flex } from "@chakra-ui/react";
import { type CompositionLayer, interpolateCompositionCropTrack } from "@narriflow/composition-plan";
import { toaster } from "@narriflow/ui/components/toaster";
import type { FitCropRatio, LayoutKind, StudioLayout } from "@narriflow/validators";
import { Crop } from "lucide-react";
import { plannedCompositionFrameStyle } from "../composition-preview-adapter";
import { refusedEditToast } from "../edit-refusal";
import { PREVIEW_Z } from "../preview-stacking";
import { SelectionFrame } from "../selection-chrome";
import { useStudio } from "../studio-shell";
import {
  canSelectSceneTiles,
  type LayoutTrack,
  layoutSceneAt,
  type LayoutTrackScene,
  setFitCrop,
  setTileCrop,
} from "./layout-menu-model";
import { TileCropDialog } from "./tile-crop-dialog";
import type { CropFrame, CropRect } from "./tile-crop-model";

type SourceLayer = Extract<CompositionLayer, { kind: "source-video" }>;

/** Tile hit boxes sit above the source layers and below B-roll, text, graphics and captions. */
const TILE_HIT_Z = 10;

/** One open Crop dialog: what the tile showed, frozen when Crop was pressed. */
interface CropSession {
  readonly layerId: string;
  readonly scene: LayoutTrackScene;
  readonly tileIndex: number;
  readonly kind: LayoutKind;
  readonly initialRect: CropRect;
  readonly tileRatio: number;
  readonly manualCrop: boolean;
  readonly sourceTimeSec: number;
}

/**
 * Click a tile in the preview to outline it and show a floating Crop button; Crop opens the Crop dialog and
 * Apply or Reset writes that tile's manual crop on the scene edit. Tiles stay on the grid: there is no dragging
 * on the canvas. Escape or a press anywhere else deselects. Mounted inside the preview's video container,
 * which owns the stage's coordinates.
 */
export function TileSelection({
  layers,
  canvas,
  track,
  timeSec,
  sourceDims,
  sourceTimeSec,
  videoUrl,
  enabled,
}: {
  /** The target's source layers in tile order. */
  layers: readonly SourceLayer[];
  canvas: { readonly width: number; readonly height: number };
  track: LayoutTrack | null;
  /** The composition clock. */
  timeSec: number;
  /** The plan's source size in pixels. */
  sourceDims: CropFrame | null;
  /** The file-local second the playhead shows in the source video. */
  sourceTimeSec: number;
  videoUrl: string | null;
  /** False while something covers the tiles (B-roll, an inserted scene) or the preview isn't showing video. */
  enabled: boolean;
}) {
  const { studioEdits, setStudioEdits, isPlaying, togglePlay } = useStudio(
    "studioEdits",
    "setStudioEdits",
    "isPlaying",
    "togglePlay",
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [session, setSession] = useState<CropSession | null>(null);

  const scene = track ? layoutSceneAt(track.scenes, timeSec) : null;
  // Tiles are selectable only where evidence was measured: a pending, failed or uncovered scene has centred tiles.
  const tilesEnabled = enabled && track !== null && canSelectSceneTiles(scene, track.evidenceStatus);
  const selected = tilesEnabled ? (layers.find((layer) => layer.id === selectedId) ?? null) : null;

  // A tile that left the plan (another scene, another layout) is no longer selected.
  useEffect(() => {
    if (selectedId && !selected) setSelectedId(null);
  }, [selectedId, selected]);

  const selectionActive = selected !== null && session === null;
  useEffect(() => {
    if (!selectionActive) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      setSelectedId(null);
    };
    // A press anywhere but a tile or its Crop button (the empty stage, a caption, a menu) deselects.
    const onPointerDown = (event: PointerEvent) => {
      if ((event.target as HTMLElement | null)?.closest("[data-layout-tile], [data-tile-crop-button]")) return;
      setSelectedId(null);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [selectionActive]);

  if (!tilesEnabled || !track || layers.length === 0) return null;

  const openCrop = () => {
    if (!selected || !scene?.layout || !sourceDims) return;
    const crop = interpolateCompositionCropTrack(selected.sourceCrop, selected.sourceCropTrack, timeSec);
    if (isPlaying) togglePlay();
    setSession({
      layerId: selected.id,
      scene,
      tileIndex: selected.tile.index,
      kind: scene.layout.kind,
      initialRect: { x: crop.x, y: crop.y, width: crop.width, height: crop.height },
      tileRatio: selected.destination.width / selected.destination.height,
      manualCrop: selected.tile.manualCrop,
      sourceTimeSec,
    });
  };

  const write = (layout: StudioLayout) => {
    const receipt = setStudioEdits((prev) => ({ ...prev, layout }));
    if (!receipt.accepted) {
      toaster.create({ type: "error", ...refusedEditToast(receipt) });
      return false;
    }
    return true;
  };

  const writeCrop = (rect: Parameters<typeof setTileCrop>[4], fitCrop: FitCropRatio | null) => {
    if (!session) return;
    const { aspect } = track;
    let next = setTileCrop(studioEdits.layout, aspect, session.scene, session.tileIndex, rect, crypto.randomUUID());
    if (next === "limit") {
      toaster.create({
        type: "error",
        title: "Too many changed scenes",
        description: "Reset some scenes through Global layout settings, then try again.",
      });
      return;
    }
    // Fit's presets are the ratio's Fit crop: the tile's shape follows them, so the crop and the ratio go together.
    const withRatio = fitCrop ? setFitCrop(next ?? studioEdits.layout, aspect, fitCrop) : null;
    next = withRatio ?? next;
    if (next) write(next);
    setSession(null);
  };

  return (
    <>
      {layers.map((layer) => (
        <Box
          key={layer.id}
          data-layout-tile={layer.tile.index}
          position="absolute"
          cursor="pointer"
          zIndex={TILE_HIT_Z}
          style={plannedCompositionFrameStyle(layer, canvas)}
          onClick={() => setSelectedId(layer.id)}
          onPointerEnter={() => setHoveredId(layer.id)}
          onPointerLeave={() => setHoveredId((current) => (current === layer.id ? null : current))}
        />
      ))}
      {layers.map((layer) => {
        const isSelected = layer.id === selected?.id;
        if (!isSelected && layer.id !== hoveredId) return null;
        return (
          <Box
            key={`frame:${layer.id}`}
            position="absolute"
            pointerEvents="none"
            zIndex={PREVIEW_Z.tileFrame}
            style={plannedCompositionFrameStyle(layer, canvas)}
          >
            <SelectionFrame selected={isSelected} hovered={!isSelected} inset="0" />
            {isSelected && sourceDims && videoUrl ? (
              <Flex
                as="button"
                data-tile-crop-button=""
                aria-label="Crop this tile"
                title="Crop this tile"
                position="absolute"
                top="8px"
                left="50%"
                align="center"
                gap="1.5"
                h="28px"
                px="2.5"
                borderRadius="l2"
                bg="studio.surface"
                color="studio.fg"
                fontSize="12px"
                fontWeight="500"
                cursor="pointer"
                pointerEvents="auto"
                transition="background 120ms ease"
                _hover={{ bg: "studio.raised" }}
                style={{ transform: "translateX(-50%)" }}
                onClick={(event) => {
                  event.stopPropagation();
                  openCrop();
                }}
              >
                <Crop size={14} />
                Crop
              </Flex>
            ) : null}
          </Box>
        );
      })}
      {session && sourceDims && videoUrl && track ? (
        <TileCropDialog
          videoUrl={videoUrl}
          sourceTimeSec={session.sourceTimeSec}
          frame={sourceDims}
          kind={session.kind}
          aspect={track.aspect}
          tileRatio={session.tileRatio}
          fitCrop={studioEdits.layout.preferences[track.aspect].fitCrop}
          initialRect={session.initialRect}
          canReset={session.manualCrop}
          onApply={(rect, fitCrop) => writeCrop(rect, fitCrop)}
          onReset={() => writeCrop(null, null)}
          onClose={() => setSession(null)}
        />
      ) : null}
    </>
  );
}
