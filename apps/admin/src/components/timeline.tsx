import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";
import { RelativeTime } from "./relative-time";
import { type Tone, TONE_STYLE } from "./tone-badge";

export interface TimelineEntry {
  id: string;
  title: ReactNode;
  at: string | Date;
  tone?: Tone;
  children?: ReactNode;
}

const INK: Record<Tone, string> = {
  neutral: "fg.subtle",
  info: "accent.fg",
  success: "fg.muted",
  warning: "warning.fg",
  danger: "danger.fg",
};

export function Timeline({ entries, empty = "Nothing has happened yet." }: { entries: readonly TimelineEntry[]; empty?: string }) {
  if (entries.length === 0) {
    return (
      <Text fontSize="13px" color="fg.muted">
        {empty}
      </Text>
    );
  }
  return (
    <Stack as="ol" gap="0" listStyleType="none">
      {entries.map((entry, index) => {
        const tone = entry.tone ?? "neutral";
        const Icon = TONE_STYLE[tone].icon;
        return (
          <Flex as="li" key={entry.id} gap="3">
            <Flex direction="column" align="center" flexShrink={0} w="4" aria-hidden>
              <Flex h="5" align="center" color={INK[tone]}>
                <Icon size={tone === "neutral" ? 8 : 14} fill={tone === "neutral" ? "currentColor" : "none"} />
              </Flex>
              {index < entries.length - 1 ? <Box w="1px" flex="1" my="1" bg="border" /> : null}
            </Flex>
            <Box flex="1" minW="0" pb={index < entries.length - 1 ? "4" : "0"} fontSize="13px" lineHeight="20px">
              <Flex justify="space-between" columnGap="3" wrap="wrap">
                <Box fontWeight="500" minW="0" overflowWrap="anywhere">
                  {entry.title}
                </Box>
                <Box color="fg.muted" fontSize="12px" fontVariantNumeric="tabular-nums">
                  <RelativeTime value={entry.at} withTime absolute />
                </Box>
              </Flex>
              {entry.children ? (
                <Box color="fg.muted" mt="0.5" overflowWrap="anywhere">
                  {entry.children}
                </Box>
              ) : null}
            </Box>
          </Flex>
        );
      })}
    </Stack>
  );
}
