import { describe, expect, test } from "bun:test";
import {
  ASSET_LIBRARY_FONT_MAX_BYTES,
  ASSET_LIBRARY_GIF_MAX_BYTES,
  ASSET_LIBRARY_MEDIA_MAX_BYTES,
  ASSET_LIBRARY_SVG_MAX_BYTES,
  checkoutRequestSchema,
  contentGenerationRequirement,
  creditDebitSeconds,
  creditsForSourceSeconds,
  dubCredits,
  sourceExceedsLimit,
  hasFeature,
  libraryFontRequirement,
  libraryStorageRequirement,
  lowestTierWithFeature,
  paidPricingTierSchema,
  PLAN_CATALOG,
  PLAN_FEATURE_LABELS,
  planComparison,
  planFeatureRequirement,
  planHighlights,
  planFeatureSchema,
  planLimits,
  planUpgradeHighlight,
  PAID_ACCESS_ENDED_GRACE_DAYS,
  PROJECT_RETENTION_COPY,
  PRICING_TIER_ORDER,
  processingPeriodEnd,
  processingPeriodStart,
  resolvePricingTier,
  type PlanFeature,
  type PlanLimits,
} from ".";

const plans = PRICING_TIER_ORDER.map((tier) => PLAN_CATALOG[tier]);
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

describe("pricing tiers", () => {
  test("resolvePricingTier falls back to free for unknown/empty values", () => {
    expect(resolvePricingTier(null)).toBe("free");
    expect(resolvePricingTier(undefined)).toBe("free");
    expect(resolvePricingTier("enterprise")).toBe("free");
    expect(resolvePricingTier("starter")).toBe("free");
    expect(resolvePricingTier("creator")).toBe("creator");
  });

  test("unknown tiers fail closed to Free's entitlements", () => {
    expect(planLimits("enterprise")).toBe(PLAN_CATALOG.free.limits);
    for (const feature of planFeatureSchema.options)
      expect(hasFeature("starter", feature)).toBe(PLAN_CATALOG.free.features[feature]);
  });

  test("credits rise with each tier, and no other limit ever shrinks", () => {
    const numeric = (limits: PlanLimits) => [
      limits.maxSourceSeconds,
      limits.processingCapacity,
      limits.renderQueueWeight,
      limits.brandProfiles,
      limits.brandTemplates,
      limits.libraryStorageBytes,
      limits.brandFonts ?? Number.POSITIVE_INFINITY,
      limits.socialDestinations,
      limits.autopilotRules,
      limits.generatedImages.concurrency,
    ];
    for (let i = 1; i < plans.length; i += 1) {
      const lower = plans[i - 1]!;
      const higher = plans[i]!;
      expect(higher.limits.monthlyCredits).toBeGreaterThan(lower.limits.monthlyCredits);
      expect(higher.monthlyPriceCents).toBeGreaterThan(lower.monthlyPriceCents);
      const lowerValues = numeric(lower.limits);
      numeric(higher.limits).forEach((value, index) => {
        expect(value).toBeGreaterThanOrEqual(lowerValues[index]!);
      });
    }
  });

  test("each higher tier includes every feature of the tier below", () => {
    for (let i = 1; i < plans.length; i += 1)
      for (const feature of planFeatureSchema.options)
        if (plans[i - 1]!.features[feature]) expect(plans[i]!.features[feature]).toBe(true);
  });

  test("a feature is enabled exactly when its count allows something", () => {
    const counted: Array<[PlanFeature, (limits: PlanLimits) => number]> = [
      ["generated.images", (limits) => limits.generatedImages.count],
      ["publishing.schedule", (limits) => limits.socialDestinations],
      ["automation.autopilot", (limits) => limits.autopilotRules],
      ["brand.profiles", (limits) => limits.brandProfiles],
      ["brand.customTemplates", (limits) => limits.brandTemplates],
      ["brand.customFonts", (limits) => limits.libraryStorageBytes],
    ];
    for (const plan of plans)
      for (const [feature, count] of counted)
        expect([plan.tier, feature, plan.features[feature]]).toEqual([
          plan.tier,
          feature,
          count(plan.limits) > 0,
        ]);
  });

  test("the upload entitlement starts at Pro, with kits 1 / 2 / 10 and a font cap of 0 / 0 / 3 / 20", () => {
    expect(PRICING_TIER_ORDER.map((tier) => [tier, hasFeature(tier, "brand.customFonts")])).toEqual([
      ["free", false],
      ["creator", false],
      ["pro", true],
      ["business", true],
    ]);
    expect(PRICING_TIER_ORDER.map((tier) => planLimits(tier).brandProfiles)).toEqual([0, 1, 2, 10]);
    expect(PRICING_TIER_ORDER.map((tier) => planLimits(tier).brandFonts)).toEqual([0, 0, 3, 20]);
    // The cap and the entitlement agree: no tier caps fonts at zero while it may upload, or the reverse.
    for (const plan of plans) expect(plan.features["brand.customFonts"]).toBe(plan.limits.brandFonts === null || plan.limits.brandFonts > 0);
  });

  test("Asset Library storage is 0 / 0 / 100 GiB / 250 GiB, and the per-file caps are fixed", () => {
    expect(PRICING_TIER_ORDER.map((tier) => planLimits(tier).libraryStorageBytes)).toEqual([0, 0, 100 * GIB, 250 * GIB]);
    expect(ASSET_LIBRARY_MEDIA_MAX_BYTES).toBe(2 * GIB);
    expect(ASSET_LIBRARY_FONT_MAX_BYTES).toBe(20 * MIB);
    expect(ASSET_LIBRARY_GIF_MAX_BYTES).toBe(50 * MIB);
    expect(ASSET_LIBRARY_SVG_MAX_BYTES).toBe(10 * MIB);
  });

  test("the upload refusal names the Asset library as one thing", () => {
    expect(PLAN_FEATURE_LABELS["brand.customFonts"]).toBe("The Asset library");
    expect(planFeatureRequirement("creator", "brand.customFonts")).toEqual({
      requiredTier: "pro",
      message: "The Asset library needs the Pro plan.",
    });
    expect(planFeatureRequirement("pro", "brand.customFonts")).toBeNull();
  });

  test("upload copy names the Asset library's storage and font cap, and promises Creator nothing", () => {
    expect(planHighlights("creator").join(" ")).not.toMatch(/font|library/i);
    expect(planHighlights("pro")).toContain("Asset library: 100 GB and 3 custom fonts");
    expect(planHighlights("business")).toContain("Asset library: 250 GB and 20 custom fonts");
    expect(planHighlights("business").join(" ")).not.toMatch(/unlimited/i);
    expect(planUpgradeHighlight("pro", "brand.customFonts")).toBe("Asset library: 100 GB and 3 custom fonts");
    expect(planUpgradeHighlight("business", "brand.customFonts")).toBe("Asset library: 250 GB and 20 custom fonts");
    const brand = planComparison().find((group) => group.title === "Brand")!;
    expect(brand.rows.find((row) => row.label === "Brand Profiles")!.values).toEqual({ free: false, creator: "1", pro: "2", business: "10" });
    expect(brand.rows.find((row) => row.label === "Custom fonts")!.values).toEqual({ free: false, creator: false, pro: "3", business: "20" });
    expect(brand.rows.find((row) => row.label === "Asset library storage")!.values).toEqual({ free: false, creator: false, pro: "100 GB", business: "250 GB" });
    expect(brand.rows.some((row) => row.label === "Logo, image and video uploads")).toBe(false);
    // Storage is the only media cap: no row counts audio files.
    const labels = planComparison().flatMap((group) => group.rows.map((row) => row.label));
    expect(labels.filter((label) => /audio/i.test(label))).toEqual([]);
    expect(labels.filter((label) => label === "Asset library storage" || label === "Custom fonts")).toEqual(["Asset library storage", "Custom fonts"]);
  });

  test("library storage refuses past the limit and offers the cheapest tier that holds the total", () => {
    // Under and at each limit: fits.
    expect(libraryStorageRequirement("pro", 0, 1)).toBeNull();
    expect(libraryStorageRequirement("pro", 100 * GIB - 1, 1)).toBeNull();
    expect(libraryStorageRequirement("business", 250 * GIB - 10, 10)).toBeNull();
    expect(libraryStorageRequirement("free", 0, 0)).toBeNull();
    // Over: the cheapest tier with room, or none.
    expect(libraryStorageRequirement("free", 0, 1)).toEqual({
      requiredTier: "pro",
      limitBytes: 0,
      message: "Your library is full. Pro includes more storage.",
    });
    expect(libraryStorageRequirement("creator", 0, 1)?.requiredTier).toBe("pro");
    expect(libraryStorageRequirement("pro", 100 * GIB, 1)).toEqual({
      requiredTier: "business",
      limitBytes: 100 * GIB,
      message: "Your library is full. Business includes more storage.",
    });
    // Used bytes are whatever the caller counts (live plus reserved): over Business's limit offers nothing.
    expect(libraryStorageRequirement("free", 200 * GIB, 1)?.requiredTier).toBe("business");
    expect(libraryStorageRequirement("business", 250 * GIB, 1)).toEqual({
      requiredTier: null,
      limitBytes: 250 * GIB,
      message: "Your library is full.",
    });
    expect(libraryStorageRequirement("enterprise", 0, 1)?.limitBytes).toBe(0);
  });

  test("library fonts refuse one more at the cap and offer the cheapest tier with room", () => {
    expect(libraryFontRequirement("pro", 2)).toBeNull();
    expect(libraryFontRequirement("business", 19)).toBeNull();
    expect(libraryFontRequirement("pro", 3)).toEqual({
      requiredTier: "business",
      limit: 3,
      message: "This plan includes 3 fonts. Business includes more.",
    });
    // Over the cap after a downgrade: still refused, still offered Business.
    expect(libraryFontRequirement("pro", 7)?.requiredTier).toBe("business");
    expect(libraryFontRequirement("business", 20)).toEqual({
      requiredTier: null,
      limit: 20,
      message: "This plan includes 20 fonts.",
    });
    expect(libraryFontRequirement("free", 0)).toEqual({
      requiredTier: "pro",
      limit: 0,
      message: "This plan includes 0 fonts. Pro includes more.",
    });
  });

  test("dubbing comes with Pro and Business and costs 5 credits a started clip minute", () => {
    expect(PRICING_TIER_ORDER.filter((tier) => hasFeature(tier, "dubbing"))).toEqual(["pro", "business"]);
    // The same margin as an import: a 60-second clip that measures 60.2 is one minute.
    expect([1, 30, 45, 60, 60.2, 61, 90, 120.2, 121, 180].map(dubCredits)).toEqual([5, 5, 5, 5, 5, 10, 10, 10, 15, 15]);
  });

  test("motion graphics come with every paid plan", () => {
    expect(PRICING_TIER_ORDER.map((tier) => [tier, hasFeature(tier, "editor.motionGraphics")])).toEqual([
      ["free", false],
      ["creator", true],
      ["pro", true],
      ["business", true],
    ]);
    expect(lowestTierWithFeature("editor.motionGraphics")).toBe("creator");
    expect(PLAN_FEATURE_LABELS["editor.motionGraphics"]).toBe("Motion graphics");
    const editing = planComparison().find((group) => group.title === "Editing and export")!;
    const labels = editing.rows.map((row) => row.label);
    expect(labels.indexOf("Motion graphics")).toBe(labels.indexOf("Auto zoom") + 1);
    expect(editing.rows.find((row) => row.label === "Motion graphics")!.values).toEqual({ free: false, creator: true, pro: true, business: true });
  });

  test("transitions come with every paid plan and Auto zoom with Pro and Business", () => {
    expect(PRICING_TIER_ORDER.map((tier) => [tier, hasFeature(tier, "editor.transitions")])).toEqual([
      ["free", false],
      ["creator", true],
      ["pro", true],
      ["business", true],
    ]);
    expect(PRICING_TIER_ORDER.map((tier) => [tier, hasFeature(tier, "editor.autoZoom")])).toEqual([
      ["free", false],
      ["creator", false],
      ["pro", true],
      ["business", true],
    ]);
    expect(lowestTierWithFeature("editor.transitions")).toBe("creator");
    expect(lowestTierWithFeature("editor.autoZoom")).toBe("pro");
    expect(planFeatureRequirement("free", "editor.transitions")?.message).toBe("Transitions and animations need the Creator plan.");
    expect(planFeatureRequirement("creator", "editor.autoZoom")?.message).toBe("Auto zoom needs the Pro plan.");
    expect(planFeatureRequirement("pro", "editor.autoZoom")).toBeNull();
    expect(planUpgradeHighlight("creator", "editor.transitions")).toBe("Scenes, auto censor, transitions, and animations");
    expect(planUpgradeHighlight("pro", "editor.autoZoom")).toBe("Auto zoom");
    const editing = planComparison().find((group) => group.title === "Editing and export")!;
    expect(editing.rows.find((row) => row.label === "Transitions and animations")!.values).toEqual({ free: false, creator: true, pro: true, business: true });
    expect(editing.rows.find((row) => row.label === "Auto zoom")!.values).toEqual({ free: false, creator: false, pro: true, business: true });
  });

  test("lowestTierWithFeature names the cheapest tier that includes it", () => {
    for (const feature of planFeatureSchema.options) {
      const tier = lowestTierWithFeature(feature);
      if (tier === null) {
        for (const plan of plans) expect(plan.features[feature]).toBe(false);
        continue;
      }
      expect(PLAN_CATALOG[tier].features[feature]).toBe(true);
      for (const lower of PRICING_TIER_ORDER.slice(0, PRICING_TIER_ORDER.indexOf(tier)))
        expect(PLAN_CATALOG[lower].features[feature]).toBe(false);
    }
  });
});

describe("credits", () => {
  test("each started minute of a source is one credit, with a one-credit minimum", () => {
    expect(creditsForSourceSeconds(1)).toBe(1);
    expect(creditsForSourceSeconds(59.99)).toBe(1);
    expect(creditsForSourceSeconds(60)).toBe(1);
    expect(creditsForSourceSeconds(60.5)).toBe(2);
    expect(creditsForSourceSeconds(30 * 60)).toBe(30);
  });

  test("audio extraction past a minute boundary does not start another credit", () => {
    // Measured through the real extraction: 60.000s and 3600.000s MP4s.
    expect(creditsForSourceSeconds(60.011)).toBe(1);
    expect(creditsForSourceSeconds(3600.022)).toBe(60);
    expect(creditsForSourceSeconds(0.1)).toBe(1);
    expect(creditDebitSeconds(60.011)).toBe(60);
  });

  test("only a source past its limit by more than extraction drift exceeds it", () => {
    expect(sourceExceedsLimit(3600, 3600)).toBe(false);
    expect(sourceExceedsLimit(3600.022, 3600)).toBe(false);
    expect(sourceExceedsLimit(3601, 3600)).toBe(true);
  });

  test("invalid or empty durations cost nothing", () => {
    for (const seconds of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(creditsForSourceSeconds(seconds)).toBe(0);
  });

  test("ledger debits are whole credits stored as multiples of 60 seconds", () => {
    for (const seconds of [1, 59.99, 60, 60.5, 3599, 10_800]) {
      const debit = creditDebitSeconds(seconds);
      expect(debit % 60).toBe(0);
      expect(debit / 60).toBe(creditsForSourceSeconds(seconds));
      expect(debit).toBeGreaterThanOrEqual(seconds);
    }
  });

  test("credits belong to the UTC calendar month and renew on the next 1st", () => {
    const period = processingPeriodStart(new Date("2026-01-31T23:59:59.999Z"));
    expect(period.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(processingPeriodStart(new Date("2026-02-01T00:00:00.000Z")).toISOString()).toBe(
      "2026-02-01T00:00:00.000Z",
    );
    expect(processingPeriodEnd(period).toISOString()).toBe("2026-02-01T00:00:00.000Z");
    expect(processingPeriodEnd(new Date("2026-12-01T00:00:00.000Z")).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });
});

describe("billing", () => {
  test("checkout request defaults the interval to monthly", () => {
    const parsed = checkoutRequestSchema.parse({
      clientIdempotencyKey: "018f5f6a-4c31-7c75-9a4f-8f74f977bc10",
      tier: "creator",
    });
    expect(parsed.interval).toBe("monthly");
  });

  test("checkout request rejects the free tier (paid only)", () => {
    expect(
      checkoutRequestSchema.safeParse({
        clientIdempotencyKey: "018f5f6a-4c31-7c75-9a4f-8f74f977bc10",
        tier: "free",
      }).success,
    ).toBe(false);
  });

  test("every paid tier is priced in whole cents with an annual discount", () => {
    for (const tier of paidPricingTierSchema.options) {
      const plan = PLAN_CATALOG[tier];
      expect(Number.isSafeInteger(plan.monthlyPriceCents)).toBe(true);
      expect(Number.isSafeInteger(plan.annualPriceCents)).toBe(true);
      expect(plan.monthlyPriceCents).toBeGreaterThan(0);
      expect(plan.annualPriceCents).toBeLessThan(plan.monthlyPriceCents * 12);
    }
    expect(PLAN_CATALOG.free.monthlyPriceCents).toBe(0);
  });
});

describe("planUpgradeHighlight", () => {
  test("states the plan's count for a count limit, singular and plural", () => {
    expect(planUpgradeHighlight("creator", "brandProfiles")).toBe("Up to 1 Brand Profile");
    expect(planUpgradeHighlight("pro", "brandProfiles")).toBe("Up to 2 Brand Profiles");
    expect(planUpgradeHighlight("pro", "autopilotRules")).toBe("Up to 3 active Autopilot rules");
  });

  test("uses the plan's own highlight line for a feature gate", () => {
    expect(planUpgradeHighlight("pro", "integrations.api")).toBe("REST API and MCP");
    expect(planUpgradeHighlight("pro", "automation.autopilot")).toBe("Autopilot: 3 active rules");
    expect(planUpgradeHighlight("business", "workspace.members")).toBe(
      "Team members: Admins and Editors billed per seat, Viewers free",
    );
  });
});

describe("audio uploads and the monthly content allowance", () => {
  test("Free has no content allowance, and every paid allowance grows with the plan", () => {
    expect(planLimits("free")).toMatchObject({ contentGenerationsPerMonth: 0 });
    const tiers = ["creator", "pro", "business"] as const;
    expect(tiers.map((tier) => planLimits(tier).contentGenerationsPerMonth)).toEqual([30, 90, 180]);
  });

  test("uploaded audio has no count limit of its own: it is the Asset Library's, behind the upload entitlement", () => {
    for (const tier of PRICING_TIER_ORDER) expect(planLimits(tier)).not.toHaveProperty("audioAssets");
    expect(PRICING_TIER_ORDER.map((tier) => hasFeature(tier, "brand.customFonts"))).toEqual([false, false, true, true]);
  });

  test("the content allowance refuses only once every call is used", () => {
    expect(contentGenerationRequirement("creator", 29)).toBeNull();
    expect(contentGenerationRequirement("creator", 30)).toMatchObject({ requiredTier: "pro", max: 30 });
    expect(contentGenerationRequirement("business", 180)).toMatchObject({ requiredTier: null, max: 180 });
  });
});

describe("project retention copy", () => {
  test("states the catalog's numbers, not hand-typed ones", () => {
    const [cancel, pause] = PROJECT_RETENTION_COPY.faq;
    const freeDays = PLAN_CATALOG.free.limits.projectRetentionHours! / 24;
    expect(cancel.a).toContain(`stay for ${PAID_ACCESS_ENDED_GRACE_DAYS} more days`);
    expect(cancel.a).toContain(`Projects you create on Free expire after ${freeDays} days.`);
    expect(pause.a).toContain(`stay for ${PAID_ACCESS_ENDED_GRACE_DAYS} days after it ends`);
    expect(PROJECT_RETENTION_COPY.sourceNote).toContain("after day 90");
  });
});
