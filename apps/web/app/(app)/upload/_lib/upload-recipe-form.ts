import { useState } from "react";
import { type FinishingSettings, type GenerationMode, getRecipeStarter, type RecipeSnapshot, recipeInputSchema, type RecipeStarter } from "@narriflow/validators";
import {
  blankFormSettings,
  blankSaveBase,
  formDiffers,
  type RecipeFormSettings,
  recipeFormSettings,
  type RecipeSaveBase,
} from "./recipe-settings";

/** The Recipe the form was filled from: one of the Workspace's, or a starter. */
export type RecipeChoice = { kind: "recipe"; id: string } | { kind: "starter"; id: string };

/**
 * The upload form's settings and where they came from. The look inside a brand
 * (`brandTemplateId`) is not a Recipe field but moves with the brand.
 * `skipFinishing` is this import's choice to stop at the clips even though the
 * Recipe finishes; choosing a Recipe again clears it.
 */
export interface UploadRecipeFormState {
  choice: RecipeChoice | null;
  settings: RecipeFormSettings;
  brandTemplateId: string | null;
  skipFinishing: boolean;
}

/** What the form needs to know about the Workspace to fill itself in. */
export interface UploadRecipeContext {
  recipes: RecipeSnapshot[];
  defaultRecipeId: string | null;
  brandProfiles: Array<{ id: string; defaultTemplateId: string | null }>;
  /** The Workspace default Brand Profile, which starters use. */
  defaultBrandProfileId: string | null;
  /** The Workspace default look, which an import with no brand gets. */
  defaultTemplateId: string | null;
  /** What the page was opened for; "None" returns to it. */
  initialMode: GenerationMode;
  /** The plan includes Finishing (`campaign.operations`). */
  finishingAvailable: boolean;
}

/** A chosen Recipe or starter, resolved against what the Workspace has now. */
export type RecipeSource =
  | { kind: "recipe"; recipe: RecipeSnapshot }
  | { kind: "starter"; starter: RecipeStarter; base: RecipeSaveBase };

export function resolveRecipeChoice(choice: RecipeChoice | null, recipes: RecipeSnapshot[]): RecipeSource | null {
  if (!choice) return null;
  if (choice.kind === "recipe") {
    const recipe = recipes.find((entry) => entry.id === choice.id);
    return recipe ? { kind: "recipe", recipe } : null;
  }
  const starter = getRecipeStarter(choice.id);
  if (!starter) return null;
  const parsed = recipeInputSchema.parse(starter.input);
  return {
    kind: "starter",
    starter,
    base: {
      name: starter.name,
      languageCode: parsed.languageCode ?? null,
      brandProfileId: null,
      contentPack: parsed.contentPack,
      finishing: parsed.finishing ?? null,
    },
  };
}

/** The Brand Profile the Recipe names but the Workspace does not offer, or null. */
export function unavailableRecipeBrand(source: RecipeSource | null, context: Pick<UploadRecipeContext, "brandProfiles">) {
  if (source?.kind !== "recipe" || !source.recipe.brandProfileId) return null;
  const id = source.recipe.brandProfileId;
  return context.brandProfiles.some((profile) => profile.id === id) ? null : id;
}

/** What a source fills in. A starter has no brand of its own, so it takes the Workspace default, as creating one would. */
export function sourceFormSettings(source: RecipeSource, context: Pick<UploadRecipeContext, "defaultBrandProfileId">): RecipeFormSettings {
  if (source.kind === "recipe") return recipeFormSettings(source.recipe);
  return recipeFormSettings({ ...source.base, brandProfileId: context.defaultBrandProfileId });
}

function withBrand(state: UploadRecipeFormState, settings: RecipeFormSettings, context: UploadRecipeContext): UploadRecipeFormState {
  const offered = settings.brandProfileId === null || context.brandProfiles.some((profile) => profile.id === settings.brandProfileId);
  // A brand the Workspace no longer offers keeps the current one; the picker says so.
  if (!offered) return { ...state, settings: { ...settings, brandProfileId: state.settings.brandProfileId } };
  const profile = context.brandProfiles.find((candidate) => candidate.id === settings.brandProfileId);
  return {
    ...state,
    settings,
    brandTemplateId: profile ? profile.defaultTemplateId : context.defaultTemplateId,
  };
}

/** Fills the form from a choice; "None" (null) returns to the plain settings and keeps the brand. */
export function applyRecipeChoice(
  state: UploadRecipeFormState,
  choice: RecipeChoice | null,
  context: UploadRecipeContext,
): UploadRecipeFormState {
  const source = resolveRecipeChoice(choice, context.recipes);
  if (!source) {
    return { ...state, choice: null, skipFinishing: false, settings: blankFormSettings(context.initialMode, state.settings.brandProfileId) };
  }
  return { ...withBrand(state, sourceFormSettings(source, context), context), choice, skipFinishing: false };
}

/**
 * The form a fresh import opens with: the Workspace default brand, then the
 * default Recipe applied once. A page opened to caption a video does not take
 * a default Recipe that makes clips.
 */
export function initialRecipeForm(context: UploadRecipeContext): UploadRecipeFormState {
  const brand = context.brandProfiles.find((profile) => profile.id === context.defaultBrandProfileId) ?? null;
  const plain: UploadRecipeFormState = {
    choice: null,
    settings: blankFormSettings(context.initialMode, brand?.id ?? null),
    brandTemplateId: brand ? brand.defaultTemplateId : context.defaultTemplateId,
    skipFinishing: false,
  };
  const recipe = context.recipes.find((entry) => entry.id === context.defaultRecipeId);
  if (!recipe) return plain;
  if (context.initialMode === "caption_only" && recipe.contentPack.mode !== "caption_only") return plain;
  return applyRecipeChoice(plain, { kind: "recipe", id: recipe.id }, context);
}

/** Where the form stands against its Recipe, for the picker. */
export type RecipeDrift =
  | { kind: "applied"; source: RecipeSource }
  | { kind: "modified"; source: RecipeSource }
  /** No Recipe; `changed` when the settings differ from the plain ones. */
  | { kind: "none"; changed: boolean };

export function recipeDrift(state: UploadRecipeFormState, context: UploadRecipeContext): RecipeDrift {
  const source = resolveRecipeChoice(state.choice, context.recipes);
  if (!source) {
    return { kind: "none", changed: formDiffers(state.settings, blankFormSettings(context.initialMode, null)) };
  }
  return { kind: formDiffers(state.settings, sourceFormSettings(source, context)) ? "modified" : "applied", source };
}

/** What a save from the picker builds on: the Recipe being updated, the starter, or nothing. */
export function recipeSaveBase(source: RecipeSource | null): RecipeSaveBase {
  if (!source) return blankSaveBase();
  return source.kind === "starter" ? source.base : source.recipe;
}

/** The Finishing a source carries, as saved. */
function sourceFinishing(source: RecipeSource | null): FinishingSettings | null {
  if (!source) return null;
  return source.kind === "recipe" ? source.recipe.finishing : source.base.finishing;
}

/**
 * What runs after this import's clips are ready, for the "Then" row and the
 * submit. The form never edits Finishing: it comes from the chosen Recipe even
 * when other settings were changed for this import. Below the plan it needs,
 * the row offers the upgrade and nothing is sent. Review Rounds are sent only
 * by Autopilot rules, so such a Recipe's import stops ready to review.
 */
export type ImportFinishing =
  | { kind: "none" }
  | { kind: "upgrade" }
  | { kind: "runs"; finishing: FinishingSettings; skipped: boolean; reviewRoundsOnlyInAutopilot: boolean };

export function importFinishing(state: UploadRecipeFormState, context: Pick<UploadRecipeContext, "recipes" | "finishingAvailable">): ImportFinishing {
  const finishing = sourceFinishing(resolveRecipeChoice(state.choice, context.recipes));
  if (!finishing) return { kind: "none" };
  if (!context.finishingAvailable) return { kind: "upgrade" };
  const reviewRound = finishing.delivery === "send_review_round";
  return {
    kind: "runs",
    finishing: reviewRound ? { ...finishing, delivery: "ready_to_review", queueAccountIds: [] } : finishing,
    skipped: state.skipFinishing,
    reviewRoundsOnlyInAutopilot: reviewRound,
  };
}

/** The Finishing an import sends: null when there is none, it is skipped, or the plan lacks it. */
export function submittedFinishing(plan: ImportFinishing): FinishingSettings | null {
  return plan.kind === "runs" && !plan.skipped ? plan.finishing : null;
}

type ClipPatch = Partial<RecipeFormSettings["clip"]>;

/**
 * The upload form's state, opened once from the context. Later refetches of
 * the context never re-apply a Recipe, so an explicit choice or edit stays.
 */
export function useUploadRecipeForm(context: UploadRecipeContext, opened?: () => UploadRecipeFormState) {
  const [state, setState] = useState<UploadRecipeFormState>(opened ?? (() => initialRecipeForm(context)));
  const finishing = importFinishing(state, context);
  return {
    state,
    drift: recipeDrift(state, context),
    finishing,
    /** What a submit sends as this import's Finishing. */
    submittedFinishing: submittedFinishing(finishing),
    setSkipFinishing: (skipFinishing: boolean) => setState((current) => ({ ...current, skipFinishing })),
    unavailableBrandId: unavailableRecipeBrand(resolveRecipeChoice(state.choice, context.recipes), context),
    choose: (choice: RecipeChoice | null) => setState((current) => applyRecipeChoice(current, choice, context)),
    /** After a save the form already matches: point at the saved Recipe without re-filling. */
    adopt: (choice: RecipeChoice) => setState((current) => ({ ...current, choice })),
    setLanguage: (languageCode: string) => setState((current) => ({ ...current, settings: { ...current.settings, languageCode } })),
    setClip: (patch: ClipPatch) =>
      setState((current) => ({ ...current, settings: { ...current.settings, clip: { ...current.settings.clip, ...patch } } })),
    setBrand: (brandProfileId: string | null, brandTemplateId: string | null) =>
      setState((current) => ({ ...current, brandTemplateId, settings: { ...current.settings, brandProfileId } })),
    setBrandTemplateId: (brandTemplateId: string | null) => setState((current) => ({ ...current, brandTemplateId })),
  };
}

export type UploadRecipeForm = ReturnType<typeof useUploadRecipeForm>;
