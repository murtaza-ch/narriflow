"use client";

import type { ReactNode } from "react";
import { Box, Flex } from "@chakra-ui/react";
import { Check, ChevronRight, Scissors } from "lucide-react";
import type { BrandColors } from "../brand-kit/_components/brand-kit-ui";

/** The art's three colors: the clip ground, the caption, and the caption's highlighted word. */
interface ArtColors {
  ground: string;
  caption: string;
  highlight: string;
}

const EASE = "transform 200ms ease, opacity 200ms ease, background-color 200ms ease, width 200ms ease";

/** A speaker as a soft silhouette: head and shoulders in the caption color. */
function Speaker({ size, color, left = "50%", bottom = "0" }: { size: number; color: string; left?: string; bottom?: string }) {
  return (
    <Box position="absolute" style={{ left, bottom, width: size, height: size * 1.25, transform: "translateX(-50%)" }} opacity={0.2}>
      <Box position="absolute" left="50%" top="0" borderRadius="full" style={{ width: size * 0.48, height: size * 0.48, transform: "translateX(-50%)", background: color }} />
      <Box position="absolute" left="0" right="0" bottom="0" borderTopRadius="full" style={{ height: size * 0.62, background: color }} />
    </Box>
  );
}

/** Two caption lines with one highlighted word. */
function Caption({ colors, scale = 1, swap = false }: { colors: ArtColors; scale?: number; swap?: boolean }) {
  const bar = (width: number, background: string, hover?: string) => (
    <Box
      h={`${Math.round(4 * scale)}px`}
      borderRadius="full"
      bg={background}
      transition={EASE}
      _groupHover={hover ? { bg: hover } : undefined}
      _motionReduce={{ transition: "none", _groupHover: { bg: background } }}
      style={{ width: width * scale }}
    />
  );
  return (
    <Flex direction="column" align="center" gap={`${Math.round(3 * scale)}px`}>
      <Flex gap={`${Math.round(3 * scale)}px`}>
        {/* On hover the highlight moves to the next word, as a caption plays. */}
        {bar(11, swap ? colors.highlight : colors.caption, swap ? colors.caption : undefined)}
        {bar(9, swap ? colors.caption : colors.highlight, swap ? colors.highlight : undefined)}
      </Flex>
      <Box opacity={0.7}>{bar(16, colors.caption)}</Box>
    </Flex>
  );
}

/** A vertical clip: a speaker and a caption, optionally a hook title across the top. */
function VerticalClip({ colors, w, h, hook = false }: { colors: ArtColors; w: number; h: number; hook?: boolean }) {
  return (
    <Box position="relative" borderRadius="7px" overflow="hidden" style={{ width: w, height: h, background: colors.ground }}>
      <Speaker size={w * 0.92} color={colors.caption} />
      {hook ? (
        <Flex position="absolute" top="12%" left="0" right="0" direction="column" align="center" gap="2px">
          <Box h="5px" borderRadius="full" style={{ width: w * 0.66, background: colors.caption }} />
          <Box h="5px" borderRadius="full" style={{ width: w * 0.44, background: colors.highlight }} />
        </Flex>
      ) : null}
      <Box position="absolute" left="0" right="0" bottom="16%">
        <Caption colors={colors} scale={w >= 48 ? 1.15 : 0.85} />
      </Box>
    </Box>
  );
}

/** Podcast to Shorts: a two-person conversation becomes a fan of hook-first vertical clips. */
function PodcastArt({ colors }: { colors: ArtColors }) {
  return (
    <>
      <Box position="relative" w="92px" h="52px" borderRadius="8px" overflow="hidden" flexShrink={0} style={{ background: colors.ground }}>
        <Speaker size={30} color={colors.caption} left="30%" />
        <Speaker size={30} color={colors.caption} left="70%" />
      </Box>
      <Box color="fg.subtle" flexShrink={0}>
        <ChevronRight size={14} />
      </Box>
      <Box position="relative" flexShrink={0} w="80px" h="80px">
        {[-1, 0, 1].map((slot) => (
          <Box
            key={slot}
            position="absolute"
            top="4px"
            left="18px"
            opacity={slot === 0 ? 1 : 0.4}
            zIndex={slot === 0 ? 2 : 1}
            transition={EASE}
            transform={`translateX(${slot * 18}px) rotate(${slot * 6}deg)`}
            _groupHover={{ transform: `translateX(${slot * 24}px) rotate(${slot * 9}deg)` }}
            _motionReduce={{ transition: "none", _groupHover: { transform: `translateX(${slot * 18}px) rotate(${slot * 6}deg)` } }}
          >
            <VerticalClip colors={colors} w={42} h={74} hook />
          </Box>
        ))}
      </Box>
    </>
  );
}

/** Talking head: the source's waveform with its pauses marked, and the same speech with the gaps closed. */
function CleanupArt() {
  const groups = [
    [6, 11, 15, 9],
    [12, 7, 14, 10, 16],
    [8, 13, 6],
    [11, 15, 9, 12],
  ];
  const bars = (heights: number[], color: string) =>
    heights.map((height, index) => <Box key={index} w="3px" borderRadius="full" bg={color} style={{ height }} />);
  return (
    <Flex direction="column" align="center" gap="3">
      <Flex position="relative" align="center" gap="2px" h="22px">
        {groups.map((heights, group) => (
          <Flex key={group} align="center" gap="2px">
            {group > 0 ? (
              // A pause or an "um": flat, faint, and narrowing on hover as the cut closes it.
              <Box
                h="2px"
                w="18px"
                mx="1px"
                borderRadius="full"
                bg="fg.subtle"
                opacity={0.35}
                transition={EASE}
                _groupHover={{ w: "8px" }}
                _motionReduce={{ transition: "none", _groupHover: { w: "18px" } }}
              />
            ) : null}
            {bars(heights, "fg.subtle")}
          </Flex>
        ))}
        <Flex position="absolute" top="-3" left="39px" boxSize="5" align="center" justify="center" borderRadius="full" bg="bg.panel" color="fg.muted">
          <Scissors size={11} />
        </Flex>
      </Flex>
      <Flex align="center" gap="2px" h="34px" px="3" borderRadius="10px" bg="bg.subtle">
        {bars(groups.flat(), "fg.muted")}
      </Flex>
    </Flex>
  );
}

/** Webinar highlights: widescreen slides with the presenter inset, kept in their full frame. */
function WebinarArt({ colors }: { colors: ArtColors }) {
  const slide = (
    <Box position="relative" w="112px" h="63px" borderRadius="8px" overflow="hidden" style={{ background: colors.ground }}>
      <Flex position="absolute" top="9px" left="10px" direction="column" gap="4px">
        <Box h="5px" w="44px" borderRadius="full" style={{ background: colors.caption }} />
        {[34, 40, 28].map((width) => (
          <Box key={width} h="3px" borderRadius="full" opacity={0.45} style={{ width, background: colors.caption }} />
        ))}
      </Flex>
      <Box position="absolute" right="8px" top="8px" boxSize="24px" borderRadius="full" overflow="hidden" bg="blackAlpha.300">
        <Speaker size={18} color={colors.caption} />
      </Box>
      <Box position="absolute" left="0" right="0" bottom="7px">
        <Caption colors={colors} scale={0.85} />
      </Box>
    </Box>
  );
  return (
    <Box position="relative" w="140px" h="90px">
      {[2, 1, 0].map((depth) => (
        <Box
          key={depth}
          position="absolute"
          left="8px"
          top="18px"
          opacity={depth === 0 ? 1 : depth === 1 ? 0.55 : 0.3}
          zIndex={3 - depth}
          transition={EASE}
          transform={`translate(${depth * 9}px, ${depth * -9}px)`}
          _groupHover={{ transform: `translate(${depth * 13}px, ${depth * -12}px)` }}
          _motionReduce={{ transition: "none", _groupHover: { transform: `translate(${depth * 9}px, ${depth * -9}px)` } }}
        >
          {slide}
        </Box>
      ))}
    </Box>
  );
}

/** Captions only: one whole video, captioned end to end; the highlight moves along on hover. */
function CaptionsArt({ colors }: { colors: ArtColors }) {
  return (
    <Box position="relative" w="58px" h="104px" borderRadius="9px" overflow="hidden" style={{ background: colors.ground }}>
      <Speaker size={56} color={colors.caption} />
      <Box position="absolute" left="0" right="0" bottom="24%">
        <Caption colors={colors} scale={1.3} swap />
      </Box>
      {/* The full-length scrub bar: the whole video, not an excerpt. */}
      <Box position="absolute" left="6px" right="6px" bottom="7px" h="3px" borderRadius="full" opacity={0.8} style={{ background: colors.caption }} />
    </Box>
  );
}

/** Ready to post: three finished clips, each with its post copy written and marked ready. */
function ReadyArt({ colors }: { colors: ArtColors }) {
  return (
    <Flex align="flex-start" gap="3">
      {[0, 1, 2].map((index) => (
        <Flex
          key={index}
          direction="column"
          align="flex-start"
          gap="5px"
          transition={EASE}
          _groupHover={{ transform: "translateY(-3px)" }}
          _motionReduce={{ transition: "none", _groupHover: { transform: "none" } }}
          style={{ transitionDelay: `${index * 40}ms` }}
        >
          <Box position="relative">
            <VerticalClip colors={colors} w={40} h={70} />
            <Flex position="absolute" top="-6px" right="-6px" boxSize="4" align="center" justify="center" borderRadius="full" bg="bg.panel" color="fg">
              <Check size={10} strokeWidth={3} />
            </Flex>
          </Box>
          {/* The written post copy under each clip. */}
          <Box h="3px" w="38px" borderRadius="full" bg="fg.subtle" opacity={0.6} />
          <Box h="3px" w="26px" borderRadius="full" bg="fg.subtle" opacity={0.4} />
        </Flex>
      ))}
    </Flex>
  );
}

/** Each starter's art, by starter id: what comes out of it, not the same diagram five times. */
export const STARTER_ART: Record<string, (colors: ArtColors) => ReactNode> = {
  "podcast-to-shorts": (colors) => <PodcastArt colors={colors} />,
  "talking-head": () => <CleanupArt />,
  "webinar-highlights": (colors) => <WebinarArt colors={colors} />,
  "captions-only": (colors) => <CaptionsArt colors={colors} />,
  "ready-to-post": (colors) => <ReadyArt colors={colors} />,
};

/** Each art's drawn size in px (its widest and tallest extent), so a miniature can scale it to fit. */
const STARTER_ART_SIZE: Record<string, { w: number; h: number }> = {
  "podcast-to-shorts": { w: 218, h: 80 },
  "talking-head": { w: 144, h: 68 },
  "webinar-highlights": { w: 140, h: 90 },
  "captions-only": { w: 58, h: 104 },
  "ready-to-post": { w: 150, h: 92 },
};

const NEUTRAL_ART: ArtColors = {
  ground: "var(--chakra-colors-studio-raised)",
  caption: "#FFFFFF",
  highlight: "var(--chakra-colors-accent-solid)",
};

/**
 * A starter's art shrunk into a small square tile, for a picker row: the same
 * diagram as its gallery cover, so Webinar reads wide and Captions only tall.
 */
export function StarterMiniature({ starterId, size }: { starterId: string; size: number }) {
  const art = STARTER_ART[starterId];
  const drawn = STARTER_ART_SIZE[starterId];
  const inner = size - 8;
  const scale = drawn ? Math.min(inner / drawn.w, inner / drawn.h) : 1;
  return (
    <Flex flexShrink={0} align="center" justify="center" borderRadius="6px" bg="bg.muted" overflow="hidden" aria-hidden data-starter={starterId} style={{ width: size, height: size }}>
      {art && drawn ? (
        <Flex flexShrink={0} align="center" justify="center" gap="4" style={{ width: drawn.w, height: drawn.h, transform: `scale(${scale})` }}>
          {art(NEUTRAL_ART)}
        </Flex>
      ) : null}
    </Flex>
  );
}

/** A starter's cover, drawn in the Workspace default brand's colors when it has one. */
export function StarterArt({ starterId, colors }: { starterId: string; colors: BrandColors | null }) {
  const art = STARTER_ART[starterId];
  return (
    <Flex position="relative" h="136px" align="center" justify="center" gap="4" px="5" bg="bg.soft" overflow="hidden" aria-hidden data-starter={starterId}>
      {art?.({
        ground: colors?.secondaryColor ?? NEUTRAL_ART.ground,
        caption: colors?.primaryColor ?? NEUTRAL_ART.caption,
        highlight: colors?.accentColor ?? NEUTRAL_ART.highlight,
      })}
    </Flex>
  );
}
