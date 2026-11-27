import { describe, expect, test } from "bun:test";
import { finishingSettingsSchema } from "@narriflow/validators";
import { describeFinishing, draftFromFinishing, EMPTY_FINISHING_DRAFT, finishingFromDraft } from "./finishing-form";

describe("Finishing section of the Recipe form", () => {
  test("off means no finishing, and a Recipe with none opens off", () => {
    expect(finishingFromDraft(EMPTY_FINISHING_DRAFT)).toEqual({ settings: null });
    expect(draftFromFinishing(null)).toEqual(EMPTY_FINISHING_DRAFT);
  });

  test("a draft becomes the shared settings, and settings open as the same draft", () => {
    const draft = { enabled: true, topClips: "4", minScore: "55", aspectRatios: ["9:16" as const, "4:5" as const], resolution: "1080p" as const, copyPlatforms: ["tiktok" as const], delivery: "ready_to_review" as const, queueAccountIds: [] };
    const result = finishingFromDraft(draft);
    expect(result).toEqual({ settings: finishingSettingsSchema.parse({ topClips: 4, minScore: 55, aspectRatios: ["9:16", "4:5"], copyPlatforms: ["tiktok"] }) });
    if (!("settings" in result) || !result.settings) throw new Error("expected settings");
    expect(draftFromFinishing(result.settings)).toEqual(draft);
  });

  test("resolution round-trips, so a 720p Recipe stays 720p on save", () => {
    const settings = finishingSettingsSchema.parse({ topClips: 2, resolution: "720p" });
    const draft = draftFromFinishing(settings);
    expect(draft.resolution).toBe("720p");
    expect(finishingFromDraft(draft)).toEqual({ settings });
    expect(finishingFromDraft({ ...draft, resolution: "1080p" })).toMatchObject({ settings: { resolution: "1080p" } });
  });

  test("an omitted format list stays omitted when only the resolution changes", () => {
    // Finishing that follows the Recipe's own format (a 16:9 Recipe exports 16:9).
    const settings = finishingSettingsSchema.parse({ topClips: 2 });
    expect(settings.aspectRatios).toBeUndefined();
    const draft = draftFromFinishing(settings);
    expect(draft.aspectRatios).toBeNull();
    const result = finishingFromDraft({ ...draft, resolution: "720p" });
    expect(result).toEqual({ settings: { ...settings, resolution: "720p" } });
    if (!("settings" in result) || !result.settings) throw new Error("expected settings");
    expect("aspectRatios" in result.settings).toBe(false);
    // Picking formats is what writes a list.
    expect(finishingFromDraft({ ...draft, aspectRatios: ["1:1"] })).toMatchObject({ settings: { aspectRatios: ["1:1"] } });
  });

  test("proposing to the queue keeps its accounts, and needs at least one", () => {
    const account = "00000000-0000-4000-8000-000000000001";
    const draft = { ...EMPTY_FINISHING_DRAFT, enabled: true, copyPlatforms: ["tiktok" as const], delivery: "propose_to_queue" as const, queueAccountIds: [account] };
    const result = finishingFromDraft(draft);
    expect(result).toEqual({ settings: finishingSettingsSchema.parse({ topClips: 3, aspectRatios: ["9:16"], copyPlatforms: ["tiktok"], delivery: "propose_to_queue", queueAccountIds: [account] }) });
    if (!("settings" in result) || !result.settings) throw new Error("expected settings");
    expect(draftFromFinishing(result.settings)).toMatchObject({ delivery: "propose_to_queue", queueAccountIds: [account] });
    expect(describeFinishing(result.settings, (platform) => platform, "9:16")).toContain("proposed to 1 queue account");
    expect(finishingFromDraft({ ...draft, queueAccountIds: [] })).toEqual({ error: "Choose an account to propose posts to." });
    // Turning the queue off drops its accounts rather than saving settings the schema refuses.
    expect(finishingFromDraft({ ...draft, delivery: "ready_to_review" })).toEqual({ settings: finishingSettingsSchema.parse({ topClips: 3, aspectRatios: ["9:16"], copyPlatforms: ["tiktok"] }) });
  });

  test("sending a review round needs no accounts and is summarized as granted", () => {
    const draft = { ...EMPTY_FINISHING_DRAFT, enabled: true, delivery: "send_review_round" as const };
    const result = finishingFromDraft(draft);
    expect(result).toEqual({ settings: finishingSettingsSchema.parse({ topClips: 3, aspectRatios: ["9:16"], delivery: "send_review_round" }) });
    if (!("settings" in result) || !result.settings) throw new Error("expected settings");
    expect(draftFromFinishing(result.settings)).toMatchObject({ delivery: "send_review_round", queueAccountIds: [] });
    expect(describeFinishing(result.settings, (platform) => platform, "9:16")).toContain("sent for review under a grant");
  });

  test("what the schema would refuse is explained before saving", () => {
    const on = { ...EMPTY_FINISHING_DRAFT, enabled: true };
    expect(finishingFromDraft({ ...on, topClips: "0" })).toEqual({ error: "Finish between 1 and 10 clips per video." });
    expect(finishingFromDraft({ ...on, topClips: "11" })).toEqual({ error: "Finish between 1 and 10 clips per video." });
    expect(finishingFromDraft({ ...on, topClips: "2.5" })).toEqual({ error: "Finish between 1 and 10 clips per video." });
    expect(finishingFromDraft({ ...on, minScore: "101" })).toEqual({ error: "Minimum score must be between 0 and 100." });
    expect(finishingFromDraft({ ...on, aspectRatios: [] })).toEqual({ error: "Choose at least one export format." });
  });

  test("a card line names the clips, score, formats and copy platforms", () => {
    const label = (platform: string) => platform.toUpperCase();
    expect(describeFinishing(finishingSettingsSchema.parse({ topClips: 1 }), label, "9:16")).toBe("top 1 clip · 9:16");
    // No list exports in the Recipe's own format.
    expect(describeFinishing(finishingSettingsSchema.parse({ topClips: 1 }), label, "16:9")).toBe("top 1 clip · 16:9");
    expect(describeFinishing(finishingSettingsSchema.parse({ topClips: 3, minScore: 70, aspectRatios: ["1:1"], copyPlatforms: ["tiktok", "x"] }), label, "16:9")).toBe(
      "top 3 clips · score 70+ · 1:1 · copy for TIKTOK, X",
    );
  });
});
