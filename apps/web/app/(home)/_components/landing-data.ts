/**
 * Copy and lists for the homepage. Product facts (plans, caption presets) come
 * from @narriflow/validators in page.tsx.
 */

import { PROJECT_RETENTION_COPY } from "@narriflow/validators";

/** Presets the homepage's editor demo offers, in display order. */
export const LAB_PRESET_IDS = [
  "bold-pop",
  "spotlight",
  "blast",
  "glass",
  "sticker",
  "highlighter",
  "bubblegum",
  "jelly",
  "neon",
  "karaoke",
  "retro",
  "cinema",
];

export type PlatformId = "tiktok" | "youtube" | "instagram" | "facebook" | "linkedin" | "x";

export const PLATFORMS: Array<{ id: PlatformId; name: string }> = [
  { id: "tiktok", name: "TikTok" },
  { id: "youtube", name: "YouTube Shorts" },
  { id: "instagram", name: "Instagram Reels" },
  { id: "facebook", name: "Facebook Reels" },
  { id: "linkedin", name: "LinkedIn" },
  { id: "x", name: "X" },
];

export const FAQS = [
  {
    q: "How do credits work?",
    a: "Importing costs one credit for each started minute of video. A 60-minute episode uses 60 credits on every plan, however many clips Narriflow finds in it. Re-running, editing and exporting the same project is free. AI cleanup costs 1 credit, and dubbing 5 credits, for each started minute of a clip. Turning a video into six written formats costs 5 credits, however long it is. Credits renew on the 1st of each month (UTC) and don't roll over.",
  },
  {
    q: "Which videos can I bring?",
    a: "Upload a file, or paste a YouTube or Dropbox link. Podcast RSS feeds work too, and on Pro, Autopilot can clip new episodes as they arrive.",
  },
  {
    q: "Which languages does it understand?",
    a: "Transcription covers more than 100 languages, and captions follow the language you recorded in. Pro adds voiceover dubbing into 14 languages, so a clip can reach viewers who speak another one.",
  },
  {
    q: "Where can I publish?",
    a: "TikTok, YouTube Shorts, Instagram Reels, Facebook Reels, LinkedIn and X. Connect your accounts once on any paid plan, then post now or schedule from the calendar.",
  },
  {
    q: "Is there a free plan?",
    a: "Yes. Free includes 60 credits a month, the full editor, 720p exports with a watermark, and projects kept for 3 days. Paid plans remove the watermark, export in 1080p, and add publishing and brand tools. Pro and Business also export in 4K when your video is in 4K.",
  },
  {
    q: "Can I automate it?",
    a: "Pro includes scoped API keys, webhooks and MCP integrations, plus Autopilot. Drive Narriflow from your own code, from n8n, or from Claude, ChatGPT and Codex through the connector.",
  },
  ...PROJECT_RETENTION_COPY.faq,
] as const;
