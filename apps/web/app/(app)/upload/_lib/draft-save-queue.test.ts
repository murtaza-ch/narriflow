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

  test("a stale tab never overwrites a newer save: its save is refused and nothing is sent again", async () => {
    const db = server();
    // Both tabs show version 1. Tab A turns Finishing off; tab B, still on, saves later.
    const tabA = createDraftSaveQueue(db.request, 1);
    const tabB = createDraftSaveQueue(db.request, 1);
    const a = tabA.save(draft("off"));
    await db.landNext();
    expect(await a).toEqual({ saved: true, version: 2 });
    const b = tabB.save(draft("on"));
    await db.landNext();
    expect(await b).toEqual({ saved: false, reason: "stale", version: 2 });
    await db.settle();
    expect(db.inFlight).toHaveLength(0);
    expect(db.state.draft?.finishing).toMatchObject({ state: "off" });
    // Until tab B adopts the server's draft, every save it makes is refused the same way.
    const again = tabB.save(draft("on"));
    await db.landNext();
    expect(await again).toEqual({ saved: false, reason: "stale", version: 2 });
    expect(db.state.draft?.finishing).toMatchObject({ state: "off" });
    // Once it shows version 2, its next change saves on top of it.
    tabB.adopt(2);
    const adopted = tabB.save(draft("on", 6));
    await db.landNext();
    expect(await adopted).toEqual({ saved: true, version: 3 });
  });

  test("saves waiting behind a stale one are answered stale too, not sent", async () => {
    const db = server(2);
    const queue = createDraftSaveQueue(db.request, 1);
    const first = queue.save(draft("on"));
    const waiting = queue.save(draft("off"));
    await db.landNext();
    expect(await first).toEqual({ saved: false, reason: "stale", version: 2 });
    expect(await waiting).toEqual({ saved: false, reason: "stale", version: 2 });
    await db.settle();
    expect(db.inFlight).toHaveLength(0);
    expect(db.state.draft).toBeNull();
  });

  test("after a lost response the next save is refused as stale, not sent over the draft it cannot see", async () => {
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
    expect(await retry).toEqual({ saved: false, reason: "stale", version: 2 });
    expect(db.state.draft?.finishing).toMatchObject({ state: "on" });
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

describe("Finalize waits for this tab's own saves", () => {
  test("idle answers once every save in flight or waiting has landed, with the version they reached", async () => {
    const db = server();
    const queue = createDraftSaveQueue(db.request, 1);
    void queue.save(draft("off"));
    void queue.save(draft("on", 4));
    let idle = false;
    const done = queue.idle().then(() => {
      idle = true;
    });
    await db.landNext();
    expect(idle).toBe(false);
    await db.landNext();
    await done;
    expect(queue.version()).toBe(3);
    // Nothing in flight: idle answers at once.
    await queue.idle();
  });

  test("idle answers after a failed save too, so Finalize is never held", async () => {
    let fail!: (error: Error) => void;
    const queue = createDraftSaveQueue(() => new Promise((_resolve, reject) => (fail = reject)), 1);
    const saved = queue.save(draft("off")).catch(() => "failed");
    const idle = queue.idle();
    await Promise.resolve();
    fail(new Error("network"));
    expect(await saved).toBe("failed");
    await idle;
  });
});
