import { describe, expect, test } from "bun:test";
import {
  BRAND_DEFAULT_CAPTION_PRESET_ID,
  buildGenerationContentPack,
  buildGenerationContext,
  buildRecipeGenerationContext,
  clipLengthFamilies,
  clipLengthPolicy,
  clipLengthRangesSchema,
  contentPackInputSchema,
  contentPackSchema,
  EXPLICIT_CLIP_LENGTH_RANGES,
  generateProjectRequestSchema,
  generationSettingsSchema,
  mcpGenerateClipsSchema,
  mcpSubmitVideoSchema,
  mcpUploadVideoSchema,
  OFFERED_CLIP_LENGTH_RANGES,
  openUploadSessionSchema,
  parseStoredContentPack,
  recipeInputSchema,
  recipeSnapshotSchema,
  recipeUpdateSchema,
  regenerateClipsRequestSchema,
  restApiSchemas,
} from ".";
import { driveCommitRequestSchema, generationDraftSaveSchema, generationFinalizeSchema, linkCommitRequestSchema, rssImportRequestSchema } from "./api/ingest";

const baseContentPack = {
  outputTypes: ["short_clip"],
  clipGenerationMode: "best",
  platformTargets: ["tiktok", "youtube_shorts", "instagram_reels"],
  toneConstraints: ["concise"],
  captionPreset: BRAND_DEFAULT_CAPTION_PRESET_ID,
  platformPlaybookVersion: "platform-playbook-v1",
  mode: "clip",
  autoHook: true,
  specificMoments: "",
  processingStartSec: null,
  processingEndSec: null,
};

describe("contentPackSchema", () => {
  test("no limit and Auto lengths are the defaults", () => {
    expect(contentPackSchema.parse(baseContentPack)).toMatchObject({ maxClips: null, clipLengthRanges: ["auto"] });
    expect(buildGenerationContentPack()).toMatchObject({ maxClips: null, clipLengthRanges: ["auto"] });
  });

  test("the limit is a whole number from 1 to 100, or null", () => {
    for (const maxClips of [1, 100, null]) expect(generationSettingsSchema.parse({ maxClips }).maxClips).toBe(maxClips);
    for (const maxClips of [0, 101, 2.5, "5"]) expect(generationSettingsSchema.safeParse({ maxClips }).success).toBe(false);
  });

  test("lengths are kept shortest first, so one choice has one stored form", () => {
    expect(clipLengthRangesSchema.parse(["90s_to_3m", "under_30s", "60_to_89s"])).toEqual(["under_30s", "60_to_89s", "90s_to_3m"]);
    expect(buildGenerationContentPack({ clipLengthRanges: ["60_to_89s", "30_to_59s"] })).toEqual(buildGenerationContentPack({ clipLengthRanges: ["30_to_59s", "60_to_89s"] }));
  });

  test("lengths are Auto alone or distinct ranges, never empty", () => {
    for (const ranges of [[], ["auto", "under_30s"], ["under_30s", "under_30s"], ["auto", "auto"], ["30_to_60s"]]) {
      expect(clipLengthRangesSchema.safeParse(ranges).success).toBe(false);
    }
    expect(clipLengthRangesSchema.parse([...EXPLICIT_CLIP_LENGTH_RANGES])).toEqual([...EXPLICIT_CLIP_LENGTH_RANGES]);
  });

  test("a client can send only the lengths on offer, while stored settings may hold any", () => {
    const input = (clipLengthRanges: unknown) => [
      generationSettingsSchema.safeParse({ clipLengthRanges }).success,
      contentPackInputSchema.safeParse({ ...buildGenerationContentPack(), clipLengthRanges }).success,
    ];
    expect(input([...OFFERED_CLIP_LENGTH_RANGES])).toEqual([true, true]);
    expect(input(["auto"])).toEqual([true, true]);
    for (const waiting of ["5_to_10m", "10_to_15m"] as const) {
      expect(input([waiting])).toEqual([false, false]);
      expect(input(["3_to_5m", waiting])).toEqual([false, false]);
      expect(contentPackSchema.parse({ ...baseContentPack, clipLengthRanges: [waiting] }).clipLengthRanges).toEqual([waiting]);
    }
  });

  test("generation settings refuse the removed fields instead of ignoring them", () => {
    for (const removed of [{ clipCountTarget: 5 }, { clipLengthPreset: "auto" }]) expect(generationSettingsSchema.safeParse(removed).success).toBe(false);
  });

  test("rejects processing windows whose end is not after start", () => {
    const parsed = contentPackSchema.safeParse({
      ...baseContentPack,
      processingStartSec: 10,
      processingEndSec: 10,
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((issue) => issue.path[0] === "processingEndSec")).toBe(true);
    }
  });
});

describe("clipLengthPolicy", () => {
  test("Auto targets 45 seconds, allows 25 to 180 and prefers 30 to 180", () => {
    expect(clipLengthPolicy(["auto"])).toEqual({ kind: "auto", targetSec: 45, minSec: 25, preferredMinSec: 30, preferredMaxSec: 180, maxSec: 180 });
  });

  test("a range ends before the next one starts, and only the longest includes its end", () => {
    expect(clipLengthPolicy(["under_30s"])).toEqual({ kind: "explicit", intervals: [{ startMs: 10_000, endMs: 30_000, endInclusive: false }] });
    expect(clipLengthPolicy(["90s_to_3m"])).toEqual({ kind: "explicit", intervals: [{ startMs: 90_000, endMs: 180_000, endInclusive: true }] });
  });

  test("neighbouring ranges merge and a gap keeps them apart", () => {
    expect(clipLengthPolicy(["30_to_59s", "60_to_89s"])).toEqual({ kind: "explicit", intervals: [{ startMs: 30_000, endMs: 90_000, endInclusive: false }] });
    expect(clipLengthPolicy(["under_30s", "60_to_89s", "90s_to_3m"])).toEqual({
      kind: "explicit",
      intervals: [{ startMs: 10_000, endMs: 30_000, endInclusive: false }, { startMs: 60_000, endMs: 180_000, endInclusive: true }],
    });
    expect(clipLengthPolicy(["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m"])).toEqual({ kind: "explicit", intervals: [{ startMs: 10_000, endMs: 180_000, endInclusive: true }] });
    expect(clipLengthPolicy(["3_to_5m", "10_to_15m"])).toEqual({
      kind: "explicit",
      intervals: [{ startMs: 180_000, endMs: 300_000, endInclusive: false }, { startMs: 600_000, endMs: 900_000, endInclusive: true }],
    });
    expect(clipLengthPolicy(["3_to_5m", "5_to_10m", "10_to_15m"])).toEqual({ kind: "explicit", intervals: [{ startMs: 180_000, endMs: 900_000, endInclusive: true }] });
  });

  test("the short and the long family never share a policy, so 90s to 3m and 3 to 5m can't merge", () => {
    expect(() => clipLengthPolicy(["90s_to_3m", "3_to_5m"])).toThrow("one family");
    expect(() => clipLengthPolicy(["auto", "3_to_5m"])).toThrow("one family");
  });
});

describe("clipLengthFamilies", () => {
  test("splits a choice into the families it uses, short first, and never returns an empty one", () => {
    expect(clipLengthFamilies(["auto"])).toEqual([{ family: "short", ranges: ["auto"] }]);
    expect(clipLengthFamilies(["under_30s", "90s_to_3m"])).toEqual([{ family: "short", ranges: ["under_30s", "90s_to_3m"] }]);
    expect(clipLengthFamilies(["3_to_5m", "10_to_15m"])).toEqual([{ family: "long", ranges: ["3_to_5m", "10_to_15m"] }]);
    expect(clipLengthFamilies(EXPLICIT_CLIP_LENGTH_RANGES)).toEqual([
      { family: "short", ranges: ["under_30s", "30_to_59s", "60_to_89s", "90s_to_3m"] },
      { family: "long", ranges: ["3_to_5m", "5_to_10m", "10_to_15m"] },
    ]);
    expect(clipLengthFamilies([])).toEqual([]);
  });
});

describe("parseStoredContentPack", () => {
  test("rejects obsolete free-form caption presets instead of changing settings", () => {
    const stored = {
      ...baseContentPack,
      captionPreset: '{"fontName":"Bebas Neue","primaryColor":"#FFFFFF"}',
    };

    expect(() => parseStoredContentPack(stored)).toThrow();
  });

  test("preserves a valid caption preset id", () => {
    const parsed = parseStoredContentPack({
      ...baseContentPack,
      captionPreset: "karaoke",
    });
    expect(parsed.captionPreset).toBe("karaoke");
  });

  test("projects every setting losslessly while excluding storage metadata", () => {
    const settings = contentPackSchema.parse({
      ...baseContentPack,
      maxClips: 7,
      clipLengthRanges: ["60_to_89s", "90s_to_3m"],
      defaultAspectRatio: "4:5",
      mode: "caption_only",
      autoHook: false,
      specificMoments: "Keep the closing answer",
      processingStartSec: 20,
      processingEndSec: 150,
    });
    const projected = parseStoredContentPack({
      ...settings, id: "pack-id", projectId: "project-id", draft: true,
      createdAt: new Date(),
    });
    expect(projected).toEqual(settings);
    expect(projected).toMatchObject({ maxClips: 7, clipLengthRanges: ["60_to_89s", "90s_to_3m"] });
    expect(parseStoredContentPack(projected)).toEqual(settings);
    expect(Object.keys(projected).sort()).toEqual(Object.keys(settings).sort());
  });

  test("rejects incomplete and contradictory stored settings", () => {
    expect(() => parseStoredContentPack({})).toThrow();
    expect(() => parseStoredContentPack({
      ...baseContentPack,
      processingStartSec: 50, processingEndSec: 20,
    })).toThrow();
  });
});

describe("addEmojis generation setting", () => {
  const WORKSPACE = "00000000-0000-4000-8000-0000000000c1";
  const KEY = "00000000-0000-4000-8000-0000000000f1";
  const PROJECT = "00000000-0000-4000-8000-0000000000a1";
  const FILE = { name: "a.mp4", sizeBytes: 10, contentType: "video/mp4" } as const;
  const SOURCE = { fileName: "a.mp4", sizeBytes: 10, contentType: "video/mp4", browserFingerprint: "f" } as const;
  const on = buildGenerationContentPack({ addEmojis: true });

  test("is off unless asked for, in a pack and in generation settings", () => {
    expect(contentPackSchema.parse({ ...baseContentPack }).addEmojis).toBe(false);
    expect(generationSettingsSchema.parse({}).addEmojis).toBe(false);
    expect(buildGenerationContentPack().addEmojis).toBe(false);
    expect(generationSettingsSchema.safeParse({ addEmojis: "yes" }).success).toBe(false);
  });

  test("a pack with addEmojis on round-trips through every schema that carries one", () => {
    expect(on.addEmojis).toBe(true);
    expect(contentPackSchema.parse(on)).toEqual(on);
    expect(parseStoredContentPack({ ...on, id: "row", draft: false, createdAt: new Date() })).toEqual(on);
    expect(generateProjectRequestSchema.parse({ contentPack: on }).contentPack.addEmojis).toBe(true);
    expect(generationFinalizeSchema.parse({ contentPack: on, languageCode: null, finishing: null, expectedVersion: 1 }).contentPack.addEmojis).toBe(true);
    expect(rssImportRequestSchema.parse({ rssUrl: "https://example.com/feed.xml", episodeIds: ["e1"], commitToken: KEY, contentPack: on, languageCode: null }).contentPack.addEmojis).toBe(true);
    expect(regenerateClipsRequestSchema.parse({ contentPack: on }).contentPack.addEmojis).toBe(true);
    expect(recipeInputSchema.parse({ name: "Show", contentPack: on }).contentPack.addEmojis).toBe(true);
    expect(recipeUpdateSchema.parse({ expectedRevision: 1, contentPack: on }).contentPack?.addEmojis).toBe(true);
    expect(openUploadSessionSchema.parse({ clientIdempotencyKey: KEY, title: "Upload", source: SOURCE, generationContext: { contentPack: on, languageCode: null } })
      .generationContext?.contentPack.addEmojis).toBe(true);
    expect(buildRecipeGenerationContext({ contentPack: on, languageCode: null, finishing: null }).contentPack.addEmojis).toBe(true);
  });

  test("a write from a client older than maxClips and clipLengthRanges is refused, never saved as Auto", () => {
    const { maxClips: _limit, clipLengthRanges: _ranges, ...rest } = on;
    const body = (contentPack: object) => [
      [generateProjectRequestSchema, { contentPack }],
      [generationFinalizeSchema, { contentPack, languageCode: null, finishing: null, expectedVersion: 1 }],
      [generationDraftSaveSchema, { contentPack, languageCode: null, finishing: null, expectedVersion: 1 }],
      [linkCommitRequestSchema, { url: "https://youtube.com/watch?v=abc", commitToken: KEY, draft: { contentPack, languageCode: null, finishing: null } }],
      [driveCommitRequestSchema, { fileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz012345", accessToken: "token", commitToken: KEY, draft: { contentPack, languageCode: null, finishing: null } }],
      [rssImportRequestSchema, { rssUrl: "https://example.com/feed.xml", episodeIds: ["e1"], commitToken: KEY, contentPack, languageCode: null }],
      [regenerateClipsRequestSchema, { contentPack }],
      [recipeInputSchema, { name: "Show", contentPack }],
      [recipeUpdateSchema, { expectedRevision: 1, contentPack }],
      [openUploadSessionSchema, { clientIdempotencyKey: KEY, title: "Upload", source: SOURCE, generationContext: { contentPack, languageCode: null } }],
    ] as const;
    for (const [schema, value] of body(on)) expect(schema.safeParse(value).success).toBe(true);
    for (const [schema, value] of body({ ...rest, clipLengthPreset: "120_to_180s" })) expect(schema.safeParse(value).success).toBe(false);
    // The lengths that wait for their own test are refused at every one of these doors too.
    for (const [schema, value] of body({ ...on, clipLengthRanges: ["3_to_5m"] })) expect(schema.safeParse(value).success).toBe(true);
    for (const waiting of ["5_to_10m", "10_to_15m"]) for (const [schema, value] of body({ ...on, clipLengthRanges: [waiting] })) expect(schema.safeParse(value).success).toBe(false);
  });

  test("REST and MCP generation settings carry it into the committed Content Pack", () => {
    const generation = { addEmojis: true };
    const rest = [
      restApiSchemas.submitVideoRequestSchema.parse({ url: "https://youtube.com/watch?v=abc", generation }).generation,
      restApiSchemas.openUploadRequestSchema.parse({ file: FILE, generation }).generation,
      restApiSchemas.generateClipsRequestSchema.parse({ generation }).generation,
    ];
    const base = { workspaceId: WORKSPACE, clientIdempotencyKey: KEY };
    const mcp = [
      mcpSubmitVideoSchema.parse({ ...base, url: "https://youtube.com/watch?v=abc", generation }).generation,
      mcpUploadVideoSchema.parse({ ...base, generation }).generation,
      mcpGenerateClipsSchema.parse({ ...base, projectId: PROJECT, generation }).generation,
    ];
    for (const settings of [...rest, ...mcp]) {
      expect(settings?.addEmojis).toBe(true);
      expect(buildGenerationContext(settings).contentPack.addEmojis).toBe(true);
    }
  });

  test("REST and MCP take 3 to 5 minutes and refuse the lengths that wait for their own test", () => {
    const base = { workspaceId: WORKSPACE, clientIdempotencyKey: KEY }, url = "https://youtube.com/watch?v=abc";
    const accepts = (clipLengthRanges: string[]) => [
      restApiSchemas.submitVideoRequestSchema.safeParse({ url, generation: { clipLengthRanges } }),
      restApiSchemas.openUploadRequestSchema.safeParse({ file: FILE, generation: { clipLengthRanges } }),
      restApiSchemas.generateClipsRequestSchema.safeParse({ generation: { clipLengthRanges } }),
      mcpSubmitVideoSchema.safeParse({ ...base, url, generation: { clipLengthRanges } }),
      mcpUploadVideoSchema.safeParse({ ...base, generation: { clipLengthRanges } }),
      mcpGenerateClipsSchema.safeParse({ ...base, projectId: PROJECT, generation: { clipLengthRanges } }),
    ].map(({ success }) => success);
    expect(accepts(["3_to_5m"])).toEqual(Array(6).fill(true));
    for (const waiting of ["5_to_10m", "10_to_15m"]) expect(accepts([waiting])).toEqual(Array(6).fill(false));
  });

  test("a Recipe stored before the setting existed reads with it off", () => {
    const { addEmojis: _, ...stored } = buildGenerationContentPack();
    expect("addEmojis" in stored).toBe(false);
    expect(recipeSnapshotSchema.parse({
      id: PROJECT, workspaceId: WORKSPACE, name: "Old", revision: 1, brandProfileId: null, languageCode: null, contentPack: stored, finishing: null, ruleCount: 0,
      createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
    }).contentPack.addEmojis).toBe(false);
    expect(buildRecipeGenerationContext({ contentPack: stored, languageCode: null, finishing: null }).contentPack.addEmojis).toBe(false);
    expect(parseStoredContentPack(stored).addEmojis).toBe(false);
  });
});
