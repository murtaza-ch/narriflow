import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";

/**
 * The brand's audio picker sent one library GET per keystroke. Its search now
 * waits for typing to pause (250 ms). Real React and React Query, happy-dom.
 */

const win = new Window({ url: "http://localhost:3000/brand-kit/p1" });
const GLOBALS = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
} as Record<string, unknown>;
const saved = new Map<string, unknown>();

beforeAll(() => {
  for (const [key, value] of Object.entries(GLOBALS)) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
});
afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

test("typing a search asks the library once, after typing pauses", async () => {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
  const { BrandApiContext } = await import("./brand-api");
  const { AUDIO_SEARCH_DEBOUNCE_MS, useAudioLibrary } = await import("./profile-audio-library");
  type BrandApiValue = import("./brand-api").BrandApiValue;

  const requested: Array<string | null> = [];
  const scopes: Array<string | undefined> = [];
  const api = {
    queries: {
      audioAssets: (filters: { kind: string; search?: string; offset?: number; scope?: string }) => ({
        queryKey: ["brand", "audio-assets", filters],
        queryFn: async () => {
          requested.push(filters.search ?? null);
          scopes.push(filters.scope);
          return { assets: [], nextOffset: null };
        },
      }),
    },
  } as unknown as BrandApiValue;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let shown = "";
  function Library({ search }: { search: string }) {
    shown = useAudioLibrary("music", search).query;
    return null;
  }
  const container = win.document.createElement("div") as unknown as HTMLElement;
  const root = createRoot(container);
  const render = (search: string) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <BrandApiContext.Provider value={api}>
            <Library search={search} />
          </BrandApiContext.Provider>
        </QueryClientProvider>,
      ),
    );

  await render("");
  expect(requested).toEqual([null]);
  for (const search of ["r", "ro", "roc", "rock "]) await render(search);
  expect(requested).toEqual([null]);
  expect(shown).toBe("");
  await act(async () => Bun.sleep(AUDIO_SEARCH_DEBOUNCE_MS + 50));
  expect(requested).toEqual([null, "rock"]);
  // The picker lists the curated library only, so Load more never pages through the Workspace's uploads.
  expect(scopes).toEqual(["curated", "curated"]);
  expect(shown).toBe("rock");
  await act(async () => root.unmount());
  queryClient.clear();
  // React Query delivers its last notifications on a timer; let them land before the window goes away.
  await act(async () => Bun.sleep(20));
});
