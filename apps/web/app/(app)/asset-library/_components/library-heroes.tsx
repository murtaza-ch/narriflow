"use client";

import { Box, type BoxProps, Flex, Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { PLAN_CATALOG, type PricingTier, planUpgradeHighlight } from "@narriflow/validators";
import { Film, Gem, Image as ImageIcon, Music, Type } from "lucide-react";
import { FeatureHero } from "../../_components/feature-hero";
import { UpgradeHero, useUpgrade } from "../../_components/upgrade";
import type { MediaTab } from "./library-api";

/** The five empty states, worded as plan 5.1. */
export const EMPTY_COPY = {
  fonts: { title: "No fonts yet", body: "Upload a font to use it in captions, text and brand kits." },
  all: { title: "No media yet", body: "Upload images, videos and audio to use in any clip." },
  image: { title: "No images yet", body: "Upload a PNG, JPG, WebP, SVG or GIF." },
  video: { title: "No videos yet", body: "Upload an MP4 or MOV." },
  audio: { title: "No audio yet", body: "Upload an MP3, WAV or M4A." },
} as const satisfies Record<"fonts" | MediaTab, { title: string; body: string }>;

export const LOCKED_BANNER =
  "Your plan no longer includes the Asset library. Your files are kept and clips that already use them keep working. Upgrade to add files or use them in new clips.";

function Card({ children, ...rest }: BoxProps) {
  return (
    <Box position="absolute" borderRadius="14px" bg="bg.panel" boxShadow="0 18px 40px -18px rgba(16, 19, 71, 0.35)" overflow="hidden" {...rest}>
      {children}
    </Box>
  );
}

/** A few library tiles: a font specimen, a picture, a clip and a sound. Decorative. */
export function LibraryVisual() {
  return (
    <Box position="absolute" inset="0">
      <Box position="absolute" inset="0" transform="rotate(-6deg) translate(6px, 10px)">
        <Card left="8%" top="16%" w="128px" h="84px" px="3" py="2.5">
          <Text fontFamily="Georgia, serif" fontSize="26px" lineHeight="1.1" color="fg">
            Aa Bb
          </Text>
          <Flex align="center" gap="1.5" mt="2" color="fg.muted" fontSize="10px">
            <Type size={11} /> Your font
          </Flex>
        </Card>
        <Card left="48%" top="8%" w="132px" h="76px" bg="bg.muted" display="flex" alignItems="center" justifyContent="center" color="fg.muted">
          <ImageIcon size={26} strokeWidth={1.6} />
        </Card>
        <Card left="30%" top="56%" w="140px" h="80px" bg="bg.subtle" display="flex" alignItems="center" justifyContent="center" color="fg.muted">
          <Film size={24} strokeWidth={1.6} />
          <Text position="absolute" left="2" top="2" fontSize="9.5px" fontWeight="600" px="1.5" py="0.5" borderRadius="4px" bg="rgba(17, 19, 26, 0.72)" color="white">
            0:42
          </Text>
        </Card>
        <Card left="68%" top="50%" w="96px" h="64px" display="flex" alignItems="center" justifyContent="center" color="fg.muted">
          <Music size={22} strokeWidth={1.6} />
        </Card>
      </Box>
    </Box>
  );
}

/** An empty section: the plan's title and line, on the soft hero. The upload tile stays in the grid below. */
export function EmptyHero({ copy }: { copy: { title: string; body: string } }) {
  return <FeatureHero title={copy.title} points={[copy.body]} visual={<LibraryVisual />} />;
}

/** No entitlement and nothing in the library: the upgrade hero naming the plan that includes it. */
export function LockedEmptyHero({ tier }: { tier: PricingTier | null }) {
  const name = tier ? PLAN_CATALOG[tier].name : "Pro";
  return (
    <UpgradeHero
      title="Your own fonts and media"
      points={[`Upload fonts, images, videos and audio once and use them in every clip. Included in ${name}.`]}
      ctaLabel={`Upgrade to ${name}`}
      visual={<LibraryVisual />}
      prompt={{
        tier,
        headline: "Upgrade to use your own fonts and media",
        highlight: tier ? planUpgradeHighlight(tier, "brand.customFonts") : undefined,
      }}
    />
  );
}

/** No entitlement, files kept: the banner over the grids. */
export function LockedBanner({ tier }: { tier: PricingTier | null }) {
  const { openUpgrade, canManageBilling } = useUpgrade();
  return (
    <Flex
      role="note"
      align={{ base: "flex-start", md: "center" }}
      direction={{ base: "column", md: "row" }}
      gap="3"
      px="4"
      py="3"
      borderRadius="l3"
      bg="upgrade.subtle"
    >
      <Flex align="flex-start" gap="2.5" flex="1" minW="0">
        <Box color="upgrade.fg" mt="0.5" flexShrink={0}>
          <Gem size={15} aria-hidden />
        </Box>
        <Text fontSize="13.5px" lineHeight="1.5" color="fg">
          {LOCKED_BANNER}
        </Text>
      </Flex>
      {tier === null ? null : canManageBilling ? (
        <Button
          size="sm"
          flexShrink={0}
          bg="upgrade.solid"
          color="upgrade.fg"
          _hover={{ bg: "upgrade.solidHover" }}
          aria-haspopup="dialog"
          onClick={() =>
            openUpgrade({ tier, headline: "Upgrade to add to your Asset library", highlight: planUpgradeHighlight(tier, "brand.customFonts") })
          }
        >
          <Gem size={13} aria-hidden />
          Upgrade
        </Button>
      ) : (
        <Text fontSize="12.5px" color="fg.muted" flexShrink={0}>
          Ask the workspace owner to upgrade.
        </Text>
      )}
    </Flex>
  );
}
