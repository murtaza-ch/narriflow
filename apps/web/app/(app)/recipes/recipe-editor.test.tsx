import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { createIntent } from "@narriflow/api-client/core";
import { system } from "@narriflow/ui/theme";
import { buildGenerationContentPack, finishingSettingsSchema, type RecipeSnapshot } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { RecipeEditor, type EditorStepKey, type RecipeEditorTarget } from "./recipe-editor";
import { emptyRecipeDraft } from "./recipe-form";
import type { RecipesApi } from "./recipes-data";
import { findStarter, newRecipeDraft, starterDraft } from "./starters";

const BRAND_PROFILE_ID = "00000000-0000-4000-8000-0000000000b1";

function recipe(overrides: Partial<RecipeSnapshot> = {}): RecipeSnapshot {
  return {
    id: "00000000-0000-4000-8000-0000000000e1",
    workspaceId: "00000000-0000-4000-8000-0000000000c1",
    name: "Weekly show",
    revision: 3,
    brandProfileId: BRAND_PROFILE_ID,
    languageCode: "en",
    contentPack: buildGenerationContentPack({ clipLengthRanges: ["30_to_59s"] }),
    finishing: null,
    ruleCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

/** Nothing here is called while the editor is only rendered. */
const unused = async (): Promise<never> => {
  throw new Error("not used while rendering");
};
const api: RecipesApi = {
  actions: { create: unused, duplicate: unused, update: unused, remove: unused, setDefault: unused },
  createIntent: () => createIntent(),
  changed: async () => {},
  reload: async () => {},
};

function render(target: RecipeEditorTarget, options: { canEdit?: boolean; finishingAvailable?: boolean; open?: EditorStepKey[] } = {}) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <RecipeEditor
        target={target}
        brandProfiles={[{ id: BRAND_PROFILE_ID, name: "Acme", isDefault: true }]}
        brandLooks={{}}
        defaultLook={null}
        canEdit={options.canEdit ?? true}
        access={{ role: options.canEdit === false ? "viewer" : "editor", status: "active" }}
        finishingAvailable={options.finishingAvailable ?? true}
        queueAccounts={[]}
        api={api}
        navigate={() => {}}
        onReload={async () => {}}
        initialOpen={options.open}
      />
    </ChakraProvider>,
  );
}

const blank = (): RecipeEditorTarget => ({ kind: "new", draft: emptyRecipeDraft(BRAND_PROFILE_ID), base: undefined });

describe("Recipe editor", () => {
  test("a new Recipe offers Create recipe, draws the six steps in order, and opens Find clips", () => {
    const html = render(blank());
    expect(html).toContain("Create recipe");
    expect(html).not.toContain("Update recipe");
    expect(html).toContain('aria-label="Recipe name"');
    const order = ["Source", "Find clips", "Clean up", "Look", "Finish", "Deliver"].map((title) => html.indexOf(`>${title}</h3>`));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const field of ["Moments to include", "Start with a hook", "Find clips for", "Tone", "Facebook Reels"]) expect(html).toContain(field);
    // The side says what the Recipe does, live from the draft.
    expect(html).toContain('aria-label="What this recipe does"');
    expect(html).toContain("All good clips, waiting for your review");
    expect(html).toContain("Captions in the Acme look, 9:16.");
    expect(html.indexOf("All good clips, waiting for your review")).toBeLessThan(html.indexOf("Captions in the Acme look, 9:16."));
  });

  test("a starter opens filled from its settings, still a new Recipe", () => {
    const starter = findStarter("podcast-to-shorts");
    if (!starter) throw new Error("starter missing");
    const html = render({ kind: "new", draft: starterDraft(starter, BRAND_PROFILE_ID, { finishingAvailable: true }), base: starter.parsed.contentPack });
    expect(html).toContain('value="Podcast to Shorts"');
    expect(html).toContain("Create recipe");
    expect(html).toContain("Removes silences, then captions in the Acme look, 9:16.");
  });

  test("a saved Recipe offers Update recipe and Save as new recipe, with its steps summarized and its usage", () => {
    const html = render({ kind: "edit", recipe: recipe({ ruleCount: 2 }) });
    expect(html).toContain("Update recipe");
    expect(html).toContain("Save as new recipe");
    expect(html).not.toContain("Create recipe");
    expect(html).toContain('value="Weekly show"');
    expect(html).toContain("Spoken in English");
    expect(html).toContain("All good clips · 30–59s · hook first");
    expect(html).toContain("Used by 2 Autopilot rules");
    expect(html).toContain('href="/autopilot"');
    // Nothing changed yet, so no warning about pausing approvals.
    expect(html).not.toContain("Saving pauses automation approvals");
    // Steps start closed on a saved Recipe.
    expect(html).not.toContain("Moments to include");
  });

  test("the Look step offers the brands, No brand, a new brand, and Brand default or a built-in look", () => {
    const html = render({ kind: "edit", recipe: recipe({ contentPack: buildGenerationContentPack({ captionPreset: "headline" }) }) }, { open: ["look"] });
    expect(html).toContain('aria-label="No brand"');
    expect(html).toContain('aria-label="Acme"');
    expect(html).toContain('href="/brand-kit?new=1"');
    expect(html).toContain("Brand default");
    expect(html).toContain("Built-in look");
    expect(html).toContain("Every clip starts in this look, whatever the brand.");
    expect(html).toContain("Acme · Headline style · 9:16");
  });

  test("caption only hides the clip-only fields, and the summary says so", () => {
    const html = render({ kind: "edit", recipe: recipe({ contentPack: buildGenerationContentPack({ mode: "caption_only" }) }) }, { open: ["find"] });
    expect(html).toContain("Caption the whole video as one clip");
    expect(html).toContain("The whole video as one captioned clip");
    expect(html).toContain("Transcribed in English.");
    for (const field of ["Moments to include", "Start with a hook", "Number of clips", "Clip length"]) expect(html).not.toContain(field);
  });

  test("Finish and Deliver open with their fields when finishing is on", () => {
    const finishing = finishingSettingsSchema.parse({ topClips: 3, resolution: "720p" });
    const html = render({ kind: "edit", recipe: recipe({ finishing }) }, { open: ["finish", "deliver"] });
    for (const field of ["Top clips", "Minimum score", "Export formats", "Resolution", "Write post copy for", "Ready to review", "Send a review round"]) expect(html).toContain(field);
    expect(html).toContain("Exports top 3 clips · 9:16");
  });

  test("asking to finish more clips than the Recipe makes is noted on the Finish step, open or closed, and still saves", () => {
    const note = "Finishing takes the top 5, but this Recipe makes up to 3 clips.";
    const finishing = finishingSettingsSchema.parse({ topClips: 5 });
    const limited = buildGenerationContentPack({ maxClips: 3 });
    for (const open of [[], ["finish"]] satisfies EditorStepKey[][]) {
      const html = render({ kind: "edit", recipe: recipe({ contentPack: limited, finishing }) }, { open });
      expect(html.split(note)).toHaveLength(2);
      expect(html).toContain("Update recipe");
    }
    const quiet = [
      recipe({ contentPack: limited, finishing: finishingSettingsSchema.parse({ topClips: 3 }) }),
      recipe({ contentPack: buildGenerationContentPack(), finishing }),
      recipe({ contentPack: limited, finishing: null }),
      recipe({ contentPack: { ...limited, mode: "caption_only" }, finishing }),
    ];
    for (const saved of quiet) expect(render({ kind: "edit", recipe: saved }, { open: ["finish"] })).not.toContain("Finishing takes the top");
    expect(render({ kind: "edit", recipe: recipe({ contentPack: limited, finishing }) }, { finishingAvailable: false })).not.toContain("Finishing takes the top");
  });

  test("below Pro the Finish step stays off and says why; the Recipe still saves", () => {
    const finishing = finishingSettingsSchema.parse({ topClips: 3 });
    const html = render({ kind: "edit", recipe: recipe({ finishing }) }, { finishingAvailable: false, open: ["finish", "deliver"] });
    expect(html).toContain("Finishing needs the Pro plan. Videos still import and generate clips without it.");
    expect(html).toContain("Saved, but off until the Pro plan");
    expect(html).toContain('aria-label="Needs Pro"');
    // Off steps don't open.
    expect(html).not.toContain("Top clips");
    expect(html).toContain("Finishing is saved but needs the Pro plan to run.");
    expect(html).toContain("Update recipe");
  });

  test("below Pro the Ready to post starter opens with Finishing off and the upgrade note", () => {
    const starter = findStarter("ready-to-post");
    if (!starter?.parsed.finishing) throw new Error("starter missing");
    const opened = newRecipeDraft(starter, { brandProfiles: [], brandProfilesAvailable: true, finishingAvailable: false });
    expect(opened.draft.finishing.enabled).toBe(false);
    // The starter's settings stay in the draft for after an upgrade.
    expect(opened.draft.finishing.topClips).toBe(String(starter.parsed.finishing.topClips));
    const html = render({ kind: "new", ...opened }, { finishingAvailable: false });
    expect(html).toContain("Finishing needs the Pro plan. Videos still import and generate clips without it.");
    expect(html).toContain("All good clips, waiting for your review");
    expect(html).not.toContain("Saved, but off until the Pro plan");
    // With Pro it opens on, as the starter wrote it, and the summary leads with what it delivers.
    const withPro = newRecipeDraft(starter, { brandProfiles: [], brandProfilesAvailable: true, finishingAvailable: true });
    expect(withPro.draft.finishing.enabled).toBe(true);
    const proHtml = render({ kind: "new", ...withPro });
    const outcome = proHtml.indexOf("Top 3 clips, ready for review");
    expect(outcome).toBeGreaterThan(-1);
    expect(outcome).toBeLessThan(proHtml.indexOf("Picked from all good clips of 30–59s that open on a hook."));
    expect(proHtml).toContain("Copy for TikTok, YouTube Shorts, Instagram Reels and Facebook Reels.");
  });

  test("a new Recipe preselects the default brand only when the plan can apply brand profiles", () => {
    const starter = findStarter("podcast-to-shorts");
    const brandProfiles = [{ id: BRAND_PROFILE_ID, name: "Acme", isDefault: true }];
    expect(newRecipeDraft(starter, { brandProfiles, brandProfilesAvailable: true, finishingAvailable: true }).draft.brandProfileId).toBe(BRAND_PROFILE_ID);
    expect(newRecipeDraft(starter, { brandProfiles, brandProfilesAvailable: false, finishingAvailable: true }).draft.brandProfileId).toBeNull();
    expect(newRecipeDraft(null, { brandProfiles, brandProfilesAvailable: false, finishingAvailable: true }).draft.brandProfileId).toBeNull();
  });

  test("below Pro saved Finishing shows its switch on, so it can be turned off", () => {
    const finishing = finishingSettingsSchema.parse({ topClips: 3 });
    const html = render({ kind: "edit", recipe: recipe({ finishing }) }, { finishingAvailable: false });
    const finishSwitch = html.slice(html.lastIndexOf("<label", html.indexOf('aria-label="Finish new clips automatically"')), html.indexOf('aria-label="Finish new clips automatically"'));
    expect(finishSwitch).toContain('data-state="checked"');
    expect(finishSwitch).not.toContain("data-disabled");
  });

  test("viewers read the editor without save actions or a name field", () => {
    const html = render({ kind: "edit", recipe: recipe() }, { canEdit: false, open: ["find"] });
    expect(html).not.toContain("Update recipe");
    expect(html).not.toContain("Save as new recipe");
    expect(html).not.toContain('aria-label="Recipe name"');
    expect(html).toContain("Weekly show");
    expect(html).toContain("to change this Recipe.");
    expect(html).not.toContain("Add your own");
  });

  test("viewers get the spoken language picker disabled", () => {
    // The picker's trigger, as its opening tag.
    const trigger = (html: string) => html.match(/<button[^>]*aria-label="Spoken language"[^>]*>/)?.[0] ?? "";
    expect(trigger(render({ kind: "edit", recipe: recipe() }, { canEdit: false, open: ["source"] }))).toContain("disabled");
    expect(trigger(render({ kind: "edit", recipe: recipe() }, { open: ["source"] }))).not.toContain("disabled");
  });
});
