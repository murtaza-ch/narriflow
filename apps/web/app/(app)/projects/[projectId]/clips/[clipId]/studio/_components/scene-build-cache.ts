/**
 * One cache of Scene Style builds shared by the preview's hook (`useCaptionScene`) and readers outside the paint (a new
 * motion graphic's placement, `loadCaptionScene`). A build is synchronous and a heavy template on a long clip takes a
 * second or more, so the preview's build must be the one every reader uses: inputs with the same content key resolve to
 * one canonical input object, builds are cached per canonical input, and a reader whose input the preview has claimed
 * waits for the preview's build instead of making its own.
 */

export type SceneBuildResult<B> = { readonly status: "ready"; readonly built: B } | { readonly status: "pending"; readonly load: () => Promise<unknown> };

export interface SceneBuildCache<I extends object, B> {
  /** The canonical input of `input`'s content key (the first seen); `claim` marks it as built by the preview. */
  canonical(input: I, options?: { readonly claim?: boolean }): I;
  /** The build of a canonical input in one mode (`force`: measure with whatever faces have loaded), made once. */
  once(input: I, force: boolean): SceneBuildResult<B> | null;
  /** The preview's build of `input` is ready: readers waiting for it resume. */
  ready(input: I): void;
  /**
   * The ready build of `input`'s key: the preview's when it has one, else (when the preview has claimed the input) the
   * preview's once it is ready, waiting at most `waitMs`; else a build of its own, made only after `yieldToPaint` so the
   * caller's own update paints first.
   */
  load(input: I): Promise<B | null>;
}

export function createSceneBuildCache<I extends object, B>(options: {
  readonly build: (input: I, force: boolean) => SceneBuildResult<B> | null;
  readonly keyOf: (input: I) => string | null;
  readonly waitMs: number;
  readonly yieldToPaint: () => Promise<void>;
  /** Canonical inputs kept per key (the most recent). */
  readonly keep?: number;
}): SceneBuildCache<I, B> {
  const builds = new WeakMap<I, Map<boolean, SceneBuildResult<B> | null>>();
  const byKey = new Map<string, I>();
  const claimed = new WeakSet<I>();
  const waiters = new WeakMap<I, (() => void)[]>();
  const keep = options.keep ?? 8;

  const canonical = (input: I, claim?: { readonly claim?: boolean }): I => {
    const key = options.keyOf(input);
    let value = input;
    if (key !== null) {
      const known = byKey.get(key);
      if (known) value = known;
      else {
        byKey.set(key, input);
        if (byKey.size > keep) byKey.delete(byKey.keys().next().value!);
      }
    }
    if (claim?.claim) claimed.add(value);
    return value;
  };

  const once = (input: I, force: boolean): SceneBuildResult<B> | null => {
    let byMode = builds.get(input);
    if (!byMode) {
      byMode = new Map();
      builds.set(input, byMode);
    }
    if (!byMode.has(force)) byMode.set(force, options.build(input, force));
    return byMode.get(force) ?? null;
  };

  const readyOf = (input: I): B | null => {
    const byMode = builds.get(input);
    for (const force of [true, false]) {
      const result = byMode?.get(force);
      if (result?.status === "ready") return result.built;
    }
    return null;
  };

  const ready = (input: I) => {
    const list = waiters.get(input);
    waiters.delete(input);
    for (const resume of list ?? []) resume();
  };

  const load = async (requested: I): Promise<B | null> => {
    const input = canonical(requested);
    const known = readyOf(input);
    if (known) return known;
    if (claimed.has(input)) {
      await new Promise<void>((resolve) => {
        waiters.set(input, [...(waiters.get(input) ?? []), resolve]);
        setTimeout(resolve, options.waitMs);
      });
      const built = readyOf(input);
      if (built) return built;
    }
    await options.yieldToPaint();
    const first = once(input, false);
    if (!first) return null;
    if (first.status === "ready") return first.built;
    await first.load().catch(() => undefined);
    const forced = once(input, true);
    return forced?.status === "ready" ? forced.built : null;
  };

  return { canonical, once, ready, load };
}
