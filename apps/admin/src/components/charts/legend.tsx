import { Box, Flex, Text } from "@chakra-ui/react";
import { chartVars, type ChartTone, toneColor } from "./colors";

export function Swatch({ tone }: { tone: ChartTone }) {
  return <Box aria-hidden css={chartVars} flexShrink="0" boxSize="8px" borderRadius="2px" bg={toneColor(tone)} />;
}

/** For two series or more. One series is named by its heading. */
export function Legend({ items }: { items: readonly { label: string; tone: ChartTone }[] }) {
  return (
    <Flex as="ul" listStyleType="none" gap="4" wrap="wrap" fontSize="12px" color="fg.muted">
      {items.map((item) => (
        <Flex as="li" key={item.label} align="center" gap="1.5">
          <Swatch tone={item.tone} />
          <Text>{item.label}</Text>
        </Flex>
      ))}
    </Flex>
  );
}

/** One line where a plot would have nothing to show. */
export function ChartEmpty({ children }: { children: string }) {
  return (
    <Text fontSize="13px" color="fg.muted">
      {children}
    </Text>
  );
}
