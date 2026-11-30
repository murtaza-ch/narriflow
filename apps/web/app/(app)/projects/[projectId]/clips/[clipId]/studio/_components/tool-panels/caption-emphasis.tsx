"use client";

import { useEffect, useState } from "react";
import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { Link2, Unlink2 } from "lucide-react";
import { toaster } from "@narriflow/ui/components/toaster";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import { useStudio } from "../studio-shell";
import { captionActiveWordIndex, captionLayerAt } from "../caption-cue-at";
import type { PlaybackClock } from "../playback-clock";
import { panelSectionAttribute } from "../tool-target";
import { PanelSegmented, SectionLabel, chipProps } from "./panel-ui";
import {
  captionEmphasisChanges,
  captionEmphasisFits,
  captionEmphasisRow,
  type CaptionEmphasisChip,
  type CaptionEmphasisIntent,
} from "./captions-panel-model";

/**
 * The plan's caption layer under the playhead and its active word. State
 * changes only when the cue or (for a classic line) the active word changes;
 * a block cue's poses are painted from the clock by the block painter.
 */
function readLiveCaptionLayer(clock: PlaybackClock, layers: readonly CompositionCaptionVisualLayer[]) {
  const timeSec = clock.getSnapshot();
  const layer = captionLayerAt(layers, timeSec);
  return { layer, activeIndex: layer && !layer.block ? captionActiveWordIndex(layer, timeSec) : -1 };
}

export function useLiveCaptionLayer(clock: PlaybackClock, layers: readonly CompositionCaptionVisualLayer[]) {
  const [live, setLive] = useState(() => readLiveCaptionLayer(clock, layers));
  useEffect(() => {
    const update = () => {
      const next = readLiveCaptionLayer(clock, layers);
      setLive((previous) => (previous.layer === next.layer && previous.activeIndex === next.activeIndex ? previous : next));
    };
    update();
    return clock.subscribe(update);
  }, [clock, layers]);
  return live;
}

// ─── Emphasis row ────────────────────────────────────────────────────────────

/** The words of the cue under the playhead; tapping one makes it the hero. */
export function EmphasisSection() {
  const { playbackClock, captionLayers, studioEdits, setCaptionEmphasis } = useStudio(
    "playbackClock",
    "captionLayers",
    "studioEdits",
    "setCaptionEmphasis",
  );
  const live = useLiveCaptionLayer(playbackClock, captionLayers);
  const overrides = studioEdits.captionEmphasis;
  const layer = live.layer;
  const row = layer ? captionEmphasisRow(layer, overrides) : null;

  const run = (intent: CaptionEmphasisIntent) => {
    if (!layer) return;
    const changes = captionEmphasisChanges(layer, intent);
    if (changes.length === 0) return;
    if (!captionEmphasisFits(overrides, changes)) {
      toaster.create({
        type: "error",
        title: "Too many emphasis changes in this clip",
        description: "Set some captions back to Auto first.",
      });
      return;
    }
    setCaptionEmphasis(changes);
  };

  return (
    <Box {...panelSectionAttribute("emphasis")}>
      <SectionLabel>Emphasis</SectionLabel>
      {row ? (
        <Stack gap="10px">
          <Flex gap="6px" wrap="wrap">
            {row.chips.map((chip) => (
              <EmphasisChip
                key={chip.indices.join("-")}
                chip={chip}
                editable={row.editable}
                join={chip.hero && (row.canJoin || row.joined) ? (row.joined ? "unjoin" : "join") : null}
                onIntent={run}
              />
            ))}
          </Flex>
          {row.editable ? (
            <PanelSegmented
              ariaLabel="Emphasis for this caption"
              size="sm"
              value={row.mode}
              onChange={(mode) => run({ kind: mode === "none" ? "none" : "auto" })}
              items={[
                { value: "auto", label: "Auto" },
                { value: "none", label: "No emphasis" },
              ]}
            />
          ) : (
            <Text fontSize="12px" color="studio.fgMuted">
              Dubbed captions use automatic emphasis.
            </Text>
          )}
        </Stack>
      ) : (
        <Text fontSize="12px" color="studio.fgMuted">
          Move the playhead onto a caption to choose its emphasis.
        </Text>
      )}
    </Box>
  );
}

function EmphasisChip({
  chip,
  editable,
  join,
  onIntent,
}: {
  chip: CaptionEmphasisChip;
  editable: boolean;
  /** The hero chip's Join next toggle: "join" pairs it with the next word, "unjoin" splits the pair. */
  join: "join" | "unjoin" | null;
  onIntent: (intent: CaptionEmphasisIntent) => void;
}) {
  const word = (
    <Flex
      as={editable ? "button" : "span"}
      aria-pressed={editable ? chip.hero : undefined}
      aria-label={editable && !chip.hero ? `Emphasise “${chip.text}”` : undefined}
      align="center"
      minW="0"
      maxW="100%"
      cursor={editable && !chip.hero ? "pointer" : "default"}
      {...chipProps(chip.hero)}
      _hover={editable && !chip.hero ? chipProps(false)._hover : undefined}
      borderEndRadius={join ? "0" : "8px"}
      onClick={editable && !chip.hero ? () => onIntent({ kind: "hero", index: chip.indices[0]! }) : undefined}
    >
      <Text as="span" truncate>
        {chip.text}
      </Text>
    </Flex>
  );
  if (!editable || !join) return word;
  const label = join === "join" ? "Join next word" : "Split the joined words";
  return (
    <Flex minW="0" maxW="100%" gap="1px">
      {word}
      <Flex
        as="button"
        aria-label={label}
        aria-pressed={join === "unjoin"}
        title={label}
        align="center"
        justify="center"
        flexShrink={0}
        cursor="pointer"
        {...chipProps(true)}
        px="8px"
        borderStartRadius="0"
        onClick={() => onIntent({ kind: join })}
      >
        {join === "join" ? <Link2 size={14} aria-hidden /> : <Unlink2 size={14} aria-hidden />}
      </Flex>
    </Flex>
  );
}
