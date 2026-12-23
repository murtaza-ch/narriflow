import { Box, Flex, Link as ChakraLink, Text } from "@chakra-ui/react";
import { ChevronRight } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { share } from "./math";

export interface RankedItem {
  id: string;
  label: ReactNode;
  value: number;
  /** The value as it reads, such as `$58` or `12`. */
  display: string;
  /** Muted, before the value: a second fact about the row. */
  note?: ReactNode;
  /** Wraps the row in the router link it leads to. */
  link?: (row: ReactNode) => ReactElement;
  /** The full or raw form, on hover. */
  title?: string;
}

/** A wash of the series colour, so the name on the bar stays readable. */
const FILL = {
  primary: { base: "blue.600/12", _dark: "blue.500/20" },
  danger: { base: "danger.solid/9", _dark: "danger.solid/18" },
} as const;

/**
 * Horizontal bars, largest first as given: the name on its bar, the value at
 * the right. The bars are measured against the largest value shown.
 */
export function RankedBars({
  items,
  tone = "primary",
  max,
  label,
}: {
  items: readonly RankedItem[];
  tone?: keyof typeof FILL;
  /** When some rows are hidden, the value the longest bar stands for. */
  max?: number;
  label: string;
}) {
  const top = max ?? Math.max(0, ...items.map((item) => item.value));
  // Rows with and without a destination keep their figures in one column.
  const linked = items.some((item) => item.link);
  return (
    <Flex as="ul" aria-label={label} direction="column" gap="1" listStyleType="none">
      {items.map((item) => (
        <Box as="li" key={item.id}>
          <Row item={item} width={share(item.value, top)} fill={FILL[tone]} linked={linked} />
        </Box>
      ))}
    </Flex>
  );
}

function Row({ item, width, fill, linked }: { item: RankedItem; width: number; fill: (typeof FILL)[keyof typeof FILL]; linked: boolean }) {
  const row = (
    <Flex align="center" gap="3" minH="8" fontSize="13px" lineHeight="20px">
      <Flex position="relative" flex="1" minW="0" alignSelf="stretch" align="center">
        {width > 0 ? <Box aria-hidden position="absolute" insetY="0" insetStart="0" w={`${width * 100}%`} minW="4px" bg={fill} borderRadius="6px" /> : null}
        <Text position="relative" px="2" py="1" minW="0" truncate>
          {item.label}
        </Text>
      </Flex>
      {item.note ? (
        <Text flexShrink={0} fontSize="12px" color="fg.muted" fontVariantNumeric="tabular-nums">
          {item.note}
        </Text>
      ) : null}
      <Text flexShrink={0} minW="10" textAlign="end" fontWeight="600" fontVariantNumeric="tabular-nums" color={item.value === 0 ? "fg.muted" : undefined}>
        {item.display}
      </Text>
      {linked ? (
        <Box aria-hidden flexShrink={0} w="3.5" color="fg.muted">
          {item.link ? <ChevronRight size={14} /> : null}
        </Box>
      ) : null}
    </Flex>
  );
  if (!item.link) return <Box title={item.title}>{row}</Box>;
  return (
    <ChakraLink
      asChild
      display="block"
      color="fg"
      title={item.title}
      borderRadius="6px"
      _hover={{ bg: "bg.soft", textDecoration: "none" }}
      _focusVisible={{ outlineOffset: "0" }}
    >
      {item.link(row)}
    </ChakraLink>
  );
}
