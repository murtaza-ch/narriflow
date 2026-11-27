import { buildGenerationContentPack, type GenerationMode, type RecipeSnapshot } from "@narriflow/validators";
import { draftFromRecipe, type ParsedRecipeInput, recipeFromDraft, type RecipeSaveOptions, toneWords } from "../../recipes/recipe-form";
import { DEFAULT_LINK_CONFIGURE_STATE, type LinkConfigureState } from "./link-content-pack";

/** What choosing a Recipe fills into the setup form. The form still submits
 * its own explicit settings, so every field stays editable afterwards; the
 * Recipe is never sent. The processing range is a property of one source, and
 * the project title belongs to the source, so neither is filled. */
export interface RecipeFormSettings {
  /** "auto" detects the source language. */
  languageCode: string;
  brandProfileId: string | null;
  /** The clip settings, in the shape the link flow's Configure step holds. */
  clip: Omit<LinkConfigureState, "processingStartSec" | "processingEndSec">;
}

/** The parts of a Recipe the form reads; a starter's parsed input has the same shape. */
export type RecipeFormSource = Pick<RecipeSnapshot, "languageCode" | "brandProfileId" | "contentPack">;

export function recipeFormSettings(recipe: RecipeFormSource): RecipeFormSettings {
  const pack = recipe.contentPack;
  return {
    languageCode: recipe.languageCode ?? "auto",
    brandProfileId: recipe.brandProfileId,
    clip: {
      mode: pack.mode,
      clipLengthPreset: pack.clipLengthPreset,
      captionPreset: pack.captionPreset,
      defaultAspectRatio: pack.defaultAspectRatio,
      autoHook: pack.autoHook,
      removeSilences: pack.removeSilences,
      removeFillerWords: pack.removeFillerWords,
      addEmojis: pack.addEmojis,
      specificMoments: pack.specificMoments,
      platformTargets: pack.platformTargets,
      clipCountTarget: pack.clipCountTarget,
      toneConstraints: pack.toneConstraints.join(", "),
    },
  };
}

/** The form with no Recipe: the settings an import starts from on its own. */
export function blankFormSettings(mode: GenerationMode, brandProfileId: string | null): RecipeFormSettings {
  return { languageCode: "auto", brandProfileId, clip: { ...DEFAULT_LINK_CONFIGURE_STATE, mode } };
}

const SUBMITTED_PLATFORMS = DEFAULT_LINK_CONFIGURE_STATE.platformTargets;
const SUBMITTED_TONE = toneWords(DEFAULT_LINK_CONFIGURE_STATE.toneConstraints);

/**
 * The Recipe fields the form holds, as an import would submit them: tone as
 * words, an empty list as the default the submit fills in, moments trimmed,
 * platforms as a set. The brand is left out: it sets the look of this import
 * and never marks the Recipe changed on its own.
 */
function comparable(settings: RecipeFormSettings) {
  const { clip } = settings;
  const tone = toneWords(clip.toneConstraints);
  const platforms = clip.platformTargets.length > 0 ? clip.platformTargets : SUBMITTED_PLATFORMS;
  return {
    languageCode: settings.languageCode,
    ...clip,
    specificMoments: clip.specificMoments.trim(),
    platformTargets: [...platforms].sort(),
    toneConstraints: tone.length > 0 ? tone : SUBMITTED_TONE,
  };
}

/** Whether the form has drifted from what a Recipe fills in. The same rule
 * decides Modified, what Reset restores, and when a save clears the drift. */
export function formDiffers(form: RecipeFormSettings, recipe: RecipeFormSettings): boolean {
  return JSON.stringify(comparable(form)) !== JSON.stringify(comparable(recipe));
}

/** A saved Recipe, a starter's parsed input, or nothing: what a save builds on. */
export interface RecipeSaveBase {
  name: string;
  languageCode: string | null;
  brandProfileId: string | null;
  contentPack: RecipeSnapshot["contentPack"];
  finishing: RecipeSnapshot["finishing"];
}

/** No Recipe yet: the default generation settings and no Finishing. */
export function blankSaveBase(): RecipeSaveBase {
  return { name: "", languageCode: null, brandProfileId: null, contentPack: buildGenerationContentPack(), finishing: null };
}

/** The form's tone as Recipe entries. The form holds tone as one comma list,
 * so a saved entry with a comma in it ("warm, but direct") reads back as the
 * same words; while the words are unchanged the saved entries are kept as
 * they are. An empty list is the default the submit fills in. */
function formTone(text: string, saved: string[]): string[] {
  const words = toneWords(text);
  if (words.length === 0) return SUBMITTED_TONE;
  return JSON.stringify(words) === JSON.stringify(toneWords(saved.join(", "))) ? saved : words;
}

/**
 * The form as a Recipe input: the inverse of `recipeFormSettings`. It goes
 * through the Recipe editor's own mapping, so the picker and the editor save
 * the same way. What the form does not hold (Finishing, the duration range of
 * an unchanged length, other Content Pack fields) carries over from `base`;
 * below the plan Finishing needs, the Recipe saves without it.
 */
export function recipeInputFromForm(
  form: RecipeFormSettings,
  base: RecipeSaveBase,
  name: string,
  options: RecipeSaveOptions,
): { input: ParsedRecipeInput } | { error: string } {
  const { clip } = form;
  const result = recipeFromDraft(
    {
      ...draftFromRecipe({ ...base, name }),
      brandProfileId: form.brandProfileId,
      languageCode: form.languageCode,
      mode: clip.mode,
      clipCountTarget: String(clip.clipCountTarget),
      clipLengthPreset: clip.clipLengthPreset,
      defaultAspectRatio: clip.defaultAspectRatio,
      autoHook: clip.autoHook,
      specificMoments: clip.specificMoments,
      platformTargets: clip.platformTargets.length > 0 ? clip.platformTargets : SUBMITTED_PLATFORMS,
      toneConstraints: formTone(clip.toneConstraints, base.contentPack.toneConstraints),
      captionPreset: clip.captionPreset,
      removeSilences: clip.removeSilences,
      removeFillerWords: clip.removeFillerWords,
      addEmojis: clip.addEmojis,
    },
    base.contentPack,
    options,
  );
  // The form never edits Finishing, so it is kept exactly as saved, not rebuilt through the editor's draft.
  return "input" in result ? { input: { ...result.input, finishing: options.finishingAvailable ? base.finishing : null } } : result;
}
