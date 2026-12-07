import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { Check } from "lucide-react";
import type { ReactNode } from "react";

/**
 * Banner that introduces a feature (Vizard's brand kit pattern): what it
 * does, two benefits, one call to action, and an illustration of the feature
 * on the right. `UpgradeHero` is this banner with the upgrade action.
 * `compact` fits a narrow side panel (the Studio's): the illustration sits
 * above the text, at every width.
 */
export function FeatureHero({
  title,
  points,
  action,
  visual,
  compact = false,
}: {
  title: string;
  points: string[];
  action?: ReactNode;
  visual: ReactNode;
  compact?: boolean;
}) {
  return (
    <Flex
      as="section"
      aria-label={title}
      position="relative"
      overflow="hidden"
      borderRadius="l3"
      // Compact (the Studio's empty panels) is a neutral surface: blue marks interactive state only.
      {...(compact ? { bg: "bg.muted" } : { bgGradient: "to-r", gradientFrom: "accent.subtle", gradientTo: "accent.muted" })}
      direction={compact ? "column" : "row"}
      minH={compact ? undefined : { base: "auto", md: "220px" }}
      align="stretch"
    >
      {compact ? (
        <Box position="relative" h="96px" flexShrink={0} aria-hidden="true">
          {visual}
        </Box>
      ) : null}
      <Stack gap={compact ? "2.5" : "4"} px={compact ? "5" : { base: "6", md: "9" }} pt={compact ? "1" : { base: "6", md: "8" }} pb={compact ? "5" : { base: "6", md: "8" }} flex="1" minW="0" justify="center" position="relative" zIndex="1">
        <Text as="h2" textStyle="title" fontSize={compact ? "16px" : { base: "19px", md: "22px" }} lineHeight="1.25" color="fg">
          {title}
        </Text>
        <Stack as="ul" gap="1.5" listStyleType="none">
          {points.map((point) => (
            <Flex as="li" key={point} align="flex-start" gap="2" fontSize={compact ? "13px" : "14px"} color="fg.muted">
              <Box color={compact ? "fg.subtle" : "accent.fg"} mt="0.5" flexShrink={0}>
                <Check size={15} aria-hidden />
              </Box>
              {point}
            </Flex>
          ))}
        </Stack>
        {action ? <Box pt="2">{action}</Box> : null}
      </Stack>
      {compact ? null : (
        <Box display={{ base: "none", md: "block" }} position="relative" flexShrink={0} w={{ md: "320px", xl: "400px" }} aria-hidden="true">
          {visual}
        </Box>
      )}
    </Flex>
  );
}
