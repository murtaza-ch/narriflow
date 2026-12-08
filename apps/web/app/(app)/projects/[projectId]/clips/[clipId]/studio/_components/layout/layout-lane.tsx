"use client";

import { memo, useCallback, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { Box, chakra, Portal, Text, Tooltip } from "@chakra-ui/react";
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
const ADD_BUTTON = "[data-seam-add]";
const ADD_BUTTON_PX = 14;

/**
 * One seam on the lane. Memoized on the plan's seam objects (the Studio keeps them while their fields are equal), so a
 * playhead tick or a selection elsewhere never redraws it. The add button on an empty cut (the transition icon, outlined) is CSS-only (shown on hover
 * or keyboard focus), so pointing at a marker costs no React render.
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
  const offersAdd = seamMarkerOffersAdd(state);
  const marker = (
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
      aria-label={offersAdd ? "Add transition at this cut" : `Cut: ${label}`}
      aria-pressed={selected}
      // An empty cut's one tooltip is the Studio bubble below; a native title would be a second one.
      title={offersAdd ? undefined : label}
      data-seam-marker=""
      data-seam-state={state}
      data-seam-selected={selected ? "" : undefined}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.accent", outlineOffset: "1px", borderRadius: "3px" }}
      css={{ [`&:hover ${ADD_BUTTON}, &:focus-visible ${ADD_BUTTON}`]: { display: "flex" } }}
      onClick={(event) => {
        event.stopPropagation();
        // The selection follows the seam's matched record, so a later boundary shift keeps it.
        onSelect(seamSelectionKey(seam));
      }}
    >
      <MarkerGlyph state={state} selected={selected} />
      {offersAdd ? (
        <Box
          data-seam-add=""
          display="none"
          position="absolute"
          top="50%"
          left="50%"
          w={`${ADD_BUTTON_PX}px`}
          h={`${ADD_BUTTON_PX}px`}
          alignItems="center"
          justifyContent="center"
          borderRadius="full"
          bg="studio.raised"
          color="studio.fg"
          pointerEvents="none"
          zIndex="3"
          style={{ transform: "translate(-50%, -50%)" }}
          aria-hidden
        >
          <SeamIcon size={10} filled={false} strokeWidth={2} />
        </Box>
      ) : null}
    </chakra.button>
  );
  return offersAdd ? <AddTransitionTooltip label={label}>{marker}</AddTransitionTooltip> : marker;
});

/** The empty cut's single tooltip, in the Studio's dark bubble (the same one the lane icons use). */
function AddTransitionTooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip.Root openDelay={300} closeDelay={0} positioning={{ placement: "bottom" }}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner className="dark" data-theme="dark">
          <Tooltip.Content bg="studio.raised" color="studio.fg" px="2.5" py="1.5" borderRadius="8px" fontSize="12px" fontWeight="500" boxShadow="none" css={{ "--tooltip-bg": "var(--chakra-colors-studio-raised)" }}>
            <Tooltip.Arrow>
              <Tooltip.ArrowTip />
            </Tooltip.Arrow>
            {label}
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}

function MarkerGlyph({ state, selected }: { state: SeamMarkerState; selected: boolean }) {
  if (state === "ineligible") return <Box w="1px" h={selected ? "14px" : "8px"} bg="currentColor" opacity={selected ? 1 : 0.7} />;
  // The bow-tie means a transition is here. A selected cut with none is only a thin line (nothing at rest); blocked is dimmed.
  if (state === "empty") return selected ? <Box data-seam-line="" w="2px" h="full" bg="currentColor" /> : null;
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
      // Room either side for a seam's bow-tie, which is centred on the cut and must never touch the text.
      pl="3.5"
      pr="3"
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
