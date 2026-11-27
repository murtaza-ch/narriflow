import { buildGenerationContentPack } from "./integration";
import type { RecipeInput } from "./recipe";

/** A built-in Recipe a person starts from. Its input has no Brand Profile, so
 * a Recipe created from it gets the Workspace default brand. Starters use
 * existing settings only and are never saved until someone creates a Recipe. */
export interface RecipeStarter {
  id: string;
  name: string;
  tagline: string;
  input: RecipeInput;
}

const podcastToShorts = buildGenerationContentPack({
  clipCountTarget: 10,
  clipLengthPreset: "30_to_60s",
  defaultAspectRatio: "9:16",
  autoHook: true,
  removeSilences: true,
});

export const RECIPE_STARTERS: readonly RecipeStarter[] = [
  {
    id: "podcast-to-shorts",
    name: "Podcast to Shorts",
    tagline: "Ten hook-first vertical clips from a long conversation.",
    input: { name: "Podcast to Shorts", contentPack: podcastToShorts },
  },
  {
    id: "talking-head",
    name: "Talking head, cleaned up",
    tagline: "Short, tight clips with the pauses and ums taken out.",
    input: {
      name: "Talking head, cleaned up",
      contentPack: buildGenerationContentPack({
        clipCountTarget: 6,
        clipLengthPreset: "under_30s",
        defaultAspectRatio: "9:16",
        autoHook: true,
        removeSilences: true,
        removeFillerWords: true,
        addEmojis: true,
      }),
    },
  },
  {
    id: "webinar-highlights",
    name: "Webinar highlights",
    tagline: "Longer widescreen moments that keep the full idea.",
    input: {
      name: "Webinar highlights",
      contentPack: buildGenerationContentPack({
        clipCountTarget: 8,
        clipLengthPreset: "60_to_120s",
        defaultAspectRatio: "16:9",
        autoHook: false,
      }),
    },
  },
  {
    id: "captions-only",
    name: "Captions only",
    tagline: "The whole video, captioned in your brand look.",
    input: {
      name: "Captions only",
      contentPack: buildGenerationContentPack({ mode: "caption_only", defaultAspectRatio: "9:16", autoHook: false }),
    },
  },
  {
    id: "ready-to-post",
    name: "Ready to post",
    tagline: "Podcast to Shorts, then the top three exported with copy written.",
    input: {
      name: "Ready to post",
      contentPack: podcastToShorts,
      finishing: {
        topClips: 3,
        resolution: "1080p",
        copyPlatforms: ["tiktok", "youtube_shorts", "instagram_reels", "facebook_reels"],
        delivery: "ready_to_review",
      },
    },
  },
];

export function getRecipeStarter(id: string | null | undefined): RecipeStarter | undefined {
  return RECIPE_STARTERS.find((starter) => starter.id === id);
}
