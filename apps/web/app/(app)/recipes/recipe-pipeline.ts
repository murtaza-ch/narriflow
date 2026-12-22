import {
  type CaptionPreset,
  type ContentPack,
  DEFAULT_CAPTION_PRESET,
  type FinishingSettings,
  getCaptionPresetById,
  isBrandDefaultCaptionPresetId,
  type SocialPlatform,
} from "@narriflow/validators";
import { clipLengthsLabel, clipLimitPhrase } from "../_shared/clip-limit-and-lengths";
import { describeFinishing } from "./finishing-form";
import { speechCleanupRemovals } from "../_shared/speech-cleanup-options";

/** "a", "a and b", "a, b and c". */
function joinAnd(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The steps a Recipe runs, in order. */
export type RecipeStepKey = "find" | "clean" | "look" | "finish" | "deliver";

export interface RecipeStep {
  key: RecipeStepKey;
  /** The chip's words, such as "Find up to 10 clips · 30–59s". */
  label: string;
  /** The longer sentence, for a title or an accessible name. */
  detail: string;
  /** The step is saved but won't run on the Workspace's plan. */
  locked: boolean;
}

const DELIVERY_LABELS: Record<FinishingSettings["delivery"], string> = {
  ready_to_review: "Ready to review",
  propose_to_queue: "Propose to queue",
  send_review_round: "Review round",
};

type PipelinePack = Pick<ContentPack, "mode" | "maxClips" | "clipLengthRanges" | "speechCleanup" | "autoHook" | "defaultAspectRatio">;

/**
 * A Recipe as one line of steps, only those that are on: Find · Clean up ·
 * Look · Finish · Deliver. `look` names the look its clips get (see
 * `recipeLookLabel`). Below the plan, Finish and Deliver stay listed and
 * marked locked, so the card still shows what the Recipe asks for.
 */
export function recipePipeline(
  settings: { contentPack: PipelinePack; finishing: FinishingSettings | null },
  options: { look: string; finishingAvailable: boolean; platformLabel: (platform: SocialPlatform) => string },
): RecipeStep[] {
  const { contentPack: pack, finishing } = settings;
  const steps: RecipeStep[] = [];

  if (pack.mode === "caption_only") {
    steps.push({ key: "find", label: "Caption the whole video", detail: "Captions the whole video as one clip", locked: false });
  } else {
    const clips = clipLimitPhrase(pack.maxClips);
    const length = clipLengthsLabel(pack.clipLengthRanges);
    steps.push({
      key: "find",
      label: length ? `Find ${clips} · ${length}` : `Find ${clips}`,
      detail: [`Finds ${clips}`, length ? `of ${length}` : "of any length", pack.autoHook ? "that open on a hook" : null]
        .filter(Boolean)
        .join(" "),
      locked: false,
    });
  }

  const cleanups = speechCleanupRemovals(pack.speechCleanup);
  if (cleanups.length > 0) {
    const ai = pack.speechCleanup.mode === "ai";
    steps.push({ key: "clean", label: ai ? "AI cleanup" : "Clean up", detail: `Removes ${joinAnd(cleanups)}${ai ? " with AI cleanup" : ""}`, locked: false });
  }

  steps.push({ key: "look", label: options.look, detail: `Captions in ${options.look}`, locked: false });

  if (finishing) {
    const locked = !options.finishingAvailable;
    steps.push({ key: "finish", label: `Finish top ${finishing.topClips}`, detail: `Exports ${describeFinishing(finishing, options.platformLabel, pack.defaultAspectRatio)}`, locked });
    steps.push({ key: "deliver", label: DELIVERY_LABELS[finishing.delivery], detail: DELIVERY_LABELS[finishing.delivery], locked });
  }
  return steps;
}

/** The look a Recipe's clips get, in words: a built-in caption style it names wins over the brand's look, as at clip seeding. */
export function recipeLookLabel(captionPresetId: string, brandName: string | null): string {
  if (!isBrandDefaultCaptionPresetId(captionPresetId)) {
    const named = getCaptionPresetById(captionPresetId);
    if (named) return `${named.name} style`;
  }
  return brandName ? `${brandName} look` : "Default look";
}

/**
 * The caption style a Recipe's clips start in, with the precedence clip seeding
 * uses (`resolveClipCaptionPresetForContentPack`): a built-in caption style the
 * Recipe names, else the brand's look, else the default style. `brandLook` is
 * the brand's default look, or the Workspace default look for "No brand".
 */
export function recipeLookPreset(captionPresetId: string, brandLook: CaptionPreset | null): CaptionPreset {
  if (!isBrandDefaultCaptionPresetId(captionPresetId)) {
    const named = getCaptionPresetById(captionPresetId);
    if (named) return named.preset;
  }
  return brandLook ?? DEFAULT_CAPTION_PRESET;
}
