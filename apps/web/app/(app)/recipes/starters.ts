import { RECIPE_STARTERS, recipeInputSchema } from "@narriflow/validators";
import type { ContentPack } from "@narriflow/validators";
import { draftFromRecipe, emptyRecipeDraft, type RecipeDraft } from "./recipe-form";
import type { RecipesData } from "./recipes-data";

/** The starters with their inputs parsed once, so cards and the editor read the same defaults a created Recipe gets. */
export const STARTERS = RECIPE_STARTERS.map((starter) => ({ starter, parsed: recipeInputSchema.parse(starter.input) }));
export type StarterView = (typeof STARTERS)[number];

export function findStarter(id: string | null): StarterView | null {
  return (id && STARTERS.find((view) => view.starter.id === id)) || null;
}

/** A starter as a new, unsaved Recipe: its settings with the Workspace default
 * brand (null when the plan can't apply brand profiles). Below the plan
 * Finishing needs, a starter's Finishing opens off with its settings kept, so
 * an upgrade can turn it on as the starter wrote it. */
export function starterDraft(view: StarterView, defaultBrandProfileId: string | null, options: { finishingAvailable: boolean }): RecipeDraft {
  const draft = draftFromRecipe({
    name: view.starter.name,
    brandProfileId: defaultBrandProfileId,
    languageCode: view.parsed.languageCode ?? null,
    contentPack: view.parsed.contentPack,
    finishing: view.parsed.finishing ?? null,
  });
  return options.finishingAvailable ? draft : { ...draft, finishing: { ...draft.finishing, enabled: false } };
}

/** What `/recipes/new` opens on: a starter's settings, or a blank Recipe. The
 * Workspace default brand is preselected only when the plan can apply brand
 * profiles; a remembered default it can't would be refused on save. */
export function newRecipeDraft(
  starter: StarterView | null,
  data: Pick<RecipesData, "brandProfiles" | "brandProfilesAvailable" | "finishingAvailable">,
): { draft: RecipeDraft; base: ContentPack | undefined } {
  const defaultBrandProfileId = data.brandProfilesAvailable ? (data.brandProfiles.find((profile) => profile.isDefault)?.id ?? null) : null;
  return starter
    ? { draft: starterDraft(starter, defaultBrandProfileId, { finishingAvailable: data.finishingAvailable }), base: starter.parsed.contentPack }
    : { draft: emptyRecipeDraft(defaultBrandProfileId), base: undefined };
}
