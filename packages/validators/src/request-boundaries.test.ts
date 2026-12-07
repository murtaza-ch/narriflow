import { describe, expect, test } from "bun:test";
import { assetUploadOfferSchema } from "./asset-library";
import { autopilotRuleInputSchema } from "./autopilot";
import { rssPreviewSchema } from "./ingest";
import { linkIngestSchema } from "./link-providers";
import { scheduleSocialPostSchema } from "./social";

const forged = { workspaceId: "forged", ownerUserId: "forged", storageKey: "forged" };
const linkInput = { url: "https://youtube.com/watch?v=abc" };
const rssInput = { rssUrl: "https://feeds.example/show.xml" };
// Every upload, audio included, is an Asset Upload offer.
const audioOfferInput = { filename: "intro.mp3", contentType: "audio/mpeg", sizeBytes: 1024, fingerprint: "a".repeat(64), audioKind: "music" } as const;
const autopilotInput = {
  name: "Show",
  rssUrl: "https://feeds.example/show.xml",
  recipeId: "00000000-0000-4000-8000-0000000000e1",
};
const socialScheduleInput = {
  clientIdempotencyKey: "4ac4e6ad-9f29-4cb2-a9ea-35ec85efc332",
  clipId: "32acc9f1-0c74-41f1-b2df-627f1bbb2eff",
  expectedEditorRevision: 1,
  accountId: null,
  platform: "linkedin",
  caption: "Caption",
  aspectRatio: "9:16",
  resolution: "1080p",
  scheduledFor: "2026-08-29T10:00:00.000Z",
};

describe("browser request schemas", () => {
  test("reject infrastructure and ownership fields at ingest and audio boundaries", () => {
    expect(linkIngestSchema.safeParse(linkInput).success).toBe(true);
    expect(rssPreviewSchema.safeParse(rssInput).success).toBe(true);
    expect(assetUploadOfferSchema.safeParse(audioOfferInput).success).toBe(true);
    expect(
      linkIngestSchema.safeParse({ ...linkInput, ...forged })
        .success,
    ).toBe(false);
    expect(
      rssPreviewSchema.safeParse({ ...rssInput, ...forged })
        .success,
    ).toBe(false);
    expect(
      assetUploadOfferSchema.safeParse({ ...audioOfferInput, ...forged }).success,
    ).toBe(false);
  });

  test("rejects unknown fields at automation and publication boundaries", () => {
    expect(autopilotRuleInputSchema.safeParse(autopilotInput).success).toBe(true);
    expect(scheduleSocialPostSchema.safeParse(socialScheduleInput).success).toBe(true);
    expect(
      autopilotRuleInputSchema.safeParse({ ...autopilotInput, ...forged }).success,
    ).toBe(false);
    expect(
      scheduleSocialPostSchema.safeParse({ ...socialScheduleInput, ...forged }).success,
    ).toBe(false);
  });

	test("bounds an optional review approval override reason", () => {
		expect(
			scheduleSocialPostSchema.safeParse({
				...socialScheduleInput,
				reviewOverrideReason: "Client launch approved by the Workspace owner.",
			}).success,
		).toBe(true);
		expect(
			scheduleSocialPostSchema.safeParse({
				...socialScheduleInput,
				reviewOverrideReason: "   ",
			}).success,
		).toBe(false);
		expect(
			scheduleSocialPostSchema.safeParse({
				...socialScheduleInput,
				reviewOverrideReason: "x".repeat(501),
			}).success,
		).toBe(false);
	});
});
