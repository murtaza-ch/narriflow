import { Flex, Stack, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";

/**
 * The first cell of a list: the record's name with one line under it, after an
 * optional avatar or tile.
 */
export function Identity({
  media,
  title,
  badge,
  detail,
}: {
  media?: ReactNode;
  title: ReactNode;
  /** A small marker beside the name. */
  badge?: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <Flex align="center" gap="2.5" minW="0">
      {media}
      <Stack gap="0" minW="0">
        <Flex align="center" gap="1.5" minW="0">
          <Text truncate fontWeight="500" color="fg">
            {title}
          </Text>
          {badge}
        </Flex>
        {detail ? (
          <Text truncate fontSize="12px" lineHeight="16px" color="fg.muted" fontWeight="400">
            {detail}
          </Text>
        ) : null}
      </Stack>
    </Flex>
  );
}
