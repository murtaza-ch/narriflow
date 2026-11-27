import type { SocialPlatform } from "@narriflow/validators";
import type { RecipeDraft } from "./recipe-form";
import { LENGTH_LABELS, recipeLookLabel } from "./recipe-pipeline";

export interface DescribeRecipeContext {
  /** The chosen brand's name, or null for none (or one that is gone). */
  brandName: string | null;
  /** The language's display name for a code. */
  languageName: (code: string) => string;
  platformLabel: (platform: SocialPlatform) => string;
  /** Finishing runs only on plans that include it. */
  finishingAvailable: boolean;
}

function list(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export interface RecipeDescription {
  /** What comes out and where it goes, read first: "Top 3 clips, ready for review". */
  outcome: string;
  /** How it gets there, one short line each. */
  details: string[];
}

/**
 * What a Recipe does, read from the draft as the person edits it: the outcome
 * first (how many clips and where they end up), then short lines for how it
 * finds them, how they look, and what finishing exports. Fields the draft has
 * not made valid yet read as they will save.
 */
export function describeRecipe(draft: RecipeDraft, context: DescribeRecipeContext): RecipeDescription {
  const language = draft.languageCode === "auto" ? null : context.languageName(draft.languageCode);
  const captionOnly = draft.mode === "caption_only";
  const finishing = draft.finishing;
  const finishes = finishing.enabled && context.finishingAvailable;
  const count = Number(draft.clipCountTarget);
  const clips = Number.isInteger(count) && count > 0 ? plural(count, "clip") : "clips";
  const details: string[] = [];

  let outcome: string;
  if (finishes) {
    const top = Number(finishing.topClips);
    const picks = captionOnly ? "The captioned video" : `Top ${Number.isInteger(top) && top > 0 ? plural(top, "clip") : "clips"}`;
    const delivery =
      finishing.delivery === "propose_to_queue"
        ? `proposed to ${plural(finishing.queueAccountIds.length, "queue account")}`
        : finishing.delivery === "send_review_round"
          ? "sent to reviewers"
          : "ready for review";
    outcome = `${picks}, ${delivery}`;
  } else {
    outcome = captionOnly ? "The whole video as one captioned clip" : `${capitalize(clips)}, waiting for your review`;
  }

  if (captionOnly) {
    if (language) details.push(`Transcribed in ${language}.`);
  } else {
    const length = draft.clipLengthPreset === "auto" ? null : LENGTH_LABELS[draft.clipLengthPreset];
    const moments = draft.specificMoments.trim() ? "that match the moments you described" : null;
    const hook = draft.autoHook ? "open on a hook" : null;
    const traits = [length ? `of ${length}` : null, moments, hook ? (moments ? `and ${hook}` : `that ${hook}`) : null, language ? `in ${language} speech` : null]
      .filter(Boolean)
      .join(" ");
    // With finishing the outcome names the picks, so this line names the pool; without it the count is already in the outcome.
    if (finishes) details.push(`Picked from ${clips}${traits ? ` ${traits}` : ""}.`);
    else if (traits) details.push(`Clips ${traits}.`);
  }

  const cleanups = [draft.removeSilences ? "silences" : null, draft.removeFillerWords ? "filler words" : null].filter(
    (part): part is string => part !== null,
  );
  const look = recipeLookLabel(draft.captionPreset, context.brandName);
  const lookPhrase = `${draft.captionPreset === "brand_default" && !context.brandName ? "the default look" : `the ${look}`}${draft.addEmojis ? " with emojis" : ""}, ${draft.defaultAspectRatio}`;
  details.push(cleanups.length > 0 ? `Removes ${list(cleanups)}, then captions in ${lookPhrase}.` : `Captions in ${lookPhrase}.`);

  if (finishing.enabled && !context.finishingAvailable) {
    details.push("Finishing is saved but needs the Pro plan to run.");
  } else if (finishes) {
    const score = Number(finishing.minScore);
    const exported = finishing.aspectRatios ?? [draft.defaultAspectRatio];
    const formats = exported.length > 0 ? ` in ${list(exported)}` : "";
    details.push(`Exports${formats || " them"}${Number.isInteger(score) && score > 0 ? `, only clips scoring ${score}+` : ""}.`);
    if (finishing.copyPlatforms.length > 0) details.push(`Copy for ${list(finishing.copyPlatforms.map(context.platformLabel))}.`);
  }
  return { outcome, details };
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
