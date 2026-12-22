import { describe, expect, test } from "bun:test";
import { planClipComposition } from "@narriflow/composition-plan";
import { BRAND_DEFAULT_CAPTION_PRESET_ID, DEFAULT_LAYOUT_PREFERENCES, brandProfileSnapshotSchema, buildCaptionedVideoContentPack, buildCaptionedVideoSettings, buildGenerationContentPack, DEFAULT_CAPTION_PRESET, encodePauseRanges, normalizeTranscriptSliceForClip, type AiCleanupItem, type CaptionEmojiPick,
  type SpeechCleanupSettings, type TranscriptUtterance, type TranscriptWord } from "@narriflow/validators";
import { decodeClipEditorDocumentFromStorage } from "./clip-editor-document-codec";
import { buildDetectedClipRows, clipAiCleanup, prepareDetectedClipSeed, runDefaultCaptionPreset, type DetectedClip } from "./clip-detection-persistence";

function word(startSec: number, endSec: number, text: string): TranscriptWord {
  return { word: text, startSec, endSec, confidence: null };
}

// "So [2.5 s pause] um we go": a pause the audio confirms quiet, then a filler.
const slice: TranscriptUtterance[] = [{
  index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 10, endSec: 30, text: "So um we go", confidence: null,
  words: [word(10, 11, "So"), word(13.5, 13.8, "um"), word(13.9, 15, "we"), word(15.1, 30, "go")],
}];

function clip(): DetectedClip {
  return {
    startSec: 10, endSec: 30, title: "t", hookText: "h", payoffText: null, reasoning: "r", category: "story", platformFit: ["tiktok"],
    hookStrengthScore: 50, emotionalIntensityScore: 50, storyCompletenessScore: 50, pacingScore: 50, durationOptimalityScore: 50,
    viralityScore: 50, tiktokScore: 50, youtubeScore: 50, instagramScore: 50, transcriptSlice: slice,
  };
}

const project = { brandSnapshot: null, brandProfileSnapshot: null, sourceDurationSeconds: 60 };
const pauseRanges = encodePauseRanges([{ startSec: 10.9, endSec: 13.6 }]);

describe("generation framing", () => {
  test.each([
    { name: "caption-only upload", pack: buildGenerationContentPack({ mode: "caption_only" }), layouts: ["fit"] },
    { name: "captioned video Fit", pack: buildCaptionedVideoContentPack(buildCaptionedVideoSettings({ framing: "fit" })), layouts: ["fit"] },
    { name: "captioned video Fill", pack: buildCaptionedVideoContentPack(buildCaptionedVideoSettings({ framing: "fill" })), layouts: ["fill"] },
    { name: "AI clipping", pack: buildGenerationContentPack({ mode: "clip" }), layouts: DEFAULT_LAYOUT_PREFERENCES["9:16"].layouts },
  ])("$name starts with $layouts", ({ pack, layouts }) => {
    const seed = prepareDetectedClipSeed(project, pack, { pauseRanges: null, audioEvents: null, languageCode: "en" });
    const [row] = buildDetectedClipRows({ projectId: "p", workflowRunId: "w", clips: [clip()], seed, utterances: slice,
      llmMeta: { provider: "openai", model: pack.mode === "caption_only" ? "caption-only" : "m", totalTokensUsed: 0 } });
    const document = decodeClipEditorDocumentFromStorage(row!, { durationSec: 60, wholeSource: seed.wholeSource });
    expect(document.studioEdits.layout.preferences["9:16"].layouts).toEqual(layouts);
    expect(document.studioEdits.layout.scenes).toEqual([]);
    // Evidence arrives with the clip's preparation; until then the plan waits.
    const result = planClipComposition({
      document,
      source: { identity: "source:p", kind: "video", width: 1920, height: 1080 },
      evidence: { layout: null },
      assets: { backgroundImage: { state: "missing" } },
      targets: [{ id: "9:16", aspectRatio: "9:16", width: 1080, height: 1920 }],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    expect(result.status).toBe("pending");
    expect(result.plan.notices.map(notice => notice.code)).toEqual(["layout_analyzing"]);
  });
});

describe("brand kit layout", () => {
  const kitLayout = { ...DEFAULT_LAYOUT_PREFERENCES, "9:16": { layouts: ["fill", "split", "three"], fitCrop: "1:1" }, "16:9": { layouts: ["fit"], fitCrop: "4:3" } };
  const brandProfileSnapshot = brandProfileSnapshotSchema.parse({ version: 1, profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db", profileRevision: 3, name: "Kit",
    identity: {}, voice: {}, approvalRule: "none", style: null, audio: { music: [], sfx: [] }, layout: kitLayout });
  const layoutOf = (pack: ReturnType<typeof buildGenerationContentPack>, snapshot: unknown) => {
    const seed = prepareDetectedClipSeed({ ...project, brandProfileSnapshot: snapshot }, pack, { pauseRanges: null, audioEvents: null, languageCode: "en" });
    const [row] = buildDetectedClipRows({ projectId: "p", workflowRunId: "w", clips: [clip()], seed, utterances: slice,
      llmMeta: { provider: "openai", model: "m", totalTokensUsed: 0 } });
    return decodeClipEditorDocumentFromStorage(row!, { durationSec: 60, wholeSource: seed.wholeSource }).studioEdits.layout;
  };

  test("AI clipping copies the snapshot's layout preferences", () => {
    expect(layoutOf(buildGenerationContentPack({ mode: "clip" }), brandProfileSnapshot)).toEqual({ preferences: kitLayout, scenes: [] });
  });

  test("a profile snapshot frozen before kits had layouts, or no profile, gives the defaults", () => {
    const { layout: _none, ...older } = brandProfileSnapshot;
    expect(layoutOf(buildGenerationContentPack({ mode: "clip" }), older)).toEqual({ preferences: DEFAULT_LAYOUT_PREFERENCES, scenes: [] });
    expect(layoutOf(buildGenerationContentPack({ mode: "clip" }), null)).toEqual({ preferences: DEFAULT_LAYOUT_PREFERENCES, scenes: [] });
  });

  test("a caption-only generation keeps its framing over the kit", () => {
    expect(layoutOf(buildGenerationContentPack({ mode: "caption_only" }), brandProfileSnapshot).preferences["9:16"].layouts).toEqual(["fit"]);
  });
});

const PAUSES: SpeechCleanupSettings = { mode: "rule", pauses: "balanced", fillers: [] };
const AI_FILLERS: SpeechCleanupSettings = { mode: "ai", pauses: "off", fillers: "balanced", badTakes: false };
const AI_BOTH: SpeechCleanupSettings = { mode: "ai", pauses: "balanced", fillers: "balanced", badTakes: false };

function rows(speechCleanup: SpeechCleanupSettings | undefined, source: { pauseRanges: unknown; languageCode: string | null; audioEvents?: unknown } = { pauseRanges, languageCode: "en" },
  aiItems?: AiCleanupItem[]) {
  const seed = prepareDetectedClipSeed(project, buildGenerationContentPack(speechCleanup ? { speechCleanup } : {}), { audioEvents: null, ...source });
  return buildDetectedClipRows({ projectId: "p", workflowRunId: "w", clips: [clip()], seed, utterances: slice, llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 },
    ...(aiItems ? { aiItems: new Map([[0, aiItems]]) } : {}) });
}
const um: AiCleanupItem = { id: "a1", kind: "hesitation", fromWordId: 1, toWordId: 1, startSec: 13.5, endSec: 13.8, text: "um" };

describe("speech cleanup at generation", () => {
  test("no cleanup asked: clips start uncut", () => {
    expect(rows(undefined)[0]!.deletedRanges).toEqual([]);
    expect(rows({ mode: "off" })[0]!.deletedRanges).toEqual([]);
  });

  test("Rule-based pauses cut inside measured Pause Ranges only", () => {
    const [cut] = rows(PAUSES)[0]!.deletedRanges as Array<{ startSec: number; endSec: number }>;
    expect(cut!.startSec).toBeGreaterThan(11);
    expect(cut!.endSec).toBeLessThan(13.5);
    expect(cut!.endSec - cut!.startSec).toBeGreaterThan(2);
  });

  test("missing or invalid Pause Ranges cut no pauses, and word rules still apply", () => {
    for (const stored of [null, [1, 2, 3], "garbage"]) {
      expect(rows(PAUSES, { pauseRanges: stored, languageCode: "en" })[0]!.deletedRanges).toEqual([]);
      expect(rows(AI_BOTH, { pauseRanges: stored, languageCode: "en" })[0]!.deletedRanges).toEqual(rows(AI_FILLERS)[0]!.deletedRanges);
    }
    const [cut] = rows(AI_FILLERS)[0]!.deletedRanges as Array<{ startSec: number; endSec: number }>;
    expect(cut!.startSec).toBeLessThanOrEqual(13.5);
    expect(cut!.endSec).toBeGreaterThanOrEqual(13.8);
  });

  test("an AI clip without an analysis gets Rule-based cleanup in its language", () => {
    // Portuguese "um" is also a word, so the rules keep it.
    expect(rows(AI_FILLERS, { pauseRanges, languageCode: "pt" })[0]!.deletedRanges).toEqual([]);
  });

  test("an AI analysis cuts what the rules do not, and a stale item is not applied", () => {
    const [cut] = rows(AI_FILLERS, { pauseRanges, languageCode: "pt" }, [um])[0]!.deletedRanges as Array<{ startSec: number; endSec: number }>;
    expect(cut!.startSec).toBeLessThanOrEqual(13.5);
    expect(cut!.endSec).toBeGreaterThanOrEqual(13.8);
    expect(rows(AI_FILLERS, { pauseRanges, languageCode: "pt" }, [{ ...um, text: "uh" }])[0]!.deletedRanges).toEqual([]);
    // A valid analysis with nothing to remove keeps every word, and pauses still follow their level.
    expect(rows(AI_FILLERS, { pauseRanges, languageCode: "pt" }, [])[0]!.deletedRanges).toEqual([]);
    expect(rows(AI_BOTH, { pauseRanges, languageCode: "pt" }, [])[0]!.deletedRanges).toEqual(rows(PAUSES)[0]!.deletedRanges);
  });

  test("an audio event keeps its audio", () => {
    const laugh = [{ startSec: 11.5, endSec: 12.5, label: "laughter" }];
    const cuts = rows(PAUSES, { pauseRanges, languageCode: "en", audioEvents: laugh })[0]!.deletedRanges as Array<{ startSec: number; endSec: number }>;
    for (const cut of cuts) expect(cut.endSec <= 11.25 || cut.startSec >= 12.75).toBe(true);
  });
});

describe("Clip Emphasis Words at generation", () => {
  const build = (emphasisWords: string[] | undefined) => {
    const seed = prepareDetectedClipSeed(project, buildGenerationContentPack({}), { pauseRanges, audioEvents: null, languageCode: "en" });
    return buildDetectedClipRows({ projectId: "p", workflowRunId: "w", clips: [{ ...clip(), ...(emphasisWords ? { emphasisWords } : {}) }], seed, utterances: slice,
      llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 } })[0]!;
  };

  test("keeps the words found in the clip's transcript and drops the rest", () => {
    expect(build(["GO", "we go", "rocket", "so we go"]).emphasisWords).toEqual(["GO", "we go"]);
  });

  test("no words, or only invented ones, leave the column empty", () => {
    expect("emphasisWords" in build(undefined)).toBe(false);
    expect("emphasisWords" in build(["rocket"])).toBe(false);
  });
});

describe("Caption Emojis at generation", () => {
  const pick = (key: string, id: string, strength: number): CaptionEmojiPick => ({ key, ref: { id }, strength });
  // So (10) um (13.5) we (13.9) go (15.1), plus a pick on a word outside the clip.
  const picks = [pick("10000", "waving-hand", 2), pick("13500", "thinking", 3), pick("13900", "people-hugging", 3), pick("15100", "rocket", 2), pick("50000", "flame", 3)];
  const build = (settings: { addEmojis?: boolean; speechCleanup?: SpeechCleanupSettings }, emojiPicks: CaptionEmojiPick[] | null, brandEmojis = false) => {
    const brand = { ...project, brandSnapshot: { captionPreset: { ...DEFAULT_CAPTION_PRESET, emojis: brandEmojis } } };
    const seed = prepareDetectedClipSeed(brand, buildGenerationContentPack(settings), { pauseRanges: null, audioEvents: null, languageCode: "en", emojiPicks });
    const [row] = buildDetectedClipRows({ projectId: "p", workflowRunId: "w", clips: [clip()], seed, utterances: slice, llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 } });
    return decodeClipEditorDocumentFromStorage(row!, { durationSec: 60, wholeSource: false });
  };

  test("keeps picks on the clip's kept words at balanced density", () => {
    // "um" is cut and the pick outside the clip has no word; "go" is 1.2 s after "we" in edited time.
    const document = build({ addEmojis: true, speechCleanup: AI_FILLERS }, picks);
    expect(document.studioEdits.captionEmojis).toEqual({ "10000": { id: "waving-hand" }, "13900": { id: "people-hugging" } });
    // Balanced keeps every strength, a mood or point (1) too.
    expect(build({ addEmojis: true, speechCleanup: AI_FILLERS }, [pick("10000", "waving-hand", 1), ...picks.slice(1)]).studioEdits.captionEmojis)
      .toEqual({ "10000": { id: "waving-hand" }, "13900": { id: "people-hugging" } });
    expect(document.captionPreset.emojis).toBe(true);
  });

  test("a pick on the word that straddles the clip start is kept, though slicing moved that word's start", () => {
    // The source: "really" (9.4-9.7) ends before the clip; "So" (9.8-11) starts before it and is clamped to 10.
    const source: TranscriptUtterance[] = [{ ...slice[0]!, startSec: 9.4, text: "really So um we go", words: [word(9.4, 9.7, "really"), word(9.8, 11, "So"), ...slice[0]!.words.slice(1)] }];
    const sliced = normalizeTranscriptSliceForClip(source, 10, 30);
    expect(sliced[0]!.words[0]).toMatchObject({ word: "So", startSec: 10 });
    const seed = prepareDetectedClipSeed(project, buildGenerationContentPack({ addEmojis: true }), { pauseRanges: null, audioEvents: null, languageCode: "en",
      emojiPicks: [pick("9400", "fire", 3), pick("9800", "waving-hand", 3)] });
    const [row] = buildDetectedClipRows({ projectId: "p", workflowRunId: "w", clips: [{ ...clip(), transcriptSlice: sliced }], seed, utterances: source,
      llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 } });
    expect(decodeClipEditorDocumentFromStorage(row!, { durationSec: 60, wholeSource: false }).studioEdits.captionEmojis).toEqual({ "10000": { id: "waving-hand" } });
  });

  test("Add emojis alone decides the preset switch, whatever the brand style says", () => {
    expect(build({ addEmojis: false }, null, true).captionPreset.emojis).toBe(false);
    expect(build({ addEmojis: true }, null, false).captionPreset.emojis).toBe(true);
  });

  test("a clip added later to the run (library search) follows the run's Add emojis, not the brand style", () => {
    const brand = { captionPreset: { ...DEFAULT_CAPTION_PRESET, emojis: true } };
    expect(runDefaultCaptionPreset(brand, { captionPreset: BRAND_DEFAULT_CAPTION_PRESET_ID, addEmojis: false }).emojis).toBe(false);
    expect(runDefaultCaptionPreset(null, { captionPreset: BRAND_DEFAULT_CAPTION_PRESET_ID, addEmojis: true }).emojis).toBe(true);
    expect(runDefaultCaptionPreset(brand, null).emojis).toBe(false);
  });

  test("no picks (tagging off, failed or dropped from the capsule) leave the clip without emojis", () => {
    expect("captionEmojis" in build({ addEmojis: true }, null).studioEdits).toBe(false);
    expect("captionEmojis" in build({ addEmojis: true }, []).studioEdits).toBe(false);
    expect("captionEmojis" in build({ addEmojis: true }, [pick("50000", "flame", 3)]).studioEdits).toBe(false);
  });
});

test("a 15-minute clip of very fast Japanese, timed per character, is stored like any other", () => {
  const perMinute = 800, step = 60 / perMinute, durationSec = 15 * 60;
  const words = Array.from({ length: perMinute * 15 }, (_, index) => ({ word: "日", startSec: Number((index * step).toFixed(3)), endSec: Number(((index + 1) * step).toFixed(3)), confidence: 0.98 }));
  const fast: TranscriptUtterance[] = Array.from({ length: words.length / 40 }, (_, index) => {
    const line = words.slice(index * 40, (index + 1) * 40);
    return { index, speaker: 0, speakerLabel: "Speaker 1", startSec: line[0]!.startSec, endSec: line.at(-1)!.endSec, text: line.map((item) => item.word).join(""), confidence: null, words: line };
  });
  const source = { ...project, sourceDurationSeconds: durationSec };
  const seed = prepareDetectedClipSeed(source, buildGenerationContentPack({ mode: "clip" }), { pauseRanges: null, audioEvents: null, languageCode: "ja" });
  const [row] = buildDetectedClipRows({ projectId: "p", workflowRunId: "w", clips: [{ ...clip(), startSec: 0, endSec: durationSec, transcriptSlice: fast }], seed, utterances: fast,
    llmMeta: { provider: "openai", model: "m", totalTokensUsed: 0 } });
  const document = decodeClipEditorDocumentFromStorage(row!, { durationSec, wholeSource: false });
  expect(document.transcriptSlice.flatMap((line) => line.words)).toHaveLength(words.length);
});

describe("what an AI cleanup charge pays for", () => {
  const w = (text: string, startSec: number, endSec: number) => word(startSec, endSec, text);
  // A 10 s clip whose 2.9 s "um" sits between two quiet gaps.
  const utterances: TranscriptUtterance[] = [{ index: 0, speaker: 0, speakerLabel: "S1", startSec: 0, endSec: 9.5, text: "x", confidence: null,
    words: [w("So", 0, 0.5), w("um", 0.8, 3.7), w("we", 4.6, 5), w("go", 5.1, 5.5), w("there", 5.6, 6), w("now", 6.1, 6.5), w("ok", 9, 9.5)] }];
  const window = { startSec: 0, endSec: 10 };
  const um: AiCleanupItem = { id: "ai:1-1", kind: "hesitation", fromWordId: 1, toWordId: 1, startSec: 0.8, endSec: 3.7, text: "um" };
  const cleanup = (settings: SpeechCleanupSettings, pauseRanges: Array<{ startSec: number; endSec: number }> | null = null) =>
    ({ settings, pauseRanges: pauseRanges && encodePauseRanges(pauseRanges), audioEvents: [], languageCode: "en" });
  const balanced: SpeechCleanupSettings = { mode: "ai", pauses: "off", fillers: "balanced", badTakes: false };

  test("the clip's AI cuts at the run's settings, and none when the settings apply no item", () => {
    // A 1 s "um", well inside the limit.
    const short: TranscriptUtterance[] = [{ ...utterances[0]!, words: [w("So", 0, 0.5), w("um", 0.8, 1.8), ...utterances[0]!.words.slice(2)] }];
    const item = { ...um, endSec: 1.8 };
    const applied = clipAiCleanup(cleanup(balanced), short, window, [item]);
    expect(applied.overLimit).toBe(false);
    expect(applied.cuts.length).toBeGreaterThan(0);
    expect(applied.cuts.every((cut) => cut.startSec <= 0.8 && cut.endSec >= 1.8 && cut.endSec <= 4.6)).toBe(true);
    expect(clipAiCleanup(cleanup({ ...balanced, fillers: "off", badTakes: true }), short, window, [item])).toEqual({ cuts: [], overLimit: false });
  });

  test("AI cuts that measured gaps extend past 30% of the clip are over the limit, and cut nothing", () => {
    expect(clipAiCleanup(cleanup(balanced, [{ startSec: 0.5, endSec: 0.8 }, { startSec: 3.7, endSec: 4.6 }]), utterances, window, [um])).toEqual({ cuts: [], overLimit: true });
  });
});
