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

/**
 * What a Recipe does, in two or three plain sentences, read from the draft as
 * the person edits it: what it finds, how the clips look, and what happens
 * after. Fields the draft has not made valid yet read as they will save.
 */
export function describeRecipe(draft: RecipeDraft, context: DescribeRecipeContext): string[] {
  const language = draft.languageCode === "auto" ? null : context.languageName(draft.languageCode);
  const sentences: string[] = [];

  if (draft.mode === "caption_only") {
    sentences.push(`Captions the whole video as one clip${language ? `, transcribed in ${language}` : ""}.`);
  } else {
    const count = Number(draft.clipCountTarget);
    const clips = Number.isInteger(count) && count > 0 ? plural(count, "clip") : "clips";
    const length = draft.clipLengthPreset === "auto" ? null : LENGTH_LABELS[draft.clipLengthPreset];
    const moments = draft.specificMoments.trim() ? "that match the moments you described" : null;
    const hook = draft.autoHook ? "open on a hook" : null;
    const traits = [moments, hook ? (moments ? `and ${hook}` : `that ${hook}`) : null].filter(Boolean).join(" ");
    sentences.push(
      `Finds ${clips}${length ? ` of ${length}` : ""}${traits ? ` ${traits}` : ""}${language ? ` in ${language} speech` : ""}.`,
    );
  }

  const cleanups = [draft.removeSilences ? "silences" : null, draft.removeFillerWords ? "filler words" : null].filter(
    (part): part is string => part !== null,
  );
  const look = recipeLookLabel(draft.captionPreset, context.brandName);
  const lookPhrase = `${draft.captionPreset === "brand_default" && !context.brandName ? "the default look" : `the ${look}`}${draft.addEmojis ? " with emojis" : ""}, ${draft.defaultAspectRatio}`;
  sentences.push(
    cleanups.length > 0 ? `Removes ${list(cleanups)}, then captions in ${lookPhrase}.` : `Captions in ${lookPhrase}.`,
  );

  const finishing = draft.finishing;
  if (finishing.enabled && !context.finishingAvailable) {
    sentences.push("Finishing is saved but needs the Pro plan to run.");
  } else if (finishing.enabled) {
    const top = Number(finishing.topClips);
    const score = Number(finishing.minScore);
    const picks = `the top ${Number.isInteger(top) && top > 0 ? plural(top, "clip") : "clips"}${Number.isInteger(score) && score > 0 ? ` scoring ${score}+` : ""}`;
    const exported = finishing.aspectRatios ?? [draft.defaultAspectRatio];
    const formats = exported.length > 0 ? ` in ${list(exported)}` : "";
    const copy = finishing.copyPlatforms.length > 0 ? ` with copy for ${list(finishing.copyPlatforms.map(context.platformLabel))}` : "";
    const delivery =
      finishing.delivery === "propose_to_queue"
        ? `proposes them to ${plural(finishing.queueAccountIds.length, "queue account")}`
        : finishing.delivery === "send_review_round"
          ? "sends them to reviewers"
          : "leaves them ready to review";
    sentences.push(`Then exports ${picks}${formats}${copy}, and ${delivery}.`);
  } else {
    sentences.push("Clips wait in the Project for you to review.");
  }
  return sentences;
}
