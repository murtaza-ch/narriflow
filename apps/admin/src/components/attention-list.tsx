/**
 * What needs a person, most urgent first: severity, one sentence, its age and
 * where to deal with it. It goes in a `flush` panel so rows reach the edges.
 */
import { Box, chakra, Flex, Icon, Link as ChakraLink, Text, VisuallyHidden } from "@chakra-ui/react";
import { Link, type LinkProps } from "@tanstack/react-router";
import { ChevronRight, OctagonX, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { formatAge, formatInstant } from "../lib/format";

export interface AttentionItem {
  id: string;
  severity: "critical" | "warning";
  /** One sentence. */
  summary: ReactNode;
  /** When it started; shown as an age. */
  since?: string | Date | null;
  /** Only where the destination shows exactly this. */
  destination?: { label: string; link: LinkProps };
}

const SEVERITY = {
  critical: { icon: OctagonX, color: "danger.fg", label: "Critical" },
  warning: { icon: TriangleAlert, color: "warning.fg", label: "Warning" },
} as const;

export function AttentionList({ items, limit = 3 }: { items: readonly AttentionItem[]; limit?: number }) {
  const [all, setAll] = useState(false);
  const ordered = [...items].sort((a, b) => Number(b.severity === "critical") - Number(a.severity === "critical"));
  const shown = all ? ordered : ordered.slice(0, limit);
  const more = ordered.length - limit;

  return (
    <Box>
      <Box as="ul" listStyleType="none">
        {shown.map((item) => (
          <AttentionRow key={item.id} item={item} />
        ))}
      </Box>
      {more > 0 ? (
        <chakra.button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          w="full"
          textAlign="start"
          px="4"
          minH="9"
          fontSize="13px"
          color="fg.muted"
          borderTopWidth="1px"
          borderColor="border.subtle"
          cursor="pointer"
          _hover={{ color: "fg", bg: "bg.soft" }}
          _focusVisible={{ outlineOffset: "-2px" }}
        >
          {all ? "Show fewer" : `Show ${more} more`}
        </chakra.button>
      ) : null}
    </Box>
  );
}

function AttentionRow({ item }: { item: AttentionItem }) {
  const severity = SEVERITY[item.severity];
  const since = item.since ? new Date(item.since) : null;
  return (
    <Flex
      as="li"
      align="flex-start"
      gap="3"
      px="4"
      py="3"
      minH="11"
      borderTopWidth="1px"
      borderColor="border.subtle"
      _first={{ borderTopWidth: "0" }}
    >
      <Icon color={severity.color} boxSize="4" mt="0.5" flexShrink={0} aria-hidden>
        <severity.icon />
      </Icon>
      <Flex flex="1" minW="0" wrap="wrap" columnGap="4" rowGap="1" justify="space-between" fontSize="13px" lineHeight="20px">
        <Text fontWeight="500" minW="0" overflowWrap="anywhere" flex="1 1 240px">
          <VisuallyHidden>{severity.label}: </VisuallyHidden>
          {item.summary}
        </Text>
        {since || item.destination ? (
          <Flex gap="4" align="center">
            {since ? (
              <Text as="span" fontSize="12px" color="fg.muted" fontVariantNumeric="tabular-nums" title={formatInstant(since)}>
                {formatAge(since)}
              </Text>
            ) : null}
            {item.destination ? (
              <ChakraLink asChild color="accent.fg" fontWeight="500" whiteSpace="nowrap">
                <Link {...item.destination.link}>
                  {item.destination.label}
                  <ChevronRight size={14} aria-hidden />
                </Link>
              </ChakraLink>
            ) : null}
          </Flex>
        ) : null}
      </Flex>
    </Flex>
  );
}
