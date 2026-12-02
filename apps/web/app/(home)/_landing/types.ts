import type { PlanFeature, PricingTier } from "@narriflow/validators";
import type { CaptionStyle } from "../_components/caption-styles";
import type { FAQS } from "../_components/landing-data";
import type { SampleCutId } from "./sample";

/*
 * Plain prop types shared by `page.tsx` (which builds them on the server, see
 * `prepare.ts`) and the sections. Type-only imports: nothing here pulls zod or
 * the composition plan into a client bundle.
 */

export type { CaptionStyle };
export type { Sample, SampleCut } from "./sample";

/** One word of a caption cue, clip time in ms. */
export type CaptionCueWord = { text: string; startMs: number; endMs: number };

/**
 * One caption cue as the export draws it: grouped by `deriveCaptionCues`
 * (`@narriflow/composition-plan`) on the server, clip time in ms. `words` are
 * the cue's words with their own timing, for the word highlight.
 */
export type CaptionCue = { startMs: number; endMs: number; text: string; words: readonly CaptionCueWord[] };

/** A cut's cues, keyed by `wordsPerCue`. Pick with `style.wordsPerCue` (`LiveCaption` does it for you). */
export type CutCues = Readonly<Record<number, readonly CaptionCue[]>>;

/** Cues for every sample cut. */
export type SampleCues = Readonly<Record<SampleCutId, CutCues>>;

/** Features the landing page tags with a plan. */
export type LandingFeature = Extract<
  PlanFeature,
  | "publishing.schedule"
  | "dubbing"
  | "content.repurposing"
  | "brand.customTemplates"
  | "automation.autopilot"
  | "integrations.mcp"
  | "integrations.api"
>;

/**
 * A plan tag resolved on the server: `tier` from `lowestTierWithFeature`,
 * `name` from `PLAN_CATALOG`. `tier` is null when no plan has the feature, and
 * `"free"` when every plan does; `PlanTag` renders nothing for either.
 */
export type PlanTagInfo = { feature: LandingFeature; tier: PricingTier | null; name: string | null };

export type PlanTags = Readonly<Record<LandingFeature, PlanTagInfo>>;

/** Export quality per plan, from the catalog (`export.1080p`, `export.noWatermark`). */
export type ExportFacts = {
  free: { planName: string; resolution: "720p" | "1080p"; watermark: boolean };
  /** The lowest plan with 1080p and no watermark (Creator). */
  paid: { planName: string; resolution: "720p" | "1080p"; watermark: boolean };
};

export type FaqItem = (typeof FAQS)[number];

/** A plan card, computed on the server from PLAN_CATALOG exactly as the old `_components/pricing.tsx` does. */
export type LandingPlan = {
  tier: PricingTier;
  name: string;
  blurb: string;
  /** USD per month, billed monthly. */
  monthly: number;
  /** Annual price as a monthly figure; equals `monthly` for the free plan. */
  annualMonthly: number;
  annualTotal: number;
  /** `planHighlights(tier)`. */
  features: string[];
  featured: boolean;
};
