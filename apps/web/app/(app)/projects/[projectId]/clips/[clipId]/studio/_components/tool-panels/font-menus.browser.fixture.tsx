import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { BrandFontChoice } from "@/app/(app)/brand-kit/_components/brand-fonts";

/**
 * The caption and text font menus (plan 5.5) opened with real React and Chakra: the "Custom fonts" group of the Asset
 * Library's fonts, the built-in fonts, and the last row "Add fonts"; the locked behaviour; and the font list read again
 * when a menu opens or the window regains focus. Run by `font-menus-browser.test.ts` in its own process.
 */

const browser = new Window({ url: "http://localhost:3000/studio", width: 1280, height: 900 });

const upgrades: unknown[] = [];
const upgradeModule = await import("@/app/(app)/_components/upgrade");
mock.module("@/app/(app)/_components/upgrade", () => ({
  ...upgradeModule,
  useUpgrade: () => ({ openUpgrade: (prompt: unknown) => upgrades.push(prompt), currentTier: "creator", billingMode: "billing", canManageBilling: true }),
}));

class FakeFontFace {
  constructor(readonly family: string) {}
  load() {
    return Promise.resolve(this);
  }
}

function installBrowserGlobals() {
  Object.assign(globalThis, {
    window: browser,
    document: browser.document,
    navigator: browser.navigator,
    location: browser.location,
    HTMLElement: browser.HTMLElement,
    HTMLInputElement: browser.HTMLInputElement,
    HTMLAnchorElement: browser.HTMLAnchorElement,
    Element: browser.Element,
    Node: browser.Node,
    Event: browser.Event,
    MouseEvent: browser.MouseEvent,
    PointerEvent: browser.PointerEvent,
    KeyboardEvent: browser.KeyboardEvent,
    FocusEvent: browser.FocusEvent,
    MutationObserver: browser.MutationObserver,
    ResizeObserver: browser.ResizeObserver,
    FontFace: FakeFontFace,
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(browser.performance.now()), 0),
    cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
    getComputedStyle: browser.getComputedStyle.bind(browser),
    matchMedia: browser.matchMedia.bind(browser),
    CSS: browser.CSS,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(browser.document, "fonts", { configurable: true, value: { add() {}, delete() {} } });
}

const face = { name: "x", file: "", assName: "x", weight: 400, style: "normal", ascent: 0.9, descent: 0.2, capHeight: 0.7 };
const font = (n: number, family: string): BrandFontChoice => ({
  id: `40000000-0000-4000-8000-00000000000${n}`,
  family,
  style: "Regular",
  weight: 400,
  fingerprint: "a".repeat(64),
  accessUrl: `https://storage.test/${n}.ttf`,
  face: face as unknown as BrandFontChoice["face"],
});
const ZETA = font(1, "Zeta.ttf");
const ALPHA = font(2, "Alpha");
const NEW = font(3, "Newcomer");
const reference = (entry: BrandFontChoice) => ({ kind: "brand_font" as const, id: entry.id, fingerprint: entry.fingerprint });
const LOCKED = { requirement: "Custom fonts need the Pro plan.", upgrade: { tier: "pro" as const, headline: "Upgrade to use custom fonts" } };

let createRoot: typeof import("react-dom/client").createRoot;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let BrandFontsProvider: typeof import("@/app/(app)/brand-kit/_components/brand-fonts").BrandFontsProvider;
let CaptionFontMenu: typeof import("./caption-font-menu").CaptionFontMenu;
let TextFontMenu: typeof import("./text-style-controls").TextFontMenu;
let root: Root | null = null;

beforeAll(async () => {
  installBrowserGlobals();
  ({ createRoot } = await import("react-dom/client"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
  ({ BrandFontsProvider } = await import("@/app/(app)/brand-kit/_components/brand-fonts"));
  ({ CaptionFontMenu } = await import("./caption-font-menu"));
  ({ TextFontMenu } = await import("./text-style-controls"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  upgrades.length = 0;
});

afterAll(async () => {
  await browser.happyDOM.close();
});

async function settle(rounds = 5) {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await browser.happyDOM.waitUntilComplete();
    });
  }
}

interface Library {
  fonts: BrandFontChoice[];
  requirement?: string | null;
  upgrade?: typeof LOCKED.upgrade | null;
  refresh?: () => Promise<readonly BrandFontChoice[]>;
}

async function mount(library: Library, menu: ReactNode) {
  const container = browser.document.createElement("div") as unknown as HTMLElement;
  browser.document.body.appendChild(container as unknown as never);
  root = createRoot(container);
  await act(async () =>
    root?.render(
      <ChakraProvider value={system}>
        <BrandFontsProvider fonts={library.fonts} requirement={library.requirement ?? null} upgrade={library.upgrade ?? null} refresh={library.refresh}>
          {menu}
        </BrandFontsProvider>
      </ChakraProvider>,
    ),
  );
  await settle();
}

function clean(node: Element): string {
  const copy = node.cloneNode(true) as Element;
  for (const style of [...copy.querySelectorAll("style")]) style.remove();
  return (copy.textContent ?? "").trim();
}

const trigger = (label: string) =>
  ([...browser.document.querySelectorAll("button")] as unknown as HTMLElement[]).find((entry) => entry.getAttribute("aria-label")?.startsWith(label));

/** Opens the menu and answers its rows in order: group labels as `# label`, the empty line as `~ text`, items as text. */
async function open(label: string): Promise<string[]> {
  const button = trigger(label);
  if (!button) throw new Error(`No ${label} menu`);
  await act(async () => {
    button.focus();
    button.dispatchEvent(new browser.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event);
  });
  await settle(3);
  if (!menu()) {
    await act(async () => button.click());
    await settle(3);
  }
  const content = menu();
  if (!content) throw new Error("The menu did not open");
  const rows: string[] = [];
  const walk = (node: Element) => {
    for (const child of [...node.children] as unknown as Element[]) {
      const part = child.getAttribute("data-part");
      if (child.tagName === "STYLE") continue;
      if (part === "item-group-label") rows.push(`# ${clean(child)}`);
      else if (part === "item" || part === "radio-item" || child.getAttribute("role")?.startsWith("menuitem")) rows.push(clean(child));
      else if (child.tagName === "P" && child.children.length === 0) rows.push(`~ ${clean(child)}`);
      else walk(child);
    }
  };
  walk(content);
  return rows;
}

const menu = () => browser.document.querySelector('[role="menu"][data-state="open"]');
const addFontsRow = () =>
  ([...browser.document.querySelectorAll('[role="menu"][data-state="open"] [role^="menuitem"]')] as unknown as Element[]).find(
    (entry) => clean(entry) === "Add fonts",
  );

async function close() {
  await act(async () => {
    menu()?.dispatchEvent(new browser.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
  });
  await settle(3);
}

const captionMenu = (upload: BrandFontChoice | null = null) => (
  <CaptionFontMenu label="Text font" value={{ face: null, upload: upload ? reference(upload) : null }} templateFace="Inter Tight Bold" brand onChange={() => {}} />
);
const textMenu = (upload: BrandFontChoice | null = null) => (
  <TextFontMenu value={{ font: "Montserrat", fontAsset: upload ? reference(upload) : null }} onChange={() => {}} />
);

describe("the caption font menu", () => {
  test("starts with Custom fonts by family name, then the built-in fonts, and ends with Add fonts in a new tab", async () => {
    await mount({ fonts: [ZETA, ALPHA] }, captionMenu());
    const rows = await open("Text font");
    expect(rows.slice(0, 4)).toEqual(["# Custom fonts", "Alpha", "Zeta", "# Built-in fonts"]);
    expect(rows[4]).toContain("Inter Tight Bold");
    expect(rows.at(-1)).toBe("Add fonts");
    const add = addFontsRow();
    expect(add?.tagName).toBe("A");
    expect(add?.getAttribute("href")).toBe("/asset-library");
    expect(add?.getAttribute("target")).toBe("_blank");
  });

  test("with no library fonts and the entitlement, one muted line above Add fonts", async () => {
    await mount({ fonts: [] }, captionMenu());
    const rows = await open("Text font");
    expect(rows.slice(0, 3)).toEqual(["# Custom fonts", "~ No custom fonts yet", "# Built-in fonts"]);
    expect(rows.at(-1)).toBe("Add fonts");
  });

  test("without the entitlement it keeps only the font in use, selectable, and Add fonts opens the upgrade", async () => {
    await mount({ fonts: [ZETA, ALPHA], ...LOCKED }, captionMenu(ALPHA));
    const rows = await open("Text font");
    expect(rows.slice(0, 3)).toEqual(["# Custom fonts", "Alpha", "# Built-in fonts"]);
    expect(rows).not.toContain("~ No custom fonts yet");
    const add = addFontsRow();
    expect(add?.tagName).not.toBe("A");
    await act(async () => (add as HTMLElement).click());
    await settle(2);
    expect(upgrades).toEqual([LOCKED.upgrade]);
  });

  test("opening reads the library again: a font added elsewhere appears, a deleted one drops out", async () => {
    let library = [ZETA, ALPHA, NEW];
    const reads: number[] = [];
    const refresh = async () => {
      reads.push(Date.now());
      return library;
    };
    await mount({ fonts: [ZETA, ALPHA], refresh }, captionMenu());
    let rows = await open("Text font");
    expect(reads.length).toBe(1);
    await close();
    rows = await open("Text font");
    expect(rows.slice(0, 5)).toEqual(["# Custom fonts", "Alpha", "Newcomer", "Zeta", "# Built-in fonts"]);
    await close();

    // Deleted in the Asset library: it leaves the menu on the next open.
    library = [ALPHA, NEW];
    await act(async () => {
      browser.dispatchEvent(new browser.Event("focus") as unknown as Event);
    });
    await settle(3);
    expect(reads.length).toBeGreaterThanOrEqual(3);
    rows = await open("Text font");
    expect(rows.slice(0, 4)).toEqual(["# Custom fonts", "Alpha", "Newcomer", "# Built-in fonts"]);
  });
});

describe("the text font menu", () => {
  test("starts with Custom fonts, then the built-in families, and ends with Add fonts in a new tab", async () => {
    await mount({ fonts: [ZETA, ALPHA] }, textMenu());
    const rows = await open("Font");
    expect(rows.slice(0, 4)).toEqual(["# Custom fonts", "Alpha", "Zeta", "# Built-in fonts"]);
    expect(rows).toContain("Montserrat");
    expect(rows.at(-1)).toBe("Add fonts");
    expect(addFontsRow()?.getAttribute("href")).toBe("/asset-library");
    expect(addFontsRow()?.getAttribute("target")).toBe("_blank");
  });

  test("the empty line and the locked behaviour", async () => {
    await mount({ fonts: [] }, textMenu());
    expect((await open("Font")).slice(0, 2)).toEqual(["# Custom fonts", "~ No custom fonts yet"]);
    await act(async () => root?.unmount());
    root = null;
    browser.document.body.replaceChildren();

    await mount({ fonts: [ZETA, ALPHA], ...LOCKED }, textMenu(ZETA));
    const rows = await open("Font");
    expect(rows.slice(0, 3)).toEqual(["# Custom fonts", "Zeta", "# Built-in fonts"]);
    await act(async () => (addFontsRow() as HTMLElement).click());
    await settle(2);
    expect(upgrades).toEqual([LOCKED.upgrade]);
  });

  test("a Motion Graphic's families-only menu has no Custom fonts and no Add fonts", async () => {
    await mount({ fonts: [ZETA] }, <TextFontMenu familiesOnly label="Title font" value={{ font: "Montserrat", fontAsset: null }} onChange={() => {}} />);
    const rows = await open("Title font");
    expect(rows).not.toContain("# Custom fonts");
    expect(rows).not.toContain("Add fonts");
  });
});
