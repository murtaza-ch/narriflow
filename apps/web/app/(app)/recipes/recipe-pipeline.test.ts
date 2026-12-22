import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, DEFAULT_CAPTION_PRESET, finishingSettingsSchema, getCaptionPresetById } from "@narriflow/validators";
import { recipeLookLabel, recipeLookPreset, recipePipeline } from "./recipe-pipeline";

const platformLabel = (platform: string) => platform;
const options = { look: "Acme look", finishingAvailable: true, platformLabel };

describe("Recipe pipeline chips", () => {
  test("a plain Recipe finds clips and applies its look, nothing more", () => {
    const steps = recipePipeline({ contentPack: buildGenerationContentPack(), finishing: null }, options);
    expect(steps.map((step) => [step.key, step.label])).toEqual([
      ["find", "Find all good clips"],
      ["look", "Acme look"],
    ]);
  });

  test("steps follow the pipeline order and appear only when on", () => {
    const contentPack = buildGenerationContentPack({ maxClips: 6, clipLengthRanges: ["30_to_59s"], speechCleanup: { mode: "rule", pauses: "off", fillers: ["hesitation"] } });
    const finishing = finishingSettingsSchema.parse({ topClips: 3, copyPlatforms: ["tiktok"], delivery: "propose_to_queue", queueAccountIds: ["00000000-0000-4000-8000-0000000000a1"] });
    const steps = recipePipeline({ contentPack, finishing }, options);
    expect(steps.map((step) => step.label)).toEqual(["Find up to 6 clips · 30–59s", "Clean up", "Acme look", "Finish top 3", "Propose to queue"]);
    expect(steps.find((step) => step.key === "find")?.detail).toBe("Finds up to 6 clips of 30–59s that open on a hook");
    expect(steps.find((step) => step.key === "clean")?.detail).toBe("Removes filler words");
    // AI cleanup names itself, and lists everything it removes.
    const ai = recipePipeline({ contentPack: buildGenerationContentPack({ speechCleanup: { mode: "ai", pauses: "balanced", fillers: "light", badTakes: true } }), finishing: null }, options);
    expect(ai.find((step) => step.key === "clean")).toMatchObject({ label: "AI cleanup", detail: "Removes pauses, filler words and bad takes with AI cleanup" });
    expect(recipePipeline({ contentPack: buildGenerationContentPack(), finishing: null }, options).some((step) => step.key === "clean")).toBe(false);
    // The Finish chip's sentence is the shared finishing summary.
    expect(steps.find((step) => step.key === "finish")?.detail).toContain("top 3 clips · 9:16 · copy for tiktok");
    expect(steps.every((step) => !step.locked)).toBe(true);
  });

  test("below the plan, finishing stays listed but locked", () => {
    const finishing = finishingSettingsSchema.parse({ topClips: 2 });
    const steps = recipePipeline({ contentPack: buildGenerationContentPack(), finishing }, { ...options, finishingAvailable: false });
    expect(steps.filter((step) => step.locked).map((step) => step.label)).toEqual(["Finish top 2", "Ready to review"]);
  });

  test("a caption-only Recipe captions the whole video instead of finding clips", () => {
    const steps = recipePipeline({ contentPack: buildGenerationContentPack({ mode: "caption_only" }), finishing: null }, options);
    expect(steps[0]).toMatchObject({ key: "find", label: "Caption the whole video" });
  });
});

describe("Recipe look", () => {
  test("a built-in caption style the Recipe names wins over the brand, as at clip seeding", () => {
    const headline = getCaptionPresetById("headline");
    expect(headline).toBeDefined();
    expect(recipeLookLabel("headline", "Acme")).toBe("Headline style");
    expect(recipeLookPreset("headline", { ...DEFAULT_CAPTION_PRESET })).toBe(headline!.preset);
    expect(recipeLookLabel("brand_default", "Acme")).toBe("Acme look");
    expect(recipeLookLabel("brand_default", null)).toBe("Default look");
  });

  test("the brand's look applies, else the default style", () => {
    const brandLook = { ...DEFAULT_CAPTION_PRESET, primaryColor: "#FF0000" };
    expect(recipeLookPreset("brand_default", brandLook)).toBe(brandLook);
    expect(recipeLookPreset("brand_default", null)).toBe(DEFAULT_CAPTION_PRESET);
  });
});
