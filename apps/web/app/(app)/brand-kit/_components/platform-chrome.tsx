"use client";

import type { ComponentProps, ReactNode } from "react";
import { Box, Flex, Text } from "@chakra-ui/react";
import {
  Bookmark,
  Camera,
  ChevronDown,
  CirclePlus,
  CircleUser,
  Clapperboard,
  Ellipsis,
  EllipsisVertical,
  Forward,
  Heart,
  House,
  MessageCircle,
  MessageCircleMore,
  MessageSquare,
  MessageSquareText,
  Music2,
  Plus,
  Repeat2,
  Search,
  Send,
  SquarePlus,
  ThumbsDown,
  ThumbsUp,
  User,
  Users,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { FrameRect, InterfaceZone, PlatformId, PlatformSafeZones } from "@/lib/platform-safe-zones";

/** The interface is drawn in white at these strengths, so the footage stays the subject. */
const INK = "rgba(255, 255, 255, 0.62)";
const INK_STRONG = "rgba(255, 255, 255, 0.82)";
const INK_SOFT = "rgba(255, 255, 255, 0.36)";
/** The bottom tab bar's share of the frame height; it sits inside each platform's caption zone. */
const NAV_HEIGHT = 0.07;

interface RailItem {
  icon: LucideIcon;
  label: string;
}

/** What each platform draws over a 9:16 post, close enough to recognise at a glance. */
interface PlatformChromeSpec {
  /** TikTok and Shorts draw solid glyphs, Reels outlines. */
  solid: boolean;
  top: { tabs?: readonly [string, string]; title?: string; right: readonly LucideIcon[] };
  rail: { avatar: boolean; items: readonly RailItem[]; end: "disc" | "thumb" };
  caption: { handle: string; action: { label: string; solid: boolean } | null };
  nav: { icons: readonly [LucideIcon, LucideIcon, LucideIcon, LucideIcon]; create: "pill" | LucideIcon };
}

const CHROME: Record<PlatformId, PlatformChromeSpec> = {
  tiktok: {
    solid: true,
    top: { tabs: ["Following", "For You"], right: [Search] },
    rail: {
      avatar: true,
      items: [
        { icon: Heart, label: "12.4K" },
        { icon: MessageCircleMore, label: "318" },
        { icon: Bookmark, label: "1.2K" },
        { icon: Forward, label: "Share" },
      ],
      end: "disc",
    },
    caption: { handle: "@northwind", action: null },
    nav: { icons: [House, Users, MessageSquare, User], create: "pill" },
  },
  reels: {
    solid: false,
    top: { title: "Reels", right: [Camera] },
    rail: {
      avatar: false,
      items: [
        { icon: Heart, label: "12.4K" },
        { icon: MessageCircle, label: "318" },
        { icon: Send, label: "" },
        { icon: Ellipsis, label: "" },
      ],
      end: "thumb",
    },
    caption: { handle: "northwind", action: { label: "Follow", solid: false } },
    nav: { icons: [House, Search, Clapperboard, CircleUser], create: SquarePlus },
  },
  shorts: {
    solid: true,
    top: { right: [Search, EllipsisVertical] },
    rail: {
      avatar: false,
      items: [
        { icon: ThumbsUp, label: "12K" },
        { icon: ThumbsDown, label: "Dislike" },
        { icon: MessageSquareText, label: "318" },
        { icon: Forward, label: "Share" },
        { icon: Repeat2, label: "Remix" },
      ],
      end: "thumb",
    },
    caption: { handle: "@northwind", action: { label: "Subscribe", solid: true } },
    nav: { icons: [House, Zap, Clapperboard, CircleUser], create: CirclePlus },
  },
};

const pct = (value: number) => `${value * 100}%`;
const place = (rect: FrameRect) => ({ left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h) });

/**
 * A platform's interface over the preview as quiet white silhouettes: the top
 * tabs, the action rail, the caption block and the tab bar, laid inside the
 * zones the collision check uses. A zone's edge shows only while something
 * sits under it, so the warning below the phone points at a visible place.
 * Sizes are in container units, so the drawing scales with the frame.
 */
export function PlatformChrome({ platform, collided }: { platform: PlatformSafeZones; collided: ReadonlySet<InterfaceZone> }) {
  const spec = CHROME[platform.id];
  const zone = (kind: InterfaceZone["kind"]) => platform.zones.find((item) => item.kind === kind)!;
  const caption = zone("caption").rect;
  const rail = zone("rail").rect;
  return (
    <Box
      position="absolute"
      inset="0"
      pointerEvents="none"
      aria-hidden
      data-platform-chrome={platform.id}
      color={INK}
      css={{ containerType: "size", filter: "drop-shadow(0 0.3cqw 0.8cqw rgba(0, 0, 0, 0.28))" }}
    >
      {platform.zones.map((item) => (
        <Box
          key={item.kind}
          position="absolute"
          borderRadius="1.6cqw"
          data-zone-edge={item.kind}
          data-collided={collided.has(item) ? "" : undefined}
          bg="rgba(255, 176, 32, 0.12)"
          outline="1.5px dashed rgba(255, 196, 80, 0.9)"
          outlineOffset="-1.5px"
          opacity={collided.has(item) ? 1 : 0}
          transition="opacity 160ms ease"
          style={place(item.rect)}
        />
      ))}
      <TopBar spec={spec} rect={zone("top").rect} />
      <Rail spec={spec} rect={{ ...rail, h: Math.min(rail.h, 1 - NAV_HEIGHT - rail.y) }} />
      <CaptionBlock spec={spec} rect={{ ...caption, h: caption.h - NAV_HEIGHT }} />
      <NavBar spec={spec} rect={{ x: 0, y: 1 - NAV_HEIGHT, w: 1, h: NAV_HEIGHT }} />
    </Box>
  );
}

function Glyph({ icon: Icon, size, solid, color }: { icon: LucideIcon; size: number; solid?: boolean; color?: string }) {
  return (
    <Box w={`${size}cqw`} h={`${size}cqw`} flexShrink={0} color={color} css={{ "& svg": { width: "100%", height: "100%" } }}>
      <Icon strokeWidth={solid ? 1.5 : 2} fill={solid ? "currentColor" : "none"} />
    </Box>
  );
}

function Zone({ rect, children, ...rest }: { rect: FrameRect; children: ReactNode } & ComponentProps<typeof Flex>) {
  return (
    <Flex position="absolute" style={place(rect)} {...rest}>
      {children}
    </Flex>
  );
}

function TopBar({ spec, rect }: { spec: PlatformChromeSpec; rect: FrameRect }) {
  const { tabs, title, right } = spec.top;
  // The status bar takes the first part of the zone; the bar's row sits in the rest.
  return (
    <Zone rect={rect} align="flex-end" justify="center" px="4cqw" pb="2cqw">
      {tabs ? (
        <Flex gap="4cqw" align="flex-start">
          <Text fontSize="3.6cqw" fontWeight="600" color={INK_SOFT} lineHeight="1">
            {tabs[0]}
          </Text>
          <Flex direction="column" align="center" gap="1cqw">
            <Text fontSize="3.6cqw" fontWeight="700" color={INK_STRONG} lineHeight="1">
              {tabs[1]}
            </Text>
            <Box w="5cqw" h="0.7cqw" borderRadius="full" bg={INK_STRONG} />
          </Flex>
        </Flex>
      ) : null}
      {title ? (
        <Flex position="absolute" left="4cqw" bottom="2cqw" align="center" gap="0.8cqw" color={INK_STRONG}>
          <Text fontSize="5cqw" fontWeight="700" lineHeight="1">
            {title}
          </Text>
          <Glyph icon={ChevronDown} size={4} />
        </Flex>
      ) : null}
      <Flex position="absolute" right="4cqw" bottom="2cqw" gap="3cqw">
        {right.map((icon, index) => (
          <Glyph key={index} icon={icon} size={5.5} color={INK_STRONG} />
        ))}
      </Flex>
    </Zone>
  );
}

function Rail({ spec, rect }: { spec: PlatformChromeSpec; rect: FrameRect }) {
  const { avatar, items, end } = spec.rail;
  return (
    <Zone rect={rect} direction="column" align="center" justify="space-evenly">
      {avatar ? (
        <Box position="relative" mb="1.5cqw">
          <Box w="9cqw" h="9cqw" borderRadius="full" bg={INK_SOFT} outline={`0.5cqw solid ${INK}`} />
          <Flex position="absolute" left="50%" bottom="-2cqw" transform="translateX(-50%)" w="3.6cqw" h="3.6cqw" borderRadius="full" bg={INK_STRONG} color="rgba(0, 0, 0, 0.55)" align="center" justify="center">
            <Glyph icon={Plus} size={2.6} />
          </Flex>
        </Box>
      ) : null}
      {items.map((item, index) => (
        <Flex key={index} direction="column" align="center" gap="0.6cqw">
          <Glyph icon={item.icon} size={7} solid={spec.solid} color={INK_STRONG} />
          {item.label ? (
            <Text fontSize="2.4cqw" fontWeight="600" lineHeight="1">
              {item.label}
            </Text>
          ) : null}
        </Flex>
      ))}
      {end === "disc" ? (
        <Flex w="8cqw" h="8cqw" borderRadius="full" bg={INK_SOFT} align="center" justify="center">
          <Box w="3cqw" h="3cqw" borderRadius="full" bg={INK} />
        </Flex>
      ) : (
        <Box w="7cqw" h="7cqw" borderRadius="1.6cqw" bg={INK_SOFT} outline={`0.5cqw solid ${INK}`} />
      )}
    </Zone>
  );
}

function CaptionBlock({ spec, rect }: { spec: PlatformChromeSpec; rect: FrameRect }) {
  const { handle, action } = spec.caption;
  return (
    <Zone rect={rect} direction="column" justify="flex-end" gap="1.8cqw" px="4cqw" pb="2.5cqw">
      <Flex align="center" gap="2cqw">
        {action ? <Box w="6cqw" h="6cqw" borderRadius="full" bg={INK_SOFT} /> : null}
        <Text fontSize="3.6cqw" fontWeight="700" color={INK_STRONG} lineHeight="1">
          {handle}
        </Text>
        {action ? (
          <Box
            px="2.4cqw"
            py="1.1cqw"
            borderRadius="full"
            fontSize="2.8cqw"
            fontWeight="700"
            lineHeight="1"
            bg={action.solid ? INK : "transparent"}
            color={action.solid ? "rgba(0, 0, 0, 0.6)" : INK_STRONG}
            outline={action.solid ? undefined : `0.35cqw solid ${INK}`}
          >
            {action.label}
          </Box>
        ) : null}
      </Flex>
      <Box w="78%" h="1.5cqw" borderRadius="full" bg={INK_SOFT} />
      <Box w="52%" h="1.5cqw" borderRadius="full" bg={INK_SOFT} />
      <Flex align="center" gap="1.4cqw">
        <Glyph icon={Music2} size={3.4} />
        <Box w="40%" h="1.3cqw" borderRadius="full" bg={INK_SOFT} />
      </Flex>
    </Zone>
  );
}

function NavBar({ spec, rect }: { spec: PlatformChromeSpec; rect: FrameRect }) {
  const [first, second, third, fourth] = spec.nav.icons;
  const create = spec.nav.create;
  return (
    <Zone rect={rect} align="center" justify="space-around" px="3cqw">
      <Glyph icon={first} size={5.5} solid={spec.solid} color={INK_STRONG} />
      <Glyph icon={second} size={5.5} />
      {create === "pill" ? (
        <Flex w="9cqw" h="6cqw" borderRadius="1.6cqw" bg={INK} color="rgba(0, 0, 0, 0.55)" align="center" justify="center">
          <Glyph icon={Plus} size={4} />
        </Flex>
      ) : (
        <Glyph icon={create} size={6.5} />
      )}
      <Glyph icon={third} size={5.5} />
      <Glyph icon={fourth} size={5.5} />
    </Zone>
  );
}
