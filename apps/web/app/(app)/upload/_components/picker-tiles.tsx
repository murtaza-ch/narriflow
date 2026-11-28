"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Box, chakra, Flex, Stack, Text } from "@chakra-ui/react";
import type { CaptionPreset } from "@narriflow/validators";
import { ArrowUpRight, Check } from "lucide-react";
import { StyleThumb } from "../../_shared/style-thumb";

/** One trigger look for the Recipe and Brand pickers: a playing thumb, a name, one line about it. */
export const PICKER_TRIGGER_PROPS = {
  display: "flex",
  alignItems: "center",
  gap: "3",
  w: "full",
  // A grid item's automatic minimum is its content; zero lets the tile's lines truncate inside its column.
  minW: "0",
  minH: "14",
  ps: "1.5",
  pe: "3",
  py: "1.5",
  borderRadius: "l2",
  bg: "bg.soft",
  textAlign: "left",
  cursor: "pointer",
  transition: "background 120ms ease",
  _hover: { bg: "bg.softHover" },
} as const;

/** A row in a picker popover, shared by both pickers. */
export function PickerRow({
  selected,
  onSelect,
  thumb,
  name,
  line,
  trailing,
  label,
}: {
  selected: boolean;
  onSelect: () => void;
  thumb: ReactNode;
  name: ReactNode;
  line: string;
  trailing?: ReactNode;
  label: string;
}) {
  return (
    <chakra.button
      type="button"
      aria-pressed={selected}
      aria-label={label}
      onClick={onSelect}
      display="flex"
      alignItems="center"
      gap="3"
      w="full"
      p="1.5"
      pe="3"
      borderRadius="l2"
      textAlign="left"
      cursor="pointer"
      bg={selected ? "accent.subtle" : "transparent"}
      transition="background 120ms ease"
      _hover={{ bg: selected ? "accent.subtle" : "bg.softHover" }}
    >
      {thumb}
      <Stack gap="0" flex="1" minW="0">
        <Text as="span" fontSize="13px" fontWeight="500" color="fg" truncate>
          {name}
        </Text>
        <Text as="span" fontSize="12px" color="fg.muted" truncate>
          {line}
        </Text>
      </Stack>
      {trailing}
      <Box w="4" flexShrink={0} color="accent.fg">
        {selected ? <Check size={15} aria-hidden /> : null}
      </Box>
    </chakra.button>
  );
}

/** A small portrait thumb that plays a look, or a neutral stand-in. */
export function PickerThumb({ preset, seed, empty }: { preset: CaptionPreset | null; seed: string; empty?: ReactNode }) {
  return (
    <Box w="30px" flexShrink={0} borderRadius="6px" overflow="hidden">
      {preset ? (
        <StyleThumb preset={preset} seed={seed} boost={2.2} imageSizes="40px" />
      ) : (
        <Flex aspectRatio={9 / 16} w="full" align="center" justify="center" bg="bg.muted" color="fg.muted">
          {empty}
        </Flex>
      )}
    </Box>
  );
}

/** The quiet way out of a picker to where its options are made. */
export function PickerLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Flex asChild align="center" gap="1.5" px="2.5" h="9" borderRadius="l1" fontSize="12px" color="fg.muted" _hover={{ bg: "bg.softHover", color: "fg" }}>
      <Link href={href}>
        {children}
        <ArrowUpRight size={13} aria-hidden />
      </Link>
    </Flex>
  );
}
