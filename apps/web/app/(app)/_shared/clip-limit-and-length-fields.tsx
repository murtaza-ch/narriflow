"use client";

import { useState } from "react";
import { Box, Flex, Text } from "@chakra-ui/react";
import { NumberInput } from "@narriflow/ui/components/number-input";
import { Select } from "@narriflow/ui/components/select";
import { type ClipLengthRange, type ContentPack, MAX_CLIPS_LIMIT, userErrorMessage } from "@narriflow/validators";
import { ChoiceChip } from "./choice-chip";
import { CLIP_LENGTH_LABELS, clipLengthsTooLong, offeredClipLengths, toggleClipLength } from "./clip-limit-and-lengths";
import { InlineLabel } from "./settings-fields";

const LIMIT_PRESETS = [3, 5, 10, 20, 40];
const DEFAULT_CUSTOM_LIMIT = 10;

const limitItems = [
  { value: "auto", label: "Auto", description: "Every good clip we find" },
  ...LIMIT_PRESETS.map((limit) => ({ value: String(limit), label: `Up to ${limit}` })),
  { value: "custom", label: "Custom" },
];

/** The most clips a video makes: Auto, a common limit, or a typed one. */
export function ClipLimitField({
  value,
  onChange,
  disabled = false,
}: {
  value: ContentPack["maxClips"];
  onChange: (value: ContentPack["maxClips"]) => void;
  disabled?: boolean;
}) {
  // "Custom" stays open on a number the list also has; a limit the list lacks always shows as custom.
  const [customChosen, setCustomChosen] = useState(false);
  const custom = value !== null && (customChosen || !LIMIT_PRESETS.includes(value));
  // What is typed while it isn't a limit yet (empty, or 0); the last valid limit stays the choice.
  const [typed, setTyped] = useState<string | null>(null);

  function choose(choice: string) {
    setTyped(null);
    setCustomChosen(choice === "custom");
    if (choice === "custom") onChange(value ?? DEFAULT_CUSTOM_LIMIT);
    else onChange(choice === "auto" ? null : Number(choice));
  }

  function type(text: string) {
    const limit = Number(text);
    if (!Number.isInteger(limit) || limit < 1) return setTyped(text);
    setTyped(null);
    setCustomChosen(true);
    onChange(Math.min(limit, MAX_CLIPS_LIMIT));
  }

  return (
    <Flex gap="2">
      <Select
        ariaLabel="Number of clips"
        items={limitItems}
        value={value === null ? "auto" : custom ? "custom" : String(value)}
        onValueChange={choose}
        startElement={<InlineLabel>Number of clips</InlineLabel>}
        disabled={disabled}
        size="md"
        flex="1"
        minW="0"
      />
      {custom ? (
        <NumberInput
          value={typed ?? String(value)}
          onValueChange={type}
          min={1}
          max={MAX_CLIPS_LIMIT}
          clampValueOnBlur={false}
          disabled={disabled}
          w="88px"
          flexShrink={0}
          inputProps={{ "aria-label": "Most clips to make", onBlur: () => setTyped(null) }}
        />
      ) : null}
    </Flex>
  );
}

/** Which clip lengths to look for: Auto, or any mix of the lengths the video has room for. */
export function ClipLengthField({
  value,
  onChange,
  videoSec = null,
  disabled = false,
}: {
  value: ClipLengthRange[];
  onChange: (value: ClipLengthRange[]) => void;
  /** Seconds of video the clips come from, when known. */
  videoSec?: number | null;
  disabled?: boolean;
}) {
  const ranges: ClipLengthRange[] = ["auto", ...offeredClipLengths(videoSec)];
  return (
    <Box>
      <Text fontSize="13px" fontWeight="500" color="fg" mb="2">
        Clip length
      </Text>
      <Flex gap="1.5" wrap="wrap" role="group" aria-label="Clip length">
        {ranges.map((range) => (
          <ChoiceChip key={range} on={value.includes(range)} onToggle={() => onChange(toggleClipLength(value, range, videoSec))} disabled={disabled}>
            {CLIP_LENGTH_LABELS[range]}
          </ChoiceChip>
        ))}
      </Flex>
      {clipLengthsTooLong(value, videoSec) ? (
        // A run with these settings would be refused with the same words.
        <Text role="status" fontSize="12px" color="warning.fg" mt="2">
          {userErrorMessage("clip_length_exceeds_source")}
        </Text>
      ) : null}
      <Text fontSize="12px" color="fg.muted" mt="2">
        We look for at least one clip of each length you choose. Lengths apply before silence removal and your edits.
      </Text>
    </Box>
  );
}
