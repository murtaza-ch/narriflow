import { describe, expect, test } from "bun:test";
import {
  checkoutRequestSchema,
  contentGenerationRequirement,
  planCountRequirement,
  creditDebitSeconds,
  creditsForSourceSeconds,
  sourceExceedsLimit,
  hasFeature,
  lowestTierWithFeature,
  paidPricingTierSchema,
  PLAN_CATALOG,
  PLAN_FEATURE_LABELS,
  planComparison,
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
      limits.socialDestinations,
      limits.autopilotRules,
      limits.dubs.perMonth,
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
      ["dubbing", (limits) => limits.dubs.perMonth],
      ["publishing.schedule", (limits) => limits.socialDestinations],
      ["automation.autopilot", (limits) => limits.autopilotRules],
      ["brand.profiles", (limits) => limits.brandProfiles],
      ["brand.customTemplates", (limits) => limits.brandTemplates],
    ];
    for (const plan of plans)
      for (const [feature, count] of counted)
        expect([plan.tier, feature, plan.features[feature]]).toEqual([
          plan.tier,
          feature,
          count(plan.limits) > 0,
        ]);
  });

  test("the upload entitlement starts at Pro, with kits 1 / 2 / 10 and a font cap of 0 / 0 / 2 / unlimited", () => {
    expect(PRICING_TIER_ORDER.map((tier) => [tier, hasFeature(tier, "brand.customFonts")])).toEqual([
      ["free", false],
      ["creator", false],
      ["pro", true],
      ["business", true],
    ]);
    expect(PRICING_TIER_ORDER.map((tier) => planLimits(tier).brandProfiles)).toEqual([0, 1, 2, 10]);
    expect(PRICING_TIER_ORDER.map((tier) => planLimits(tier).brandFonts)).toEqual([0, 0, 2, null]);
    // The cap and the entitlement agree: no tier caps fonts at zero while it may upload, or the reverse.
    for (const plan of plans) expect(plan.features["brand.customFonts"]).toBe(plan.limits.brandFonts === null || plan.limits.brandFonts > 0);
  });

  test("upload copy names the Pro entitlement and the font cap, and no longer promises Creator fonts", () => {
    expect(planHighlights("creator").join(" ")).not.toMatch(/font/i);
    expect(planHighlights("pro")).toContain("2 custom fonts, logo, image and video uploads");
    expect(planHighlights("business")).toContain("Unlimited custom fonts");
    expect(planUpgradeHighlight("pro", "brand.customFonts")).toBe("2 custom fonts, logo, image and video uploads");
    const brand = planComparison().find((group) => group.title === "Brand")!;
    expect(brand.rows.find((row) => row.label === "Brand Profiles")!.values).toEqual({ free: false, creator: "1", pro: "2", business: "10" });
    expect(brand.rows.find((row) => row.label === "Custom fonts")!.values).toEqual({ free: false, creator: false, pro: "2", business: "Unlimited" });
    expect(brand.rows.find((row) => row.label === "Logo, image and video uploads")!.values).toEqual({ free: false, creator: false, pro: true, business: true });
  });

  test("dubs have a clip length whenever they are included", () => {
    for (const plan of plans)
      expect(plan.limits.dubs.maxClipSeconds > 0).toBe(plan.limits.dubs.perMonth > 0);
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
    expect(labels.indexOf("Motion graphics")).toBe(labels.indexOf("Motion, scenes, auto censor") + 1);
    expect(editing.rows.find((row) => row.label === "Motion graphics")!.values).toEqual({ free: false, creator: true, pro: true, business: true });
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
  test("Free has neither, and every paid limit grows with the plan", () => {
    expect(planLimits("free")).toMatchObject({ audioAssets: 0, contentGenerationsPerMonth: 0 });
    const tiers = ["creator", "pro", "business"] as const;
    expect(tiers.map((tier) => planLimits(tier).audioAssets)).toEqual([10, 30, 100]);
    expect(tiers.map((tier) => planLimits(tier).contentGenerationsPerMonth)).toEqual([30, 90, 180]);
  });

  test("a full audio library offers the cheapest plan with more room", () => {
    expect(planCountRequirement("creator", "audioAssets", 10)).toMatchObject({ code: "plan_limit_reached", requiredTier: "pro", max: 10 });
    expect(planCountRequirement("free", "audioAssets", 0)).toMatchObject({ code: "plan_feature_required", requiredTier: "creator" });
    expect(planCountRequirement("creator", "audioAssets", 9)).toBeNull();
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
