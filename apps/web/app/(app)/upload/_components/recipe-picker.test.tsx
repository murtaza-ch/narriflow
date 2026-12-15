import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { buildGenerationContentPack, finishingSettingsSchema, type RecipeSnapshot } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import type { RecipeDrift } from "../_lib/upload-recipe-form";
import { PICKER_PAIR_COLUMNS, RecipeOptionList, recipeOptions, RecipeSetupView, type RecipeSetupViewProps } from "./recipe-picker";

const DEFAULT_ID = "00000000-0000-4000-8000-0000000000e2";

function recipe(id: string, name: string): RecipeSnapshot {
  return {
    id,
    workspaceId: "00000000-0000-4000-8000-0000000000c1",
    name,
    revision: 1,
    brandProfileId: null,
    languageCode: null,
    contentPack: buildGenerationContentPack({ maxClips: 8, clipLengthRanges: ["30_to_59s"], defaultAspectRatio: "9:16" }),
    finishing: null,
    ruleCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
}

const WEEKLY = recipe("00000000-0000-4000-8000-0000000000e1", "Weekly show");
const DAILY = recipe(DEFAULT_ID, "Daily clips");
const looks = { templates: [], brandProfiles: [], defaultTemplateId: null, defaultBrandProfileId: null };
const options = recipeOptions([WEEKLY, DAILY], DEFAULT_ID, looks);
const applied: RecipeDrift = { kind: "applied", source: { kind: "recipe", recipe: WEEKLY } };
const modified: RecipeDrift = { kind: "modified", source: { kind: "recipe", recipe: WEEKLY } };

function render(overrides: Partial<RecipeSetupViewProps>) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <RecipeSetupView
        options={options}
        value={{ kind: "recipe", id: WEEKLY.id }}
        drift={applied}
        brandUnavailable={null}
        canEdit
        busy={false}
        onChoose={() => {}}
        onReset={() => {}}
        onUpdate={() => {}}
        onSaveAs={async () => true}
        brand={<span>Brand tile</span>}
        {...overrides}
      />
    </ChakraProvider>,
  );
}

describe("Recipe picker", () => {
  test("nothing chosen invites a start, beside the brand, with the line that says what each sets", () => {
    const markup = render({ value: null, drift: { kind: "none", changed: false } });
    expect(markup).toContain("Start from a recipe");
    expect(markup).toContain("Brand tile");
    expect(markup).toContain("The recipe sets what runs. The brand sets the look.");
    expect(markup).not.toContain("Save as recipe");
  });

  test("an applied Recipe shows its name and what it makes, with nothing to save", () => {
    const markup = render({});
    expect(markup).toContain("Weekly show");
    expect(markup).toContain("Up to 8 clips · 30–59s · 9:16");
    expect(markup).not.toContain("Modified");
    expect(markup).not.toContain("Update recipe");
  });

  test("a modified Recipe offers Reset, Save as new recipe and Update recipe", () => {
    const markup = render({ drift: modified });
    expect(markup).toContain("Modified");
    expect(markup).toContain("Reset");
    expect(markup).toContain("Save as new recipe");
    expect(markup).toContain("Update recipe");
  });

  test("a member who cannot edit content sees no save actions, only Reset", () => {
    const markup = render({ drift: modified, canEdit: false });
    expect(markup).toContain("Reset");
    expect(markup).not.toContain("Save as new recipe");
    expect(markup).not.toContain("Update recipe");
  });

  test("a starter cannot be updated, only saved as a new Recipe", () => {
    const starter = options.starters[0]!;
    const markup = render({
      value: starter.choice,
      drift: {
        kind: "modified",
        source: { kind: "starter", starter: { id: starter.choice.id, name: starter.name, tagline: "", input: { name: starter.name, contentPack: WEEKLY.contentPack } }, base: { ...WEEKLY, name: starter.name } },
      },
    });
    expect(markup).toContain(starter.name);
    expect(markup).toContain("Save as new recipe");
    expect(markup).not.toContain("Update recipe");
  });

  test("no Recipe with changed settings offers Save as recipe", () => {
    expect(render({ value: null, drift: { kind: "none", changed: true } })).toContain("Save as recipe");
    expect(render({ value: null, drift: { kind: "none", changed: true }, canEdit: false })).not.toContain("Save as recipe");
  });

  test("a Recipe whose brand is gone, or that the plan can't brand, says so", () => {
    expect(render({ brandUnavailable: "missing" })).toContain("This recipe&#x27;s brand is no longer available");
    expect(render({ brandUnavailable: "plan" })).toContain("Your plan doesn&#x27;t include brands, so this import has no brand.");
  });

  test("an Update refused because the Recipe changed offers Apply latest and Save as new, not another Update", () => {
    const markup = render({ drift: modified, conflict: true });
    expect(markup).toContain("Weekly show changed since you applied it.");
    expect(markup).toContain("Apply latest");
    expect(markup).toContain("Save as new recipe");
    expect(markup).not.toContain("Update recipe");
    expect(render({ drift: modified, conflict: true, canEdit: false })).not.toContain("Save as new recipe");
  });

  test("a Recipe deleted since it was applied still shows by name", () => {
    const gone = recipe("00000000-0000-4000-8000-0000000000e9", "Old show");
    const markup = render({ value: { kind: "recipe", id: gone.id }, drift: { kind: "applied", source: { kind: "recipe", recipe: gone } } });
    expect(markup).toContain("Old show");
  });

  test("the bar for the settings step shows only the save-back row", () => {
    const quiet = render({ variant: "bar" });
    expect(quiet).not.toContain("Weekly show");
    expect(quiet).not.toContain("<button");
    const markup = render({ variant: "bar", drift: modified });
    expect(markup).toContain("Update recipe");
    expect(markup).not.toContain("The recipe sets what runs");
  });

  test("the pair shares the panel's width and never widens past it: fixed-minimum columns that stack, tiles that truncate", () => {
    const long = { ...WEEKLY, name: "A recipe with a very long name that would push the brand tile out of the panel" };
    const markup = render({ options: recipeOptions([long], null, looks), drift: { kind: "applied", source: { kind: "recipe", recipe: long } } });
    // An `auto` minimum would size the column to the tile's untruncated text; a fixed one can't.
    expect(PICKER_PAIR_COLUMNS).toBe("repeat(auto-fit, minmax(min(100%, 15rem), 1fr))");
    expect(markup).toContain(`grid-template-columns:${PICKER_PAIR_COLUMNS}`);
    expect(markup).not.toContain("grid-template-columns:1fr 1fr");
    // The tile itself may shrink below its content, so its name and line truncate.
    const trigger = markup.match(/<button[^>]*aria-label="Recipe: A recipe with[^"]*"[^>]*class="([^"]*)"/)?.[1] ?? "";
    expect(trigger).not.toBe("");
    const classes = trigger.split(" ");
    expect(classes.some((name) => new RegExp(`\\.${name}\\{[^}]*min-width:0`).test(markup))).toBe(true);
  });

  test("with the Then row below, the tile leaves \"Finishes top N\" to it", () => {
    const finishing = finishingSettingsSchema.parse({ topClips: 3, delivery: "ready_to_review" });
    const finished = { ...WEEKLY, finishing };
    const props = { options: recipeOptions([finished], null, looks), drift: { kind: "applied", source: { kind: "recipe", recipe: finished } } } as const;
    expect(render(props)).toContain("Up to 8 clips · 30–59s · 9:16 · Finishes top 3");
    const withThen = render({ ...props, thenRow: <span>Finish top 3 for review</span> });
    expect(withThen).toContain("Up to 8 clips · 30–59s · 9:16");
    expect(withThen).not.toContain("Finishes top 3");
  });

  test("starters draw their own art; saved Recipes keep their look", () => {
    const markup = renderToStaticMarkup(
      <ChakraProvider value={system}>
        <RecipeOptionList own={options.own} starters={options.starters} value={null} onChoose={() => {}} />
      </ChakraProvider>,
    );
    for (const starter of options.starters) expect(markup).toContain(`data-starter="${starter.choice.id}"`);
    expect(markup.match(/data-starter=/g)?.length).toBe(options.starters.length);
  });

  test("the options list the Workspace's Recipes, default first and marked, then the starters", () => {
    const markup = renderToStaticMarkup(
      <ChakraProvider value={system}>
        <RecipeOptionList own={options.own} starters={options.starters} value={null} onChoose={() => {}} />
      </ChakraProvider>,
    );
    expect(markup.indexOf("Daily clips")).toBeLessThan(markup.indexOf("Weekly show"));
    expect(markup).toContain("Default");
    expect(markup).toContain("No recipe");
    expect(markup).toContain("Starters");
    expect(markup).toContain("Podcast to Shorts");
  });
});
