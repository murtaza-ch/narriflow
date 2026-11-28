import { useState } from "react";
import {
  type ContentPack,
  type DraftFinishing,
  type FinishingSettings,
  type GenerationMode,
  getRecipeStarter,
  type RecipeSnapshot,
  recipeInputSchema,
  type RecipeStarter,
  type RecipeUpdate,
} from "@narriflow/validators";
import type { ParsedRecipeInput } from "../../recipes/recipe-form";
import {
  blankContentPack,
  blankFormSettings,
  copyFinishing,
  type FinishingRights,
  formLanguage,
  hasRecipeEdits,
  importContentPack,
  type ProcessingRange,
  type RecipeFormSettings,
  recipeEdits,
  recipeFormSettings,
} from "./recipe-settings";

/** The Recipe the form was filled from: one of the Workspace's, or a starter. */
export type RecipeChoice = { kind: "recipe"; id: string } | { kind: "starter"; id: string };

/** A Recipe or starter exactly as it was when applied. A starter has no brand of its own. */
export type RecipeSource =
  | { kind: "recipe"; recipe: RecipeSnapshot }
  | { kind: "starter"; starter: RecipeStarter; base: Pick<RecipeSnapshot, "name" | "languageCode" | "brandProfileId" | "contentPack" | "finishing"> };

/** The applied Recipe, kept as it was when applied (revision included), and what applying it filled in. */
export interface AppliedRecipe {
  source: RecipeSource;
  /**
   * The form as the Recipe fills it, with the Recipe's own brand: as far as
   * this Workspace can take it before Commit, and as saved when Configure
   * applies it. Configure keeps the Project's frozen brand in the form
   * instead, so its brand is measured against this one.
   */
  settings: RecipeFormSettings;
}

/**
 * The upload form's settings and where they came from. `applied` never
 * follows later reads of the Recipe list: Modified, Update recipe and what an
 * import submits are all measured against the exact snapshot that was
 * applied. `basePack` is the pack the form was filled from (the applied
 * Recipe's, a resumed draft's, or the defaults); the fields the form does not
 * show are submitted from it. The look inside a brand (`brandTemplateId`) is
 * not a Recipe field but moves with the brand; null is the default look (the
 * brand's own, or the Workspace's), which intake resolves. `skipFinishing` is
 * this import's choice to stop at the clips; choosing a Recipe again clears it.
 * `brandFrozen` is set once a Project froze its brand at Commit (Configure):
 * applying a Recipe again then keeps that brand instead of taking the Recipe's.
 */
export interface UploadRecipeFormState {
  applied: AppliedRecipe | null;
  settings: RecipeFormSettings;
  basePack: ContentPack;
  brandTemplateId: string | null;
  skipFinishing: boolean;
  brandFrozen?: boolean;
}

/** What the form needs to know about the Workspace to fill itself in. */
export interface UploadRecipeContext {
  recipes: RecipeSnapshot[];
  defaultRecipeId: string | null;
  brandProfiles: Array<{ id: string; defaultTemplateId: string | null }>;
  /** The plan can apply Brand Profiles (`brand.profiles`). Below it a Recipe's brand is not applied. */
  brandProfilesAvailable: boolean;
  /** The Workspace default Brand Profile, which starters use. */
  defaultBrandProfileId: string | null;
  /** What the page was opened for; "None" returns to it. */
  initialMode: GenerationMode;
  /** The plan includes Finishing (`campaign.operations`). */
  finishingAvailable: boolean;
}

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

export function sourceChoice(source: RecipeSource): RecipeChoice {
  return source.kind === "recipe" ? { kind: "recipe", id: source.recipe.id } : { kind: "starter", id: source.starter.id };
}

/** The applied choice, for the picker. */
export function appliedChoice(state: Pick<UploadRecipeFormState, "applied">): RecipeChoice | null {
  return state.applied ? sourceChoice(state.applied.source) : null;
}

/** The saved settings a source carries. */
export function sourceRecipe(source: RecipeSource) {
  return source.kind === "recipe" ? source.recipe : source.base;
}

function canUseBrand(id: string, context: Pick<UploadRecipeContext, "brandProfiles" | "brandProfilesAvailable">) {
  return context.brandProfilesAvailable && context.brandProfiles.some((profile) => profile.id === id);
}

/** Why the applied Recipe's brand is not on this import: the plan can't apply brands, or the brand is gone. */
export function unavailableRecipeBrand(
  state: Pick<UploadRecipeFormState, "applied">,
  context: Pick<UploadRecipeContext, "brandProfiles" | "brandProfilesAvailable">,
): { id: string; reason: "plan" | "missing" } | null {
  const id = state.applied ? sourceRecipe(state.applied.source).brandProfileId : null;
  if (state.applied?.source.kind !== "recipe" || !id || canUseBrand(id, context)) return null;
  return { id, reason: context.brandProfilesAvailable ? "missing" : "plan" };
}

/** What a source fills in. A starter has no brand of its own, so it takes the Workspace default, as creating one would. */
function sourceFormSettings(source: RecipeSource, context: Pick<UploadRecipeContext, "defaultBrandProfileId">): RecipeFormSettings {
  if (source.kind === "recipe") return recipeFormSettings(source.recipe);
  return recipeFormSettings({ ...source.base, brandProfileId: context.defaultBrandProfileId });
}

/**
 * The brand the form takes from `settings`. Below the plan for Brand Profiles
 * a Recipe's brand is not applied and the import has no brand; a brand the
 * Workspace no longer offers keeps the current one. Either way the picker
 * says so.
 */
function withBrand(state: UploadRecipeFormState, settings: RecipeFormSettings, context: UploadRecipeContext) {
  const id = settings.brandProfileId;
  if (id !== null && !canUseBrand(id, context)) {
    if (!context.brandProfilesAvailable) return { settings: { ...settings, brandProfileId: null }, brandTemplateId: null };
    return { settings: { ...settings, brandProfileId: state.settings.brandProfileId }, brandTemplateId: state.brandTemplateId };
  }
  const profile = context.brandProfiles.find((candidate) => candidate.id === id);
  return { settings, brandTemplateId: profile?.defaultTemplateId ?? null };
}

/**
 * Fills the form from `source`. Before Commit the form and the baseline take the Recipe's brand as
 * far as the Workspace can (`withBrand`). In Configure the frozen brand stays, and the baseline is
 * the Recipe's own saved brand, whatever the Workspace offers now: the frozen brand is measured
 * against what Update recipe would overwrite.
 */
function applySource(state: UploadRecipeFormState, source: RecipeSource, context: UploadRecipeContext): UploadRecipeFormState {
  const sourceFilled = withBrand(state, sourceFormSettings(source, context), context);
  const filled = state.brandFrozen
    ? { settings: { ...sourceFilled.settings, brandProfileId: state.settings.brandProfileId }, brandTemplateId: state.brandTemplateId }
    : sourceFilled;
  const baseline = state.brandFrozen && source.kind === "recipe" ? { ...sourceFilled.settings, brandProfileId: source.recipe.brandProfileId } : sourceFilled.settings;
  return {
    ...state,
    ...filled,
    applied: { source, settings: baseline },
    basePack: sourceRecipe(source).contentPack,
    skipFinishing: false,
  };
}

/** Fills the form from a choice, as the Recipe list has it now; "None" (null) returns to the plain settings and keeps the brand. */
export function applyRecipeChoice(state: UploadRecipeFormState, choice: RecipeChoice | null, context: UploadRecipeContext): UploadRecipeFormState {
  const source = resolveRecipeChoice(choice, context.recipes);
  if (!source) {
    return {
      ...state,
      applied: null,
      skipFinishing: false,
      settings: blankFormSettings(context.initialMode, state.settings.brandProfileId),
      basePack: blankContentPack(context.initialMode),
    };
  }
  return applySource(state, source, context);
}

/** Puts the applied snapshot back, as it was applied. In Configure its baseline stays as it is. */
export function resetToApplied(state: UploadRecipeFormState, context: UploadRecipeContext): UploadRecipeFormState {
  if (!state.applied) return applyRecipeChoice(state, null, context);
  const reset = applySource(state, state.applied.source, context);
  return state.brandFrozen ? { ...reset, applied: state.applied } : reset;
}

/** The plain form: no Recipe, the Workspace default brand when the plan can apply it. */
function plainForm(context: UploadRecipeContext): UploadRecipeFormState {
  const brand = context.brandProfilesAvailable ? (context.brandProfiles.find((profile) => profile.id === context.defaultBrandProfileId) ?? null) : null;
  return {
    applied: null,
    settings: blankFormSettings(context.initialMode, brand?.id ?? null),
    basePack: blankContentPack(context.initialMode),
    brandTemplateId: brand?.defaultTemplateId ?? null,
    skipFinishing: false,
  };
}

/**
 * The form a fresh import opens with: the Workspace default brand, then the
 * default Recipe applied once. A page opened to caption a video does not take
 * a default Recipe that makes clips.
 */
export function initialRecipeForm(context: UploadRecipeContext): UploadRecipeFormState {
  const plain = plainForm(context);
  const recipe = context.recipes.find((entry) => entry.id === context.defaultRecipeId);
  if (!recipe) return plain;
  if (context.initialMode === "caption_only" && recipe.contentPack.mode !== "caption_only") return plain;
  return applySource(plain, { kind: "recipe", recipe }, context);
}

/**
 * The form a link import's Configure opens with, after Commit or on Resume:
 * the draft's own settings, the Recipe it was applied from when this browser
 * kept it, and the brand the Project froze at Commit, which stays.
 */
export function resumedRecipeForm(
  draft: { languageCode: string | null; contentPack: ContentPack },
  kept: { applied: AppliedRecipe | null; brandProfileId: string | null; brandTemplateId?: string | null },
): UploadRecipeFormState {
  const settings = recipeFormSettings({ languageCode: draft.languageCode, brandProfileId: kept.brandProfileId, contentPack: draft.contentPack });
  return { applied: kept.applied, settings, basePack: draft.contentPack, brandTemplateId: kept.brandTemplateId ?? null, skipFinishing: false, brandFrozen: true };
}

/** Where the form stands against its Recipe, for the picker. */
export type RecipeDrift =
  | { kind: "applied"; source: RecipeSource }
  | { kind: "modified"; source: RecipeSource }
  /** No Recipe; `changed` when the settings differ from the plain ones. */
  | { kind: "none"; changed: boolean };

/**
 * Modified when the form's fields differ from the applied snapshot. Before
 * Commit a brand change never counts. In Configure the brand is the one the
 * Project froze, which can differ from the applied Recipe's own brand: that is
 * a change Update recipe saves, so it counts. A starter has no brand of its own.
 */
export function recipeDrift(state: UploadRecipeFormState, context: Pick<UploadRecipeContext, "initialMode">): RecipeDrift {
  if (!state.applied) {
    const changed = hasRecipeEdits(recipeEdits(state.settings, { languageCode: null, contentPack: blankContentPack(context.initialMode) }));
    return { kind: "none", changed };
  }
  const { source, settings } = state.applied;
  const brandChanged = state.brandFrozen === true && source.kind === "recipe" && state.settings.brandProfileId !== settings.brandProfileId;
  return { kind: brandChanged || hasRecipeEdits(recipeEdits(state.settings, sourceRecipe(source))) ? "modified" : "applied", source };
}

/**
 * Update recipe: only the fields the person changed against the applied
 * snapshot, sent with that snapshot's revision. A newer revision on the
 * server refuses it as a conflict instead of overwriting someone's save.
 * Finishing is never sent: the form doesn't edit it.
 */
export function recipeUpdate(state: UploadRecipeFormState): { recipeId: string; patch: RecipeUpdate } | null {
  if (state.applied?.source.kind !== "recipe") return null;
  const { recipe } = state.applied.source;
  const brandChanged = state.settings.brandProfileId !== state.applied.settings.brandProfileId;
  return {
    recipeId: recipe.id,
    patch: {
      ...recipeEdits(state.settings, recipe),
      ...(brandChanged && { brandProfileId: state.settings.brandProfileId }),
      expectedRevision: recipe.revision,
    },
  };
}

/**
 * Save as new recipe: the applied snapshot (or the defaults) with the form's
 * fields over it, under `name`. Finishing follows the same plan rules as the
 * editor; what was left out comes back as a note to show before saving.
 */
export function recipeCopy(state: UploadRecipeFormState, name: string, rights: FinishingRights): { input: ParsedRecipeInput; note: string | null } | { error: string } {
  if (!name.trim()) return { error: "Recipe name is required." };
  const base = state.applied ? sourceRecipe(state.applied.source) : null;
  const finishing = copyFinishing(base?.finishing ?? null, rights);
  let contentPack: ContentPack;
  try {
    contentPack = importContentPack(state.settings.clip, base?.contentPack ?? state.basePack, { processingStartSec: null, processingEndSec: null });
  } catch {
    return { error: "These generation settings are not valid together." };
  }
  const input = recipeInputSchema.safeParse({
    name: name.trim(),
    brandProfileId: state.settings.brandProfileId,
    languageCode: formLanguage(state.settings.languageCode),
    contentPack,
    finishing: finishing.finishing,
  });
  return input.success ? { input: input.data, note: finishing.note } : { error: "Recipe settings are invalid." };
}

/** What an import submits: the form's fields over the pack it was filled from, and this source's range. */
export function importGenerationContext(state: Pick<UploadRecipeFormState, "settings" | "basePack">, range: ProcessingRange) {
  return {
    contentPack: importContentPack(state.settings.clip, state.basePack, range),
    languageCode: formLanguage(state.settings.languageCode),
  };
}

/**
 * What runs after this import's clips are ready, for the "Then" row and the
 * submit. The form never edits Finishing: it comes from the applied Recipe
 * snapshot, the same one the clip settings came from, even when other
 * settings were changed for this import. Below the plan it needs, the row
 * offers the upgrade and nothing is sent. Review Rounds are sent only by
 * Autopilot rules, so such a Recipe's import stops ready to review.
 */
export type ImportFinishing =
  | { kind: "none" }
  | { kind: "upgrade" }
  | { kind: "runs"; finishing: FinishingSettings; skipped: boolean; reviewRoundsOnlyInAutopilot: boolean };

/** A caption-only import makes exactly one clip, which its Finishing exports whatever its score. */
export function finishingForMode(settings: FinishingSettings, mode: GenerationMode): FinishingSettings {
  return mode === "caption_only" ? { ...settings, minScore: 0 } : settings;
}

/** This import's Finishing switch, as a link import's draft keeps it: on or off with the applied Recipe's settings, or null when it has none. */
export function formDraftFinishing(state: Pick<UploadRecipeFormState, "applied" | "settings" | "skipFinishing">): DraftFinishing | null {
  const source = state.applied?.source;
  const finishing = source ? sourceRecipe(source).finishing : null;
  if (!source || !finishing) return null;
  const reviewRound = finishing.delivery === "send_review_round";
  const runnable: FinishingSettings = reviewRound ? { ...finishing, delivery: "ready_to_review", queueAccountIds: [] } : finishing;
  return {
    state: state.skipFinishing ? "off" : "on",
    settings: finishingForMode(runnable, state.settings.clip.mode),
    recipe: source.kind === "recipe" ? { id: source.recipe.id, revision: source.recipe.revision } : null,
    reviewRoundsOnlyInAutopilot: reviewRound,
  };
}

/**
 * Configure's Finishing switch once the form applied a Recipe snapshot again
 * (Apply latest, Reset): the snapshot's own, switched on, in the mode Commit
 * fixed. Nothing of the Finishing the previous snapshot brought survives.
 */
export function reappliedFinishing(state: Pick<UploadRecipeFormState, "applied" | "settings">, mode: GenerationMode): DraftFinishing | null {
  return formDraftFinishing({ ...state, skipFinishing: false, settings: { ...state.settings, clip: { ...state.settings.clip, mode } } });
}

/** The "Then" row for a draft's Finishing. */
export function finishingPlan(draft: DraftFinishing | null, finishingAvailable: boolean): ImportFinishing {
  if (!draft) return { kind: "none" };
  if (!finishingAvailable) return { kind: "upgrade" };
  return { kind: "runs", finishing: draft.settings, skipped: draft.state === "off", reviewRoundsOnlyInAutopilot: draft.reviewRoundsOnlyInAutopilot };
}

export function importFinishing(state: UploadRecipeFormState, context: Pick<UploadRecipeContext, "finishingAvailable">): ImportFinishing {
  return finishingPlan(formDraftFinishing(state), context.finishingAvailable);
}

/** The Finishing a file or RSS import sends: null when there is none, it is skipped, or the plan lacks it. */
export function submittedFinishing(plan: ImportFinishing): FinishingSettings | null {
  return plan.kind === "runs" && !plan.skipped ? plan.finishing : null;
}

/** The switch Configure finalizes with: below the plan the import has none. */
export function finalizedFinishing(draft: DraftFinishing | null, finishingAvailable: boolean): DraftFinishing | null {
  return finishingAvailable ? draft : null;
}

/** After a save the form already matches: the saved Recipe becomes the applied snapshot without re-filling. */
export function adoptRecipe(state: UploadRecipeFormState, recipe: RecipeSnapshot): UploadRecipeFormState {
  return {
    ...state,
    applied: { source: { kind: "recipe", recipe }, settings: { ...recipeFormSettings(recipe), brandProfileId: state.settings.brandProfileId } },
    basePack: recipe.contentPack,
  };
}

type ClipPatch = Partial<RecipeFormSettings["clip"]>;

/**
 * The upload form's state, opened once from the context. Later refetches of
 * the context never re-apply a Recipe or move the applied snapshot, so an
 * explicit choice or edit stays and is measured against what was applied.
 */
export function useUploadRecipeForm(context: UploadRecipeContext, opened?: () => UploadRecipeFormState) {
  const [state, setState] = useState<UploadRecipeFormState>(opened ?? (() => initialRecipeForm(context)));
  const finishing = importFinishing(state, context);
  /** Applies a snapshot and returns the form it filled, for a step that keeps its own copy of the Finishing. */
  const apply = (next: UploadRecipeFormState) => {
    setState(next);
    return next;
  };
  return {
    state,
    choice: appliedChoice(state),
    drift: recipeDrift(state, context),
    finishing,
    /** What a submit sends as this import's Finishing. */
    submittedFinishing: submittedFinishing(finishing),
    setSkipFinishing: (skipFinishing: boolean) => setState((current) => ({ ...current, skipFinishing })),
    unavailableBrand: unavailableRecipeBrand(state, context),
    choose: (choice: RecipeChoice | null) => apply(applyRecipeChoice(state, choice, context)),
    reset: () => apply(resetToApplied(state, context)),
    /** Shows `next` as it is: the server's draft, which this tab adopts. */
    replace: (next: UploadRecipeFormState) => setState(next),
    adopt: (recipe: RecipeSnapshot) => setState((current) => adoptRecipe(current, recipe)),
    setLanguage: (languageCode: string) => setState((current) => ({ ...current, settings: { ...current.settings, languageCode } })),
    setClip: (patch: ClipPatch) =>
      setState((current) => ({ ...current, settings: { ...current.settings, clip: { ...current.settings.clip, ...patch } } })),
    setBrand: (brandProfileId: string | null, brandTemplateId: string | null) =>
      setState((current) => ({ ...current, brandTemplateId, settings: { ...current.settings, brandProfileId } })),
    setBrandTemplateId: (brandTemplateId: string | null) => setState((current) => ({ ...current, brandTemplateId })),
  };
}

export type UploadRecipeForm = ReturnType<typeof useUploadRecipeForm>;
