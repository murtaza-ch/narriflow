import { describe, expect, test } from "bun:test";
import { createSceneBuildCache, type SceneBuildResult } from "./scene-build-cache";

/**
 * The preview's Scene Style build is the one a new motion graphic's placement reads (wave 2 re-reviews F1d, F1g): an
 * equivalent input finds it by identity, and a reader never builds a scene or waits for one.
 */

type Input = { readonly key: string };

function harness(options: { readonly pending?: boolean } = {}) {
  const calls: { key: string; force: boolean; input: Input }[] = [];
  const cache = createSceneBuildCache<Input, { built: string; input: Input }>({
    build: (input, force): SceneBuildResult<{ built: string; input: Input }> => {
      calls.push({ key: input.key, force, input });
      if (options.pending && !force) return { status: "pending", load: async () => undefined };
      return { status: "ready", built: { built: `${input.key}:${force}`, input } };
    },
    keyOf: (input) => input.key,
  });
  return { cache, calls };
}

describe("shared Scene Style builds", () => {
  test("a reader with an equivalent input gets the preview's ready build: no second build", () => {
    const { cache, calls } = harness();
    const preview = cache.canonical({ key: "a" });
    const built = cache.once(preview, false);
    const read = cache.peek({ key: "a" });
    expect(read).toBe(built?.status === "ready" ? built.built : null);
    expect(read?.input).toBe(preview);
    expect(calls).toHaveLength(1);
  });

  test("with no preview build, a reader gets nothing and builds nothing", () => {
    const { cache, calls } = harness();
    expect(cache.peek({ key: "b" })).toBeNull();
    expect(calls).toHaveLength(0);
    // The preview asking afterwards builds as usual, on the same canonical input.
    const preview = cache.canonical({ key: "b" });
    expect(cache.once(preview, false)?.status).toBe("ready");
    expect(calls).toHaveLength(1);
  });

  test("a preview build still waiting for its faces is not ready to read; its forced build is", () => {
    const { cache, calls } = harness({ pending: true });
    const preview = cache.canonical({ key: "c" });
    cache.once(preview, false);
    expect(cache.peek({ key: "c" })).toBeNull();
    cache.once(preview, true);
    expect(cache.peek({ key: "c" })?.built).toBe("c:true");
    expect(calls.map((call) => call.force)).toEqual([false, true]);
  });
});
