"use client";

import { memo, useCallback, useMemo, useSyncExternalStore } from "react";
import { Box, chakra, Text } from "@chakra-ui/react";
import { LAYOUT_KIND_LABELS } from "@narriflow/validators";
import type { CompositionSeam } from "@narriflow/composition-plan";
import { SeamIcon } from "../seam-icon";
import { useStudio } from "../studio-shell";
import { resolveSeam, seamSelectionKey } from "../transition-commands";
import { showTransitionsPanelTab } from "../transitions-panel-tab";
import { LAYOUT_STATE_COPY, layoutSceneIndexAt, type LayoutTrack, type LayoutTrackScene } from "./layout-menu-model";
import { seamMarkerColor, seamMarkerLabel, seamMarkerOffersAdd, seamMarkerState, type SeamMarkerState } from "./seam-marker-model";

/**
 * The timeline's layout lane, as OpusClip's: one label per scene right above the video strip, naming the
 * layout the preview and export use there. The scene under the playhead is lifted, since the Layout menu
 * changes that one; clicking a label moves the playhead to its scene.
 */

export const LAYOUT_LANE_HEIGHT = 18;
const LABEL_MIN_WIDTH_PX = 18;

/** Whether the lane has anything to show: a video target with layout scenes, or seams to mark (edit cuts too). */
export function hasLayoutLane(track: LayoutTrack | null): boolean {
  return Boolean(track && (track.scenes.some((scene) => scene.layout) || track.seams.length > 0));
}

/** The lane's name in the track rail: it also carries the cuts of a clip with no layouts. */
export function layoutLaneLabel(track: LayoutTrack | null): string {
  return track?.scenes.some((scene) => scene.layout) ? "Layout" : "Cuts";
}

export const LayoutLane = memo(function LayoutLane({
  left,
  top,
  width,
  pxPerSec,
}: {
  left: number;
  top: number;
  width: number;
  pxPerSec: number;
}) {
  const { layoutTrack, playbackClock, seekTo, selectedSeamSourceMs, selectSeam, openTool } = useStudio(
    "layoutTrack",
    "playbackClock",
    "seekTo",
    "selectedSeamSourceMs",
    "selectSeam",
    "openTool",
  );
  const scenes = layoutTrack?.scenes ?? [];
  const seams = layoutTrack?.seams;
  const selectedKey = useMemo(() => (seams ? (resolveSeam(seams, selectedSeamSourceMs)?.sourceMs ?? null) : null), [seams, selectedSeamSourceMs]);
  // A marker click selects its seam (adding nothing) and shows the Transition tab, where the effect is picked.
  const onSelectSeam = useCallback(
    (sourceMs: number) => {
      selectSeam(sourceMs);
      showTransitionsPanelTab("transition");
      openTool("transitions");
    },
    [selectSeam, openTool],
  );
  const currentIndex = useSyncExternalStore(
    playbackClock.subscribe,
    () => layoutSceneIndexAt(scenes, playbackClock.getSnapshot()),
    () => layoutSceneIndexAt(scenes, playbackClock.getServerSnapshot()),
  );
  if (!layoutTrack || !hasLayoutLane(layoutTrack)) return null;
  const pending = layoutTrack.evidenceStatus === "pending";
  return (
    <Box
      position="absolute"
      style={{ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${LAYOUT_LANE_HEIGHT}px` }}
      role="group"
      aria-label="Scene layouts"
      data-layout-lane=""
    >
      {scenes.map((scene, index) =>
        scene.layout ? (
          <LayoutLabel
            key={scene.id}
            scene={scene}
            text={pending ? LAYOUT_STATE_COPY.analyzingLabel : LAYOUT_KIND_LABELS[scene.layout.kind]}
            current={index === currentIndex}
            pxPerSec={pxPerSec}
            onSeek={seekTo}
          />
        ) : null,
      )}
      {seams?.map((seam) => (
        <SeamMarker key={seam.sourceMs} seam={seam} selected={seam.sourceMs === selectedKey} pxPerSec={pxPerSec} onSelect={onSelectSeam} />
      ))}
    </Box>
  );
});

const MARKER_WIDTH_PX = 14;
const TICK_WIDTH_PX = 8;
const ADD_CHIP = "[data-seam-add]";

/**
 * One seam on the lane. Memoized on the plan's seam objects (the Studio keeps them while their fields are equal), so a
 * playhead tick or a selection elsewhere never redraws it. "+ Add transition" is CSS-only (shown on hover or keyboard
 * focus), so pointing at a marker costs no React render.
 */
const SeamMarker = memo(function SeamMarker({
  seam,
  selected,
  pxPerSec,
  onSelect,
}: {
  seam: CompositionSeam;
  selected: boolean;
  pxPerSec: number;
  onSelect: (sourceMs: number) => void;
}) {
  const state = seamMarkerState(seam);
  const label = seamMarkerLabel(seam);
  const width = state === "ineligible" ? TICK_WIDTH_PX : MARKER_WIDTH_PX;
  return (
    <chakra.button
      type="button"
      position="absolute"
      top="0"
      h="full"
      style={{ left: `${seam.compositionSec * pxPerSec - width / 2}px`, width: `${width}px` }}
      display="flex"
      alignItems="center"
      justifyContent="center"
      p="0"
      bg="transparent"
      cursor="pointer"
      zIndex="2"
      color={seamMarkerColor(state, selected)}
      aria-label={state === "empty" ? "Add transition at this cut" : `Cut: ${label}`}
      aria-pressed={selected}
      title={label}
      data-seam-marker=""
      data-seam-state={state}
      data-seam-selected={selected ? "" : undefined}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.accent", outlineOffset: "1px", borderRadius: "3px" }}
      css={{ [`&:hover ${ADD_CHIP}, &:focus-visible ${ADD_CHIP}`]: { display: "flex" } }}
      onClick={(event) => {
        event.stopPropagation();
        // The selection follows the seam's matched record, so a later boundary shift keeps it.
        onSelect(seamSelectionKey(seam));
      }}
    >
      <MarkerGlyph state={state} selected={selected} />
      {seamMarkerOffersAdd(state) ? (
        <Box
          data-seam-add=""
          display="none"
          position="absolute"
          top="0"
          left="50%"
          h="full"
          px="2"
          alignItems="center"
          borderRadius="4px"
          bg="studio.raised"
          color="studio.fg"
          fontSize="10px"
          fontWeight="500"
          lineHeight="1"
          whiteSpace="nowrap"
          pointerEvents="none"
          zIndex="3"
          style={{ transform: "translateX(-50%)" }}
          aria-hidden
        >
          + Add transition
        </Box>
      ) : null}
    </chakra.button>
  );
});

function MarkerGlyph({ state, selected }: { state: SeamMarkerState; selected: boolean }) {
  if (state === "ineligible") return <Box w="1px" h={selected ? "14px" : "8px"} bg="currentColor" opacity={selected ? 1 : 0.7} />;
  // An empty seam shows only when selected (an outline: nothing is on it), a blocked one is dimmed.
  if (state === "empty") return selected ? <SeamIcon size={12} filled={false} /> : null;
  return (
    <Box opacity={state === "blocked" ? 0.45 : 1} display="inline-flex">
      <SeamIcon size={12} />
    </Box>
  );
}

function LayoutLabel({
  scene,
  text,
  current,
  pxPerSec,
  onSeek,
}: {
  scene: LayoutTrackScene;
  text: string;
  current: boolean;
  pxPerSec: number;
  onSeek: (timeSec: number) => void;
}) {
  const x = scene.startSec * pxPerSec;
  const w = Math.max(2, (scene.endSec - scene.startSec) * pxPerSec - 2);
  return (
    <chakra.button
      type="button"
      position="absolute"
      top="0"
      h="full"
      style={{ left: `${x}px`, width: `${w}px` }}
      display="flex"
      alignItems="center"
      px="1.5"
      minW="0"
      overflow="hidden"
      borderRadius="4px"
      bg={current ? "studio.raised" : "studio.subtle"}
      color={current ? "studio.fg" : "studio.fgMuted"}
      cursor="pointer"
      transition="background 100ms ease, color 100ms ease"
      _hover={{ bg: "studio.raised", color: "studio.fg" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.accent", outlineOffset: "-2px" }}
      aria-label={`${text} layout, go to scene`}
      aria-current={current ? "true" : undefined}
      title={text}
      onClick={(event) => {
        event.stopPropagation();
        onSeek(scene.startSec);
      }}
      data-layout-kind={scene.layout?.kind}
    >
      {w >= LABEL_MIN_WIDTH_PX ? (
        <Text as="span" fontSize="10px" fontWeight="500" lineHeight="1" truncate>
          {text}
        </Text>
      ) : null}
    </chakra.button>
  );
}
