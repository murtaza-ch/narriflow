import { RECIPE_STARTERS, recipeInputSchema } from "@narriflow/validators";
import { draftFromRecipe, type RecipeDraft } from "./recipe-form";

/** The starters with their inputs parsed once, so cards and the editor read the same defaults a created Recipe gets. */
export const STARTERS = RECIPE_STARTERS.map((starter) => ({ starter, parsed: recipeInputSchema.parse(starter.input) }));
export type StarterView = (typeof STARTERS)[number];

export function findStarter(id: string | null): StarterView | null {
  return (id && STARTERS.find((view) => view.starter.id === id)) || null;
}

/** A starter as a new, unsaved Recipe: its settings with the Workspace default brand. */
export function starterDraft(view: StarterView, defaultBrandProfileId: string | null): RecipeDraft {
  return draftFromRecipe({
    name: view.starter.name,
    brandProfileId: defaultBrandProfileId,
    languageCode: view.parsed.languageCode ?? null,
    contentPack: view.parsed.contentPack,
    finishing: view.parsed.finishing ?? null,
  });
}
