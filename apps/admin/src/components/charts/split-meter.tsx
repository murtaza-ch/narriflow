import { Box, Flex, Text } from "@chakra-ui/react";
import { chartVars, type ChartTone, toneColor } from "./colors";
import { share } from "./math";

export interface Segment {
  label: string;
  value: number;
  /** The value as it reads. */
  display: string;
  /** `track` for what is left over: the meter's own background. */
  tone: ChartTone | "track";
}

const fill = (tone: Segment["tone"]) => (tone === "track" ? "border.emphasized" : toneColor(tone));

/**
 * One whole split into two or three parts, with every figure in its legend.
 * A total of zero leaves an empty track.
 */
export function SplitMeter({ segments, total, label }: { segments: readonly Segment[]; total?: number; label: string }) {
  const whole = total ?? segments.reduce((sum, segment) => sum + segment.value, 0);
  return (
    <Box css={chartVars}>
      <Flex
        role="img"
        aria-label={`${label}: ${segments.map((segment) => `${segment.label} ${segment.display}`).join(", ")}`}
        h="2"
        gap="2px"
        borderRadius="full"
        overflow="hidden"
        bg="bg.soft"
      >
        {segments.map((segment) =>
          segment.value > 0 && whole > 0 ? (
            <Box key={segment.label} flexBasis={`${share(segment.value, whole) * 100}%`} minW="3px" bg={fill(segment.tone)} />
          ) : null,
        )}
      </Flex>
      <Flex as="ul" listStyleType="none" mt="2" columnGap="4" rowGap="1" wrap="wrap" fontSize="12px" lineHeight="16px">
        {segments.map((segment) => (
          <Flex as="li" key={segment.label} align="center" gap="1.5">
            <Box aria-hidden boxSize="8px" borderRadius="2px" bg={fill(segment.tone)} />
            <Text color="fg.muted">{segment.label}</Text>
            <Text fontWeight="600" fontVariantNumeric="tabular-nums">
              {segment.display}
            </Text>
          </Flex>
        ))}
      </Flex>
    </Box>
  );
}
