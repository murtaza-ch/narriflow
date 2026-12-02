import type { SocialPlatform } from "@narriflow/validators";

/**
 * The platforms' own logos, full colour, as the platforms publish them (`public/images/social`, sourced from SVGL; its
 * README lists the sources and the two local fixes). One map for the app, the landing page and the docs: draw a
 * platform's mark from here (or with `SocialPlatformMark` in the app), never by hand.
 */
export type SocialLogo = "tiktok" | "youtube" | "instagram" | "facebook" | "linkedin" | "x";

/** `onLight`: the file for a light background; `onDark`: for a dark one (the same file where the logo works on both). */
const FILES: Record<SocialLogo, { onLight: string; onDark: string }> = {
  tiktok: { onLight: "tiktok-light.svg", onDark: "tiktok-dark.svg" },
  youtube: { onLight: "youtube.svg", onDark: "youtube.svg" },
  instagram: { onLight: "instagram.svg", onDark: "instagram.svg" },
  facebook: { onLight: "facebook.svg", onDark: "facebook.svg" },
  linkedin: { onLight: "linkedin.svg", onDark: "linkedin.svg" },
  x: { onLight: "x-light.svg", onDark: "x-dark.svg" },
};

export function socialLogoSrc(logo: SocialLogo, on: "light" | "dark"): string {
  const file = FILES[logo];
  return `/images/social/${on === "dark" ? file.onDark : file.onLight}`;
}

/**
 * Logos that are only a mark (no shape of their own), whose app icons put them on a black square. Where the background
 * is not known (a badge over a picture, a tile), draw these on a black plate; the others carry their own shape.
 */
export function socialLogoNeedsPlate(logo: SocialLogo): boolean {
  return logo === "tiktok" || logo === "x";
}

/** The logo each publishing platform shows (Shorts and Reels show their parent app's logo). */
export const SOCIAL_LOGO_OF: Record<SocialPlatform, SocialLogo> = {
  tiktok: "tiktok",
  youtube_shorts: "youtube",
  instagram_reels: "instagram",
  facebook_reels: "facebook",
  linkedin: "linkedin",
  x: "x",
};
