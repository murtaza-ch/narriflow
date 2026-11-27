import { describe, expect, test } from "bun:test";
import { buildGenerationContext } from "../integration";
import { openUploadSessionSchema } from "../upload";
import { generationDraftSaveSchema, generationFinalizeSchema, linkCommitRequestSchema, rssImportRequestSchema } from "./ingest";

const ID = "00000000-0000-4000-8000-000000000001";
const context = buildGenerationContext({}, { topClips: 3, delivery: "propose_to_queue", queueAccountIds: [ID] });

describe("browser intake carries Finishing and nothing of Autopilot's", () => {
  const upload = {
    clientIdempotencyKey: ID,
    title: "Talk",
    source: { fileName: "talk.mp4", sizeBytes: 10, contentType: "video/mp4", browserFingerprint: "f" },
    brandProfileId: null,
    generationContext: context,
  };
  const rss = { rssUrl: "https://feed.example/rss.xml", episodeIds: ["ep-1"], commitToken: ID, contentPack: context.contentPack, languageCode: "en" };
  const on = { state: "on" as const, settings: context.finishing!, recipe: { id: ID, revision: 2 }, reviewRoundsOnlyInAutopilot: false };
  const configure = { contentPack: context.contentPack, languageCode: "en", finishing: on };

  test("file upload, manual RSS and Configure take Finishing", () => {
    expect(openUploadSessionSchema.parse(upload).generationContext?.finishing).toMatchObject({ topClips: 3, delivery: "propose_to_queue" });
    expect(rssImportRequestSchema.parse({ ...rss, finishing: context.finishing }).finishing).toMatchObject({ topClips: 3 });
    expect(generationFinalizeSchema.parse({ ...configure, expectedVersion: 2 }).finishing).toMatchObject({ state: "on", settings: { topClips: 3 } });
    expect(linkCommitRequestSchema.parse({ url: "https://youtu.be/dQw4w9WgXcQ", commitToken: ID, draft: configure }).draft.finishing?.recipe).toEqual({ id: ID, revision: 2 });
  });

  test("a Configure draft keeps the switch off with its settings, apart from having no Finishing", () => {
    const off = generationDraftSaveSchema.parse({ ...configure, finishing: { ...on, state: "off" }, expectedVersion: 3 });
    expect(off.finishing).toMatchObject({ state: "off", settings: { topClips: 3 } });
    expect(off.expectedVersion).toBe(3);
    expect(generationDraftSaveSchema.parse({ ...configure, finishing: null, expectedVersion: 1 }).finishing).toBeNull();
    // A save, and a finalize, names the draft version it was made against.
    expect(generationDraftSaveSchema.safeParse(configure).success).toBe(false);
    expect(generationFinalizeSchema.safeParse(configure).success).toBe(false);
    expect(generationFinalizeSchema.parse({ ...configure, expectedVersion: 4 }).expectedVersion).toBe(4);
    // Commit no longer takes loose draft fields beside the draft.
    expect(linkCommitRequestSchema.safeParse({ url: "https://youtu.be/dQw4w9WgXcQ", commitToken: ID, draft: configure, mode: "clip" }).success).toBe(false);
  });

  test("a browser request can't name an Autopilot rule or its authority", () => {
    for (const forged of [{ autopilotRuleId: ID }, { autopilotAuthority: {} }]) {
      expect(openUploadSessionSchema.safeParse({ ...upload, generationContext: { ...context, ...forged } }).success).toBe(false);
      expect(rssImportRequestSchema.safeParse({ ...rss, ...forged }).success).toBe(false);
      const finalize = { ...configure, expectedVersion: 1 };
      expect(generationFinalizeSchema.safeParse({ ...finalize, ...forged }).success).toBe(false);
      expect(generationFinalizeSchema.safeParse({ ...finalize, finishing: { ...on, ...forged } }).success).toBe(false);
      expect(generationFinalizeSchema.safeParse({ ...finalize, finishing: { ...on, settings: { ...context.finishing, ...forged } } }).success).toBe(false);
    }
  });
});
