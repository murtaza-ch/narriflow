import { buildGenerationContentPack, type GenerationSettingsInput } from "./integration";
import type { RecipeInput } from "./recipe";
import { defaultAiSpeechCleanup, defaultRuleSpeechCleanup } from "./speech-cleanup";

/** A built-in Recipe a person starts from. Its input has no Brand Profile, so
 * a Recipe created from it gets the Workspace default brand. Starters use
 * existing settings only and are never saved until someone creates a Recipe. */
export interface RecipeStarter {
  id: string;
  name: string;
  tagline: string;
  input: RecipeInput;
}

const conversationShorts: GenerationSettingsInput = {
  clipLengthRanges: ["30_to_59s"],
  defaultAspectRatio: "9:16",
  autoHook: true,
  // Free Rule-based cleanup: long pauses, hesitations and stutters. A Recipe
  // that runs unattended spends no AI credits unless someone chooses AI.
  speechCleanup: defaultRuleSpeechCleanup(),
};

export const RECIPE_STARTERS: readonly RecipeStarter[] = [
  {
    id: "podcast-to-shorts",
    name: "Podcast to Shorts",
    tagline: "Up to ten hook-first vertical clips from a long conversation.",
    input: { name: "Podcast to Shorts", contentPack: buildGenerationContentPack({ ...conversationShorts, maxClips: 10 }) },
  },
  {
    id: "talking-head",
    name: "Talking head, cleaned up",
    tagline: "Short, tight clips with pauses, ums and retakes taken out by AI cleanup.",
    input: {
      name: "Talking head, cleaned up",
      contentPack: buildGenerationContentPack({
        clipLengthRanges: ["under_30s"],
        defaultAspectRatio: "9:16",
        autoHook: true,
        speechCleanup: defaultAiSpeechCleanup(),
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
        clipLengthRanges: ["60_to_89s", "90s_to_3m"],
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
    tagline: "Vertical clips from a long conversation, with the top three exported and copy written.",
    input: {
      name: "Ready to post",
      contentPack: buildGenerationContentPack(conversationShorts),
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
