/**
 * One cache of Scene Style builds shared by the preview's hook (`useCaptionScene`) and readers outside the paint (a new
 * motion graphic's placement, `peekCaptionScene`). A build is synchronous and a heavy template on a long clip takes a
 * second or more, so the preview's build must be the one every reader uses: inputs with the same content key resolve to
 * one canonical input object, builds are cached per canonical input, and a reader only ever looks: it takes the preview's
 * ready build or nothing, and never builds a scene or waits for one.
 */

export type SceneBuildResult<B> = { readonly status: "ready"; readonly built: B } | { readonly status: "pending"; readonly load: () => Promise<unknown> };

export interface SceneBuildCache<I extends object, B> {
  /** The canonical input of `input`'s content key (the first seen). */
  canonical(input: I): I;
  /** The build of a canonical input in one mode (`force`: measure with whatever faces have loaded), made once. */
  once(input: I, force: boolean): SceneBuildResult<B> | null;
  /** The ready build of `input`'s key, if one has been made (by the preview); null otherwise. It never builds. */
  peek(input: I): B | null;
}

export function createSceneBuildCache<I extends object, B>(options: {
  readonly build: (input: I, force: boolean) => SceneBuildResult<B> | null;
  readonly keyOf: (input: I) => string | null;
  /** Canonical inputs kept per key (the most recent). */
  readonly keep?: number;
}): SceneBuildCache<I, B> {
  const builds = new WeakMap<I, Map<boolean, SceneBuildResult<B> | null>>();
  const byKey = new Map<string, I>();
  const keep = options.keep ?? 8;

  const canonical = (input: I): I => {
    const key = options.keyOf(input);
    if (key === null) return input;
    const known = byKey.get(key);
    if (known) return known;
    byKey.set(key, input);
    if (byKey.size > keep) byKey.delete(byKey.keys().next().value!);
    return input;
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

  const peek = (input: I): B | null => {
    const byMode = builds.get(canonical(input));
    for (const force of [true, false]) {
      const result = byMode?.get(force);
      if (result?.status === "ready") return result.built;
    }
    return null;
  };

  return { canonical, once, peek };
}
