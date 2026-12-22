import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { createIntent } from "@narriflow/api-client/core";
import { system } from "@narriflow/ui/theme";
import { buildGenerationContentPack, finishingSettingsSchema, RECIPE_STARTERS, type RecipeSnapshot } from "@narriflow/validators";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { recipeCardActions, RecipesPanel } from "./recipes-panel";
import { STARTER_ART } from "./starter-art";
import type { RecipesApi } from "./recipes-data";

const BRAND_PROFILE_ID = "00000000-0000-4000-8000-0000000000b1";

function recipe(overrides: Partial<RecipeSnapshot> = {}): RecipeSnapshot {
  return {
    id: "00000000-0000-4000-8000-0000000000e1",
    workspaceId: "00000000-0000-4000-8000-0000000000c1",
    name: "Weekly show",
    revision: 1,
    brandProfileId: BRAND_PROFILE_ID,
    languageCode: "en",
    contentPack: buildGenerationContentPack(),
    finishing: null,
    ruleCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

/** Nothing here is called while the panel is only rendered. */
const unused = async (): Promise<never> => {
  throw new Error("not used while rendering");
};
const api: RecipesApi = {
  actions: { create: unused, duplicate: unused, update: unused, remove: unused, setDefault: unused },
  createIntent: () => createIntent(),
  changed: async () => {},
};

function render(recipes: RecipeSnapshot[], options: { canEdit?: boolean; finishingAvailable?: boolean; defaultRecipeId?: string | null } = {}) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
    <ChakraProvider value={system}>
      <RecipesPanel
        recipes={recipes}
        defaultRecipeId={options.defaultRecipeId ?? null}
        brandProfiles={[{ id: BRAND_PROFILE_ID, name: "Acme", isDefault: true }]}
        canEdit={options.canEdit ?? true}
        finishingAvailable={options.finishingAvailable ?? true}
        api={api}
        navigate={() => {}}
      />
    </ChakraProvider>
    </QueryClientProvider>,
  );
}

const noop = () => {};
const handlers = { onEdit: noop, onDuplicate: noop, onToggleDefault: noop, onDelete: noop };

describe("Recipes panel", () => {
  test("each card shows its look playing, its brand, its steps in order, and where it is used", () => {
    const contentPack = buildGenerationContentPack({ clipLengthRanges: ["30_to_59s"], speechCleanup: { mode: "rule", pauses: "balanced", fillers: [] } });
    const finishing = finishingSettingsSchema.parse({ topClips: 3 });
    const html = render([recipe({ ruleCount: 2, contentPack, finishing })]);
    expect(html).toContain("Weekly show");
    expect(html).toContain("Acme · English");
    // The pipeline reads in order: Find · Clean up · Look · Finish · Deliver.
    const order = ["Find all good clips · 30–59s", "Clean up", "Acme look", "Finish top 3", "Ready to review"].map((label) => html.indexOf(label));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('title="Exports top 3 clips · 9:16"');
    expect(html).toContain("Used by 2 Autopilot rules");
    // The cover opens the editor page; the menu holds the rest.
    expect(html).toContain('aria-label="Edit Recipe Weekly show"');
    expect(html).toContain(`href="/recipes/${recipe().id}"`);
    expect(html).toContain('aria-label="Actions for Weekly show"');
  });

  test("the default Recipe carries the Default mark and comes first", () => {
    const other = recipe({ id: "00000000-0000-4000-8000-0000000000e2", name: "Clips daily" });
    const html = render([other, recipe()], { defaultRecipeId: recipe().id });
    expect(html.indexOf("Weekly show")).toBeLessThan(html.indexOf("Clips daily"));
    expect(html.match(/>Default</g)?.length).toBe(1);
    expect(render([other, recipe()])).not.toMatch(/>Default</);
  });

  test("the menu makes a Recipe default or clears it", () => {
    expect(recipeCardActions(recipe(), { isDefault: false, busy: undefined, ...handlers }).map((item) => item.label)).toEqual(["Edit", "Duplicate", "Make default", "Delete"]);
    expect(recipeCardActions(recipe(), { isDefault: true, busy: undefined, ...handlers }).find((item) => item.value === "default")?.label).toBe("Clear default");
    // One action at a time per card.
    const busy = recipeCardActions(recipe(), { isDefault: false, busy: "default", ...handlers });
    expect(busy.find((item) => item.value === "default")?.busy).toBe(true);
    expect(busy.find((item) => item.value === "duplicate")?.disabled).toBe(true);
  });

  test("a Recipe an Autopilot rule uses can't be deleted, and the card says why; an unused one can", () => {
    const usedActions = recipeCardActions(recipe({ ruleCount: 1 }), { isDefault: false, busy: undefined, ...handlers });
    expect(usedActions.find((item) => item.value === "delete")?.disabled).toBe(true);
    const used = render([recipe({ ruleCount: 1 })]);
    // The reason is visible text, not just a tooltip, and the rules are a link away.
    expect(used).toContain("move it to another Recipe to delete this one");
    expect(used).toContain('href="/autopilot"');
    const unusedActions = recipeCardActions(recipe({ ruleCount: 0 }), { isDefault: false, busy: undefined, ...handlers });
    expect(unusedActions.find((item) => item.value === "delete")?.disabled).toBe(false);
    expect(render([recipe({ ruleCount: 0 })])).toContain("Not used by an Autopilot rule");
  });

  test("a Recipe whose brand is gone says so, and finishing says it is off below Pro", () => {
    const finishing = finishingSettingsSchema.parse({ topClips: 3 });
    const html = render([recipe({ brandProfileId: "00000000-0000-4000-8000-0000000000b2", finishing })], { finishingAvailable: false });
    expect(html).toContain("Unavailable brand");
    expect(html).toContain("Finishing is off: it needs the Pro plan.");
    expect(render([recipe({ finishing })])).not.toContain("Finishing is off");
    expect(render([recipe({ brandProfileId: null })])).toContain("No brand");
  });

  test("starters show under the Workspace's Recipes and as the empty state", () => {
    const withRecipes = render([recipe()]);
    for (const starter of RECIPE_STARTERS) expect(withRecipes).toContain(starter.name);
    expect(withRecipes).toContain('aria-label="Use Podcast to Shorts"');
    // New Recipe and Use open the editor page, a starter prefilled and unsaved.
    expect(withRecipes).toContain('href="/recipes/new"');
    expect(withRecipes).toContain('href="/recipes/new?starter=podcast-to-shorts"');
    const empty = render([]);
    expect(empty).toContain("Reuse your settings on every new video");
    expect(empty).toContain("Create your first Recipe");
    expect(empty).toContain('href="/docs/recipes"');
    expect(empty).toContain("Starters");
    expect(empty).toContain("Captions only");
    expect(empty).toContain("Caption the whole video");
  });

  test("each starter has its own art, drawn on its cover", () => {
    const html = render([]);
    for (const starter of RECIPE_STARTERS) {
      expect(STARTER_ART[starter.id]).toBeDefined();
      expect(html).toContain(`data-starter="${starter.id}"`);
    }
    expect(new Set(RECIPE_STARTERS.map((starter) => STARTER_ART[starter.id])).size).toBe(RECIPE_STARTERS.length);
  });

  test("every step chip carries its own leading connector, so a wrapped line never starts on a loose chevron", () => {
    const html = render([recipe({ finishing: finishingSettingsSchema.parse({ topClips: 3 }) })]);
    const list = html.slice(html.indexOf('aria-label="What this Recipe does"'));
    const items = list.slice(0, list.indexOf("</ol>")).split("<li").slice(1);
    expect(items.length).toBe(4);
    for (const item of items) expect(item).toContain("lucide-chevron-right");
  });

  test("viewers read Recipes and starters without edit controls", () => {
    const viewer = render([recipe()], { canEdit: false });
    expect(viewer).toContain("Weekly show");
    expect(viewer).not.toContain("Edit Recipe Weekly show");
    // Viewers open the editor read-only.
    expect(viewer).toContain('aria-label="View Recipe Weekly show"');
    expect(viewer).not.toContain("Actions for Weekly show");
    expect(viewer).not.toContain("New Recipe");
    expect(viewer).toContain("Podcast to Shorts");
    expect(viewer).not.toContain("Use Podcast to Shorts");
    // A viewer still learns what Recipes are, with no create action.
    const emptyViewer = render([], { canEdit: false });
    expect(emptyViewer).toContain("How Recipes work");
    expect(emptyViewer).not.toContain("Create your first Recipe");
  });
});
