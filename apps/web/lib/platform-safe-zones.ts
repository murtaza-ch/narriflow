/**
 * Where each platform draws its interface over a 9:16 video, in fractions of
 * the frame (x and w of the width, y and h of the height, origin top left).
 * The brand studio's preview draws each platform's interface inside these and
 * warns when a caption, title or logo sits under one. It is a preview aid: no render rule
 * reads this file.
 *
 * None of the three platforms publishes pixel margins for organic posts, so
 * every number is a conservative published estimate: where sources disagree,
 * the larger blocked area wins. Each zone cites its source.
 */

/** A rectangle in fractions of the frame. */
export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type InterfaceZoneKind = "top" | "rail" | "caption";

export interface InterfaceZone {
  kind: InterfaceZoneKind;
  /** How a warning names it: "Captions sit under TikTok's caption". */
  label: string;
  rect: FrameRect;
}

export type PlatformId = "tiktok" | "reels" | "shorts";

export interface PlatformSafeZones {
  id: PlatformId;
  name: string;
  /** "TikTok's", "Reels'". */
  possessive: string;
  zones: readonly InterfaceZone[];
}

export const PLATFORM_SAFE_ZONES: readonly PlatformSafeZones[] = [
  {
    id: "tiktok",
    name: "TikTok",
    possessive: "TikTok's",
    // TikTok publishes no figures: its Ads Manager help ("Auction In-Feed Ads
    // specifications", "TopView ad specifications",
    // https://ads.tiktok.com/help/article/tiktok-reservation-topview) offers
    // downloadable overlay templates whose size depends on caption length.
    // Measured third-party guides disagree: 108 px top, 320 px bottom, 120 px
    // right (https://adaptlypost.com/blog/social-media-safe-zones-2026-complete-guide)
    // versus 240 px top, 660 px bottom, 120 px sides for In-Feed
    // (https://merginit.com/tools/safe-zone-checker/tiktok), both on 1080 x 1920.
    zones: [
      // Following / For You tabs and search: 154 px of 1920.
      { kind: "top", label: "top bar", rect: { x: 0, y: 0, w: 1, h: 0.08 } },
      // Avatar, like, comment, save, share and the sound disc: 151 px wide, the larger of the two guides' 120 px plus its icon padding.
      { kind: "rail", label: "buttons", rect: { x: 0.86, y: 0.38, w: 0.14, h: 0.48 } },
      // Handle, caption, sound line and the tab bar: 461 px of 1920, between the two guides' 320 and 660 px.
      { kind: "caption", label: "caption", rect: { x: 0, y: 0.76, w: 0.86, h: 0.24 } },
    ],
  },
  {
    id: "reels",
    name: "Reels",
    possessive: "Reels'",
    // Meta's Reels ad specifications ask to keep 14 % of the top, 35 % of the
    // bottom and 6 % of each side free of text and logos, as quoted by
    // https://terrads.com/blog/meta-safe-zones-are-percentages and
    // https://www.hopperhq.com/blog/instagram-reel-size/ (Meta's own Ads Guide
    // page could not be read directly). Meta gives no width for the action
    // rail; it is estimated from the TikTok rail above.
    zones: [
      { kind: "top", label: "top bar", rect: { x: 0, y: 0, w: 1, h: 0.14 } },
      { kind: "rail", label: "buttons", rect: { x: 0.86, y: 0.5, w: 0.14, h: 0.5 } },
      { kind: "caption", label: "caption", rect: { x: 0, y: 0.65, w: 0.86, h: 0.35 } },
    ],
  },
  {
    id: "shorts",
    name: "Shorts",
    possessive: "Shorts'",
    // Google publishes its "Universal Video Ad Safe Zones" only as overlay
    // images (https://services.google.com/fh/files/misc/universalsafezones-youtube.pdf)
    // and its Shorts ad guide (https://support.google.com/google-ads/answer/16041697)
    // prints no margins. Estimate: the TikTok layout with a deeper bottom block,
    // since Shorts stacks channel, title, sound and the tab bar there.
    zones: [
      { kind: "top", label: "top bar", rect: { x: 0, y: 0, w: 1, h: 0.08 } },
      { kind: "rail", label: "buttons", rect: { x: 0.85, y: 0.4, w: 0.15, h: 0.48 } },
      { kind: "caption", label: "caption", rect: { x: 0, y: 0.73, w: 0.85, h: 0.27 } },
    ],
  },
];

export function platformSafeZones(id: PlatformId): PlatformSafeZones {
  return PLATFORM_SAFE_ZONES.find((platform) => platform.id === id)!;
}
