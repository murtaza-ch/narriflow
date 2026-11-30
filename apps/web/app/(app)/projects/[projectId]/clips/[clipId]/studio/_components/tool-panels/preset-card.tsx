"use client";

import { memo } from "react";
import { Box, Flex, Text } from "@chakra-ui/react";
import { Pencil } from "lucide-react";
import type { NamedCaptionPreset } from "@narriflow/validators";
import { preloadCaptionCardFaces } from "../../../../../../../_shared/caption-card-clip";
import { hasRecordedCardClip } from "../../../../../../../_shared/caption-card-clips";
import { CaptionPresetCardMedia } from "../../../../../../../_shared/caption-preset-card-media";
import { SelectedCheck, tileProps } from "./panel-ui";

/** The pencil is shown on the selected card, on hover or keyboard focus within a card, and always on touch screens. */
const EDIT_ATTRIBUTE = "data-preset-edit";
const revealEdit = {
  [`&:hover [${EDIT_ATTRIBUTE}], &:focus-within [${EDIT_ATTRIBUTE}]`]: { opacity: 1 },
  "@media (hover: none)": { [`& [${EDIT_ATTRIBUTE}]`]: { opacity: 1 } },
} as const;

/**
 * One caption preset in the gallery. Dynamic and Scene Styles play their pre-rendered clip (the live painters, recorded);
 * classic styles, and a carded style not recorded yet, draw their sample live. The pencil is a sibling of the card's button
 * (no nested buttons) and opens the preset's Customize settings. Memoised: the grid re-renders on each caption edit, a card
 * only when it is (de)selected.
 */
export const PresetCard = memo(function PresetCard({
  namedPreset,
  isSelected,
  onSelect,
  onCustomize,
}: {
  namedPreset: NamedCaptionPreset;
  isSelected: boolean;
  onSelect: (presetId: string) => void;
  onCustomize: (presetId: string) => void;
}) {
  const clip = hasRecordedCardClip(namedPreset);
  return (
    <Box position="relative" minW={0} css={revealEdit}>
      <Box
        as="button"
        onClick={() => onSelect(namedPreset.id)}
        onPointerEnter={clip ? () => preloadCaptionCardFaces(namedPreset.id) : undefined}
        w="100%"
        minW={0}
        p="6px"
        aria-label={`${namedPreset.name} caption preset`}
        aria-pressed={isSelected}
        textAlign="left"
        {...tileProps(isSelected)}
        _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
      >
        <Box position="relative" borderRadius="8px" overflow="hidden" bg="studio.canvas">
          <CaptionPresetCardMedia namedPreset={namedPreset} imageSizes="150px" />
          <SelectedCheck show={isSelected} side="start" />
        </Box>
        <Text fontSize="13px" fontWeight="500" color={isSelected ? "studio.accentFg" : "studio.fg"} truncate px="4px" pt="8px" pb="2px">
          {namedPreset.name}
        </Text>
      </Box>
      <Flex
        as="button"
        {...{ [EDIT_ATTRIBUTE]: "" }}
        aria-label={`Customize ${namedPreset.name}`}
        title="Customize"
        position="absolute"
        top="12px"
        insetEnd="12px"
        zIndex="1"
        boxSize="28px"
        align="center"
        justify="center"
        borderRadius="full"
        border="none"
        // One dark translucent circle in every state (selected, card hover, focus, its own hover) so it reads on bright thumbnails.
        bg="studio.scrim"
        backdropFilter="blur(6px)"
        color="white"
        cursor="pointer"
        opacity={isSelected ? 1 : 0}
        transition="opacity 120ms ease, background 120ms ease"
        _hover={{ bg: "studio.scrimStrong" }}
        _focusVisible={{ opacity: 1, outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
        onClick={() => onCustomize(namedPreset.id)}
      >
        <Pencil size={13} aria-hidden />
      </Flex>
    </Box>
  );
});
