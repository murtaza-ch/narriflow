import { describe, expect, test } from "bun:test";
import { buildGenerationContext } from "../integration";
import { openUploadSessionSchema } from "../upload";
import { generationSetupSchema, rssImportRequestSchema } from "./ingest";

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
  const configure = { contentPack: context.contentPack, languageCode: "en" };

  test("file upload, manual RSS and Configure take Finishing", () => {
    expect(openUploadSessionSchema.parse(upload).generationContext?.finishing).toMatchObject({ topClips: 3, delivery: "propose_to_queue" });
    expect(rssImportRequestSchema.parse({ ...rss, finishing: context.finishing }).finishing).toMatchObject({ topClips: 3 });
    expect(generationSetupSchema.parse({ ...configure, finishing: context.finishing }).finishing).toMatchObject({ topClips: 3 });
    // A draft whose Finishing was switched off clears it.
    expect(generationSetupSchema.parse({ ...configure, finishing: null }).finishing).toBeNull();
  });

  test("a browser request can't name an Autopilot rule or its authority", () => {
    for (const forged of [{ autopilotRuleId: ID }, { autopilotAuthority: {} }]) {
      expect(openUploadSessionSchema.safeParse({ ...upload, generationContext: { ...context, ...forged } }).success).toBe(false);
      expect(rssImportRequestSchema.safeParse({ ...rss, ...forged }).success).toBe(false);
      expect(generationSetupSchema.safeParse({ ...configure, ...forged }).success).toBe(false);
      expect(generationSetupSchema.safeParse({ ...configure, finishing: { ...context.finishing, ...forged } }).success).toBe(false);
    }
  });
});
