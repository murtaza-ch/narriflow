import { describe, expect, test } from "bun:test";
import { createSceneBuildCache, type SceneBuildResult } from "./scene-build-cache";

/**
 * The preview's Scene Style build is the one a new motion graphic's placement reads (wave 2 re-reviews F1d, F1g): an
 * equivalent input never builds the scene again, a reader waits for a build the preview has claimed, and a reader
 * never builds one itself (a long clip's build blocks the page for seconds).
 */

type Input = { readonly key: string };

function harness(options: { readonly waitMs?: number; readonly pending?: boolean } = {}) {
  const calls: { key: string; force: boolean; input: Input }[] = [];
  let loads = 0;
  const cache = createSceneBuildCache<Input, { built: string; input: Input }>({
    build: (input, force): SceneBuildResult<{ built: string; input: Input }> => {
      calls.push({ key: input.key, force, input });
      if (options.pending && !force) return { status: "pending", load: async () => void loads++ };
      return { status: "ready", built: { built: `${input.key}:${force}`, input } };
    },
    keyOf: (input) => input.key,
    waitMs: options.waitMs ?? 1000,
  });
  return { cache, calls, loads: () => loads };
}

describe("shared Scene Style builds", () => {
  test("a reader with an equivalent input gets the preview's ready build: no second build", async () => {
    const { cache, calls } = harness();
    const preview = cache.canonical({ key: "a" }, { claim: true });
    const built = cache.once(preview, false);
    expect(calls).toHaveLength(1);
    const read = await cache.load({ key: "a" });
    expect(read).toBe(built?.status === "ready" ? built.built : null);
    expect(read?.input).toBe(preview);
    expect(calls).toHaveLength(1);
  });

  test("a reader waits for a build the preview has claimed but not finished, then uses it", async () => {
    const { cache, calls } = harness();
    const preview = cache.canonical({ key: "a" }, { claim: true });
    const reading = cache.load({ key: "a" });
    await Bun.sleep(1);
    expect(calls).toHaveLength(0);
    cache.once(preview, false);
    cache.ready(preview);
    expect((await reading)?.built).toBe("a:false");
    expect(calls).toHaveLength(1);
  });

  test("with no preview build, a reader goes without: it builds nothing", async () => {
    const { cache, calls, loads } = harness({ pending: true });
    expect(await cache.load({ key: "c" })).toBeNull();
    expect(calls).toHaveLength(0);
    expect(loads()).toBe(0);
    // The preview asking afterwards builds as usual.
    const preview = cache.canonical({ key: "c" }, { claim: true });
    expect(cache.once(preview, false)?.status).toBe("pending");
    expect(calls).toHaveLength(1);
  });

  test("a claimed build that never finishes is waited for at most `waitMs`, then the reader goes without", async () => {
    const { cache, calls } = harness({ waitMs: 10 });
    cache.canonical({ key: "d" }, { claim: true });
    expect(await cache.load({ key: "d" })).toBeNull();
    expect(calls).toHaveLength(0);
  });

  test("a claimed build still waiting for its faces is not ready: the reader waits for the preview's forced build", async () => {
    const { cache, calls } = harness({ pending: true });
    const preview = cache.canonical({ key: "e" }, { claim: true });
    cache.once(preview, false);
    const reading = cache.load({ key: "e" });
    await Bun.sleep(1);
    cache.once(preview, true);
    cache.ready(preview);
    expect((await reading)?.built).toBe("e:true");
    expect(calls.map((call) => call.force)).toEqual([false, true]);
  });
});
