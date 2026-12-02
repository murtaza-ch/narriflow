import type { PlatformId } from "../../../_components/landing-data";

/**
 * Publish's sample: each hero clip (timeline order) as one scheduled post in one sample week. The calendar copies
 * the product's week view (`app/(app)/calendar/calendar-screen.tsx`); platform marks are the platforms' own logos
 * (`lib/social-logos.ts`), card colours each platform's own.
 */

/** `limit`: the platform's caption limit, as the composer counts it (`textLimit` in
    `packages/validators/src/social-provider-capabilities.ts`; client code may not import it). */
export type PublishPlatform = { glyph: PlatformId; name: string; card: string; ink: string; limit: number };

const INSTAGRAM = "linear-gradient(135deg, #FEDA75 0%, #D62976 50%, #4F5BD5 100%)";

export const PLATFORMS: Record<"tiktok" | "youtube" | "instagram" | "facebook" | "linkedin" | "x", PublishPlatform> = {
  tiktok: { glyph: "tiktok", name: "TikTok", card: "#FE2C55", ink: "#ffffff", limit: 2200 },
  youtube: { glyph: "youtube", name: "YouTube Shorts", card: "#FF0033", ink: "#ffffff", limit: 5000 },
  instagram: { glyph: "instagram", name: "Instagram Reels", card: INSTAGRAM, ink: "#ffffff", limit: 2200 },
  facebook: { glyph: "facebook", name: "Facebook Reels", card: "#0866FF", ink: "#ffffff", limit: 2200 },
  linkedin: { glyph: "linkedin", name: "LinkedIn", card: "#0A66C2", ink: "#ffffff", limit: 3000 },
  x: { glyph: "x", name: "X", card: "#F2F2F2", ink: "#0A0A0A", limit: 280 },
};

export type PostPlan = { platform: keyof typeof PLATFORMS; day: number; time: string };

/** Index = clip index in `HERO_CLIPS`. */
export const PLAN: readonly PostPlan[] = [
  { platform: "tiktok", day: 1, time: "9:00 AM" },
  { platform: "youtube", day: 2, time: "12:00 PM" },
  { platform: "instagram", day: 3, time: "6:00 PM" },
  { platform: "linkedin", day: 4, time: "8:30 AM" },
  { platform: "x", day: 5, time: "11:00 AM" },
];

export const HANDLE = "@studiohours";

/** The sample week, Monday first; Monday is today. */
export const WEEK: readonly { short: string; long: string; date: number }[] = [
  { short: "Mon", long: "Monday", date: 30 },
  { short: "Tue", long: "Tuesday", date: 1 },
  { short: "Wed", long: "Wednesday", date: 2 },
  { short: "Thu", long: "Thursday", date: 3 },
  { short: "Fri", long: "Friday", date: 4 },
  { short: "Sat", long: "Saturday", date: 5 },
  { short: "Sun", long: "Sunday", date: 6 },
];

export const TODAY = 0;
export const WEEK_LABEL = "Nov 30–Dec 6, 2026";

/**
 * Posts already in the week before the queue is reviewed, so the calendar is never empty: one that went out this
 * morning and one scheduled earlier. Their own footage, not part of the queue of five.
 */
export type WeekPost = { poster: string; title: string; platform: keyof typeof PLATFORMS; day: number; time: string; posted: boolean };

export const WEEK_POSTS: readonly WeekPost[] = [
  { poster: "/landing/v6/gold-mic.webp", title: "One take, every time", platform: "facebook", day: 0, time: "9:30 AM", posted: true },
  { poster: "/landing/v6/teacher.webp", title: "Ask simple questions", platform: "youtube", day: 6, time: "10:00 AM", posted: false },
];

/** Each post's caption, written for its platform. Index = clip index in `HERO_CLIPS`. */
export const CAPTIONS: readonly string[] = [
  "Year one was nothing like we planned. Here is what nobody told us before we started. #podcast #creators",
  "We recorded our pilot on a phone. How it went is in this week's episode. #podcast #behindthescenes",
  "One email bought us another year of the show. Full episode on the podcast, link in bio.",
  "We waited months to post our first episode. Looking back, we should have posted in week one. Post before you feel ready.",
  "There was a week we almost stopped the show. This is what kept us going.",
];
