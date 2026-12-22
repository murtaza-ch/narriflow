import { Box, Flex, Heading, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";

/**
 * The one surface: charts, tables, lists and detail sections all sit in it.
 * `flush` lets rows reach the edges; what renders inside can read the inset it
 * should keep from `--panel-inset`, so its first column lines up with the title.
 */
export function Panel({
  title,
  label,
  description,
  actions,
  footer,
  flush = false,
  children,
}: {
  title?: string;
  /** Names a panel that shows no title. */
  label?: string;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  children: ReactNode;
}) {
  const headed = Boolean(title || actions);
  return (
    <Flex
      as="section"
      aria-label={label ?? title}
      direction="column"
      minW="0"
      bg="bg.panel"
      borderWidth="1px"
      borderColor="border.card"
      borderRadius="12px"
      // Clips rows to the corners without becoming a scroll box, so sticky headers still stick.
      overflow={flush ? "clip" : undefined}
    >
      {headed ? (
        <Flex align="center" justify="space-between" gap="3" wrap="wrap" px="4" pt="4" pb="3">
          <Box minW="0">
            {title ? (
              <Heading as="h2" fontSize="14px" lineHeight="20px" fontWeight="600" letterSpacing="0">
                {title}
              </Heading>
            ) : null}
            {description ? (
              <Text fontSize="12px" lineHeight="16px" color="fg.muted" mt="0.5">
                {description}
              </Text>
            ) : null}
          </Box>
          {actions}
        </Flex>
      ) : null}
      <Box
        flex="1"
        minW="0"
        px={flush ? "0" : "4"}
        pb={flush ? "0" : "4"}
        pt={flush || headed ? "0" : "4"}
        css={{ "--panel-inset": flush ? "var(--chakra-spacing-4)" : "0px" }}
      >
        {children}
      </Box>
      {footer ? (
        <Box borderTopWidth="1px" borderColor="border.subtle" px="4" py="2.5" fontSize="13px">
          {footer}
        </Box>
      ) : null}
    </Flex>
  );
}
