import { Prisma } from "@prisma/client";
import { BRAND_DEFAULT_CAPTION_PRESET_ID, DEFAULT_CAPTION_EMOJI_DENSITY, DEFAULT_CAPTION_PRESET, EDITOR_DOCUMENT_VERSION, NO_DEFAULT_SCENE_BLOCKS, brandProfileSnapshotSchema, brandTemplateSnapshotSchema,
  insertDefaultSceneBlocks, type DefaultSceneBlocks,
  brandTitleOrDefault, captionPresetSchema, titleTextLayer,
  audioEventsSchema, buildSpeechCleanupProposal, finalizeSpeechCleanup, captionWordKey, captionedVideoFramingEdits, clipEmphasisWords, clipSourceEdgeSec, decodePauseRanges, encodedPauseRangesSchema, getCaptionPresetById,
  isBrandDefaultCaptionPresetId, replaceCaptionEmojis, ruleFallbackForAi, selectCaptionEmojiPicks, studioEditsSchema, studioLayoutSchema, studioMusicBlockSchema,
  type AiCleanupItem, type AudioEvent, type BrollCue, type CaptionEmojiPick, type CaptionPreset, type ClipCategory, type ClipPlatformTarget, type ClipWindow, type EncodedPauseRanges, type ContentPack,
  type BrandTitle, type SourceRange, type SpeechCleanupSettings, type StudioEdits, type StudioLayout, type TranscriptUtterance } from "@narriflow/validators";
import { canonicalizeDocument, encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";
import { clipEmojiWords } from "./clip-emoji-suggestion";
import { clipEditedDurationSec, clipTitleWords } from "./clip-title-text";

/** Speech cleanup a generation asked for, with the source's measurements (each null when not measured). */
export interface DetectedClipCleanup { settings: SpeechCleanupSettings; pauseRanges: EncodedPauseRanges | null; audioEvents: AudioEvent[] | null; languageCode: string | null }

/** The source utterances that can matter to a clip window: those within a second of it. Cleanup reads source words (as the
 * Studio's analysis does), so word ids agree with a Speech Cleanup Analysis of the same window. */
export function utterancesNear(utterances: readonly TranscriptUtterance[], windows: readonly ClipWindow[]): TranscriptUtterance[] {
  return utterances.filter((utterance) => windows.some((window) => utterance.endSec > window.startSec - 1 && utterance.startSec < window.endSec + 1));
}

/** One generated clip's cleanup cuts: AI items when the clip has an analysis (`aiItems`, filtered by the settings' levels), else
 * Rule-based; an AI clip without an analysis gets `ruleFallbackForAi`. Missing Pause Ranges cut no pauses. */
export function clipCleanupCuts(cleanup: DetectedClipCleanup, pauseRanges: readonly SourceRange[] | null, utterances: readonly TranscriptUtterance[], window: ClipWindow,
  aiItems: readonly AiCleanupItem[] | null): SourceRange[] {
  const settings = cleanup.settings.mode === "ai" && !aiItems ? ruleFallbackForAi(cleanup.settings) : cleanup.settings;
  if (settings.mode === "off") return [];
  return buildSpeechCleanupProposal({ utterances: utterancesNear(utterances, [window]), window, languageCode: cleanup.languageCode, existingDeleted: [], pauseRanges,
    audioEvents: cleanup.audioEvents, settings, aiItems }).cuts;
}
/** A clip's AI items on their own at the generation's settings, finalized as the clip's cuts are. `cuts` is what an AI
 *  cleanup charge pays for: empty means the analysis removes nothing from this clip (pause cuts are Rule-based).
 *  `overLimit`: the AI cuts, extensions included, pass 30% of the clip, so the clip takes Rule-based cleanup instead. */
export function clipAiCleanup(cleanup: DetectedClipCleanup, utterances: readonly TranscriptUtterance[], window: ClipWindow, aiItems: readonly AiCleanupItem[]): { cuts: SourceRange[]; overLimit: boolean } {
  if (cleanup.settings.mode !== "ai" || aiItems.length === 0) return { cuts: [], overLimit: false };
  const proposal = buildSpeechCleanupProposal({ utterances: utterancesNear(utterances, [window]), window, languageCode: cleanup.languageCode, existingDeleted: [],
    pauseRanges: cleanup.pauseRanges ? decodePauseRanges(cleanup.pauseRanges) : null, audioEvents: cleanup.audioEvents, settings: cleanup.settings, aiItems });
  const ai = finalizeSpeechCleanup(proposal, proposal.items.filter((item) => item.selected && item.source === "ai").map((item) => item.id));
  return { cuts: ai.aiOverLimit ? [] : ai.cuts, overLimit: ai.aiOverLimit };
}
export interface DetectedClipSeed { captionPreset: CaptionPreset; studioEdits: StudioEdits; sourceDurationSec: number | null; wholeSource: boolean; cleanup: DetectedClipCleanup;
  /** AI emoji picks over the whole source by Word Key; null when the generation adds none. */
  emojiPicks: CaptionEmojiPick[] | null;
  /** The project's brand title settings (its template snapshot's); null is the built-in default. */
  title: BrandTitle | null;
  /** The Brand Profile's default intro and outro, frozen at preparation; none for whole-source clips. */
  defaultScenes: DefaultSceneBlocks }
export interface DetectedClip {
  startSec: number;
  endSec: number;
  title: string | null;
  hookText: string;
  payoffText: string | null;
  reasoning: string;
  category: ClipCategory;
  platformFit: ClipPlatformTarget[];
  hookStrengthScore: number;
  emotionalIntensityScore: number;
  storyCompletenessScore: number;
  pacingScore: number;
  durationOptimalityScore: number;
  viralityScore: number;
  tiktokScore: number;
  youtubeScore: number;
  instagramScore: number;
  transcriptSlice: TranscriptUtterance[];
  /** LLM-suggested B-roll cutaway moments, `atSec` relative to the clip's own
   *  start. Optional: the caption-only detection path emits no cues, and older
   *  rows predate the column. When absent the render falls back to the
   *  keyword-derived Pexels query. */
  brollCues?: BrollCue[];
  /** Clip Emphasis Words as the selection model wrote them. Only those found
   *  in `transcriptSlice` are stored; absent on the caption-only path. */
  emphasisWords?: string[];
}

export interface LlmMeta {
  provider: string;
  model: string;
  totalTokensUsed: number | null;
}

export function resolveClipCaptionPresetForContentPack(
  captionPresetId: string | null | undefined,
  templateCaptionPreset: CaptionPreset | null,
): CaptionPreset | null {
  const id =
    captionPresetId && captionPresetId.trim()
      ? captionPresetId
      : BRAND_DEFAULT_CAPTION_PRESET_ID;

  if (isBrandDefaultCaptionPresetId(id)) {
    return templateCaptionPreset;
  }

  return getCaptionPresetById(id)?.preset ?? templateCaptionPreset;
}

/** A new clip's layout: the preferences frozen in its Project's Brand Profile snapshot (the
 * defaults without a profile) and no pinned scenes. The clip owns this copy, so applying a kit to
 * the Project later leaves existing clips alone. */
export function brandClipLayout(brandProfileSnapshot: unknown): StudioLayout {
  const snapshot = brandProfileSnapshotSchema.safeParse(brandProfileSnapshot);
  return studioLayoutSchema.parse({ preferences: snapshot.success ? snapshot.data.layout : undefined, scenes: [] });
}

/** `blockId` defaults to a fresh id; a seed that is hashed passes a fixed one. */
export function seedBrandMusic(
  studioEdits: StudioEdits,
  brandProfileSnapshot: unknown,
  blockId: string = crypto.randomUUID(),
): StudioEdits {
  if (studioEdits.music.blocks.length > 0) return studioEdits;
  const snapshot = brandProfileSnapshotSchema.safeParse(brandProfileSnapshot);
  const track = snapshot.success ? snapshot.data.audio.music[0] : undefined;
  if (!track) return studioEdits;
  return {
    ...studioEdits,
    // One full-length bed from the clip start, Studio defaults for the rest.
    music: {
      ...studioEdits.music,
      blocks: [
        studioMusicBlockSchema.parse({
          id: blockId,
          assetId: track.assetId,
          title: track.title,
          startSec: 0,
          endSec: null,
          sourceStartSec: 0,
        }),
      ],
    },
  };
}

/** The caption style a generation run gives its clips: the run's Content Pack
 * choice, or the Brand Profile style snapshotted on the Project. The import's
 * Add emojis choice alone decides emojis, whatever the brand style says. */
export function runDefaultCaptionPreset(brandSnapshot: unknown, contentPack: { captionPreset?: string | null; addEmojis?: boolean } | null | undefined): CaptionPreset {
  return { ...runCaptionStyle(brandSnapshot, contentPack?.captionPreset), emojis: contentPack?.addEmojis ?? false };
}

function runCaptionStyle(brandSnapshot: unknown, captionPresetId: string | null | undefined): CaptionPreset {
  let template: CaptionPreset | null = null;
  if (brandSnapshot && typeof brandSnapshot === "object" && !Array.isArray(brandSnapshot)) {
    const snap = brandSnapshot as Record<string, unknown>;
    // An unreadable stored preset counts as none: the run falls back as without a template preset.
    const parsed = snap.captionPreset && typeof snap.captionPreset === "object" ? captionPresetSchema.safeParse(snap.captionPreset) : null;
    if (parsed?.success) template = parsed.data;
  }
  return resolveClipCaptionPresetForContentPack(captionPresetId, template) ?? DEFAULT_CAPTION_PRESET;
}

export function prepareDetectedClipSeed(project: { brandSnapshot: unknown; brandProfileSnapshot: unknown; sourceDurationSeconds: number | null; sourceProbe?: unknown } | null,
  contentPack: ContentPack | null, source: { pauseRanges: unknown; audioEvents: unknown; languageCode: string | null; emojiPicks?: CaptionEmojiPick[] | null;
    defaultScenes?: DefaultSceneBlocks | null }): DetectedClipSeed {
    const resolvedCaptionPreset = runDefaultCaptionPreset(project?.brandSnapshot, contentPack);
    // A caption-only generation's clip is its whole source (see
    // clipDurationBounds). It keeps the whole frame (Fit) unless it asks for
    // Center (Fill); AI clipping starts from the brand kit's layout preferences.
    const wholeSource = contentPack?.mode === "caption_only";
    const studioEdits = seedBrandMusic(
      studioEditsSchema.parse(
        wholeSource
          ? captionedVideoFramingEdits(contentPack?.captionedVideo?.framing ?? "fit")
          : { layout: brandClipLayout(project?.brandProfileSnapshot) },
      ),
      project?.brandProfileSnapshot,
      // The seed is hashed and compared when selection commits, so nothing random goes in it.
      "brand-music",
    );

    // Stored measurements that fail their schema count as not measured.
    const pauseRanges = encodedPauseRangesSchema.safeParse(source.pauseRanges), audioEvents = audioEventsSchema.safeParse(source.audioEvents);
    const cleanup: DetectedClipCleanup = { settings: contentPack?.speechCleanup ?? { mode: "off" }, pauseRanges: pauseRanges.success ? pauseRanges.data : null,
      audioEvents: audioEvents.success ? audioEvents.data : null, languageCode: source.languageCode };
    return { captionPreset: resolvedCaptionPreset, studioEdits, sourceDurationSec: project ? clipSourceEdgeSec(project) : null, wholeSource, cleanup, emojiPicks: source.emojiPicks ?? null,
      title: projectBrandTitle(project?.brandSnapshot), defaultScenes: wholeSource ? NO_DEFAULT_SCENE_BLOCKS : source.defaultScenes ?? NO_DEFAULT_SCENE_BLOCKS };
}

/** The title settings of the project's template snapshot; null (the built-in default) when it has none or does not parse. */
function projectBrandTitle(brandSnapshot: unknown): BrandTitle | null {
  const snapshot = brandTemplateSnapshotSchema.safeParse(brandSnapshot);
  return snapshot.success ? snapshot.data.title : null;
}

/** Picks keyed as the clip's words are: slicing clamps a source word that straddles the clip start to
 * that start (`normalizeTranscriptSliceForClip`), which changes its Word Key. */
function clipEmojiPicks(picks: readonly CaptionEmojiPick[], utterances: readonly TranscriptUtterance[], clipStartSec: number): readonly CaptionEmojiPick[] {
  const clamped = new Set(utterances.flatMap((utterance) => utterance.words
    .filter((word) => word.startSec < clipStartSec && word.endSec > clipStartSec).map((word) => captionWordKey(word.startSec))));
  if (clamped.size === 0) return picks;
  const key = captionWordKey(clipStartSec);
  return picks.map((pick) => (clamped.has(pick.key) ? { ...pick, key } : pick));
}

/** The seed's Studio Edits for one clip: the source picks its kept words hold, at the default density, and its title. */
function clipStudioEdits(seed: DetectedClipSeed, clip: DetectedClip, deletedRanges: SourceRange[], utterances: readonly TranscriptUtterance[]): StudioEdits {
  const withEmojis = clipSeedEmojis(seed, clip, deletedRanges, utterances);
  // Caption-only generation (the whole source) gets no auto title.
  const settings = brandTitleOrDefault(seed.title);
  const title = settings.enabled && !seed.wholeSource
    ? titleTextLayer({ text: clipTitleWords(clip.title, clip.hookText), settings, editedDurationSec: clipEditedDurationSec(clip, deletedRanges) })
    : null;
  return title ? { ...withEmojis, textLayers: [...withEmojis.textLayers, title] } : withEmojis;
}

function clipSeedEmojis(seed: DetectedClipSeed, clip: DetectedClip, deletedRanges: SourceRange[], utterances: readonly TranscriptUtterance[]): StudioEdits {
  if (!seed.emojiPicks?.length || !seed.captionPreset.emojis) return seed.studioEdits;
  const { words } = clipEmojiWords({ transcriptSlice: clip.transcriptSlice, clipStartSec: clip.startSec, clipEndSec: clip.endSec, deletedRanges });
  const picks = clipEmojiPicks(seed.emojiPicks, utterances, clip.startSec);
  // selectCaptionEmojiPicks keeps at most CAPTION_EMOJI_LIMIT, so the replace never refuses.
  return replaceCaptionEmojis(seed.studioEdits, selectCaptionEmojiPicks(picks, words, DEFAULT_CAPTION_EMOJI_DENSITY)) ?? seed.studioEdits;
}

/** One canonical Editor Document writer is shared by worker and durable selection. `utterances` is the
 * source transcript the clips were sliced from (the selection capsule's), or at least every utterance near
 * the clips (`utterancesNear`). `aiItems` holds the AI cleanup analysis of a clip by its place in `clips`;
 * any other clip gets Rule-based cleanup. */
export function buildDetectedClipRows(input: { projectId: string; workflowRunId: string; clips: DetectedClip[]; llmMeta: LlmMeta; seed: DetectedClipSeed;
  utterances: readonly TranscriptUtterance[]; aiItems?: ReadonlyMap<number, readonly AiCleanupItem[]> }) {
  const { projectId, workflowRunId, clips, llmMeta, seed, utterances } = input;
  const { cleanup } = seed;
  const pauseRanges = cleanup.settings.mode !== "off" && cleanup.pauseRanges ? decodePauseRanges(cleanup.pauseRanges) : null;
    return clips.map((clip, i) => {
      const emphasisWords = clipEmphasisWords(clip.emphasisWords ?? [], clip.transcriptSlice);
      const deletedRanges = clipCleanupCuts(cleanup, pauseRanges, utterances, { startSec: clip.startSec, endSec: clip.endSec }, input.aiItems?.get(i) ?? null);
      const source = { durationSec: seed.sourceDurationSec, wholeSource: seed.wholeSource };
      // Default scenes go in through the Editor Document action on the canonical document, so the
      // outro lands on the cut plan's end; a block that does not fit is skipped and the clip is kept.
      const document = insertDefaultSceneBlocks(canonicalizeDocument(
			{
				version: EDITOR_DOCUMENT_VERSION,
				clipStartSec: clip.startSec,
				clipEndSec: clip.endSec,
          captionPreset: seed.captionPreset,
          transcriptSlice: clip.transcriptSlice,
          studioEdits: clipStudioEdits(seed, clip, deletedRanges, utterances),
				brollUrl: null,
				deletedRanges,
				sceneBlocks: [],
				censorSegments: [],
				...(emphasisWords.length > 0 ? { emphasisWords } : {}),
			},
        source,
      ), seed.defaultScenes);
      const editorDocument = encodeClipEditorDocumentForStorage(document, source);
      return {
            projectId,
            workflowRunId,
            index: i,
            ...editorDocument,
            title: clip.title,
            hookText: clip.hookText,
            payoffText: clip.payoffText,
            reasoning: clip.reasoning,
            category: clip.category,
            platformFit: clip.platformFit,
            brollCues:
              clip.brollCues && clip.brollCues.length > 0
                ? (clip.brollCues as unknown as Prisma.InputJsonValue)
                : Prisma.JsonNull,
            viralityScore: clip.viralityScore,
            hookStrengthScore: clip.hookStrengthScore,
            emotionalIntensityScore: clip.emotionalIntensityScore,
            storyCompletenessScore: clip.storyCompletenessScore,
            pacingScore: clip.pacingScore,
            durationOptimalityScore: clip.durationOptimalityScore,
            tiktokScore: clip.tiktokScore,
            youtubeScore: clip.youtubeScore,
            instagramScore: clip.instagramScore,
            llmProvider: llmMeta.provider,
            llmModel: llmMeta.model,
            llmTokensUsed: llmMeta.totalTokensUsed,
          };
    }) satisfies Prisma.ClipCreateManyInput[];
}
