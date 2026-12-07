"use client";

import { Box, chakra, Flex, Stack, Text, Tooltip } from "@chakra-ui/react";
import { HardDrive, Info, Layers, type LucideIcon, Type } from "lucide-react";
import type { ReactNode } from "react";
import { formatStorage, formatStorageLimit } from "@/lib/asset-library/format";
import { HINT_POSITIONER } from "./hint-positioner";

export const STORAGE_HELP = "Fonts and media you upload count toward storage. Deleting a file frees its space right away.";
const STORAGE_RULE = "Deleting a file frees its space right away.";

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

const GIB = 1024 ** 3;

/**
 * "249.9 GB" free, or "Over by 12.0 GB" once the files pass the limit. From 100 GB the meter writes whole GB, which
 * would call 69 MB used "250 GB free"; free space keeps one decimal, rounded down so it never overstates the room left.
 */
export function freeText(usedBytes: number, limitBytes: number): { label: string; value: string } {
  if (usedBytes > limitBytes) return { label: "Over by", value: formatStorage(usedBytes - limitBytes) };
  const free = limitBytes - usedBytes;
  return { label: "Free", value: free >= 100 * GIB ? `${(Math.floor((free / GIB) * 10) / 10).toFixed(1)} GB` : formatStorage(free) };
}

/** "3 of 20", or "3" when the plan has no font cap. */
export function fontSlotsText(fonts: { used: number; limit: number | null }): string {
  return fonts.limit === null ? `${fonts.used}` : `${fonts.used} of ${fonts.limit}`;
}

function HelpRow({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <Flex align="center" gap="2">
      <Flex boxSize="22px" flexShrink={0} borderRadius="6px" bg="bg.emphasized" color="fg.muted" align="center" justify="center">
        <Icon size={12} aria-hidden />
      </Flex>
      <Text flex="1" fontSize="12px" color="fg.muted">
        {label}
      </Text>
      {children}
    </Flex>
  );
}

const CHIP = { fontFamily: "mono", fontSize: "10.5px", fontWeight: "500", px: "1.5", py: "0.5", borderRadius: "5px", bg: "bg.emphasized", color: "fg" } as const;

/**
 * The storage meter in the page header (plan 5.1): a 160 px soft bar, the figures and the help tooltip. The tooltip
 * shows what the bar doesn't (space left, font slots, what counts) so no figure is repeated.
 */
export function StorageMeter({ usedBytes, limitBytes, fonts }: { usedBytes: number; limitBytes: number; fonts: { used: number; limit: number | null } }) {
  const tone = meterTone(usedBytes, limitBytes);
  const percent = limitBytes > 0 ? Math.min(100, (usedBytes / limitBytes) * 100) : 100;
  const text = meterText(usedBytes, limitBytes);
  const free = freeText(usedBytes, limitBytes);
  const slots = fontSlotsText(fonts);
  const fontLabel = fonts.limit === null ? "Fonts" : "Font slots";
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
            aria-label={`About storage. ${free.label} ${free.value}. ${fontLabel} ${slots}. ${STORAGE_HELP}`}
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
          <Tooltip.Content w="256px" bg="bg.muted" color="fg" borderRadius="8px" boxShadow="none" px="3" py="2.5" aria-hidden="true">
            <Stack gap="7px">
              <HelpRow icon={HardDrive} label={free.label}>
                <Text fontSize="12px" fontWeight="500" fontVariantNumeric="tabular-nums" color={tone === "danger" ? "danger.fg" : "fg"}>
                  {free.value}
                </Text>
              </HelpRow>
              <HelpRow icon={Type} label={fontLabel}>
                <Text fontSize="12px" fontWeight="500" fontVariantNumeric="tabular-nums">
                  {slots}
                </Text>
              </HelpRow>
              <HelpRow icon={Layers} label="Counts">
                <Flex gap="1">
                  <Text {...CHIP}>Fonts</Text>
                  <Text {...CHIP}>Media</Text>
                </Flex>
              </HelpRow>
            </Stack>
            <Text mt="2.5" fontSize="11.5px" color="fg.subtle" lineHeight="1.45">
              {STORAGE_RULE}
            </Text>
          </Tooltip.Content>
        </Tooltip.Positioner>
      </Tooltip.Root>
    </Flex>
  );
}
