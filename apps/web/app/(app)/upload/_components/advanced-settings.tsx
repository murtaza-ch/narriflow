"use client";

import { useState } from "react";
import { Box, chakra, Flex, Stack, Text } from "@chakra-ui/react";
import { ChevronDown } from "lucide-react";
import type { ClipPlatformTarget } from "@narriflow/validators";
import { SocialPlatformMark } from "@/lib/social-platform-mark";
import { ChoiceChip } from "../../_shared/choice-chip";
import { ToneChips, toneWords } from "../../_shared/tone-chips";

const platformOptions = [
  { value: "tiktok", label: "TikTok", short: "TikTok" },
  { value: "youtube_shorts", label: "YouTube Shorts", short: "Shorts" },
  { value: "instagram_reels", label: "Instagram Reels", short: "Reels" },
] as const;

interface AdvancedSettingsProps {
  platformTargets: ClipPlatformTarget[];
  onPlatformTargetsChange: (value: ClipPlatformTarget[]) => void;
  toneConstraints: string;
  onToneConstraintsChange: (value: string) => void;
}

/** Optional generation preferences shared by every import source. */
export function AdvancedSettings({
  platformTargets,
  onPlatformTargetsChange,
  toneConstraints,
  onToneConstraintsChange,
}: AdvancedSettingsProps) {
  const [open, setOpen] = useState(false);

  const togglePlatform = (value: ClipPlatformTarget) => {
    onPlatformTargetsChange(
      platformTargets.includes(value)
        ? platformTargets.filter((target) => target !== value)
        : [...platformTargets, value],
    );
  };
  // The collapsed row says what's set, so most people never need to open it.
  const summary =
    platformTargets.length === platformOptions.length
      ? "All platforms"
      : platformOptions
          .filter((option) => platformTargets.includes(option.value))
          .map((option) => option.short)
          .join(", ") || "No platform";

  return (
    <Box>
      <chakra.button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        display="flex"
        alignItems="center"
        gap="2"
        w="full"
        minH="44px"
        px="3"
        borderRadius="l2"
        bg="bg.soft"
        fontSize="14px"
        color="fg"
        cursor="pointer"
        transition="background 120ms ease"
        _hover={{ bg: "bg.softHover" }}
      >
        Advanced
        <Text as="span" ms="auto" fontSize="13px" color="fg.muted" truncate>
          {summary}
        </Text>
        <Box
          color="fg.muted"
          flexShrink={0}
          transform={open ? "rotate(180deg)" : undefined}
          transition="transform 200ms cubic-bezier(0.22, 1, 0.36, 1)"
        >
          <ChevronDown size={15} />
        </Box>
      </chakra.button>

      {open && (
        <Stack gap="5" px="1" pt="4" animation="fade-up">
          <Box>
            <Text textStyle="eyebrow" color="fg.muted" mb="2">
              Platform targets
            </Text>
            {/* The same named values the old checkboxes carried. */}
            {platformTargets.map((target) => (
              <input key={target} type="hidden" name="platformTargets" value={target} />
            ))}
            <Flex gap="2" flexWrap="wrap" role="group" aria-label="Platform targets">
              {platformOptions.map((option) => {
                const on = platformTargets.includes(option.value);
                return (
                  <ChoiceChip
                    key={option.value}
                    on={on}
                    onToggle={() => togglePlatform(option.value)}
                    icon={<SocialPlatformMark platform={option.value} size="5" />}
                  >
                    {option.label}
                  </ChoiceChip>
                );
              })}
            </Flex>
          </Box>

          <Box>
            <Text textStyle="eyebrow" color="fg.muted" mb="2">
              Tone preferences
            </Text>
            <input type="hidden" name="toneConstraints" value={toneConstraints} />
            <ToneChips value={toneWords(toneConstraints)} onChange={(tones) => onToneConstraintsChange(tones.join(", "))} />
          </Box>
        </Stack>
      )}
    </Box>
  );
}
