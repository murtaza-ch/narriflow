import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import type { BrandFontChoice } from "./brand-fonts";

/**
 * A brand studio refetch returns a new fonts array with newly signed links. The provider used to build new FontFaces
 * for it, downloading the same files again. Faces are now held by font id and content fingerprint. Real React,
 * happy-dom; FontFace and document.fonts are fakes that record what is fetched.
 */

const win = new Window({ url: "http://localhost:3000/brand-kit/p1" });

/** Every FontFace built, i.e. every font file fetched; each settles by hand. */
const built: Array<{ family: string; source: string; settle: (outcome: "ok" | "missing") => void }> = [];
class FakeFontFace {
  private readonly loading: Promise<FakeFontFace>;
  private settleWith: (outcome: "ok" | "missing") => void = () => {};
  constructor(
    readonly family: string,
    source: string,
  ) {
    this.loading = new Promise((resolve, reject) => {
      this.settleWith = (outcome) => (outcome === "ok" ? resolve(this) : reject(new Error("NetworkError")));
    });
    built.push({ family, source, settle: (outcome) => this.settleWith(outcome) });
  }
  load() {
    return this.loading;
  }
}
const documentFonts = new Set<unknown>();

const GLOBALS = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  FontFace: FakeFontFace,
  IS_REACT_ACT_ENVIRONMENT: true,
} as Record<string, unknown>;
const saved = new Map<string, unknown>();

beforeAll(() => {
  for (const [key, value] of Object.entries(GLOBALS)) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
  Object.defineProperty(win.document, "fonts", { value: documentFonts, configurable: true });
});
afterEach(() => {
  built.length = 0;
  documentFonts.clear();
});
afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

const face = { weight: 400, style: "normal", ascent: 0.9, descent: 0.2 } as unknown as NonNullable<BrandFontChoice["face"]>;
const font = (id: string, accessUrl: string | null): BrandFontChoice => ({
  id,
  family: "Acme Sans",
  style: "Regular",
  weight: 400,
  fingerprint: `${id}fp`,
  accessUrl,
  face,
});

async function mountProvider() {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { BrandFontsProvider, useLoadedBrandFonts } = await import("./brand-fonts");
  let loaded: string[] = [];
  function Probe() {
    loaded = useLoadedBrandFonts().map((item) => item.id);
    return null;
  }
  const root = createRoot(win.document.createElement("div") as unknown as HTMLElement);
  const render = (fonts: BrandFontChoice[]) =>
    act(async () =>
      root.render(
        <BrandFontsProvider fonts={fonts}>
          <Probe />
        </BrandFontsProvider>,
      ),
    );
  return {
    act,
    render,
    loaded: () => loaded,
    unmount: async () => {
      await act(async () => root.unmount());
      // Released faces leave the document on the next task.
      await act(async () => Bun.sleep(5));
    },
  };
}

test("a refetch with a newly signed link for the same font downloads nothing", async () => {
  const view = await mountProvider();
  await view.render([font("f1", "https://r2.test/f1?sig=1")]);
  expect(built).toHaveLength(1);
  await view.act(async () => built[0]!.settle("ok"));
  expect(view.loaded()).toEqual(["f1"]);

  await view.render([font("f1", "https://r2.test/f1?sig=2")]);
  await view.act(async () => Bun.sleep(5));
  expect(built).toHaveLength(1);
  expect(view.loaded()).toEqual(["f1"]);
  expect(documentFonts.size).toBe(1);
  await view.unmount();
  expect(documentFonts.size).toBe(0);
});

test("a font whose link is withdrawn stops drawing and leaves the document", async () => {
  const view = await mountProvider();
  await view.render([font("f1", "https://r2.test/f1?sig=1")]);
  await view.act(async () => built[0]!.settle("ok"));
  await view.render([font("f1", null)]);
  await view.act(async () => Bun.sleep(5));
  expect(view.loaded()).toEqual([]);
  expect(documentFonts.size).toBe(0);
  await view.unmount();
});

test("a missing file is tried again only with a new link", async () => {
  const view = await mountProvider();
  await view.render([font("f2", "https://r2.test/f2?sig=1")]);
  await view.act(async () => built[0]!.settle("missing"));
  expect(view.loaded()).toEqual([]);
  await view.render([font("f2", "https://r2.test/f2?sig=1")]);
  expect(built).toHaveLength(1);

  await view.render([font("f2", "https://r2.test/f2?sig=2")]);
  expect(built).toHaveLength(2);
  expect(built[1]!.source).toContain("sig=2");
  await view.act(async () => built[1]!.settle("ok"));
  expect(view.loaded()).toEqual(["f2"]);
  await view.unmount();
});

test("a font learned by a later read keeps drawing after the library deletes it", async () => {
  // The Studio's bootstrap list stays frozen; a font added in another tab arrives only through a read. Once a document
  // uses it and it is deleted, the server keeps it resolvable for that document, so the preview must too.
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { BrandFontsProvider, useBrandFont, useBrandFontLibrary, useFontLibraryRefresh } = await import("./brand-fonts");
  const boot = font("f1", "https://r2.test/f1?sig=1");
  const added = font("f9", "https://r2.test/f9?sig=1");
  let library: BrandFontChoice[] = [boot, added];
  let refresh: () => void = () => {};
  let resolved: string | null = null;
  let pickable: string[] = [];
  function Probe() {
    refresh = useFontLibraryRefresh();
    resolved = useBrandFont({ kind: "brand_font", id: added.id, fingerprint: added.fingerprint })?.id ?? null;
    pickable = useBrandFontLibrary()
      .fonts.filter((item) => item.insertable !== false)
      .map((item) => item.id);
    return null;
  }
  const given = [boot];
  const root = createRoot(win.document.createElement("div") as unknown as HTMLElement);
  await act(async () =>
    root.render(
      <BrandFontsProvider fonts={given} refresh={async () => library}>
        <Probe />
      </BrandFontsProvider>,
    ),
  );
  // The menu opens: the read discovers the new font, and the document uses it once it has loaded.
  await act(async () => refresh());
  await act(async () => Bun.sleep(5));
  for (const entry of built) await act(async () => entry.settle("ok"));
  expect(resolved).toBe("f9");
  expect(pickable).toEqual(["f1", "f9"]);

  // Deleted in the library, then the window regains focus: the read no longer lists it.
  library = [boot];
  await act(async () => refresh());
  await act(async () => Bun.sleep(5));
  expect(resolved).toBe("f9");
  expect(pickable).toEqual(["f1"]);

  // A third read still keeps it (the provider remembers every font it learned, not only the last read).
  await act(async () => refresh());
  await act(async () => Bun.sleep(5));
  expect(resolved).toBe("f9");
  expect(pickable).toEqual(["f1"]);
  await act(async () => root.unmount());
  await act(async () => Bun.sleep(5));
});

test("a read renews signed links; a disabled menu never reads", async () => {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { BrandFontsProvider, useBrandFontLibrary, useFontLibraryRefresh } = await import("./brand-fonts");
  let reads = 0;
  let library: BrandFontChoice[] = [font("f1", "https://r2.test/f1?sig=1")];
  let refresh: () => void = () => {};
  let disabledRefresh: () => void = () => {};
  let seen: readonly BrandFontChoice[] = [];
  function Probe() {
    refresh = useFontLibraryRefresh();
    disabledRefresh = useFontLibraryRefresh(false);
    seen = useBrandFontLibrary().fonts;
    return null;
  }
  const given = [font("f1", "https://r2.test/f1?sig=1")];
  const root = createRoot(win.document.createElement("div") as unknown as HTMLElement);
  await act(async () =>
    root.render(
      <BrandFontsProvider
        fonts={given}
        refresh={async () => {
          reads += 1;
          return library;
        }}
      >
        <Probe />
      </BrandFontsProvider>,
    ),
  );
  // Every read is applied: a signed link expires, so a rotated link must reach the menus.
  await act(async () => refresh());
  await act(async () => Bun.sleep(5));
  expect(reads).toBe(1);
  library = [font("f1", "https://r2.test/f1?sig=2")];
  await act(async () => refresh());
  await act(async () => Bun.sleep(5));
  expect(reads).toBe(2);
  expect(seen.map((item) => item.accessUrl)).toEqual(["https://r2.test/f1?sig=2"]);

  // A menu that never lists custom fonts asks for nothing, on open or on window focus.
  const before = reads;
  disabledRefresh();
  await act(async () => Bun.sleep(5));
  expect(reads).toBe(before);
  await act(async () => root.unmount());
  await act(async () => Bun.sleep(5));
});
