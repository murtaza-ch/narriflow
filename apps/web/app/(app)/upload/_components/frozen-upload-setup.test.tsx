import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema } from "@narriflow/validators";
import { frozenSetupSummary } from "./frozen-upload-setup";

const BRAND = { id: "00000000-0000-4000-8000-0000000000b1", name: "Nightly" };

describe("a paused upload's frozen settings", () => {
  test("read as its brand and what it makes, Finishing included", () => {
    const setup = {
      brandTemplateId: null,
      brandProfileId: BRAND.id,
      generationContext: {
        contentPack: buildGenerationContentPack({ clipCountTarget: 6, defaultAspectRatio: "1:1" }),
        languageCode: "en",
        finishing: finishingSettingsSchema.parse({ topClips: 2 }),
      },
    };
    expect(frozenSetupSummary(setup, [BRAND])).toEqual({ brand: "Nightly", line: "English · 6 clips · 1:1 · Finishes top 2" });
  });

  test("no brand says so, and settings that can't be read show no line", () => {
    const setup = { brandTemplateId: null, brandProfileId: null, generationContext: { contentPack: buildGenerationContentPack(), languageCode: null } };
    expect(frozenSetupSummary(setup, [])?.brand).toBe("No brand");
    expect(frozenSetupSummary({ recipeId: "r1" }, [])).toBeNull();
  });
});
