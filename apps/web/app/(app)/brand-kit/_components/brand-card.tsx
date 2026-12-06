"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Box, Flex, Stack, Text, chakra } from "@chakra-ui/react";
import { Check, Gem, Lock, Plus, ShieldCheck } from "lucide-react";
import type { CaptionPreset } from "@narriflow/validators";
import { StyleThumb } from "../../_shared/style-thumb";
import { BrandMark, CoverChip, PaletteDots, type BrandColors } from "./brand-kit-ui";
import { LogoLayer } from "./brand-look-preview";
import type { StudioLogo } from "./profile-editor";

/** The card cover is a 16:9 export, so the logo sits where a landscape clip puts it. */
const COVER_CANVAS = { width: 1920, height: 1080 };
const COVER_IMAGE_SIZES = "(min-width: 1280px) 33vw, (min-width: 768px) 50vw, 100vw";

export interface BrandCardProps {
  href: string;
  name: string;
  colors: BrandColors;
  /** The brand's logo where its clips place it; the mark shows it too. */
  logo: StudioLogo | null;
  /** The default look's captions; the studio's starting look when the brand has none. */
  preset: CaptionPreset;
  isDefault: boolean;
  approvalRequired: boolean;
  /** Over the plan's editable count: still usable, not editable until it is the default or another kit is deleted. */
  locked?: boolean;
  /** What the brand has set, e.g. "Logo · 2 looks · Intro · Music". */
  summary: string;
}

/**
 * A brand in the gallery: its default look playing over footage with the
 * logo in place (the light thumb, paused off screen), then its mark, name,
 * palette and what it has set. The whole card opens the studio.
 */
export function BrandCard({ href, name, colors, logo, preset, isDefault, approvalRequired, locked = false, summary }: BrandCardProps) {
  return (
    <Box
      asChild
      display="block"
      className="group"
      bg="bg.subtle"
      borderRadius="l3"
      overflow="hidden"
      _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "2px" }}
    >
      <Link href={href} aria-label={`Open ${name}`}>
        <Box position="relative" overflow="hidden" bg="studio.canvas">
          <Box transition="transform 200ms cubic-bezier(0.22, 1, 0.36, 1)" _groupHover={{ transform: "scale(1.03)" }} _motionReduce={{ transition: "none", transform: "none" }}>
            <StyleThumb preset={preset} seed={href} aspectRatio="16 / 9" boost={0.95} captionTopPct={62} imageSizes={COVER_IMAGE_SIZES}>
              {logo ? <LogoLayer logo={logo} canvas={COVER_CANVAS} /> : null}
            </StyleThumb>
          </Box>
          <Flex position="absolute" top="3" left="3" right="3" justify="space-between" gap="2" pointerEvents="none">
            {isDefault ? <CoverChip icon={<Check size={12} />}>Default</CoverChip> : <span />}
            <Flex gap="2">
              {locked ? <CoverChip icon={<Lock size={12} />}>Locked</CoverChip> : null}
              {approvalRequired ? <CoverChip icon={<ShieldCheck size={12} />}>Approval required</CoverChip> : null}
            </Flex>
          </Flex>
        </Box>
        <Flex align="center" gap="3" minW="0" p="4">
          <BrandMark colors={colors} logoUrl={logo?.url} name={name} size={40} />
          <Stack gap="0.5" minW="0" flex="1">
            <Text fontSize="15px" fontWeight="500" truncate>
              {name}
            </Text>
            <Text fontSize="12.5px" color="fg.muted" truncate>
              {summary}
            </Text>
          </Stack>
          <PaletteDots colors={colors} />
        </Flex>
      </Link>
    </Box>
  );
}

/**
 * The card that ends the gallery: "New brand", or, when the plan's limit is
 * reached and an upgrade lifts it, the same card opening the upgrade.
 */
export function NewBrandCard({ onClick, locked = false, label = "New brand" }: { onClick: () => void; locked?: boolean; label?: ReactNode }) {
  return (
    <chakra.button
      type="button"
      onClick={onClick}
      aria-haspopup="dialog"
      display="flex"
      flexDirection="column"
      alignItems="center"
      justifyContent="center"
      gap="2.5"
      minH="40"
      borderRadius="l3"
      bg="bg.soft"
      color="fg.muted"
      fontSize="14px"
      fontWeight="500"
      cursor="pointer"
      transition="background 150ms ease, color 150ms ease"
      _hover={{ bg: "bg.muted", color: "fg" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "2px" }}
    >
      <Flex boxSize="10" borderRadius="full" bg="bg.subtle" align="center" justify="center" color={locked ? "upgrade.fg" : "fg"}>
        {locked ? <Gem size={18} aria-hidden /> : <Plus size={18} aria-hidden />}
      </Flex>
      {label}
    </chakra.button>
  );
}
