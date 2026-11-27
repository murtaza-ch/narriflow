import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type DraftFinishing } from "@narriflow/validators";
import type { LinkResumeData } from "@narriflow/validators/api/ingest";
import { adoptedDraft, committedSetup, createServerDraftReads } from "./configure-draft";
import { createDraftSaveQueue } from "./draft-save-queue";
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

describe("which server draft a tab adopts", () => {
  // Answers every save against the version it names: v1 → v2, and so on.
  const accept = async (_draft: unknown, expected: number) => ({ saved: true as const, version: expected + 1 });

  test("a delayed older read never undoes a save made after the newer one", async () => {
    const queue = createDraftSaveQueue(accept, 1);
    const reads = createServerDraftReads(queue.version);
    // Two stale saves each read the server's draft, version 2 with Finishing off.
    const first = reads.begin();
    const second = reads.begin();
    // The later read lands first and is adopted; the person turns Finishing back on, saved as version 3.
    expect(second(2)).toBe(true);
    queue.adopt(2);
    expect(await queue.save({ contentPack: buildGenerationContentPack(), languageCode: "en", finishing: null })).toEqual({ saved: true, version: 3 });
    // The delayed version 2 read is not adopted.
    expect(first(2)).toBe(false);
  });

  test("only the latest read may adopt, even when an earlier one lands first", () => {
    const reads = createServerDraftReads(() => 1);
    const first = reads.begin();
    const second = reads.begin();
    expect(first(2)).toBe(false);
    expect(second(2)).toBe(true);
  });

  test("a draft no newer than the tab's is never adopted", () => {
    let known = 3;
    const reads = createServerDraftReads(() => known);
    expect(reads.begin()(3)).toBe(false);
    expect(reads.begin()(2)).toBe(false);
    known = 1;
    expect(reads.begin()(2)).toBe(true);
  });
});
