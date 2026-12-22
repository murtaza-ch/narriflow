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
        const { palette, icon: Icon } = TONE_STYLE[entry.tone ?? "neutral"];
        return (
          <Flex as="li" key={entry.id} gap="3">
            <Flex direction="column" align="center" flexShrink={0} aria-hidden>
              <Flex boxSize="6" borderRadius="full" align="center" justify="center" colorPalette={palette} bg="colorPalette.subtle" color="colorPalette.fg">
                <Icon size={12} />
              </Flex>
              {index < entries.length - 1 ? <Box w="1px" flex="1" bg="border" /> : null}
            </Flex>
            <Box flex="1" minW="0" pb="4">
              <Flex justify="space-between" gap="3" fontSize="13px">
                <Box fontWeight="500" minW="0">
                  {entry.title}
                </Box>
                <Box color="fg.muted" fontSize="12px">
                  <RelativeTime value={entry.at} />
                </Box>
              </Flex>
              {entry.children ? (
                <Box fontSize="13px" color="fg.muted" mt="0.5">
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
