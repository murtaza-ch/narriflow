"use client";

import { useId, type ReactElement, type ReactNode } from "react";
import { Flex, Popover, Portal, Text } from "@chakra-ui/react";
import type { CaptionPreset } from "@narriflow/validators";
import { EmojiSwitch } from "../emoji/emoji-style-controls";
import { useStudio } from "../studio-shell";

// The transcript header's Subtitle settings: the caption style's own switches, written through
// `setCaptionPreset` as the Captions panel writes them. Emojis only turns the layer on or off; it
// never starts the AI.

const SETTINGS: readonly { label: string; on: (preset: CaptionPreset) => boolean; patch: (on: boolean) => Partial<CaptionPreset> }[] = [
  { label: "Show subtitles", on: (preset) => preset.visible !== false, patch: (on) => ({ visible: on }) },
  { label: "Punctuation", on: (preset) => preset.punctuation !== false, patch: (on) => ({ punctuation: on }) },
  { label: "Emojis", on: (preset) => preset.emojis === true, patch: (on) => ({ emojis: on }) },
];

/**
 * `trigger` renders the header's icon button: it gets the popover's trigger id (so a tooltip can share
 * the trigger) and a wrapper that makes an element the popover trigger. Opens under it, right-aligned.
 */
export function TranscriptSettings({ trigger }: { trigger: (triggerId: string, asTrigger: (button: ReactElement) => ReactNode) => ReactNode }) {
  const { captionPreset, setCaptionPreset } = useStudio("captionPreset", "setCaptionPreset");
  const triggerId = useId();
  return (
    <Popover.Root ids={{ trigger: triggerId }} positioning={{ placement: "bottom-end", gutter: 6 }} lazyMount unmountOnExit>
      {trigger(triggerId, (button) => <Popover.Trigger asChild>{button}</Popover.Trigger>)}
      <Portal>
        <Popover.Positioner className="dark" data-theme="dark">
          <Popover.Content w="220px" p="1.5" bg="studio.surface" color="studio.fg" borderWidth="0" borderRadius="12px" boxShadow="none" aria-label="Subtitle settings">
            <Text px="2" pt="1" pb="1.5" fontSize="12px" fontWeight="600" color="studio.fgMuted">
              Subtitle settings
            </Text>
            {SETTINGS.map((setting) => (
              <Flex key={setting.label} align="center" justify="space-between" gap="3" h="36px" px="2" borderRadius="8px">
                <Text fontSize="13px">{setting.label}</Text>
                <EmojiSwitch
                  label={setting.label}
                  checked={setting.on(captionPreset)}
                  onChange={(on) => setCaptionPreset((preset) => ({ ...preset, ...setting.patch(on) }))}
                />
              </Flex>
            ))}
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
