/**
 * Server-side data for the landing page. Imported by `app/(home)/page.tsx`
 * (a server component) and nothing else: it pulls in `@narriflow/validators`
 * (zod) and `@narriflow/composition-plan`, neither of which may reach
 * a client bundle. Sections receive only the plain values it returns.
 *
 * Never import this file from a `"use client"` module or from anything a
 * client module imports.
 */
import { deriveCaptionCues } from "@narriflow/composition-plan";
import {
  CAPTION_PRESETS,
  EDITOR_DOCUMENT_VERSION,
  editorDocumentSchema,
  hasFeature,
  lowestTierWithFeature,
  PLAN_CATALOG,
  planHighlights,
  type PricingTier,
  studioEditsSchema,
} from "@narriflow/validators";
import { buildCaptionStyles, type CaptionStyle } from "../_components/caption-styles";
import { LAB_PRESET_IDS } from "../_components/landing-data";
import { SAMPLE, type SampleCut } from "./sample";
import type {
  CaptionCue,
  CaptionCueWord,
  CutCues,
  ExportFacts,
  LandingFeature,
  LandingPlan,
  PlanTags,
  SampleCues,
} from "./types";

/* ---------- Classic presets ---------- */

/** The Classic presets `LiveCaption` may imitate, in `LAB_PRESET_IDS` order. */
export function classicStyles(): CaptionStyle[] {
  const all = buildCaptionStyles();
  return LAB_PRESET_IDS.flatMap((id) => all[id] ?? []);
}

/* ---------- Caption cues ---------- */

/** One utterance per sentence, in the transcript shape the editor document carries. */
function transcriptSlice(cut: SampleCut) {
  const sentences: (typeof cut.words)[number][][] = [[]];
  for (const word of cut.words) {
    sentences.at(-1)!.push(word);
    if (/[.!?]$/.test(word.text)) sentences.push([]);
  }
  return sentences
    .filter((words) => words.length > 0)
    .map((words, index) => ({
      index,
      speaker: 0,
      speakerLabel: "Speaker 1",
      startSec: words[0]!.startMs / 1000,
      endSec: words.at(-1)!.endMs / 1000,
      text: words.map((word) => word.text).join(" "),
      confidence: 1,
      words: words.map((word) => ({ word: word.text, startSec: word.startMs / 1000, endSec: word.endMs / 1000, confidence: 1 })),
    }));
}

/**
 * The cut's cues for one preset, from the one cue model the Studio preview and
 * the export share (`deriveCaptionCues`), as the Studio's subtitle export calls
 * it: a full editor document, clip time from 0, nothing deleted.
 */
function cuesForPreset(cut: SampleCut, preset: (typeof CAPTION_PRESETS)[number]["preset"]): CaptionCue[] {
  const document = editorDocumentSchema.parse({
    version: EDITOR_DOCUMENT_VERSION,
    clipStartSec: 0,
    clipEndSec: cut.durationMs / 1000,
    // Case is the style's (CSS text-transform), so the shared cues keep the words as spoken.
    captionPreset: { ...preset, textTransform: "none", visible: true },
    transcriptSlice: transcriptSlice(cut),
    studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }),
    brollUrl: null,
    deletedRanges: [],
    censorSegments: [],
    sceneBlocks: [],
  });
  const cues = deriveCaptionCues(document);
  // Each sample word belongs to the cue its midpoint falls in; the cue's drawn
  // text supplies the words, the sample supplies their timing.
  return cues.map((cue, index) => {
    const startMs = Math.round(cue.startSec * 1000);
    const endMs = Math.round(cue.endSec * 1000);
    const last = index === cues.length - 1;
    const timed = cut.words.filter((word) => {
      const mid = (word.startMs + word.endMs) / 2;
      return mid >= startMs && (mid < endMs || (last && mid <= endMs));
    });
    const tokens = cue.text.split(/\s+/).filter(Boolean);
    const words: CaptionCueWord[] =
      tokens.length === timed.length
        ? tokens.map((text, at) => ({ text, startMs: timed[at]!.startMs, endMs: timed[at]!.endMs }))
        : tokens.map((text, at) => ({
            text,
            startMs: Math.round(startMs + ((endMs - startMs) * at) / tokens.length),
            endMs: Math.round(startMs + ((endMs - startMs) * (at + 1)) / tokens.length),
          }));
    return { startMs, endMs, text: cue.text, words };
  });
}

/**
 * Cues for every sample cut, once per distinct `wordsPerCue` among the Classic
 * presets (the only thing in a preset that changes the grouping here). The
 * text keeps the spoken case; `LiveCaption` applies each style's case in CSS.
 */
export function sampleCues(): SampleCues {
  const byWordsPerCue = new Map<number, (typeof CAPTION_PRESETS)[number]["preset"]>();
  for (const id of LAB_PRESET_IDS) {
    const named = CAPTION_PRESETS.find((entry) => entry.id === id);
    if (named && !byWordsPerCue.has(named.preset.wordsPerCue)) byWordsPerCue.set(named.preset.wordsPerCue, named.preset);
  }
  const forCut = (cut: SampleCut): CutCues =>
    Object.fromEntries([...byWordsPerCue].map(([perCue, preset]) => [perCue, cuesForPreset(cut, preset)]));
  const [quitting, shipIt, audience] = SAMPLE.cuts;
  return { quitting: forCut(quitting), "ship-it": forCut(shipIt), audience: forCut(audience) };
}

/* ---------- Plans ---------- */

const TAGGED: readonly LandingFeature[] = [
  "publishing.schedule",
  "dubbing",
  "content.repurposing",
  "brand.customTemplates",
  "automation.autopilot",
  "integrations.mcp",
  "integrations.api",
];

/** Plan tags straight from the catalog. */
export function planTags(): PlanTags {
  return Object.fromEntries(
    TAGGED.map((feature) => {
      const tier = lowestTierWithFeature(feature);
      return [feature, { feature, tier, name: tier ? PLAN_CATALOG[tier].name : null }];
    }),
  ) as unknown as PlanTags;
}

/** Export quality on Free and on the lowest plan with 1080p and no watermark. */
export function exportFacts(): ExportFacts {
  const facts = (tier: PricingTier) => ({
    planName: PLAN_CATALOG[tier].name,
    resolution: hasFeature(tier, "export.1080p") ? ("1080p" as const) : ("720p" as const),
    watermark: !hasFeature(tier, "export.noWatermark"),
  });
  const paid = (["creator", "pro", "business"] as const).find(
    (tier) => hasFeature(tier, "export.1080p") && hasFeature(tier, "export.noWatermark"),
  );
  return { free: facts("free"), paid: facts(paid ?? "business") };
}

const TIERS: Array<{ tier: PricingTier; blurb: string }> = [
  { tier: "free", blurb: "Try clipping and captions" },
  { tier: "creator", blurb: "For a weekly show" },
  { tier: "pro", blurb: "For daily posting" },
  { tier: "business", blurb: "For teams and agencies" },
];

/** Plan cards straight from the pricing catalog, as `_components/pricing.tsx` computes them. */
export function landingPlans(): LandingPlan[] {
  return TIERS.map(({ tier, blurb }) => {
    const plan = PLAN_CATALOG[tier];
    return {
      tier,
      blurb,
      name: plan.name,
      monthly: plan.monthlyPriceCents / 100,
      annualMonthly: plan.annualPriceCents / 1200,
      annualTotal: plan.annualPriceCents / 100,
      features: planHighlights(tier),
      featured: tier === "pro",
    };
  });
}
