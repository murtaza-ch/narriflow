import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type DraftFinishing } from "@narriflow/validators";
import type { LinkResumeData } from "@narriflow/validators/api/ingest";
import { adoptedDraft, committedSetup } from "./configure-draft";
import { importGenerationContext } from "./upload-recipe-form";

const finishing: DraftFinishing = { state: "off", settings: finishingSettingsSchema.parse({ topClips: 3 }), recipe: null, reviewRoundsOnlyInAutopilot: false };

function serverDraft(overrides: Partial<LinkResumeData> = {}) {
  return {
    contentPack: buildGenerationContentPack({ clipCountTarget: 8, defaultAspectRatio: "16:9" }),
    languageCode: "es",
    finishing,
    draftVersion: 4,
    committed: null,
    ingestStatus: "ready",
    ...overrides,
  } satisfies Partial<LinkResumeData>;
}

describe("Configure opens from the server's draft", () => {
  test("a stale tab adopts the other tab's draft: its settings, switch and version, keeping the Recipe it applied", () => {
    const adopted = adoptedDraft(serverDraft(), { applied: null, brandProfileId: null });
    expect(importGenerationContext(adopted.form, { processingStartSec: null, processingEndSec: null })).toMatchObject({
      contentPack: { clipCountTarget: 8, defaultAspectRatio: "16:9" },
      languageCode: "es",
    });
    expect(adopted.finishing).toEqual(finishing);
    expect(adopted.version).toBe(4);
    expect(adopted.committed).toBeNull();
  });

  test("settings committed but not started open read-only with what was committed", () => {
    const draft = serverDraft({ committed: { finishing: "skipped" } });
    expect(committedSetup(draft)).toEqual({
      started: false,
      ingestStatus: "ready",
      committed: { contentPack: draft.contentPack, languageCode: "es", finishing },
      finishing: "skipped",
    });
    expect(adoptedDraft(draft, { applied: null, brandProfileId: null }).committed).toEqual(committedSetup(draft));
    expect(committedSetup(serverDraft())).toBeNull();
  });
});
