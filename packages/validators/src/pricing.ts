import { z } from "zod";

export const pricingTierSchema = z.enum([
  "free",
  "creator",
  "pro",
  "business",
]);
export type PricingTier = z.infer<typeof pricingTierSchema>;

/** Tiers in ascending order. Used to find the lowest tier that unlocks something. */
export const PRICING_TIER_ORDER: readonly PricingTier[] = pricingTierSchema.options;

export function resolvePricingTier(value: string | null | undefined): PricingTier {
  const parsed = pricingTierSchema.safeParse(value);
  return parsed.success ? parsed.data : "free";
}

/**
 * Boolean plan features. Count-limited capabilities also have a feature here
 * (for example `automation.autopilot`), and the catalog keeps the two consistent:
 * a feature is enabled exactly when its count limit is above zero.
 */
export const planFeatureSchema = z.enum([
  "export.1080p",
  "export.4k",
  "export.noWatermark",
  "export.bundles",
  "export.timelines",
  "integrations.api",
  "integrations.mcp",
  "brand.profiles",
  "brand.customTemplates",
  "brand.customFonts",
  "brand.scenes",
  "brand.defaultScenes",
  "brand.governance",
  "editor.censoring",
  "editor.transitions",
  "editor.autoZoom",
  "editor.motionGraphics",
  "content.repurposing",
  "publishing.schedule",
  "publishing.assistedCopy",
  "publishing.customThumbnails",
  "campaign.operations",
  "automation.autopilot",
  "review.rooms",
  "workspace.members",
  "generated.images",
  "dubbing",
]);
export type PlanFeature = z.infer<typeof planFeatureSchema>;

export interface PlanLimits {
  /** Credits per UTC calendar month: 1 per started minute of an import or an AI cleanup, `DUB_CREDITS_PER_MINUTE` per started minute of a dub. */
  monthlyCredits: number;
  /** Longest single source video, in seconds of source media. */
  maxSourceSeconds: number;
  /** Processing Capacity: new imports wait while this many videos are importing or processing (ADR 0012; checked at intake only). */
  processingCapacity: number;
  /** Share of the render queue: a Workspace at weight 4 moves four times as fast as one at weight 1. */
  renderQueueWeight: number;
  /** Hours a new Project is kept; `null` keeps it while the plan is paid. */
  projectRetentionHours: number | null;
  /** Active Brand Profiles in the owner scope. */
  brandProfiles: number;
  /** Active custom (non built-in) Brand Templates in the owner scope. */
  brandTemplates: number;
  /** Bytes of live Asset Library files plus open upload reservations in the Workspace. */
  libraryStorageBytes: number;
  /** Live uploaded fonts in the brand owner's Asset Library. Every plan sets a number; `null` would mean no cap. */
  brandFonts: number | null;
  /** Usable connected social destinations in the Workspace. */
  socialDestinations: number;
  /** Active Autopilot rules (RSS and Zoom combined). */
  autopilotRules: number;
  /** AI image generations: a lifetime sample on Free, a monthly count on paid plans. */
  generatedImages: { period: "lifetime" | "month"; count: number; concurrency: number };
  /** Content-suite calls per UTC month: a whole set, or one format written again. No credits are charged. */
  contentGenerationsPerMonth: number;
}

export interface PlanDefinition {
  tier: PricingTier;
  name: string;
  /** Integer USD cents. Informational: Stripe prices are the charging source of truth. */
  monthlyPriceCents: number;
  /** Integer USD cents billed once per year. */
  annualPriceCents: number;
  features: Readonly<Record<PlanFeature, boolean>>;
  limits: Readonly<PlanLimits>;
}

const MINUTE = 60;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** Largest Asset Library video, audio file or still image. */
export const ASSET_LIBRARY_MEDIA_MAX_BYTES = 2 * GIB;
/** Largest Asset Library font file. */
export const ASSET_LIBRARY_FONT_MAX_BYTES = 20 * MIB;
/** Largest Asset Library GIF, animated or still (a still one is uploaded as PNG). */
export const ASSET_LIBRARY_GIF_MAX_BYTES = 50 * MIB;
/** Largest Asset Library SVG; the browser uploads the PNG it draws. */
export const ASSET_LIBRARY_SVG_MAX_BYTES = 10 * MIB;

const NO_FEATURES: Record<PlanFeature, boolean> = Object.fromEntries(
  planFeatureSchema.options.map((feature) => [feature, false]),
) as Record<PlanFeature, boolean>;

const CREATOR_FEATURES: Record<PlanFeature, boolean> = {
  ...NO_FEATURES,
  "export.1080p": true,
  "export.noWatermark": true,
  "brand.profiles": true,
  "brand.customTemplates": true,
  "brand.scenes": true,
  "editor.censoring": true,
  "editor.transitions": true,
  "editor.motionGraphics": true,
  "content.repurposing": true,
  "publishing.schedule": true,
  "publishing.assistedCopy": true,
  "generated.images": true,
};

const PRO_FEATURES: Record<PlanFeature, boolean> = {
  ...CREATOR_FEATURES,
  // Also decides how sharp a YouTube source is imported.
  "export.4k": true,
  "editor.autoZoom": true,
  // The upload entitlement: custom fonts, logos, and uploaded images and video.
  "brand.customFonts": true,
  "export.bundles": true,
  "export.timelines": true,
  "integrations.api": true,
  "integrations.mcp": true,
  "publishing.customThumbnails": true,
  "campaign.operations": true,
  "automation.autopilot": true,
  "dubbing": true,
};

const BUSINESS_FEATURES: Record<PlanFeature, boolean> = {
  ...PRO_FEATURES,
  "brand.defaultScenes": true,
  "brand.governance": true,
  "review.rooms": true,
  "workspace.members": true,
};

/**
 * The plan catalog: the single source of truth for what each tier includes.
 * Enforcement (`hasFeature`, `planLimits`) and every pricing surface read it.
 */
export const PLAN_CATALOG: Readonly<Record<PricingTier, PlanDefinition>> = {
  free: {
    tier: "free",
    name: "Free",
    monthlyPriceCents: 0,
    annualPriceCents: 0,
    features: { ...NO_FEATURES, "generated.images": true },
    limits: {
      monthlyCredits: 60,
      maxSourceSeconds: 60 * MINUTE,
      processingCapacity: 2,
      renderQueueWeight: 1,
      projectRetentionHours: 72,
      brandProfiles: 0,
      brandTemplates: 0,
      libraryStorageBytes: 0,
      brandFonts: 0,
      socialDestinations: 0,
      autopilotRules: 0,
      generatedImages: { period: "lifetime", count: 1, concurrency: 1 },
      contentGenerationsPerMonth: 0,
    },
  },
  creator: {
    tier: "creator",
    name: "Creator",
    monthlyPriceCents: 1500,
    annualPriceCents: 14400,
    features: CREATOR_FEATURES,
    limits: {
      monthlyCredits: 300,
      maxSourceSeconds: 120 * MINUTE,
      processingCapacity: 5,
      renderQueueWeight: 2,
      projectRetentionHours: null,
      brandProfiles: 1,
      brandTemplates: 3,
      libraryStorageBytes: 0,
      brandFonts: 0,
      socialDestinations: 3,
      autopilotRules: 0,
      generatedImages: { period: "month", count: 10, concurrency: 2 },
      contentGenerationsPerMonth: 30,
    },
  },
  pro: {
    tier: "pro",
    name: "Pro",
    monthlyPriceCents: 2900,
    annualPriceCents: 27600,
    features: PRO_FEATURES,
    limits: {
      monthlyCredits: 900,
      maxSourceSeconds: 180 * MINUTE,
      processingCapacity: 10,
      renderQueueWeight: 3,
      projectRetentionHours: null,
      brandProfiles: 2,
      brandTemplates: 10,
      libraryStorageBytes: 100 * GIB,
      brandFonts: 3,
      socialDestinations: 6,
      autopilotRules: 3,
      generatedImages: { period: "month", count: 30, concurrency: 4 },
      contentGenerationsPerMonth: 90,
    },
  },
  business: {
    tier: "business",
    name: "Business",
    monthlyPriceCents: 4900,
    annualPriceCents: 46800,
    features: BUSINESS_FEATURES,
    limits: {
      monthlyCredits: 1800,
      maxSourceSeconds: 180 * MINUTE,
      processingCapacity: 20,
      renderQueueWeight: 4,
      projectRetentionHours: null,
      brandProfiles: 10,
      brandTemplates: 30,
      libraryStorageBytes: 250 * GIB,
      brandFonts: 20,
      socialDestinations: 20,
      autopilotRules: 10,
      generatedImages: { period: "month", count: 60, concurrency: 4 },
      contentGenerationsPerMonth: 180,
    },
  },
};

/** Days a formerly paid Project stays downloadable after paid access ends. */
export const PAID_ACCESS_ENDED_GRACE_DAYS = 28;

/** Price of each additional Business Admin or Editor, in integer USD cents. Viewers are free. */
export const BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS = {
  monthly: 500,
  annual: 6000,
} as const;

export function planDefinition(tier: string | null | undefined): PlanDefinition {
  return PLAN_CATALOG[resolvePricingTier(tier)];
}

/** Pure entitlement check: the one place plan feature decisions are made. */
export function hasFeature(tier: string | null | undefined, feature: PlanFeature): boolean {
  return planDefinition(tier).features[feature];
}

export function planLimits(tier: string | null | undefined): Readonly<PlanLimits> {
  return planDefinition(tier).limits;
}

/** The cheapest tier that satisfies `predicate`, or `null` when no tier does. */
export function lowestTier(predicate: (plan: PlanDefinition) => boolean): PricingTier | null {
  return PRICING_TIER_ORDER.find((tier) => predicate(PLAN_CATALOG[tier])) ?? null;
}

export function lowestTierWithFeature(feature: PlanFeature): PricingTier | null {
  return lowestTier((plan) => plan.features[feature]);
}

/** Human names for plan features, shared by refusals and upgrade prompts. */
export const PLAN_FEATURE_LABELS: Readonly<Record<PlanFeature, string>> = {
  "export.1080p": "1080p exports",
  "export.4k": "4K exports",
  "export.noWatermark": "Watermark-free exports",
  "export.bundles": "Export bundles",
  "export.timelines": "Editor packages",
  "integrations.api": "The REST API",
  "integrations.mcp": "MCP integrations",
  "brand.profiles": "Brand Profiles",
  "brand.customTemplates": "Custom Brand Templates",
  "brand.customFonts": "The Asset library",
  "brand.scenes": "Scenes",
  "brand.defaultScenes": "Default intros and outros",
  "brand.governance": "Brand approval rules",
  "editor.censoring": "Auto censor",
  "editor.transitions": "Transitions and animations",
  "editor.autoZoom": "Auto zoom",
  "editor.motionGraphics": "Motion graphics",
  "content.repurposing": "Content repurposing",
  "publishing.schedule": "Social publishing",
  "publishing.assistedCopy": "AI post copy",
  "publishing.customThumbnails": "Custom thumbnails",
  "campaign.operations": "Batch actions and Finishing",
  "automation.autopilot": "Autopilot",
  "review.rooms": "Client review rooms",
  "workspace.members": "Team members",
  "generated.images": "AI images",
  "dubbing": "Voice-over dubbing",
};

/** Features whose label is a singular noun phrase ("Autopilot needs…"); the rest are plural. */
const SINGULAR_FEATURE_LABELS: ReadonlySet<PlanFeature> = new Set<PlanFeature>([
  "integrations.api",
  "brand.customFonts",
  "editor.censoring",
  "editor.autoZoom",
  "content.repurposing",
  "publishing.schedule",
  "publishing.assistedCopy",
  "automation.autopilot",
  "dubbing",
]);

/**
 * Why `tier` can't use `feature`, or `null` when it can. Server pages use it to
 * disable an action before the user starts; services throw the same message.
 */
export function planFeatureRequirement(
  tier: string | null | undefined,
  feature: PlanFeature,
): { requiredTier: PricingTier | null; message: string } | null {
  if (hasFeature(tier, feature)) return null;
  const requiredTier = lowestTierWithFeature(feature);
  return {
    requiredTier,
    message: requiredTier
      ? `${PLAN_FEATURE_LABELS[feature]} ${SINGULAR_FEATURE_LABELS.has(feature) ? "needs" : "need"} the ${PLAN_CATALOG[requiredTier].name} plan.`
      : `${PLAN_FEATURE_LABELS[feature]} is not available on any plan.`,
  };
}

export type BrandPlanRequirement = { requiredTier: PricingTier | null; message: string };

/**
 * Why this Workspace's plan can't use a branding `feature`, or `null` when it
 * can. Branding in a collaborative Workspace is part of team collaboration, so
 * there the plan needs the feature and `workspace.members`. The service refusal
 * and every upgrade prompt read this one policy, so an offered tier always
 * unlocks the action.
 */
export function brandPlanRequirement(
  scope: { pricingTier: string | null | undefined; isPersonalWorkspace: boolean },
  feature: PlanFeature,
): BrandPlanRequirement | null {
  if (scope.isPersonalWorkspace) return planFeatureRequirement(scope.pricingTier, feature);
  if (hasFeature(scope.pricingTier, feature) && hasFeature(scope.pricingTier, "workspace.members")) {
    return null;
  }
  const requiredTier = lowestTier((plan) => plan.features[feature] && plan.features["workspace.members"]);
  return {
    requiredTier,
    message: requiredTier
      ? `Branding in a shared Workspace needs the ${PLAN_CATALOG[requiredTier].name} plan.`
      : "Branding in a shared Workspace is not available on any plan.",
  };
}

/** Count limits enforced when an object is created or activated. */
export type PlanCountLimit =
  | "brandProfiles"
  | "brandTemplates"
  | "socialDestinations"
  | "autopilotRules";

const PLAN_COUNT_LIMIT_LABELS: Readonly<Record<PlanCountLimit, string>> = {
  brandProfiles: "Brand Profiles",
  brandTemplates: "custom Brand Templates",
  socialDestinations: "connected social accounts",
  autopilotRules: "active Autopilot rules",
};

const PLAN_COUNT_LIMIT_NOUNS: Readonly<Record<PlanCountLimit, string>> = {
  brandProfiles: "Brand Profile",
  brandTemplates: "custom Brand Template",
  socialDestinations: "connected social account",
  autopilotRules: "active Autopilot rule",
};

/** Lowercase words of four or more letters, for matching a feature to its catalog line. */
function significantWords(line: string): string[] {
  return line.toLowerCase().match(/[a-z]{4,}/g) ?? [];
}

/**
 * The line an upgrade prompt leads with: what `tier` adds for the limit or
 * feature that stopped the user. Limits read "Up to 2 Brand Profiles";
 * features use the plan's own highlight line ("REST API and MCP").
 */
export function planUpgradeHighlight(tier: PricingTier, gate: PlanFeature | PlanCountLimit): string {
  if (gate in PLAN_COUNT_LIMIT_NOUNS) {
    const limit = gate as PlanCountLimit;
    return `Up to ${plural(PLAN_CATALOG[tier].limits[limit], PLAN_COUNT_LIMIT_NOUNS[limit])}`;
  }
  const label = PLAN_FEATURE_LABELS[gate as PlanFeature];
  const words = significantWords(label);
  return (
    planHighlights(tier).find(
      (line) => !line.startsWith("Everything in") && significantWords(line).some((word) => words.includes(word)),
    ) ?? label
  );
}

/**
 * Why `tier` can't add `adding` more objects when `used` exist, or `null` when
 * it can. A zero limit reads as a missing feature; a full one as a reached limit.
 * `max` is a Workspace's effective limit where it can differ from the plan's.
 */
export function planCountRequirement(
  tier: string | null | undefined,
  limit: PlanCountLimit,
  used: number,
  adding = 1,
  max: number = planDefinition(tier).limits[limit],
): {
  code: "plan_feature_required" | "plan_limit_reached";
  requiredTier: PricingTier | null;
  max: number;
  message: string;
} | null {
  if (used + adding <= max) return null;
  const requiredTier = lowestTier((plan) => plan.limits[limit] >= used + adding);
  const label = PLAN_COUNT_LIMIT_LABELS[limit];
  if (max === 0) {
    return {
      code: "plan_feature_required",
      requiredTier,
      max,
      message: `${label.charAt(0).toUpperCase()}${label.slice(1)} need${requiredTier ? ` the ${PLAN_CATALOG[requiredTier].name} plan` : " a higher plan"}.`,
    };
  }
  return {
    code: "plan_limit_reached",
    requiredTier,
    max,
    message: `This ${max === planDefinition(tier).limits[limit] ? "plan" : "workspace"} includes ${max} ${label}.${requiredTier ? ` ${PLAN_CATALOG[requiredTier].name} includes more.` : ""}`,
  };
}

/** Asset Library storage as the pricing copy shows it: binary gigabytes, labelled "GB". */
function formatLibraryStorage(bytes: number): string {
  return `${(bytes / GIB).toLocaleString("en-US")} GB`;
}

/**
 * Why `tier`'s Asset Library can't take `addingBytes` more, or `null` when it
 * can. `usedBytes` is what the caller counts: live files plus open reservations.
 * The offered tier is the cheapest whose limit holds the total.
 */
export function libraryStorageRequirement(
  tier: string | null | undefined,
  usedBytes: number,
  addingBytes: number,
  limitBytes: number = planDefinition(tier).limits.libraryStorageBytes,
): { requiredTier: PricingTier | null; limitBytes: number; message: string } | null {
  const neededBytes = usedBytes + addingBytes;
  if (neededBytes <= limitBytes) return null;
  const requiredTier = lowestTier((plan) => plan.limits.libraryStorageBytes >= neededBytes);
  return {
    requiredTier,
    limitBytes,
    message: `Your library is full.${requiredTier ? ` ${PLAN_CATALOG[requiredTier].name} includes more storage.` : ""}`,
  };
}

/**
 * Why `tier` can't add one more font when `used` are live, or `null` when it
 * can. The offered tier is the cheapest with room for one more.
 */
export function libraryFontRequirement(
  tier: string | null | undefined,
  used: number,
): { requiredTier: PricingTier | null; limit: number | null; message: string } | null {
  const limit = planDefinition(tier).limits.brandFonts;
  if (limit === null || used < limit) return null;
  const requiredTier = lowestTier((plan) => plan.limits.brandFonts === null || plan.limits.brandFonts > used);
  return {
    requiredTier,
    limit,
    message: `This plan includes ${plural(limit, "font")}.${requiredTier ? ` ${PLAN_CATALOG[requiredTier].name} includes more.` : ""}`,
  };
}

/**
 * Why `tier` has no content-suite call left this UTC month after `used`, or
 * `null` while it does. The offered tier is the cheapest with room for one more.
 */
export function contentGenerationRequirement(
  tier: string | null | undefined,
  used: number,
): { requiredTier: PricingTier | null; max: number; message: string } | null {
  const max = planDefinition(tier).limits.contentGenerationsPerMonth;
  if (used < max) return null;
  const requiredTier = lowestTier((plan) => plan.limits.contentGenerationsPerMonth > used);
  return {
    requiredTier,
    max,
    message: `This plan includes ${max} content generations a month, and they renew on the 1st (UTC).${requiredTier ? ` ${PLAN_CATALOG[requiredTier].name} includes more.` : ""}`,
  };
}

/**
 * Encoded audio ends a few frames after the track it came from: the real extraction
 * of a 60.000s MP4 measures 60.011s, and of a 3600.000s MP4, 3600.022s. A source
 * within this margin of a minute or a plan limit is that minute or limit.
 */
export const SOURCE_DURATION_EPSILON_SECONDS = 0.25;

/** Credits debited for one source: every started minute counts, with a one-credit minimum. */
export function creditsForSourceSeconds(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.max(1, Math.ceil((seconds - SOURCE_DURATION_EPSILON_SECONDS) / MINUTE));
}

/** Every per-video length check: a source exactly at its limit stays within it after extraction. */
export function sourceExceedsLimit(seconds: number, limitSeconds: number): boolean {
  return seconds > limitSeconds + SOURCE_DURATION_EPSILON_SECONDS;
}

/** Debit seconds stored on the ledger for a source: whole credits, as multiples of 60. */
export function creditDebitSeconds(sourceSeconds: number): number {
  return creditsForSourceSeconds(sourceSeconds) * MINUTE;
}

/** What a new dub voice costs for each started minute of the clip. */
export const DUB_CREDITS_PER_MINUTE = 5;
/** The longest clip that can be dubbed, on every plan with dubbing. */
export const DUB_MAX_CLIP_SECONDS = 3 * MINUTE;

/** Credits for one new dub voice of `editedSeconds`, the clip's length after its cuts. */
export function dubCredits(editedSeconds: number): number {
  return creditsForSourceSeconds(editedSeconds) * DUB_CREDITS_PER_MINUTE;
}

/** The UTC calendar month that owns usage admitted at `at`. */
export function processingPeriodStart(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
}

/** The start of the UTC month after `periodStart`, when credits renew. */
export function processingPeriodEnd(periodStart: Date): Date {
  return new Date(Date.UTC(periodStart.getUTCFullYear(), periodStart.getUTCMonth() + 1, 1));
}

/** The paid tiers that map to a Stripe price. `free` has no Stripe object. */
export const paidPricingTierSchema = z.enum(["creator", "pro", "business"]);
export type PaidPricingTier = z.infer<typeof paidPricingTierSchema>;

export const billingIntervalSchema = z.enum(["monthly", "annual"]);
export type BillingInterval = z.infer<typeof billingIntervalSchema>;

export const checkoutRequestSchema = z.object({
  clientIdempotencyKey: z.uuid(),
  tier: paidPricingTierSchema,
  interval: billingIntervalSchema.default("monthly"),
}).strict();
export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;

export const checkoutReturnRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(255),
}).strict();
export type CheckoutReturnRequest = z.infer<typeof checkoutReturnRequestSchema>;

/** Whole-percent annual saving versus 12 monthly payments, rounded down so copy never overstates it. */
export function annualSavingsPercent(tier: PaidPricingTier): number {
  const plan = PLAN_CATALOG[tier];
  // Integer arithmetic: 1 - 144/180 in floating point floors to 19, not 20.
  return Math.floor(100 - (plan.annualPriceCents * 100) / (plan.monthlyPriceCents * 12) + 1e-9);
}

/** The smallest annual saving across paid plans, for "save N% or more" copy. */
export function minimumAnnualSavingsPercent(): number {
  return Math.min(...paidPricingTierSchema.options.map(annualSavingsPercent));
}

/** Formats integer USD cents as `$15` or `$12.50`. */
export function formatUsdCents(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}

function formatSourceLength(seconds: number): string {
  const minutes = seconds / MINUTE;
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  return `${minutes} minutes`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "Asset library: 100 GB and 3 custom fonts". */
function assetLibraryHighlight(limits: Readonly<PlanLimits>): string {
  const fonts = limits.brandFonts === null ? "unlimited custom fonts" : plural(limits.brandFonts, "custom font");
  return `Asset library: ${formatLibraryStorage(limits.libraryStorageBytes)} and ${fonts}`;
}

/**
 * Pricing bullets per tier, derived from the catalog so copy can never drift
 * from enforcement. Each tier lists only what it adds over the tier below.
 */
export function planHighlights(tier: PricingTier): string[] {
  const plan = PLAN_CATALOG[tier];
  const { limits } = plan;
  const credits = `${limits.monthlyCredits.toLocaleString("en-US")} credits / month${tier === "business" ? ", shared" : ""}`;
  const sourceLength = `Videos up to ${formatSourceLength(limits.maxSourceSeconds)} long`;
  switch (tier) {
    case "free":
      return [
        credits,
        sourceLength,
        "Full editor, captions, and AI clip scoring",
        "720p exports with watermark",
        `Projects kept for ${(limits.projectRetentionHours ?? 0) / 24} days`,
        "1 AI image to try",
      ];
    case "creator":
      return [
        credits,
        sourceLength,
        "1080p exports, no watermark",
        `${plural(limits.brandProfiles, "Brand Profile")}, ${plural(limits.brandTemplates, "custom template")}`,
        "Scenes, auto censor, transitions, and animations",
        `Publish and schedule to ${plural(limits.socialDestinations, "social account")}`,
        "Blog, X, LinkedIn, newsletter and show-notes repurposing",
        `${limits.generatedImages.count} AI images / month`,
      ];
    case "pro":
      return [
        credits,
        sourceLength,
        "Everything in Creator",
        "4K exports",
        "Auto zoom",
        assetLibraryHighlight(limits),
        "REST API and MCP",
        `Autopilot: ${plural(limits.autopilotRules, "active rule")}`,
        `Voice-over dubbing, ${DUB_CREDITS_PER_MINUTE} credits per clip minute`,
        `${plural(limits.socialDestinations, "social account")}, bulk scheduling, custom thumbnails`,
        "Export bundles and editor packages for Premiere Pro",
        `${plural(limits.brandProfiles, "Brand Profile")}, ${limits.generatedImages.count} AI images / month`,
      ];
    case "business":
      return [
        credits,
        "Everything in Pro",
        assetLibraryHighlight(limits),
        "Team members: Admins and Editors billed per seat, Viewers free",
        "Shared brand assets with approval rules and default intros/outros",
        "Client review rooms",
        `${plural(limits.socialDestinations, "social account")}, ${limits.generatedImages.count} AI images / month`,
        `${plural(limits.autopilotRules, "active Autopilot rule")}`,
      ];
  }
}

/**
 * What the pricing page says about keeping Projects. Display text only: the
 * numbers come from the catalog, and the rules live in the retention services.
 */
export const PROJECT_RETENTION_COPY = {
  /** Under the comparison table. */
  sourceNote:
    "We keep a project's original video until the project expires or is deleted. If a project is kept longer than 90 days, we may remove the original after day 90, once the project is idle and has finished clips. Your clips and exports stay for as long as the project does.",
  faq: [
    {
      q: "What happens to my projects if I cancel?",
      a: `Your plan stays active until the end of the period you paid for. After that your workspace moves to Free. Projects you made while subscribed stay for ${PAID_ACCESS_ENDED_GRACE_DAYS} more days, then expire. Subscribe again before that date to keep them. Projects you create on Free expire after ${PLAN_CATALOG.free.limits.projectRetentionHours! / 24} days.`,
    },
    {
      q: "Can I pause my subscription?",
      a: `No. If you cancel, the projects from your paid plan stay for ${PAID_ACCESS_ENDED_GRACE_DAYS} days after it ends, so you can come back within that time and carry on.`,
    },
  ],
} as const;

export interface PlanComparisonRow {
  label: string;
  /** `true`/`false` render as a check or a dash; strings render as-is. */
  values: Record<PricingTier, string | boolean>;
}

export interface PlanComparisonGroup {
  title: string;
  rows: PlanComparisonRow[];
}

function perTier(value: (plan: PlanDefinition) => string | boolean): Record<PricingTier, string | boolean> {
  return Object.fromEntries(
    PRICING_TIER_ORDER.map((tier) => [tier, value(PLAN_CATALOG[tier])]),
  ) as Record<PricingTier, string | boolean>;
}

function countOrNo(count: number, suffix = ""): string | boolean {
  return count > 0 ? `${count.toLocaleString("en-US")}${suffix}` : false;
}

/** The full plan comparison, derived from the catalog for the pricing page. */
export function planComparison(): PlanComparisonGroup[] {
  const feature = (name: PlanFeature) => perTier((plan) => plan.features[name]);
  return [
    {
      title: "Credits and processing",
      rows: [
        { label: "Credits per month", values: perTier((plan) => plan.limits.monthlyCredits.toLocaleString("en-US")) },
        { label: "Longest video", values: perTier((plan) => formatSourceLength(plan.limits.maxSourceSeconds)) },
        { label: "Imports in progress at once", values: perTier((plan) => String(plan.limits.processingCapacity)) },
        {
          label: "Project storage",
          values: perTier((plan) =>
            plan.limits.projectRetentionHours === null
              ? "While subscribed"
              : `${plan.limits.projectRetentionHours / 24} days`,
          ),
        },
      ],
    },
    {
      title: "Editing and export",
      rows: [
        { label: "AI clips, captions, scoring, reframing", values: perTier(() => true) },
        { label: "Export quality", values: perTier((plan) => (plan.features["export.4k"] ? "4K" : plan.features["export.1080p"] ? "1080p" : "720p")) },
        { label: "No watermark", values: feature("export.noWatermark") },
        { label: "Scenes and auto censor", values: feature("editor.censoring") },
        { label: "Transitions and animations", values: feature("editor.transitions") },
        { label: "Auto zoom", values: feature("editor.autoZoom") },
        { label: "Motion graphics", values: feature("editor.motionGraphics") },
        { label: "Export bundles", values: feature("export.bundles") },
        { label: "Editor packages for Premiere Pro", values: feature("export.timelines") },
      ],
    },
    {
      title: "Brand",
      rows: [
        { label: "Brand Profiles", values: perTier((plan) => countOrNo(plan.limits.brandProfiles)) },
        { label: "Custom Brand Templates", values: perTier((plan) => countOrNo(plan.limits.brandTemplates)) },
        {
          label: "Asset library storage",
          values: perTier((plan) => (plan.limits.libraryStorageBytes > 0 ? formatLibraryStorage(plan.limits.libraryStorageBytes) : false)),
        },
        { label: "Custom fonts", values: perTier((plan) => (plan.limits.brandFonts === null ? "Unlimited" : countOrNo(plan.limits.brandFonts))) },
        { label: "Approval rules, default intros/outros", values: feature("brand.governance") },
      ],
    },
    {
      title: "AI generation",
      rows: [
        {
          label: "AI images",
          values: perTier((plan) =>
            plan.limits.generatedImages.period === "lifetime"
              ? `${plan.limits.generatedImages.count} to try`
              : `${plan.limits.generatedImages.count} / month`,
          ),
        },
        { label: "Voice-over dubbing", values: perTier((plan) => (plan.features.dubbing ? `${DUB_CREDITS_PER_MINUTE} credits / clip minute` : false)) },
        { label: "Blog, X, LinkedIn, newsletter and show-notes repurposing", values: perTier((plan) => countOrNo(plan.limits.contentGenerationsPerMonth, " / month")) },
        { label: "AI post titles, descriptions, hashtags", values: feature("publishing.assistedCopy") },
      ],
    },
    {
      title: "Publishing and automation",
      rows: [
        { label: "Connected social accounts", values: perTier((plan) => countOrNo(plan.limits.socialDestinations)) },
        { label: "Publish and schedule", values: feature("publishing.schedule") },
        { label: "Bulk scheduling and custom thumbnails", values: feature("publishing.customThumbnails") },
        { label: "Autopilot rules (RSS, Zoom)", values: perTier((plan) => countOrNo(plan.limits.autopilotRules)) },
        { label: "Finishing recipes", values: feature("campaign.operations") },
        { label: "REST API, MCP, webhooks", values: feature("integrations.api") },
      ],
    },
    {
      title: "Team",
      rows: [
        { label: "Team members", values: feature("workspace.members") },
        { label: "Client review rooms", values: feature("review.rooms") },
      ],
    },
  ];
}
