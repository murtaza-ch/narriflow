import {
  buildGenerationContentPack,
  clipLengthPresetRanges,
  contentPackSchema,
  recipeInputSchema,
  type CaptionPresetId,
  type ClipLengthPreset,
  type ClipPlatformTarget,
  type ContentPack,
  type GenerationMode,
  type RecipeSnapshot,
  type RecipeWarning,
} from "@narriflow/validators";
import {
  draftFromFinishing,
  finishingFromDraft,
  type FinishingDraft,
} from "./finishing-form";

/** A Recipe input as the shared schema parses it: what the API's create and update accept. */
export type ParsedRecipeInput = ReturnType<typeof recipeInputSchema.parse>;

/** The Recipe form. Numbers stay strings while the person types;
 * `recipeFromDraft` turns the draft into the shared input, or says what to fix.
 * Content Pack settings the form doesn't show carry over from the pack being
 * edited, so a Recipe made elsewhere keeps them. */
export interface RecipeDraft {
  name: string;
  brandProfileId: string | null;
  /** "auto" detects the source language. */
  languageCode: string;
  /** AI clips, or one captioned clip of the whole video. */
  mode: GenerationMode;
  clipCountTarget: string;
  clipLengthPreset: ClipLengthPreset;
  defaultAspectRatio: ContentPack["defaultAspectRatio"];
  autoHook: boolean;
  /** "Moments to include": what the clip finder should look for. */
  specificMoments: string;
  platformTargets: ClipPlatformTarget[];
  /** Tone entries exactly as saved; the tone chips add or remove whole entries. */
  toneConstraints: string[];
  /** A built-in caption style's catalog id, or `brand_default` for the brand's look. */
  captionPreset: CaptionPresetId;
  removeSilences: boolean;
  removeFillerWords: boolean;
  addEmojis: boolean;
  finishing: FinishingDraft;
}

/** Tone words from a typed comma list. */
export function toneWords(value: string): string[] {
  return value
    .split(",")
    .map((word) => word.trim())
    .filter(Boolean);
}

/** A blank Recipe: the default generation settings with the Workspace's default brand
 * (null when the plan can't apply brand profiles). */
export function emptyRecipeDraft(defaultBrandProfileId: string | null): RecipeDraft {
  const pack = buildGenerationContentPack();
  return {
    ...draftFromRecipe({ name: "", brandProfileId: defaultBrandProfileId, languageCode: null, contentPack: pack, finishing: null }),
    clipCountTarget: "10",
  };
}

/** A saved Recipe, or a starter's parsed input, as the form edits it. */
export function draftFromRecipe(recipe: Pick<RecipeSnapshot, "name" | "brandProfileId" | "languageCode" | "contentPack" | "finishing">): RecipeDraft {
  return {
    name: recipe.name,
    brandProfileId: recipe.brandProfileId,
    languageCode: recipe.languageCode ?? "auto",
    mode: recipe.contentPack.mode,
    clipCountTarget: String(recipe.contentPack.clipCountTarget),
    clipLengthPreset: recipe.contentPack.clipLengthPreset,
    defaultAspectRatio: recipe.contentPack.defaultAspectRatio,
    autoHook: recipe.contentPack.autoHook,
    specificMoments: recipe.contentPack.specificMoments,
    platformTargets: recipe.contentPack.platformTargets,
    toneConstraints: [...recipe.contentPack.toneConstraints],
    captionPreset: recipe.contentPack.captionPreset,
    removeSilences: recipe.contentPack.removeSilences,
    removeFillerWords: recipe.contentPack.removeFillerWords,
    addEmojis: recipe.contentPack.addEmojis,
    finishing: draftFromFinishing(recipe.finishing),
  };
}

/** Below the plan Finishing needs, a Recipe saves without it; the draft keeps
 * the settings, so they are there again after an upgrade. */
export interface RecipeSaveOptions {
  finishingAvailable: boolean;
}

export function recipeFromDraft(
  draft: RecipeDraft,
  /** The pack being edited; a new Recipe starts from the defaults. */
  base: ContentPack = buildGenerationContentPack(),
  options: RecipeSaveOptions = { finishingAvailable: true },
): { input: ParsedRecipeInput } | { error: string } {
  if (!draft.name.trim()) return { error: "Recipe name is required." };
  if (draft.platformTargets.length === 0) return { error: "Choose at least one platform." };
  const clipCountTarget = Number(draft.clipCountTarget);
  if (!Number.isInteger(clipCountTarget) || clipCountTarget < 3 || clipCountTarget > 30) {
    return { error: "Clips per video must be between 3 and 30." };
  }
  const finishing = options.finishingAvailable ? finishingFromDraft(draft.finishing) : { settings: null };
  if ("error" in finishing) return { error: finishing.error };
  // A new length preset replaces the duration range it implies; an unchanged
  // one keeps the range already saved, which may have been tuned by hand.
  const durations = draft.clipLengthPreset === base.clipLengthPreset ? {} : clipLengthPresetRanges[draft.clipLengthPreset];
  const contentPack = contentPackSchema.safeParse({
    ...base,
    ...durations,
    mode: draft.mode,
    clipCountTarget,
    clipLengthPreset: draft.clipLengthPreset,
    defaultAspectRatio: draft.defaultAspectRatio,
    autoHook: draft.autoHook,
    specificMoments: draft.specificMoments === base.specificMoments ? base.specificMoments : draft.specificMoments.trim(),
    platformTargets: draft.platformTargets,
    toneConstraints: draft.toneConstraints,
    captionPreset: draft.captionPreset,
    removeSilences: draft.removeSilences,
    removeFillerWords: draft.removeFillerWords,
    addEmojis: draft.addEmojis,
  });
  if (!contentPack.success) return { error: "These generation settings are not valid together." };
  const input = recipeInputSchema.safeParse({
    name: draft.name.trim(),
    brandProfileId: draft.brandProfileId,
    languageCode: draft.languageCode === "auto" ? null : draft.languageCode,
    contentPack: contentPack.data,
    finishing: finishing.settings,
  });
  return input.success ? { input: input.data } : { error: "Recipe settings are invalid." };
}

/** The fields a form changed on a saved Recipe: all a PATCH needs to send.
 * Finishing is compared as the person left it: opening the form fills in
 * defaults (such as an explicit export format) that must not count as an edit. */
export function recipeChanges(input: ParsedRecipeInput, recipe: RecipeSnapshot, finishingEdited: boolean) {
  const differs = (next: unknown, current: unknown) => JSON.stringify(next ?? null) !== JSON.stringify(current ?? null);
  return {
    ...(input.name !== recipe.name && { name: input.name }),
    ...(input.brandProfileId !== recipe.brandProfileId && { brandProfileId: input.brandProfileId }),
    ...(differs(input.languageCode, recipe.languageCode) && { languageCode: input.languageCode }),
    ...(differs(input.contentPack, recipe.contentPack) && { contentPack: input.contentPack }),
    ...(finishingEdited && differs(input.finishing, recipe.finishing) && { finishing: input.finishing }),
  };
}

/**
 * What an editor save sends. Below Pro the input maps Finishing to null, and a
 * content save sends that, so it clears what was saved. A rename is a partial
 * PATCH of `name` alone and keeps it: sending Finishing there would be a
 * content change that pauses standing grants (ADR 0016).
 */
export function editorChanges(input: ParsedRecipeInput, recipe: RecipeSnapshot, finishingEdited: boolean, options: RecipeSaveOptions) {
  const other = recipeChanges(input, recipe, false);
  const contentEdit = Object.keys(other).some((key) => key !== "name");
  return recipeChanges(input, recipe, finishingEdited || (!options.finishingAvailable && contentEdit));
}

/** The input for Save as new recipe: the form's settings under `name`, with
 * Finishing copied exactly as stored unless the person changed it. Below the
 * plan the copy has none, as any save there does. */
export function copyInput(input: ParsedRecipeInput, recipe: RecipeSnapshot, name: string, finishingEdited: boolean, options: RecipeSaveOptions): ParsedRecipeInput {
  const finishing = !options.finishingAvailable ? null : finishingEdited ? input.finishing : recipe.finishing;
  return { ...input, name, finishing };
}

/** What a save tells the person about rules that use the Recipe, or null. */
export function describeRecipeWarnings(warnings: RecipeWarning[]): string | null {
  const names = warnings.flatMap((warning) => (warning.code === "rules_cannot_propose" ? warning.ruleNames : []));
  if (names.length === 0) return null;
  return `${names.join(", ")} can't propose posts to the queue, because the member each one runs as can't manage publishing. They still export clips and write copy. A Workspace Owner or Admin can take a rule over from the Autopilot page.`;
}
