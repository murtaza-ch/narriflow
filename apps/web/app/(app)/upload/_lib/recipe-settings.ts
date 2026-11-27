import {
  buildGenerationContentPack,
  type CaptionPresetId,
  type ClipLengthPreset,
  type ClipPlatformTarget,
  clipLengthPresetRanges,
  type ContentPack,
  contentPackSchema,
  type FinishingSettings,
  type GenerationMode,
  type RecipeSnapshot,
  type SourceLanguageCode,
  sourceLanguageCodeFromFormValue,
} from "@narriflow/validators";
import { toneWords } from "../../recipes/recipe-form";

/** The clip settings the upload form shows, in every source's setup and in Configure. */
export interface RecipeClipSettings {
  mode: GenerationMode;
  clipLengthPreset: ClipLengthPreset;
  captionPreset: CaptionPresetId;
  defaultAspectRatio: ContentPack["defaultAspectRatio"];
  autoHook: boolean;
  removeSilences: boolean;
  removeFillerWords: boolean;
  addEmojis: boolean;
  specificMoments: string;
  platformTargets: ClipPlatformTarget[];
  clipCountTarget: number;
  /** Comma-separated, matching the tone input's plain-text shape. */
  toneConstraints: string;
}

/** What choosing a Recipe fills into the setup form. Every field stays
 * editable afterwards. The processing range belongs to one source and the
 * project title to the source, so neither is filled. */
export interface RecipeFormSettings {
  /** "auto" detects the source language. */
  languageCode: string;
  brandProfileId: string | null;
  clip: RecipeClipSettings;
}

/** The parts of a Recipe the form reads; a starter's parsed input has the same shape. */
export type RecipeFormSource = Pick<RecipeSnapshot, "languageCode" | "brandProfileId" | "contentPack">;

export function recipeFormSettings(recipe: RecipeFormSource): RecipeFormSettings {
  const pack = recipe.contentPack;
  return {
    languageCode: recipe.languageCode ?? "auto",
    brandProfileId: recipe.brandProfileId,
    clip: {
      mode: pack.mode,
      clipLengthPreset: pack.clipLengthPreset,
      captionPreset: pack.captionPreset,
      defaultAspectRatio: pack.defaultAspectRatio,
      autoHook: pack.autoHook,
      removeSilences: pack.removeSilences,
      removeFillerWords: pack.removeFillerWords,
      addEmojis: pack.addEmojis,
      specificMoments: pack.specificMoments,
      platformTargets: pack.platformTargets,
      clipCountTarget: pack.clipCountTarget,
      toneConstraints: pack.toneConstraints.join(", "),
    },
  };
}

/** The Content Pack an import with no Recipe starts from. */
export function blankContentPack(mode: GenerationMode): ContentPack {
  return buildGenerationContentPack({ mode });
}

/** The form with no Recipe: the settings an import starts from on its own. */
export function blankFormSettings(mode: GenerationMode, brandProfileId: string | null): RecipeFormSettings {
  return recipeFormSettings({ languageCode: null, brandProfileId, contentPack: blankContentPack(mode) });
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value));

/** The form's tone as Content Pack entries. The form holds tone as one comma
 * list, so a saved entry with a comma in it ("warm, but direct") reads back as
 * the same words; while the words are unchanged the saved entries are kept. */
function packTone(text: string, saved: string[]): string[] {
  const words = toneWords(text);
  return JSON.stringify(words) === JSON.stringify(toneWords(saved.join(", "))) ? saved : words;
}

export interface ProcessingRange {
  processingStartSec: number | null;
  processingEndSec: number | null;
}

/**
 * The Content Pack an import submits: the form's fields over `base`, the pack
 * they were filled from (the applied Recipe's, a resumed draft's, or the
 * defaults). What the form does not show carries over from `base`, so an
 * untouched Recipe submits exactly its own settings: a length preset that did
 * not change keeps the base's duration range, tone and platforms written the
 * same way keep the base's entries and order, and an empty platform list keeps
 * the base's platforms. The processing range belongs to the source.
 */
export function importContentPack(clip: RecipeClipSettings, base: ContentPack, range: ProcessingRange): ContentPack {
  const durations = clip.clipLengthPreset === base.clipLengthPreset ? {} : clipLengthPresetRanges[clip.clipLengthPreset];
  const platforms = clip.platformTargets.length === 0 || sameSet(clip.platformTargets, base.platformTargets) ? base.platformTargets : clip.platformTargets;
  const moments = clip.specificMoments.trim() === base.specificMoments.trim() ? base.specificMoments : clip.specificMoments.trim().slice(0, 500);
  return contentPackSchema.parse({
    ...base,
    ...durations,
    mode: clip.mode,
    clipCountTarget: clip.clipCountTarget,
    clipLengthPreset: clip.clipLengthPreset,
    defaultAspectRatio: clip.defaultAspectRatio,
    autoHook: clip.autoHook,
    removeSilences: clip.removeSilences,
    removeFillerWords: clip.removeFillerWords,
    addEmojis: clip.addEmojis,
    specificMoments: moments,
    platformTargets: platforms,
    toneConstraints: packTone(clip.toneConstraints, base.toneConstraints),
    captionPreset: clip.captionPreset,
    // A captioned video's own settings only fit a caption-only pack.
    captionedVideo: clip.mode === "caption_only" ? base.captionedVideo : undefined,
    ...range,
  });
}

/** The form's language as a Recipe or an import stores it: "auto" is null. */
export function formLanguage(languageCode: string): SourceLanguageCode {
  return sourceLanguageCodeFromFormValue(languageCode);
}

/** The Recipe fields the form changes, as a Recipe would save them. */
export interface RecipeEdits {
  languageCode?: SourceLanguageCode;
  contentPack?: ContentPack;
}

/**
 * What the form changes on `recipe`: only fields whose saved value would
 * differ, so a language-only edit never rewrites the pack, and an unchanged
 * tone or platform order is never sent. The brand is left out: it sets the
 * look of this import and never marks the Recipe changed on its own.
 */
export function recipeEdits(form: RecipeFormSettings, recipe: Pick<RecipeFormSource, "languageCode" | "contentPack">): RecipeEdits {
  const language = formLanguage(form.languageCode);
  const pack = recipe.contentPack;
  const next = importContentPack(form.clip, pack, { processingStartSec: pack.processingStartSec, processingEndSec: pack.processingEndSec });
  return {
    ...(language !== (recipe.languageCode ?? null) && { languageCode: language }),
    ...(JSON.stringify(next) !== JSON.stringify(pack) && { contentPack: next }),
  };
}

export function hasRecipeEdits(edits: RecipeEdits): boolean {
  return Object.keys(edits).length > 0;
}

/** What the person may save as a new Recipe's Finishing, by the same rules the editor and the API apply. */
export interface FinishingRights {
  /** The plan includes Finishing (`campaign.operations`). */
  finishingAvailable: boolean;
  /** The member can manage publishing, which proposing to the queue acts in. */
  canManagePublishing: boolean;
  /** The plan includes Review Rooms, which review-round delivery sends. */
  reviewRoundsAvailable: boolean;
}

/**
 * The Finishing a copy saves, and a line saying what was left out. Below the
 * plan a content save has no Finishing at all. A delivery the person can't use
 * stops at review instead, so the rest of the Finishing still runs.
 */
export function copyFinishing(finishing: FinishingSettings | null, rights: FinishingRights): { finishing: FinishingSettings | null; note: string | null } {
  if (!finishing || !rights.finishingAvailable) return { finishing: null, note: null };
  const toReview = { ...finishing, delivery: "ready_to_review" as const, queueAccountIds: [] };
  if (finishing.delivery === "propose_to_queue" && !rights.canManagePublishing) {
    return { finishing: toReview, note: "It will leave clips ready to review instead of proposing them to the queue, because you can't manage publishing." };
  }
  if (finishing.delivery === "send_review_round" && !rights.reviewRoundsAvailable) {
    return { finishing: toReview, note: "It will leave clips ready to review instead of sending a review round, because your plan doesn't include review rooms." };
  }
  return { finishing, note: null };
}
