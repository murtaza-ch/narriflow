import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type GenerationDraftInput } from "@narriflow/validators";
import type { GenerationDraftSaveResult } from "@narriflow/validators/api/ingest";
import { createDraftSaveQueue } from "./draft-save-queue";

const settings = finishingSettingsSchema.parse({ topClips: 3 });
const draft = (state: "on" | "off", clipCountTarget = 10): GenerationDraftInput => ({
  contentPack: buildGenerationContentPack({ clipCountTarget }),
  languageCode: "en",
  finishing: { state, settings, recipe: null, reviewRoundsOnlyInAutopilot: false },
});

/**
 * The server's draft: it accepts a save made against its current version and
 * bumps it, refuses an older one, and refuses everything once committed. Each
 * request is held until the test releases it, in any order.
 */
function server(version = 1) {
  const state = { version, draft: null as GenerationDraftInput | null, committed: false };
  const inFlight: Array<{ draft: GenerationDraftInput; expected: number; release: () => void }> = [];
  const request = (body: GenerationDraftInput, expected: number) =>
    new Promise<GenerationDraftSaveResult>((resolve) => {
      inFlight.push({
        draft: body,
        expected,
        release: () => {
          if (state.committed) return resolve({ saved: false, reason: "closed" });
          if (expected !== state.version) return resolve({ saved: false, reason: "stale", version: state.version });
          state.version += 1;
          state.draft = body;
          resolve({ saved: true, version: state.version });
        },
      });
    });
  const settle = async () => {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  };
  /** Lands the oldest request still in flight. */
  async function landNext() {
    await settle();
    inFlight.shift()?.release();
    await settle();
  }
  return { state, request, inFlight, landNext, settle };
}

describe("Configure's draft saves", () => {
  test("a switch change made while the arrival save is in flight is sent after it, so the latest choice stays", async () => {
    const db = server();
    const queue = createDraftSaveQueue(db.request, 1);
    const first = queue.save(draft("on"));
    const second = queue.save(draft("off"));
    await db.settle();
    // One request at a time.
    expect(db.inFlight).toHaveLength(1);
    await db.landNext();
    await db.landNext();
    expect(await first).toEqual({ saved: true, version: 2 });
    expect(await second).toEqual({ saved: true, version: 3 });
    expect(db.state.draft?.finishing).toMatchObject({ state: "off" });
  });

  test("only the latest of several waiting saves is sent, and everyone waiting gets its result", async () => {
    const db = server();
    const queue = createDraftSaveQueue(db.request, 1);
    const inFlight = queue.save(draft("on", 3));
    const older = queue.save(draft("off", 4));
    const explicit = queue.save(draft("on", 5));
    await db.landNext();
    await db.landNext();
    expect(await inFlight).toEqual({ saved: true, version: 2 });
    expect(await older).toEqual({ saved: true, version: 3 });
    expect(await explicit).toEqual({ saved: true, version: 3 });
    expect(db.state.draft?.contentPack.clipCountTarget).toBe(5);
    expect(db.inFlight).toHaveLength(0);
  });

  test("after a lost response the next save is refused as stale and sent again on the newer version", async () => {
    const db = server();
    let lose = true;
    // The first answer never arrives, though the server applied it.
    const request = async (body: GenerationDraftInput, expected: number) => {
      const answer = db.request(body, expected);
      if (lose) {
        lose = false;
        await db.landNext();
        throw new Error("network");
      }
      return answer;
    };
    const queue = createDraftSaveQueue(request, 1);
    await expect(queue.save(draft("on"))).rejects.toThrow("network");
    const retry = queue.save(draft("off"));
    await db.landNext();
    await db.landNext();
    expect(await retry).toEqual({ saved: true, version: 3 });
    expect(db.state.draft?.finishing).toMatchObject({ state: "off" });
  });

  test("once the settings are committed a save says so and changes nothing", async () => {
    const db = server();
    db.state.committed = true;
    const queue = createDraftSaveQueue(db.request, 1);
    const save = queue.save(draft("off"));
    await db.landNext();
    expect(await save).toEqual({ saved: false, reason: "closed" });
    expect(db.state.draft).toBeNull();
  });
});
