"use client";

import { Box, chakra, Flex, Text, Tooltip } from "@chakra-ui/react";
import { Info } from "lucide-react";
import { formatStorage, formatStorageLimit } from "@/lib/asset-library/format";
import { HINT_POSITIONER } from "./hint-positioner";

export const STORAGE_HELP = "Fonts and media you upload count toward storage. Deleting a file frees its space right away.";

export type MeterTone = "accent" | "warning" | "danger";

/** Accent below 90%, warning from 90%, danger once the files are over the limit. */
export function meterTone(usedBytes: number, limitBytes: number): MeterTone {
  if (limitBytes <= 0) return usedBytes > 0 ? "danger" : "accent";
  if (usedBytes > limitBytes) return "danger";
  return usedBytes / limitBytes >= 0.9 ? "warning" : "accent";
}

/** "12.4 GB of 100 GB"; over the limit the real figures, "182 GB of 100 GB". */
export function meterText(usedBytes: number, limitBytes: number): string {
  return `${formatStorage(usedBytes)} of ${formatStorageLimit(limitBytes)}`;
}

/** The storage meter in the page header (plan 5.1): a 160 px soft bar, the figures and the help tooltip. */
export function StorageMeter({ usedBytes, limitBytes }: { usedBytes: number; limitBytes: number }) {
  const tone = meterTone(usedBytes, limitBytes);
  const percent = limitBytes > 0 ? Math.min(100, (usedBytes / limitBytes) * 100) : 100;
  const text = meterText(usedBytes, limitBytes);
  return (
    <Flex align="center" gap="3" minW="0" data-tone={tone}>
      <Box
        role="meter"
        aria-label="Storage used"
        aria-valuemin={0}
        aria-valuemax={limitBytes}
        aria-valuenow={Math.min(usedBytes, limitBytes)}
        aria-valuetext={text}
        w="160px"
        maxW="40vw"
        h="6px"
        flexShrink={1}
        bg="bg.soft"
        borderRadius="full"
        overflow="hidden"
      >
        <Box h="full" w={`${percent}%`} bg={`${tone}.solid`} borderRadius="full" transition="width 300ms ease, background 200ms ease" />
      </Box>
      <Text fontSize="13px" fontVariantNumeric="tabular-nums" color={tone === "danger" ? "danger.fg" : "fg.muted"} whiteSpace="nowrap">
        {text}
      </Text>
      <Tooltip.Root openDelay={150} closeDelay={0} positioning={{ placement: "bottom-end" }}>
        <Tooltip.Trigger asChild>
          <chakra.button
            type="button"
            aria-label={`About storage. ${STORAGE_HELP}`}
            display="inline-flex"
            alignItems="center"
            justifyContent="center"
            boxSize="6"
            ms="-1.5"
            borderRadius="full"
            color="fg.subtle"
            cursor="help"
            _hover={{ color: "fg", bg: "bg.soft" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "1px" }}
          >
            <Info size={14} aria-hidden />
          </chakra.button>
        </Tooltip.Trigger>
        <Tooltip.Positioner {...HINT_POSITIONER}>
          <Tooltip.Content maxW="260px" bg="bg.muted" color="fg" borderRadius="l2" boxShadow="none" px="3" py="2" fontSize="12px" lineHeight="1.5">
            {STORAGE_HELP}
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Tooltip.Root>
    </Flex>
  );
}
