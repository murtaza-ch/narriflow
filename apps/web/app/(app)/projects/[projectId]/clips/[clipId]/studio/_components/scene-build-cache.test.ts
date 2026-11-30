import { describe, expect, test } from "bun:test";
import { createSceneBuildCache, type SceneBuildResult } from "./scene-build-cache";

/**
 * The preview's Scene Style build is the one a new motion graphic's placement reads (wave 2 re-review F1d): an
 * equivalent input never builds the scene again, a reader waits for a build the preview has claimed, and a reader's
 * own build (only when the preview has none) happens after the next paint.
 */

type Input = { readonly key: string };

function harness(options: { readonly waitMs?: number; readonly pending?: boolean } = {}) {
  const calls: { key: string; force: boolean; input: Input }[] = [];
  const yields: string[] = [];
  let loads = 0;
  const cache = createSceneBuildCache<Input, { built: string; input: Input }>({
    build: (input, force): SceneBuildResult<{ built: string; input: Input }> => {
      calls.push({ key: input.key, force, input });
      if (options.pending && !force) return { status: "pending", load: async () => void loads++ };
      return { status: "ready", built: { built: `${input.key}:${force}`, input } };
    },
    keyOf: (input) => input.key,
    waitMs: options.waitMs ?? 1000,
    yieldToPaint: async () => {
      yields.push("yield");
    },
  });
  return { cache, calls, yields, loads: () => loads };
}

describe("shared Scene Style builds", () => {
  test("a reader with an equivalent input gets the preview's ready build: no second build, no yield", async () => {
    const { cache, calls, yields } = harness();
    const preview = cache.canonical({ key: "a" }, { claim: true });
    const built = cache.once(preview, false);
    expect(calls).toHaveLength(1);
    const read = await cache.load({ key: "a" });
    expect(read).toBe(built?.status === "ready" ? built.built : null);
    expect(read?.input).toBe(preview);
    expect(calls).toHaveLength(1);
    expect(yields).toEqual([]);
  });

  test("a reader waits for a build the preview has claimed but not finished, then uses it", async () => {
    const { cache, calls, yields } = harness();
    const preview = cache.canonical({ key: "a" }, { claim: true });
    const reading = cache.load({ key: "a" });
    await Bun.sleep(1);
    expect(calls).toHaveLength(0);
    cache.once(preview, false);
    cache.ready(preview);
    expect((await reading)?.built).toBe("a:false");
    expect(calls).toHaveLength(1);
    expect(yields).toEqual([]);
  });

  test("the preview asking after a reader built uses the reader's build", async () => {
    const { cache, calls } = harness();
    await cache.load({ key: "b" });
    const preview = cache.canonical({ key: "b" }, { claim: true });
    expect(cache.once(preview, false)?.status).toBe("ready");
    expect(calls).toHaveLength(1);
  });

  test("with no preview build, the reader builds its own after yielding to paint, waiting for faces first", async () => {
    const { cache, calls, yields, loads } = harness({ pending: true });
    const read = await cache.load({ key: "c" });
    expect(yields).toEqual(["yield"]);
    expect(loads()).toBe(1);
    expect(calls.map((call) => call.force)).toEqual([false, true]);
    expect(read?.built).toBe("c:true");
  });

  test("a claimed build that never finishes is waited for at most `waitMs`", async () => {
    const { cache, calls, yields } = harness({ waitMs: 10 });
    cache.canonical({ key: "d" }, { claim: true });
    const read = await cache.load({ key: "d" });
    expect(yields).toEqual(["yield"]);
    expect(calls).toHaveLength(1);
    expect(read?.built).toBe("d:false");
  });
});
