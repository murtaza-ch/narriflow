/**
 * How TikTok, Instagram Reels and YouTube Shorts show a 9:16 video on an
 * iPhone: where the app draws the picture on the screen and where its
 * interface covers it. The brand studio's preview draws each app from these
 * numbers and warns when a caption, title or logo would be covered or cut off,
 * and the Studio places a newly inserted motion graphic inside the band they
 * leave clear. It is an editing aid: no render rule reads this file.
 *
 * Measured 2026-11-29 on an iPhone 14 Pro (393 x 852 pt screen, the shape
 * shared by the 14/15/16 non-Max models) through iPhone Mirroring: current
 * app versions, ordinary feed posts, 31 captures with each control's ink
 * bounds found by pixel analysis. Every rectangle here is in fractions of the
 * phone screen (x and w of its width, y and h of its height, origin top left)
 * and is the envelope of every ordinary state captured: a one- or two-line
 * caption, a sound or music line, a Follow or Subscribe button, and the
 * playlist and feedback rows that lift TikTok's and Reels' caption and rail.
 *
 * Each app fills its player with the video and crops what overflows: no
 * ordinary 9:16 post showed bars, and every player is taller than 9:16. On
 * this screen TikTok and Shorts stop the player above their opaque tab bars;
 * Reels runs it to the screen's bottom edge under a floating tab bar, so it
 * crops the most from the sides.
 */

/** A rectangle in fractions of its container. */
export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type InterfaceZoneKind = "top" | "rail" | "caption" | "tabs" | "edge";

export type PlatformId = "tiktok" | "reels" | "shorts";

/** The phone the layouts were measured on, in points. */
export const SCREEN = { width: 393, height: 852 } as const;

/** The drawn screen's corner radius in points: a touch tighter than the device's own ~55 pt, which reads too round at preview size. */
export const SCREEN_RADIUS_PT = 43;

/** Where a part of the app's interface sits, in fractions of the screen. */
export interface ScreenZone {
  kind: Exclude<InterfaceZoneKind, "edge">;
  rect: FrameRect;
}

export interface PlatformLayout {
  id: PlatformId;
  name: string;
  /** "TikTok's", "Reels'". */
  possessive: string;
  /** The area the app fills with the video, in fractions of the screen. */
  player: FrameRect;
  zones: readonly ScreenZone[];
}

export const PLATFORM_LAYOUTS: readonly PlatformLayout[] = [
  {
    id: "tiktok",
    name: "TikTok",
    possessive: "TikTok's",
    // The picture reaches the status bar and both sides and ends at 90.2 %, where the opaque tab bar starts.
    player: { x: 0, y: 0, w: 1, h: 0.902 },
    zones: [
      // Status bar and the Community / Following / For You tabs with search (ink 8.3–11.8 %, underline below).
      { kind: "top", rect: { x: 0, y: 0, w: 1, h: 0.125 } },
      // Avatar (from 44.1 %, 45 % when a playlist row lifts it) down past the sound disc to the progress track's end (to 90.2 %), 86.9–98 % across.
      { kind: "rail", rect: { x: 0.862, y: 0.435, w: 0.138, h: 0.467 } },
      // Handle and caption (from 77 %, 71.6 % above a playlist and feedback row), sound line and progress track (to 90.2 %).
      { kind: "caption", rect: { x: 0, y: 0.71, w: 0.862, h: 0.192 } },
    ],
  },
  {
    id: "reels",
    name: "Reels",
    possessive: "Reels'",
    // The picture runs behind the status bar and the floating tab bar to the screen's bottom edge.
    player: { x: 0, y: 0, w: 1, h: 1 },
    zones: [
      // Status bar and "+ / Reels / filter" (ink 8.7–11.1 %).
      { kind: "top", rect: { x: 0, y: 0, w: 1, h: 0.12 } },
      // Like (from 49.5 %, 43.7 % above a feedback row) down past the more button to the progress line's end (to 88.7 %), 88.4–96.4 % across.
      { kind: "rail", rect: { x: 0.875, y: 0.43, w: 0.125, h: 0.462 } },
      // Avatar, handle, audio line and Follow (from 78.6 %, 73.6 % above a feedback row), the caption and the progress line (to 88.7 %).
      { kind: "caption", rect: { x: 0, y: 0.725, w: 0.875, h: 0.167 } },
      // The floating tab bar, 5.5–94.5 % across, 90.4–97.4 % down.
      { kind: "tabs", rect: { x: 0.04, y: 0.895, w: 0.92, h: 0.085 } },
    ],
  },
  {
    id: "shorts",
    name: "Shorts",
    possessive: "Shorts'",
    // The picture reaches the status bar and both sides and ends with the progress line at 88.5 %.
    player: { x: 0, y: 0, w: 1, h: 0.885 },
    zones: [
      // Status bar and search / more (ink 8.6–10.8 %; a back arrow joins on the left when opened from Home).
      { kind: "top", rect: { x: 0, y: 0, w: 1, h: 0.115 } },
      // Like (from 47.2 %) down past the sound thumbnail to the progress line (to 88.5 %), 87.7–96 % across.
      { kind: "rail", rect: { x: 0.868, y: 0.465, w: 0.132, h: 0.42 } },
      // Avatar, handle, Subscribe, the title and a music or linked-video pill (from 75.6 %) to the progress line.
      { kind: "caption", rect: { x: 0, y: 0.755, w: 0.868, h: 0.13 } },
    ],
  },
];

export function platformLayout(id: PlatformId): PlatformLayout {
  return PLATFORM_LAYOUTS.find((layout) => layout.id === id)!;
}

const VIDEO_ASPECT = 9 / 16;

/** Where the 9:16 video lands on the screen when it fills `player` and overflow is cropped, in fractions of the screen. */
export function videoOnScreen(player: FrameRect): FrameRect {
  const playerAspect = (player.w * SCREEN.width) / (player.h * SCREEN.height);
  if (playerAspect <= VIDEO_ASPECT) {
    const w = (player.h * SCREEN.height * VIDEO_ASPECT) / SCREEN.width;
    return { x: player.x + (player.w - w) / 2, y: player.y, w, h: player.h };
  }
  const h = (player.w * SCREEN.width) / VIDEO_ASPECT / SCREEN.height;
  return { x: player.x, y: player.y + (player.h - h) / 2, w: player.w, h };
}

/** `rect` (screen fractions) in fractions of `video` (also on the screen), clipped to the video; null when it misses. */
function screenToVideo(rect: FrameRect, video: FrameRect): FrameRect | null {
  const left = Math.max(0, (rect.x - video.x) / video.w);
  const top = Math.max(0, (rect.y - video.y) / video.h);
  const right = Math.min(1, (rect.x + rect.w - video.x) / video.w);
  const bottom = Math.min(1, (rect.y + rect.h - video.y) / video.h);
  return right > left && bottom > top ? { x: left, y: top, w: right - left, h: bottom - top } : null;
}

/** A part of the app over the video, or a strip of the video the app crops away, in fractions of the 9:16 frame. */
export interface InterfaceZone {
  kind: InterfaceZoneKind;
  /** Which side a cropped strip is on; only edges have one. */
  side?: "left" | "right" | "top" | "bottom";
  /** How a warning names it: "Captions sit under TikTok's caption". */
  label: string;
  rect: FrameRect;
}

/** A platform as the collision check sees it: every zone in fractions of the 9:16 export frame. */
export interface PlatformSafeZones {
  id: PlatformId;
  name: string;
  possessive: string;
  zones: readonly InterfaceZone[];
}

const LABEL: Record<InterfaceZoneKind, string> = { top: "top bar", rail: "buttons", caption: "caption", tabs: "tab bar", edge: "screen edge" };

function safeZones(layout: PlatformLayout): PlatformSafeZones {
  const video = videoOnScreen(layout.player);
  const zones: InterfaceZone[] = [];
  for (const zone of layout.zones) {
    const rect = screenToVideo(zone.rect, video);
    if (rect) zones.push({ kind: zone.kind, label: LABEL[zone.kind], rect });
  }
  // What the screen shows of the video; everything outside it is cropped away.
  const shown = screenToVideo({ x: 0, y: 0, w: 1, h: 1 }, video)!;
  // Each strip reaches a whole frame past the edge, so something dragged off the frame entirely still counts as cut off.
  const cropped: [NonNullable<InterfaceZone["side"]>, FrameRect][] = [
    ["left", { x: -1, y: -1, w: 1 + shown.x, h: 3 }],
    ["right", { x: shown.x + shown.w, y: -1, w: 2 - shown.x - shown.w, h: 3 }],
    ["top", { x: -1, y: -1, w: 3, h: 1 + shown.y }],
    ["bottom", { x: -1, y: shown.y + shown.h, w: 3, h: 2 - shown.y - shown.h }],
  ];
  for (const [side, rect] of cropped) zones.push({ kind: "edge", side, label: LABEL.edge, rect });
  return { id: layout.id, name: layout.name, possessive: layout.possessive, zones };
}

export const PLATFORM_SAFE_ZONES: readonly PlatformSafeZones[] = PLATFORM_LAYOUTS.map(safeZones);

/** How the preview names a zone it lights: its kind, or "edge-left" for a cropped strip. */
export type ZoneMark = Exclude<InterfaceZoneKind, "edge"> | `edge-${NonNullable<InterfaceZone["side"]>}`;

export function zoneMark(zone: InterfaceZone): ZoneMark {
  return zone.kind === "edge" ? `edge-${zone.side ?? "left"}` : zone.kind;
}

export function platformSafeZones(id: PlatformId): PlatformSafeZones {
  return PLATFORM_SAFE_ZONES.find((platform) => platform.id === id)!;
}

/** A horizontal band of the export frame, in fractions of its height (0 = top). */
export interface FrameBand {
  top: number;
  bottom: number;
}

/**
 * The band of a 9:16 frame no platform covers from above or below: under every top bar, above every
 * caption block and tab bar. The side rails are left out: a graphic moved up or down cannot leave a
 * rail that reaches into the frame's middle, and wide content under one is expected.
 */
export const PORTRAIT_SAFE_BAND: FrameBand = {
  top: Math.max(...PLATFORM_SAFE_ZONES.flatMap((platform) => platform.zones.filter((zone) => zone.kind === "top").map((zone) => zone.rect.y + zone.rect.h))),
  bottom: Math.min(...PLATFORM_SAFE_ZONES.flatMap((platform) => platform.zones.filter((zone) => zone.kind === "caption" || zone.kind === "tabs").map((zone) => zone.rect.y))),
};

/**
 * The same band for a square, landscape or 4:5 frame, which these measurements do not cover: the
 * caption-position policy's clearance of the top 15% and bottom 20% (`CAPTION_POSITION_Y_DEFAULTS`).
 */
export const FRAME_SAFE_BAND: FrameBand = { top: 0.15, bottom: 0.8 };

/** Where a graphic or title placed on a frame of `aspectRatio` stays clear of platform interface. */
export function platformSafeBand(aspectRatio: string): FrameBand {
  return aspectRatio === "9:16" ? PORTRAIT_SAFE_BAND : FRAME_SAFE_BAND;
}
