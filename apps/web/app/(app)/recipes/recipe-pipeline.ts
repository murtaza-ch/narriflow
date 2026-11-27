import {
  type CaptionPreset,
  type ClipLengthPreset,
  type ContentPack,
  DEFAULT_CAPTION_PRESET,
  type FinishingSettings,
  getCaptionPresetById,
  isBrandDefaultCaptionPresetId,
  type SocialPlatform,
} from "@narriflow/validators";
import { describeFinishing } from "./finishing-form";

/** The steps a Recipe runs, in order. */
export type RecipeStepKey = "find" | "clean" | "look" | "finish" | "deliver";

export interface RecipeStep {
  key: RecipeStepKey;
  /** The chip's words, such as "Find 10 clips · 30–60 s". */
  label: string;
  /** The longer sentence, for a title or an accessible name. */
  detail: string;
  /** The step is saved but won't run on the Workspace's plan. */
  locked: boolean;
}

export const LENGTH_LABELS: Record<Exclude<ClipLengthPreset, "auto">, string> = {
  under_30s: "under 30 s",
  "30_to_60s": "30–60 s",
  "60_to_120s": "60–120 s",
  "120_to_180s": "2–3 min",
};

const DELIVERY_LABELS: Record<FinishingSettings["delivery"], string> = {
  ready_to_review: "Ready to review",
  propose_to_queue: "Propose to queue",
  send_review_round: "Review round",
};

type PipelinePack = Pick<ContentPack, "mode" | "clipCountTarget" | "clipLengthPreset" | "removeSilences" | "removeFillerWords" | "autoHook" | "defaultAspectRatio">;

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
    const count = `Find ${pack.clipCountTarget} clips`;
    const length = pack.clipLengthPreset === "auto" ? null : LENGTH_LABELS[pack.clipLengthPreset];
    steps.push({
      key: "find",
      label: length ? `${count} · ${length}` : count,
      detail: [`Finds ${pack.clipCountTarget} clips`, length ? `of ${length}` : "of any length", pack.autoHook ? "that open on a hook" : null]
        .filter(Boolean)
        .join(" "),
      locked: false,
    });
  }

  const cleanups = [pack.removeSilences ? "silences" : null, pack.removeFillerWords ? "filler words" : null].filter((part): part is string => part !== null);
  if (cleanups.length > 0) steps.push({ key: "clean", label: "Clean up", detail: `Removes ${cleanups.join(" and ")}`, locked: false });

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
