import type { FinishingSettings, GenerationMode, SocialPlatform } from "@narriflow/validators";

function list(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * What happens after this import's clips are ready, in one line:
 * "Then: export the top 3 at 1080p, write copy for TikTok and Instagram Reels,
 * propose to the queue". Formats are named only when the Recipe picks them;
 * otherwise the import's own format is exported.
 */
export function describeImportFinishing(
  finishing: FinishingSettings,
  mode: GenerationMode,
  platformLabel: (platform: SocialPlatform) => string,
): string {
  const picks = mode === "caption_only" ? "the captioned video" : finishing.topClips === 1 ? "the top clip" : `the top ${finishing.topClips}`;
  const scored = mode !== "caption_only" && finishing.minScore > 0 ? ` scoring ${finishing.minScore}+` : "";
  const formats = finishing.aspectRatios?.length ? ` in ${list(finishing.aspectRatios)}` : "";
  const steps = [`export ${picks}${scored} at ${finishing.resolution}${formats}`];
  if (finishing.copyPlatforms.length > 0) steps.push(`write copy for ${list(finishing.copyPlatforms.map(platformLabel))}`);
  steps.push(finishing.delivery === "propose_to_queue" ? "propose to the queue" : `leave ${mode === "caption_only" ? "it" : "them"} ready to review`);
  return `Then: ${steps.join(", ")}`;
}
