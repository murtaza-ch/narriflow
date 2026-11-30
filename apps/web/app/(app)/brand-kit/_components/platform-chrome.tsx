"use client";

import { createContext, useContext, type CSSProperties, type ReactNode } from "react";
import { Box, Flex, Text } from "@chakra-ui/react";
import {
  Bookmark,
  ChevronDown,
  CirclePlus,
  Compass,
  Ellipsis,
  Forward,
  Heart,
  House,
  MessageCircle,
  MessageSquareText,
  Music2,
  Plus,
  RefreshCcw,
  Search,
  Send,
  SlidersHorizontal,
  SquarePlay,
  User,
  type LucideIcon,
} from "lucide-react";
import { SCREEN, SCREEN_RADIUS_PT, type FrameRect, type PlatformId, type PlatformLayout, type ZoneMark } from "@/lib/platform-safe-zones";

/**
 * A platform's interface over the preview, drawn the way the app draws it on
 * an iPhone: every control sits at its measured place (fractions of the
 * screen from `platform-safe-zones.ts`) at its measured size (points of the
 * 393 pt screen, in container units so it scales with the frame). A zone's
 * edge shows only while something sits under it, so the warning below the
 * phone points at a visible place.
 */
export function PlatformChrome({ layout, collided, avatarSrc }: { layout: PlatformLayout; collided: ReadonlySet<ZoneMark>; /** A face for the poster's avatar and the sound art. */ avatarSrc: string }) {
  const App = APPS[layout.id];
  return (
    <Box
      position="absolute"
      inset="0"
      pointerEvents="none"
      aria-hidden
      data-platform-chrome={layout.id}
      color="white"
      fontFamily='-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif'
      css={{ containerType: "size", textShadow: "0 0.15cqw 0.6cqw rgba(0, 0, 0, 0.35)" }}
    >
      <AvatarContext.Provider value={avatarSrc}>
        <App />
      </AvatarContext.Provider>
      <StatusBar />
      <ZoneEdges layout={layout} collided={collided} />
    </Box>
  );
}

/** Points of the 393 pt screen in container units. */
const pt = (points: number) => `${(points * 100) / SCREEN.width}cqw`;
const pct = (value: number) => `${value * 100}%`;
const place = (rect: FrameRect): CSSProperties => ({ left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h) });

/** Centres its child on a measured point of the screen. */
function At({ x, y, children, anchor = "center" }: { x: number; y: number; children: ReactNode; anchor?: "center" | "left" }) {
  return (
    <Box position="absolute" style={{ left: pct(x), top: pct(y), transform: anchor === "center" ? "translate(-50%, -50%)" : "translateY(-50%)" }}>
      {children}
    </Box>
  );
}

function Glyph({ icon: Icon, size, fill, stroke = 2, color }: { icon: LucideIcon; size: number; fill?: boolean; stroke?: number; color?: string }) {
  return (
    <Box w={pt(size)} h={pt(size)} color={color} css={{ "& svg": { width: "100%", height: "100%", filter: "drop-shadow(0 0.2cqw 0.5cqw rgba(0, 0, 0, 0.3))" } }}>
      <Icon strokeWidth={stroke} fill={fill ? "currentColor" : "none"} />
    </Box>
  );
}

function Label({ size, weight = 600, opacity = 1, children }: { size: number; weight?: number; opacity?: number; children: ReactNode }) {
  return (
    <Text fontSize={pt(size)} fontWeight={weight} lineHeight="1" whiteSpace="nowrap" opacity={opacity} letterSpacing="-0.01em">
      {children}
    </Text>
  );
}

/** A rail button: the glyph on its measured centre, its label on its own. */
function RailItem({ x, y, labelY, glyph, label, labelSize = 12.5 }: { x: number; y: number; labelY?: number; glyph: ReactNode; label?: string; labelSize?: number }) {
  return (
    <>
      <At x={x} y={y}>{glyph}</At>
      {label && labelY !== undefined ? (
        <At x={x} y={labelY}>
          <Label size={labelSize}>{label}</Label>
        </At>
      ) : null}
    </>
  );
}

const SAMPLE = {
  caption: "How I grew my channel to a million subscribers",
  sound: "original sound - northwind",
};

// ─── iPhone ────────────────────────────────────────────────────────────────

function StatusBar() {
  return (
    <>
      {/* Dynamic Island */}
      <Box position="absolute" borderRadius="full" bg="black" style={place({ x: 0.34, y: 0.013, w: 0.32, h: 0.043 })} />
      <At x={0.146} y={0.034}>
        <Label size={17}>9:41</Label>
      </At>
      <At x={0.834} y={0.034}>
        <Flex align="center" gap={pt(5)}>
          <SignalBars />
          <Label size={14}>5G</Label>
          <Battery />
        </Flex>
      </At>
    </>
  );
}

function SignalBars() {
  return (
    <Flex align="flex-end" gap={pt(1.6)} h={pt(11)}>
      {[4.5, 6.5, 8.5, 11].map((height) => (
        <Box key={height} w={pt(3)} borderRadius={pt(1)} bg="white" style={{ height: pt(height) }} />
      ))}
    </Flex>
  );
}

function Battery() {
  return (
    <Flex align="center" gap={pt(1)}>
      <Box w={pt(24)} h={pt(12)} borderRadius={pt(3.6)} p={pt(1.6)} bg="rgba(255, 255, 255, 0.4)">
        <Box w="82%" h="full" borderRadius={pt(2)} bg="white" />
      </Box>
      <Box w={pt(1.4)} h={pt(4)} borderRadius={pt(1)} bg="rgba(255, 255, 255, 0.4)" />
    </Flex>
  );
}

function HomeIndicator({ y = 0.985 }: { y?: number }) {
  return (
    <At x={0.5} y={y}>
      <Box w={pt(134)} h={pt(5)} borderRadius="full" bg="white" />
    </At>
  );
}

/** A soft dark wash where the app draws text over the picture. */
function Scrim({ from, to, top = false }: { from: number; to: number; top?: boolean }) {
  return (
    <Box
      position="absolute"
      left="0"
      right="0"
      style={{
        top: pct(from),
        height: pct(to - from),
        background: `linear-gradient(${top ? "to top" : "to bottom"}, rgba(0, 0, 0, 0), rgba(0, 0, 0, ${top ? 0.28 : 0.5}))`,
      }}
    />
  );
}

const AvatarContext = createContext("");

function Avatar({ size, ring, radius = "full" }: { size: number; ring?: boolean; radius?: string }) {
  const src = useContext(AvatarContext);
  return (
    <Box
      w={pt(size)}
      h={pt(size)}
      borderRadius={radius}
      overflow="hidden"
      bg="#3a3f4b"
      style={{ boxShadow: ring ? `0 0 0 ${pt(1.5)} white` : undefined }}
    >
      {src ? <img src={src} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "50% 22%" }} /> : null}
    </Box>
  );
}

// ─── TikTok ────────────────────────────────────────────────────────────────

function TikTokCommentGlyph({ size }: { size: number }) {
  return (
    <Box w={pt(size)} h={pt(size)} css={{ filter: "drop-shadow(0 0.2cqw 0.5cqw rgba(0, 0, 0, 0.3))" }}>
      <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
        <path fill="white" d="M12 2.5c5.8 0 10.5 3.9 10.5 8.8 0 4.9-4.7 8.8-10.5 8.8-.9 0-1.7-.1-2.5-.3L4.6 22c-.5.2-1-.2-.9-.7l.7-3.6C2.6 16.1 1.5 13.8 1.5 11.3 1.5 6.4 6.2 2.5 12 2.5z" />
        <circle cx="7.3" cy="11.3" r="1.5" fill="rgba(0,0,0,0.55)" />
        <circle cx="12" cy="11.3" r="1.5" fill="rgba(0,0,0,0.55)" />
        <circle cx="16.7" cy="11.3" r="1.5" fill="rgba(0,0,0,0.55)" />
      </svg>
    </Box>
  );
}

function TikTokShareGlyph({ size }: { size: number }) {
  return (
    <Box w={pt(size)} h={pt(size)} css={{ filter: "drop-shadow(0 0.2cqw 0.5cqw rgba(0, 0, 0, 0.3))" }}>
      <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
        <path fill="white" d="M13.6 3.4c0-.7.8-1 1.3-.5l7.6 7.7c.4.4.4 1 0 1.4l-7.6 7.7c-.5.5-1.3.2-1.3-.5v-3.6C8.2 15.4 4.6 17.2 2 21c.9-6.2 4.3-11.5 11.6-12.4V3.4z" />
      </svg>
    </Box>
  );
}

function TikTokApp() {
  const railX = 0.924;
  return (
    <>
      <Scrim from={0} to={0.16} top />
      <Scrim from={0.7} to={0.902} />
      {/* Community / Following / For You and search */}
      <At x={0.2815} y={0.096}>
        <Label size={16.5} opacity={0.72}>Community</Label>
      </At>
      <At x={0.543} y={0.096}>
        <Label size={16.5} opacity={0.72}>Following</Label>
      </At>
      <At x={0.763} y={0.096}>
        <Label size={16.5} weight={700}>For You</Label>
      </At>
      <At x={0.763} y={0.117}>
        <Box w={pt(22)} h={pt(2.5)} borderRadius="full" bg="white" />
      </At>
      <At x={0.93} y={0.096}>
        <Glyph icon={Search} size={24} stroke={2.4} />
      </At>

      {/* Avatar with follow badge, actions, sound disc */}
      <At x={railX} y={0.468}>
        <Avatar size={44} ring />
      </At>
      <At x={railX} y={0.495}>
        <Flex w={pt(20)} h={pt(20)} borderRadius="full" bg="#FE2C55" align="center" justify="center">
          <Glyph icon={Plus} size={13} stroke={3.2} />
        </Flex>
      </At>
      <RailItem x={railX} y={0.551} labelY={0.5755} glyph={<Glyph icon={Heart} size={35} fill stroke={0} />} label="12.4K" labelSize={13} />
      <RailItem x={railX} y={0.6255} labelY={0.654} glyph={<TikTokCommentGlyph size={34} />} label="318" labelSize={13} />
      <RailItem x={railX} y={0.701} labelY={0.729} glyph={<Glyph icon={Bookmark} size={30} fill stroke={0} />} label="1.2K" labelSize={13} />
      <RailItem x={railX} y={0.7785} labelY={0.8065} glyph={<TikTokShareGlyph size={32} />} label="Share" labelSize={13} />
      <At x={railX} y={0.8625}>
        <Flex w={pt(38)} h={pt(38)} borderRadius="full" align="center" justify="center" style={{ background: "conic-gradient(#2b2b2b, #4a4a4a, #2b2b2b, #4a4a4a, #2b2b2b)" }}>
          <Avatar size={20} />
        </Flex>
      </At>

      {/* Handle, caption, sound */}
      <At x={0.038} y={0.8095} anchor="left">
        <Label size={17} weight={700}>northwind</Label>
      </At>
      <At x={0.038} y={0.8435} anchor="left">
        <Box w={pt(300)} overflow="hidden" textOverflow="ellipsis">
          <Label size={15} weight={500}>{SAMPLE.caption}</Label>
        </Box>
      </At>
      <At x={0.038} y={0.8755} anchor="left">
        <Flex align="center" gap={pt(4)}>
          <Glyph icon={Music2} size={13} stroke={2.4} />
          <Label size={14.5} weight={500}>{SAMPLE.sound}</Label>
        </Flex>
      </At>

      {/* Opaque tab bar */}
      <Box position="absolute" bg="black" style={place({ x: 0, y: 0.902, w: 1, h: 0.098 })} />
      {[
        { x: 0.099, icon: House, label: "Home", fill: true },
        { x: 0.3, icon: Compass, label: "Discover" },
        { x: 0.7, icon: MessageSquareText, label: "Inbox" },
        { x: 0.9, icon: User, label: "Profile" },
      ].map((tab) => (
        <Box key={tab.label}>
          <At x={tab.x} y={0.924}>
            <Glyph icon={tab.icon} size={25} fill={tab.fill} stroke={tab.fill ? 0 : 2} />
          </At>
          <At x={tab.x} y={0.9465}>
            <Label size={10.5} weight={tab.fill ? 600 : 500} opacity={tab.fill ? 1 : 0.85}>{tab.label}</Label>
          </At>
        </Box>
      ))}
      <At x={0.5} y={0.931}>
        <Box position="relative" w={pt(46)} h={pt(30)}>
          <Box position="absolute" inset="0" borderRadius={pt(9)} bg="#25F4EE" transform={`translateX(-${pt(3)})`} />
          <Box position="absolute" inset="0" borderRadius={pt(9)} bg="#FE2C55" transform={`translateX(${pt(3)})`} />
          <Flex position="absolute" inset="0" borderRadius={pt(9)} bg="white" color="black" align="center" justify="center">
            <Glyph icon={Plus} size={20} stroke={3.4} />
          </Flex>
        </Box>
      </At>
      <HomeIndicator />
    </>
  );
}

// ─── Instagram Reels ───────────────────────────────────────────────────────

function ReelsMoreGlyph({ size }: { size: number }) {
  return (
    <Box w={pt(size)} h={pt(size * 0.5)} display="flex" flexDirection="column" justifyContent="space-between" py={pt(1)}>
      <Box h={pt(2.2)} borderRadius="full" bg="white" />
      <Box h={pt(2.2)} w="70%" borderRadius="full" bg="white" />
    </Box>
  );
}

function ReelsApp() {
  const railX = 0.924;
  return (
    <>
      <Scrim from={0} to={0.17} top />
      <Scrim from={0.68} to={1} />
      {/* + / Reels / filter */}
      <At x={0.075} y={0.099}>
        <Glyph icon={Plus} size={27} stroke={2} />
      </At>
      <At x={0.5} y={0.099}>
        <Flex align="center" gap={pt(3)}>
          <Label size={22} weight={700}>Reels</Label>
          <Glyph icon={ChevronDown} size={14} stroke={2.6} />
        </Flex>
      </At>
      <At x={0.912} y={0.099}>
        <Glyph icon={SlidersHorizontal} size={24} stroke={1.9} />
      </At>

      {/* Actions */}
      <RailItem x={railX} y={0.5075} labelY={0.543} glyph={<Glyph icon={Heart} size={27} stroke={1.9} />} label="12.4K" />
      <RailItem x={railX} y={0.5905} labelY={0.6255} glyph={<Glyph icon={MessageCircle} size={27} stroke={1.9} />} label="318" />
      <RailItem x={railX} y={0.6775} labelY={0.7105} glyph={<Glyph icon={Send} size={25} stroke={1.9} />} label="96" />
      <RailItem x={railX} y={0.7615} labelY={0.796} glyph={<Glyph icon={Bookmark} size={25} stroke={1.9} />} label="1.2K" />
      <At x={railX} y={0.844}>
        <ReelsMoreGlyph size={19} />
      </At>

      {/* Avatar, handle, audio, Follow, caption */}
      <At x={0.041} y={0.8075} anchor="left">
        <Avatar size={36} />
      </At>
      <At x={0.157} y={0.796} anchor="left">
        <Label size={15} weight={600}>northwind</Label>
      </At>
      <At x={0.157} y={0.8175} anchor="left">
        <Flex align="center" gap={pt(3)} opacity={0.82}>
          <Glyph icon={Music2} size={11} stroke={2.4} />
          <Label size={12.5} weight={500}>Original audio</Label>
        </Flex>
      </At>
      <At x={0.512} y={0.8065} anchor="left">
        <Flex h={pt(26)} px={pt(10)} align="center" borderRadius={pt(8)} css={{ boxShadow: `inset 0 0 0 ${pt(1.3)} rgba(255, 255, 255, 0.75)` }}>
          <Label size={14} weight={600}>Follow</Label>
        </Flex>
      </At>
      <At x={0.041} y={0.8525} anchor="left">
        <Flex gap={pt(4)} align="baseline">
          <Label size={14.5} weight={500}>{SAMPLE.caption.slice(0, 26)}…</Label>
          <Label size={14.5} weight={500} opacity={0.65}>more</Label>
        </Flex>
      </At>

      {/* Progress line */}
      <Box position="absolute" borderRadius="full" bg="rgba(255, 255, 255, 0.3)" style={place({ x: 0.041, y: 0.8835, w: 0.919, h: 0.002 })}>
        <Box w="38%" h="full" borderRadius="full" bg="rgba(255, 255, 255, 0.85)" />
      </Box>

      {/* Floating tab bar */}
      <Box
        position="absolute"
        borderRadius="full"
        bg="rgba(28, 28, 30, 0.62)"
        css={{ backdropFilter: "blur(14px) saturate(1.4)", boxShadow: `inset 0 0 0 ${pt(0.8)} rgba(255, 255, 255, 0.12)` }}
        style={place({ x: 0.055, y: 0.904, w: 0.89, h: 0.07 })}
      />
      <At x={0.33} y={0.939}>
        <Box w={pt(75)} h={pt(46)} borderRadius="full" bg="rgba(255, 255, 255, 0.16)" />
      </At>
      <At x={0.164} y={0.939}>
        <Glyph icon={House} size={25} stroke={1.9} />
      </At>
      <At x={0.33} y={0.939}>
        <Glyph icon={SquarePlay} size={26} stroke={2.1} />
      </At>
      <At x={0.5} y={0.939}>
        <Glyph icon={Send} size={24} stroke={1.9} />
      </At>
      <At x={0.666} y={0.939}>
        <Glyph icon={Search} size={25} stroke={1.9} />
      </At>
      <At x={0.834} y={0.939}>
        <Avatar size={27} />
      </At>
      <HomeIndicator y={0.991} />
    </>
  );
}

// ─── YouTube Shorts ────────────────────────────────────────────────────────

function ShortsLogoGlyph({ size }: { size: number }) {
  return (
    <Box w={pt(size)} h={pt(size)}>
      <svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">
        <path fill="white" d="M16.9 2.7c1.9 1 2.6 3.4 1.6 5.3-.4.8-1.1 1.4-1.9 1.7l.6.3c1.9 1 2.6 3.4 1.6 5.3-.4.7-.9 1.2-1.6 1.6l-7.4 4c-1.9 1-4.3.3-5.3-1.6-1-1.9-.3-4.3 1.6-5.3l.4-.2-.4-.2c-1.9-1-2.6-3.4-1.6-5.3.4-.7.9-1.2 1.6-1.6l7.4-4c1.1-.6 2.3-.6 3.4 0z" />
        <path fill="#1c1c1e" d="M10 9.2v5.6l4.6-2.8z" />
      </svg>
    </Box>
  );
}

function ShortsApp() {
  const railX = 0.9195;
  return (
    <>
      <Scrim from={0} to={0.15} top />
      <Scrim from={0.68} to={0.885} />
      {/* Search and more */}
      <At x={0.8} y={0.097}>
        <Glyph icon={Search} size={25} stroke={2.1} />
      </At>
      <At x={0.924} y={0.097}>
        <Glyph icon={Ellipsis} size={25} stroke={2.6} />
      </At>

      {/* Actions and sound thumbnail */}
      <RailItem x={railX} y={0.483} labelY={0.5095} glyph={<Glyph icon={Heart} size={25} stroke={2} />} label="12K" labelSize={12} />
      <RailItem x={railX} y={0.5525} labelY={0.58} glyph={<Glyph icon={MessageSquareText} size={24} stroke={2} />} label="318" labelSize={12} />
      <RailItem x={railX} y={0.623} labelY={0.65} glyph={<Glyph icon={Bookmark} size={23} stroke={2} />} label="Save" labelSize={12} />
      <RailItem x={railX} y={0.6935} labelY={0.72} glyph={<Glyph icon={Forward} size={25} stroke={2} />} label="Share" labelSize={12} />
      <RailItem x={railX} y={0.764} labelY={0.7905} glyph={<Glyph icon={RefreshCcw} size={23} stroke={2} />} label="Remix" labelSize={12} />
      <At x={railX} y={0.8425}>
        <Box borderRadius={pt(7)} css={{ boxShadow: `0 0 0 ${pt(1.6)} white` }}>
          <Avatar size={30} radius={pt(7)} />
        </Box>
      </At>

      {/* Avatar, handle, Subscribe, title */}
      <At x={0.041} y={0.8175} anchor="left">
        <Avatar size={31} />
      </At>
      <At x={0.146} y={0.818} anchor="left">
        <Flex align="center" gap={pt(10)}>
          <Label size={15} weight={600}>@northwind</Label>
          <Flex h={pt(30)} px={pt(13)} align="center" borderRadius="full" bg="white" color="black" textShadow="none">
            <Label size={14} weight={600}>Subscribe</Label>
          </Flex>
        </Flex>
      </At>
      <At x={0.045} y={0.8565} anchor="left">
        <Box w={pt(310)} overflow="hidden">
          <Label size={15} weight={500}>{SAMPLE.caption}</Label>
        </Box>
      </At>

      {/* Progress line, then the black area with the floating tab bar */}
      <Box position="absolute" bg="rgba(255, 255, 255, 0.3)" style={place({ x: 0, y: 0.8825, w: 1, h: 0.003 })}>
        <Box w="42%" h="full" bg="rgba(255, 255, 255, 0.9)" />
      </Box>
      <Box position="absolute" bg="black" style={place({ x: 0, y: 0.885, w: 1, h: 0.115 })} />
      <Box position="absolute" borderRadius="full" bg="rgba(255, 255, 255, 0.09)" style={place({ x: 0.042, y: 0.899, w: 0.918, h: 0.061 })} />
      <At x={0.384} y={0.9295}>
        <Box w={pt(84)} h={pt(40)} borderRadius="full" bg="rgba(255, 255, 255, 0.16)" />
      </At>
      <At x={0.156} y={0.9295}>
        <Glyph icon={House} size={25} stroke={2} />
      </At>
      <At x={0.384} y={0.9295}>
        <ShortsLogoGlyph size={26} />
      </At>
      <At x={0.614} y={0.9295}>
        <Glyph icon={CirclePlus} size={27} stroke={1.8} />
      </At>
      <At x={0.843} y={0.9295}>
        <Avatar size={27} />
      </At>
      <HomeIndicator />
    </>
  );
}

const APPS: Record<PlatformId, () => ReactNode> = { tiktok: TikTokApp, reels: ReelsApp, shorts: ShortsApp };

// ─── Collision edges ───────────────────────────────────────────────────────

/** Gap between a zone's dashed edge and the screen's edge, in points. */
const EDGE_INSET_PT = 3;

/**
 * A zone's box pulled `EDGE_INSET_PT` inside the screen, with each corner that
 * meets a screen corner following its curve, so the dashed edge is never cut.
 */
function insetEdge(rect: FrameRect): CSSProperties {
  const ix = EDGE_INSET_PT / SCREEN.width;
  const iy = EDGE_INSET_PT / SCREEN.height;
  const left = Math.max(rect.x, ix);
  const top = Math.max(rect.y, iy);
  const right = Math.min(rect.x + rect.w, 1 - ix);
  const bottom = Math.min(rect.y + rect.h, 1 - iy);
  const atLeft = rect.x <= ix;
  const atRight = rect.x + rect.w >= 1 - ix;
  const atTop = rect.y <= iy;
  const atBottom = rect.y + rect.h >= 1 - iy;
  const corner = (meets: boolean) => pt(meets ? SCREEN_RADIUS_PT - EDGE_INSET_PT : 8);
  return {
    ...place({ x: left, y: top, w: right - left, h: bottom - top }),
    borderTopLeftRadius: corner(atTop && atLeft),
    borderTopRightRadius: corner(atTop && atRight),
    borderBottomLeftRadius: corner(atBottom && atLeft),
    borderBottomRightRadius: corner(atBottom && atRight),
  };
}

function ZoneEdges({ layout, collided }: { layout: PlatformLayout; collided: ReadonlySet<ZoneMark> }) {
  const edge = { bg: "rgba(255, 176, 32, 0.14)", outline: "1.5px dashed rgba(255, 196, 80, 0.95)", outlineOffset: "-1.5px", transition: "opacity 160ms ease" } as const;
  return (
    <>
      {layout.zones.map((zone) => (
        <Box
          key={zone.kind}
          position="absolute"
          data-zone-edge={zone.kind}
          data-collided={collided.has(zone.kind) ? "" : undefined}
          opacity={collided.has(zone.kind) ? 1 : 0}
          {...edge}
          style={insetEdge(zone.rect)}
        />
      ))}
      {/* A cut-off element lights the screen edge it is cut at. */}
      {(["left", "right", "top", "bottom"] as const).map((side) => {
        const lit = collided.has(`edge-${side}`);
        return (
          <Box
            key={side}
            position="absolute"
            {...(side === "left" || side === "right" ? { top: "0", bottom: "0", w: pt(5) } : { left: "0", right: "0", h: pt(5) })}
            data-zone-edge={`edge-${side}`}
            data-collided={lit ? "" : undefined}
            opacity={lit ? 1 : 0}
            bg="rgba(255, 196, 80, 0.85)"
            transition="opacity 160ms ease"
            style={{ [side]: 0 }}
          />
        );
      })}
    </>
  );
}
