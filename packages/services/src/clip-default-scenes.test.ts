import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, clipExportDurationSec, contentPackSchema, encodePauseRanges, type DefaultSceneBlocks, type SceneBlock, type TranscriptUtterance,
  type TranscriptWord } from "@narriflow/validators";
import { buildDetectedClipRows, prepareDetectedClipSeed, type DetectedClip } from "./clip-detection-persistence";
import { DEFAULT_INTRO_SCENE_BLOCK_ID, DEFAULT_OUTRO_SCENE_BLOCK_ID, resolveDefaultSceneBlocks } from "./clip-default-scenes";
import { encodeClipSelectionInput } from "./clip-selection-input";

const WORKSPACE = "00000000-0000-4000-8000-0000000000a1", PROFILE = "00000000-0000-4000-8000-0000000000b1";
const INTRO = "00000000-0000-4000-8000-0000000000c1", OUTRO = "00000000-0000-4000-8000-0000000000c2", ASSET = "00000000-0000-4000-8000-0000000000d1";
const hex = (character: string) => character.repeat(64);

function world(over: { tier?: string; brandProfileId?: string | null } = {}) {
  const templates = [
    { id: INTRO, profileId: PROFILE, role: "intro", name: "Intro", revision: 1, fingerprint: hex("1"), deletedAt: null as Date | null,
      definition: { schemaVersion: 1, durationSec: 2, content: { kind: "color", color: "#111827" }, motion: { entrance: "fade", exit: "none" } } },
    { id: OUTRO, profileId: PROFILE, role: "outro", name: "Outro", revision: 3, fingerprint: hex("2"), deletedAt: null as Date | null,
      definition: { schemaVersion: 1, durationSec: 3, content: { kind: "image", asset: { kind: "visual_asset", id: ASSET, fingerprint: hex("e") }, fit: "contain", backgroundColor: "#000000" },
        motion: { entrance: "none", exit: "fade" } } },
  ];
  const assets = [{ id: ASSET, fingerprint: hex("e"), kind: "image", workspaceId: WORKSPACE, deletedAt: null as Date | null }];
  const profile = { id: PROFILE, workspaceId: WORKSPACE, defaultIntroSceneTemplateId: INTRO as string | null, defaultOutroSceneTemplateId: OUTRO as string | null, deletedAt: null as Date | null };
  const reads: string[] = [];
  const db = {
    workspace: { findUnique: async () => { reads.push("workspace"); return { ownerUserId: "00000000-0000-4000-8000-0000000000e1", personalOwnerUserId: null, pricingTier: over.tier ?? "business" }; } },
    brandProfile: { findFirst: async ({ where }: { where: { id: string; workspaceId?: string } }) => {
      reads.push("profile");
      return where.id === profile.id && where.workspaceId === profile.workspaceId && !profile.deletedAt ? profile : null;
    } },
    sceneTemplate: { findFirst: async ({ where }: { where: { id: string; profileId: string; role: string } }) =>
      templates.find(template => template.id === where.id && template.profileId === where.profileId && template.role === where.role && !template.deletedAt) ?? null },
    visualAsset: { findFirst: async ({ where }: { where: { id: string; workspaceId?: string } }) =>
      assets.find(asset => asset.id === where.id && asset.workspaceId === where.workspaceId && !asset.deletedAt) ?? null },
    brandFont: { findFirst: async () => null },
  } as unknown as Parameters<typeof resolveDefaultSceneBlocks>[0];
  const project = { workspaceId: WORKSPACE, brandProfileId: over.brandProfileId === undefined ? PROFILE : over.brandProfileId };
  return { db, project, templates, assets, profile, reads, resolve: () => resolveDefaultSceneBlocks(db, project) };
}

describe("default scenes at selection preparation", () => {
  test("freezes the profile's intro and outro with stable ids and their template snapshots", async () => {
    const scenes = await world().resolve();
    expect(scenes.intro).toMatchObject({ id: DEFAULT_INTRO_SCENE_BLOCK_ID, anchorSec: 0, durationSec: 2, content: { kind: "color" },
      templateSnapshot: { templateId: INTRO, templateRevision: 1, fingerprint: hex("1"), name: "Intro" } });
    expect(scenes.outro).toMatchObject({ id: DEFAULT_OUTRO_SCENE_BLOCK_ID, anchorSec: 0, durationSec: 3, content: { kind: "image" },
      templateSnapshot: { templateId: OUTRO, templateRevision: 3 } });
  });

  test("a Workspace without brand.defaultScenes gets none and the profile is never read", async () => {
    const pro = world({ tier: "pro" });
    expect(await pro.resolve()).toEqual({ intro: null, outro: null });
    expect(pro.reads).toEqual(["workspace"]);
  });

  test("a Project without a Brand Profile gets none", async () => {
    const none = world({ brandProfileId: null });
    expect(await none.resolve()).toEqual({ intro: null, outro: null });
    expect(none.reads).toEqual([]);
  });

  test("a default whose media is unavailable or changed is skipped; the other is kept", async () => {
    const gone = world();
    gone.assets[0]!.deletedAt = new Date();
    expect(await gone.resolve()).toMatchObject({ intro: { id: DEFAULT_INTRO_SCENE_BLOCK_ID }, outro: null });
    const changed = world();
    changed.assets[0]!.fingerprint = hex("f");
    expect((await changed.resolve()).outro).toBeNull();
  });

  test("a default video whose selected range lies outside its asset is skipped; the other is kept", async () => {
    const outOfRange = world();
    outOfRange.templates[1]!.definition = { schemaVersion: 1, durationSec: 1,
      content: { kind: "video", asset: { kind: "visual_asset", id: ASSET, fingerprint: hex("e") }, sourceStartSec: 5, sourceEndSec: 6,
        fit: "cover", backgroundColor: "#000000", muted: false, volume: 100 },
      motion: { entrance: "none", exit: "none" } } as never;
    Object.assign(outOfRange.assets[0]!, { kind: "video", durationSec: 2 });
    expect(await outOfRange.resolve()).toMatchObject({ intro: { id: DEFAULT_INTRO_SCENE_BLOCK_ID }, outro: null });
    Object.assign(outOfRange.assets[0]!, { durationSec: 6 });
    expect((await outOfRange.resolve()).outro).toMatchObject({ id: DEFAULT_OUTRO_SCENE_BLOCK_ID, content: { kind: "video", sourceEndSec: 6 } });
  });

  test("a deleted template, a deleted profile or a role mismatch is skipped", async () => {
    const deleted = world();
    deleted.templates[0]!.deletedAt = new Date();
    expect((await deleted.resolve()).intro).toBeNull();
    const swapped = world();
    swapped.templates[0]!.role = "inline";
    expect((await swapped.resolve()).intro).toBeNull();
    const profileGone = world();
    profileGone.profile.deletedAt = new Date();
    expect(await profileGone.resolve()).toEqual({ intro: null, outro: null });
  });
});

function word(startSec: number, endSec: number, text: string): TranscriptWord {
  return { word: text, startSec, endSec, confidence: null };
}
// "So [2.5 s pause] um we go": the pause is quiet, so Remove silences cuts it.
const slice: TranscriptUtterance[] = [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 10, endSec: 30, text: "So um we go", confidence: null,
  words: [word(10, 11, "So"), word(13.5, 13.8, "um"), word(13.9, 15, "we"), word(15.1, 30, "go")] }];
const clip: DetectedClip = { startSec: 10, endSec: 30, title: "t", hookText: "h", payoffText: null, reasoning: "r", category: "story", platformFit: ["tiktok"],
  hookStrengthScore: 50, emotionalIntensityScore: 50, storyCompletenessScore: 50, pacingScore: 50, durationOptimalityScore: 50,
  viralityScore: 50, tiktokScore: 50, youtubeScore: 50, instagramScore: 50, transcriptSlice: slice };
const project = { brandSnapshot: null, brandProfileSnapshot: null, sourceDurationSeconds: 60 };

function seeded(defaultScenes: DefaultSceneBlocks, settings: Parameters<typeof buildGenerationContentPack>[0] = {}) {
  const seed = prepareDetectedClipSeed(project, buildGenerationContentPack(settings),
    { pauseRanges: encodePauseRanges([{ startSec: 10.9, endSec: 13.6 }]), audioEvents: null, languageCode: "en", defaultScenes });
  const [row] = buildDetectedClipRows({ projectId: "p", workflowRunId: "w", clips: [clip], seed, utterances: slice, llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 } });
  return { seed, row: row!, blocks: (row!.sceneBlocks as SceneBlock[]).map(block => [block.id, block.anchorSec]) };
}

describe("default scenes on new clips", () => {
  test("intro only, outro only and both", async () => {
    const { intro, outro } = await world().resolve();
    expect(seeded({ intro, outro: null }).blocks).toEqual([[DEFAULT_INTRO_SCENE_BLOCK_ID, 0]]);
    expect(seeded({ intro: null, outro }).blocks).toEqual([[DEFAULT_OUTRO_SCENE_BLOCK_ID, 20]]);
    expect(seeded({ intro, outro }).blocks).toEqual([[DEFAULT_INTRO_SCENE_BLOCK_ID, 0], [DEFAULT_OUTRO_SCENE_BLOCK_ID, 22]]);
  });

  test("with cleanup ranges the outro lands on the canonical post-cleanup end", async () => {
    const { intro, outro } = await world().resolve();
    const { row, blocks } = seeded({ intro, outro }, { speechCleanup: { mode: "rule", pauses: "balanced", fillers: [] } });
    expect((row.deletedRanges as unknown[]).length).toBeGreaterThan(0);
    const sourceSec = clipExportDurationSec({ startSec: row.startSec, endSec: row.endSec, deletedRanges: row.deletedRanges, sceneBlocks: [] });
    expect(sourceSec).toBeLessThan(20);
    expect(blocks).toEqual([[DEFAULT_INTRO_SCENE_BLOCK_ID, 0], [DEFAULT_OUTRO_SCENE_BLOCK_ID, sourceSec + 2]]);
  });

  test("caption-only (whole-source) clips get no default scenes", async () => {
    const scenes = await world().resolve();
    const { seed, blocks } = seeded(scenes, { mode: "caption_only" });
    expect(seed.defaultScenes).toEqual({ intro: null, outro: null });
    expect(blocks).toEqual([]);
  });

  test("a block that cannot fit the document is skipped and the clip is kept", async () => {
    const { outro } = await world().resolve();
    // A 118 s intro and the 3 s outro add 121 s; added scenes can total 120 s.
    const longIntro: SceneBlock = { id: DEFAULT_INTRO_SCENE_BLOCK_ID, schemaVersion: 1, anchorSec: 0, durationSec: 118,
      content: { kind: "video", asset: { kind: "visual_asset", id: ASSET, fingerprint: hex("e") }, sourceStartSec: 0, sourceEndSec: 118, fit: "cover", backgroundColor: "#000000", muted: true, volume: 100 },
      motion: { entrance: "none", exit: "none" }, templateSnapshot: null };
    expect(seeded({ intro: longIntro, outro }).blocks).toEqual([[DEFAULT_INTRO_SCENE_BLOCK_ID, 0]]);
    expect(seeded({ intro: null, outro }).blocks).toEqual([[DEFAULT_OUTRO_SCENE_BLOCK_ID, 20]]);
  });

  test("no defaults inserts nothing", () => {
    expect(seeded({ intro: null, outro: null }).blocks).toEqual([]);
  });
});

describe("the selection seed hash", () => {
  const parent = { id: "00000000-0000-4000-8000-000000000001", projectId: "00000000-0000-4000-8000-000000000002", generation: 1, deploymentEpoch: 1, inputHash: hex("a") };
  const contentPack = contentPackSchema.parse({ outputTypes: ["short_clip"], maxClips: 3, platformPlaybookVersion: "platform-playbook-v1" });
  const capsuleHash = async (defaultScenes: DefaultSceneBlocks) => (await encodeClipSelectionInput({ version: 8, parent,
    transcript: { id: "00000000-0000-4000-8000-000000000003", generation: 1, attemptId: null, contentHash: hex("b"), sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null },
    planning: { projectTitle: "t", contentPack, sourceDurationSec: 60, sourceProbeDurationSec: 60, utterances: [], fullText: "", speakerCount: 1, sourceLanguageCode: "en", audienceDataLine: null },
    editor: prepareDetectedClipSeed(project, contentPack, { pauseRanges: null, audioEvents: null, languageCode: "en", defaultScenes }),
    provider: { model: "gpt-6-luna", reasoningEffort: "medium", maxOutputTokens: 32000 }, systemPrompts: { short: { proposer: "s", editor: "e" } }, responseSchemaHash: hex("c"),
    editorPass: { provider: { model: "gpt-6.1-terra", reasoningEffort: "low" }, userTemplate: "t", responseSchemaHash: hex("d"), requestVersion: 2 } })).sha256;

  test("is stable across a retry and changes when a default changes", async () => {
    const current = world();
    const first = await capsuleHash(await current.resolve());
    expect(await capsuleHash(await current.resolve())).toBe(first);
    current.templates[1]!.revision = 4;
    current.templates[1]!.fingerprint = hex("3");
    const edited = await capsuleHash(await current.resolve());
    expect(edited).not.toBe(first);
    current.profile.defaultIntroSceneTemplateId = null;
    expect(await capsuleHash(await current.resolve())).not.toBe(edited);
  });
});
