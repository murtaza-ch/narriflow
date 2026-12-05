"use client";

import { memo, useSyncExternalStore } from "react";
import { Box, chakra, Text } from "@chakra-ui/react";
import { LAYOUT_KIND_LABELS } from "@narriflow/validators";
import { useStudio } from "../studio-shell";
import { LAYOUT_STATE_COPY, laneSeekTimeSec, layoutSceneIndexAt, type LayoutTrack, type LayoutTrackScene } from "./layout-menu-model";

/**
 * The timeline's layout lane, as OpusClip's: one label per scene right above the video strip, naming the
 * layout the preview and export use there. The scene under the playhead is lifted, since the Layout menu
 * changes that one; clicking a label moves the playhead to its scene.
 */

export const LAYOUT_LANE_HEIGHT = 18;
const LABEL_MIN_WIDTH_PX = 18;

/** Whether the lane has anything to show: a video target with layout scenes. */
export function hasLayoutLane(track: LayoutTrack | null): boolean {
  return Boolean(track?.scenes.some((scene) => scene.layout));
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
  const { layoutTrack, playbackClock, seekTo } = useStudio("layoutTrack", "playbackClock", "seekTo");
  const scenes = layoutTrack?.scenes ?? [];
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
    </Box>
  );
});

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
        onSeek(laneSeekTimeSec(scene));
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
