import type { FinishingSettings, GenerationMode, SocialPlatform } from "@narriflow/validators";

function list(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * What happens after this import's clips are ready: a short label for the
 * switch ("Finish top 3 for review") and one secondary line with the export
 * and the copy ("1080p export · copy for TikTok and Instagram Reels").
 * Formats are named only when the Recipe picks them; otherwise the import's
 * own format is exported.
 */
export function describeImportFinishing(
  finishing: FinishingSettings,
  mode: GenerationMode,
  platformLabel: (platform: SocialPlatform) => string,
): { label: string; detail: string } {
  const picks = mode === "caption_only" ? "the captioned video" : finishing.topClips === 1 ? "the top clip" : `top ${finishing.topClips}`;
  const scored = mode !== "caption_only" && finishing.minScore > 0 ? ` scoring ${finishing.minScore}+` : "";
  const destination = finishing.delivery === "propose_to_queue" ? "for the queue" : "for review";
  const formats = finishing.aspectRatios?.length ? ` in ${list(finishing.aspectRatios)}` : "";
  const copy = finishing.copyPlatforms.length > 0 ? `copy for ${list(finishing.copyPlatforms.map(platformLabel))}` : null;
  return {
    label: `Finish ${picks}${scored} ${destination}`,
    detail: [`${finishing.resolution} export${formats}`, copy].filter(Boolean).join(" · "),
  };
}
