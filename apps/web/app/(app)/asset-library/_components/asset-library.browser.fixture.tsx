import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { AssetUploadContextValue } from "@/lib/asset-upload/asset-upload-provider";
import type { ReadyListener, UploadItem } from "@/lib/asset-upload/upload-engine";

/**
 * The `/asset-library` page mounted with real React, Chakra, TanStack Query and the real API client, at 360 px
 * wide, against a fake transport. Run by `asset-library-browser.test.ts` in its own process.
 */

const browser = new Window({ url: "http://localhost:3000/asset-library", width: 360, height: 780 });

// --- Module seams ----------------------------------------------------------------------------------------------
const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...navigation,
  useSearchParams: () => new URLSearchParams(browser.location.search),
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, prefetch() {} }),
  usePathname: () => "/asset-library",
}));
const toasts: { type?: string; title?: string; description?: string }[] = [];
const toasterModule = await import("@narriflow/ui/components/toaster");
mock.module("@narriflow/ui/components/toaster", () => ({
  ...toasterModule,
  toaster: { ...toasterModule.toaster, create: (toast: (typeof toasts)[number]) => toasts.push(toast) },
}));
const upgrades: unknown[] = [];
const upgradeModule = await import("../../_components/upgrade");
mock.module("../../_components/upgrade", () => ({
  ...upgradeModule,
  useUpgrade: () => ({ openUpgrade: (prompt: unknown) => upgrades.push(prompt), currentTier: "pro", billingMode: "billing", canManageBilling: true }),
}));

// --- Fixtures ----------------------------------------------------------------------------------------------------
const MB = 1024 * 1024;
const GB = 1024 * MB;
const USER = "user_library";
const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Summary = {
  storage: { usedBytes: number; reservedBytes: number; limitBytes: number };
  fonts: { used: number; limit: number | null };
  requirement: { requiredTier: "pro" | "business" | null; message: string } | null;
  canManage: boolean;
};

function summary(overrides: Partial<Summary> = {}): Summary {
  return {
    storage: { usedBytes: 12.4 * GB, reservedBytes: 0, limitBytes: 100 * GB },
    fonts: { used: 1, limit: 3 },
    requirement: null,
    canManage: true,
    ...overrides,
  };
}

function mediaRow(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(n),
    kind: "image",
    animated: false,
    title: `file-${n}.png`,
    contentType: "image/png",
    sizeBytes: 3 * MB,
    width: 640,
    height: 360,
    durationSec: null,
    fingerprint: "f".repeat(64),
    thumbnailUrl: `https://cdn.test/thumb-${n}.webp`,
    createdAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}

function fontRow(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(n),
    family: `Family ${n}`,
    style: "Regular",
    weight: 400,
    format: "ttf",
    sizeBytes: 120 * 1024,
    fingerprint: "a".repeat(64),
    accessUrl: null,
    face: { name: `Family ${n}`, file: "x.ttf", assName: `Family ${n}`, weight: 400, style: "normal", ascent: 0.9, descent: 0.2, capHeight: 0.7 },
    replayed: false,
    createdAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}

type Handler = (request: { method: string; url: URL; body: unknown }) => unknown;

interface Server {
  summary: Summary | Error;
  fonts: ReturnType<typeof fontRow>[];
  /** Pages by tab; `Error` makes that page fail. */
  pages: Record<string, (ReturnType<typeof mediaRow>[] | Error)[]>;
  mediaUsage: Record<string, unknown>;
  fontUsage: Record<string, unknown>;
  /** Overrides for specific `METHOD /path` routes. */
  routes: Record<string, Handler>;
  calls: string[];
}

let server: Server;

function freshServer(): Server {
  return {
    summary: summary(),
    fonts: [],
    pages: { all: [[]], image: [[]], video: [[]], audio: [[]] },
    mediaUsage: {},
    fontUsage: {},
    routes: {},
    calls: [],
  };
}

const { ApiError } = await import("@narriflow/api-client");
const conflict = (code: string, details?: Record<string, unknown>) => new ApiError({ code, status: 409, message: code, ...(details ? { details } : {}) });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function answer(method: string, url: URL, body: unknown): Promise<Response> {
  const path = url.pathname.replace(/^\/api/, "");
  server.calls.push(`${method} ${path}${url.search}`);
  const route = server.routes[`${method} ${path}`];
  if (route) {
    const value = await route({ method, url, body });
    if (value instanceof Error) throw value;
    return value instanceof Response ? value : json(value);
  }
  if (method === "GET" && path === "/asset-library/summary") {
    if (server.summary instanceof Error) throw server.summary;
    return json(server.summary);
  }
  if (method === "GET" && path === "/brand-fonts") return json({ fonts: server.fonts });
  if (method === "GET" && path === "/asset-library/media") {
    const kind = url.searchParams.get("kind") ?? "all";
    const index = Number(url.searchParams.get("cursor") ?? "0");
    const pages = server.pages[kind] ?? [[]];
    const page = pages[index] ?? [];
    if (page instanceof Error) throw page;
    return json({ items: page, nextCursor: index + 1 < pages.length ? String(index + 1) : null });
  }
  let match = path.match(/^\/asset-library\/media\/([^/]+)$/);
  if (method === "GET" && match) {
    const id = match[1];
    const row = Object.values(server.pages)
      .flat()
      .flatMap((page) => (page instanceof Error ? [] : page))
      .find((entry) => entry.id === id);
    if (!row) throw new ApiError({ code: "asset_library_asset_not_found", status: 404, message: "File not found" });
    return json(row);
  }
  match = path.match(/^\/asset-library\/media\/([^/]+)\/usage$/);
  if (method === "GET" && match) return json(server.mediaUsage[match[1]!] ?? { clips: [], moreClips: 0, sceneTemplates: [], brandKits: [], exporting: false });
  match = path.match(/^\/asset-library\/fonts\/([^/]+)\/usage$/);
  if (method === "GET" && match) return json(server.fontUsage[match[1]!] ?? { brandKits: [], sceneTemplates: [], brandTemplates: [] });
  match = path.match(/^\/asset-library\/(media|fonts)\/([^/]+)\/access$/);
  if (method === "GET" && match) return json({ url: `https://files.test/${match[2]}?download=${url.searchParams.get("download") ?? "0"}`, expiresAt: "2026-12-07T11:00:00.000Z" });
  if (method === "DELETE" && /^\/asset-library\/media\/[^/]+$/.test(path)) return new Response(null, { status: 204 });
  if (method === "DELETE" && /^\/brand-fonts\/[^/]+$/.test(path)) return json({ ok: true });
  throw new Error(`Unexpected ${method} ${path}`);
}

const transport = {
  baseUrl: "https://api.test",
  scoped: () => ({
    baseUrl: "https://api.test",
    fetch: async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      return answer(method, url, body);
    },
  }),
};

// --- Browser globals ---------------------------------------------------------------------------------------------
const intersections: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
class FakeIntersectionObserver {
  constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    intersections.push(this.callback);
  }
  disconnect() {
    const index = intersections.indexOf(this.callback);
    if (index >= 0) intersections.splice(index, 1);
  }
  unobserve() {}
}
class FakeFontFace {
  constructor(public family: string, public source: string) {}
  load() {
    return server.routes.fontFails ? Promise.reject(new Error("bad font")) : Promise.resolve(this);
  }
}

function installBrowserGlobals() {
  Object.assign(globalThis, {
    window: browser,
    document: browser.document,
    navigator: browser.navigator,
    location: browser.location,
    history: browser.history,
    HTMLElement: browser.HTMLElement,
    HTMLInputElement: browser.HTMLInputElement,
    HTMLAnchorElement: browser.HTMLAnchorElement,
    HTMLSelectElement: browser.HTMLSelectElement,
    Element: browser.Element,
    Node: browser.Node,
    Event: browser.Event,
    MouseEvent: browser.MouseEvent,
    PointerEvent: browser.PointerEvent,
    KeyboardEvent: browser.KeyboardEvent,
    FocusEvent: browser.FocusEvent,
    DragEvent: browser.DragEvent ?? browser.Event,
    File: browser.File,
    MutationObserver: browser.MutationObserver,
    ResizeObserver: browser.ResizeObserver,
    IntersectionObserver: FakeIntersectionObserver,
    FontFace: FakeFontFace,
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(browser.performance.now()), 0),
    cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
    getComputedStyle: browser.getComputedStyle.bind(browser),
    CSS: browser.CSS,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(browser.document, "fonts", { configurable: true, value: { add() {}, delete() {} } });
}

let createRoot: typeof import("react-dom/client").createRoot;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let QueryClient: typeof import("@tanstack/react-query").QueryClient;
let QueryClientProvider: typeof import("@tanstack/react-query").QueryClientProvider;
let AssetUploadContext: typeof import("@/lib/asset-upload/asset-upload-provider").AssetUploadContext;
let AssetLibraryView: typeof import("./asset-library-view").AssetLibraryView;
let HIGHLIGHT_MS: number;
let root: Root | null = null;

beforeAll(async () => {
  installBrowserGlobals();
  ({ createRoot } = await import("react-dom/client"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  ({ AssetUploadContext } = await import("@/lib/asset-upload/asset-upload-provider"));
  ({ AssetLibraryView, HIGHLIGHT_MS } = await import("./asset-library-view"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  browser.history.replaceState(null, "", "/asset-library");
  toasts.length = 0;
  upgrades.length = 0;
  intersections.length = 0;
});

afterAll(async () => {
  await browser.happyDOM.close();
});

// --- Mounting ----------------------------------------------------------------------------------------------------
interface Mounted {
  container: HTMLElement;
  queryClient: InstanceType<typeof QueryClient>;
  added: { files: string[]; options: unknown }[];
  actions: string[];
  ready: ReadyListener[];
  setUploads(next: UploadItem[]): Promise<void>;
  remount(workspaceId: string): Promise<void>;
}

async function settle(rounds = 6) {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await browser.happyDOM.waitUntilComplete();
    });
  }
}

async function mount({ uploads = [] as UploadItem[] } = {}): Promise<Mounted> {
  const container = browser.document.createElement("div") as unknown as HTMLElement;
  browser.document.body.appendChild(container as unknown as never);
  root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const added: Mounted["added"] = [];
  const actions: string[] = [];
  const ready: ReadyListener[] = [];
  let current = uploads;
  let workspaceId = WS_A;
  const value = (): AssetUploadContextValue => ({
    uploads: current,
    addFiles: (files, options) => {
      added.push({ files: Array.from(files, (file) => file.name), options });
      return [];
    },
    cancel: (id) => actions.push(`cancel:${id}`),
    retry: (id) => actions.push(`retry:${id}`),
    checkAgain: (id) => actions.push(`check:${id}`),
    dismiss: (id) => actions.push(`dismiss:${id}`),
    onReady: (listener) => {
      ready.push(listener);
      return () => {
        const index = ready.indexOf(listener);
        if (index >= 0) ready.splice(index, 1);
      };
    },
    openUpgrade: (tier) => actions.push(`upgrade:${tier}`),
  });
  const render = () =>
    act(async () =>
      root?.render(
        <ChakraProvider value={system}>
          <QueryClientProvider client={queryClient}>
            <AssetUploadContext.Provider value={value()}>
              <AssetLibraryView
                key={workspaceId}
                api={{ transport: transport as never, queryClient, scope: { userId: USER, workspaceId } }}
              />
            </AssetUploadContext.Provider>
          </QueryClientProvider>
        </ChakraProvider>,
      ),
    );
  await render();
  await settle();
  return {
    container,
    queryClient,
    added,
    actions,
    ready,
    async setUploads(next) {
      current = next;
      await render();
      await settle(2);
    },
    async remount(next) {
      workspaceId = next;
      await render();
      await settle();
    },
  };
}

/** Visible text: Emotion's inline <style> tags are not text a person reads. */
function clean(node: Element | ParentNode): string {
  const copy = (node as unknown as HTMLElement).cloneNode(true) as HTMLElement;
  for (const style of [...copy.querySelectorAll("style")]) style.remove();
  return copy.textContent ?? "";
}
const text = (node: ParentNode = browser.document.body as unknown as ParentNode) => clean(node);
const buttons = () => [...browser.document.querySelectorAll("button")] as unknown as HTMLButtonElement[];
const button = (name: string) =>
  buttons().find((entry) => entry.getAttribute("aria-label") === name || clean(entry).trim() === name);
const section = (label: string) => browser.document.querySelector(`section[aria-label="${label}"]`) as unknown as HTMLElement;

async function click(target: Element | undefined | null) {
  if (!target) throw new Error("Nothing to click");
  await act(async () => {
    (target as HTMLElement).click();
  });
  await settle(3);
}

async function openMenu(name: string) {
  const trigger = button(`More actions for ${name}`);
  if (!trigger) throw new Error(`No menu for ${name}`);
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(new browser.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event);
  });
  await settle(3);
  if (!browser.document.querySelector('[role="menu"][data-state="open"]')) await click(trigger);
  return [...browser.document.querySelectorAll('[role="menu"][data-state="open"] [role="menuitem"]')] as unknown as HTMLElement[];
}

async function chooseMenuItem(name: string, item: "Download" | "Delete") {
  const items = await openMenu(name);
  const target = items.find((entry) => clean(entry).trim() === item);
  if (!target) throw new Error(`No ${item} in the menu of ${name}: ${items.map((entry) => clean(entry)).join(", ")}`);
  // The menu selects its highlighted item: point at it first, as a mouse does.
  await act(async () => {
    for (const type of ["pointermove", "pointerenter", "pointerover"]) {
      target.dispatchEvent(new browser.PointerEvent(type, { bubbles: true, pointerType: "mouse", clientX: 1, clientY: 1 }) as unknown as Event);
    }
  });
  await settle(1);
  await act(async () => {
    target.click();
  });
  await settle(4);
}

function fileOf(name: string, size = 1024, type = "") {
  return new browser.File(["x".repeat(Math.min(size, 16))], name, { type }) as unknown as File;
}

async function drop(target: Element, files: File[]) {
  const dataTransfer = { types: ["Files"], files, dropEffect: "none" };
  const event = new browser.Event("drop", { bubbles: true, cancelable: true }) as unknown as Event & { dataTransfer: unknown };
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  await act(async () => {
    target.dispatchEvent(event);
  });
  await settle(2);
  return event;
}

async function dragOver(target: Element) {
  const event = new browser.Event("dragenter", { bubbles: true, cancelable: true }) as unknown as Event;
  Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"], files: [] } });
  await act(async () => {
    target.dispatchEvent(event);
  });
}

function dialog() {
  return browser.document.querySelector('[role="alertdialog"], [role="dialog"]') as unknown as HTMLElement | null;
}

/** Nothing a closed dialog leaves behind: no body pointer-events or scroll lock, no aria-hidden or inert page. */
function expectPageNotInert() {
  const body = browser.document.body;
  expect(body.style.pointerEvents).not.toBe("none");
  expect(body.style.overflow).not.toBe("hidden");
  expect(body.hasAttribute("data-inert")).toBe(false);
  expect(body.querySelector("[inert]")).toBeNull();
  for (const child of [...body.children]) expect(child.getAttribute("aria-hidden")).not.toBe("true");
}

/** Every disabled control on the page names its reason in visible text (no greyed dead ends). */
function expectNoSilentDisabled() {
  for (const control of buttons().filter((entry) => entry.disabled || entry.getAttribute("aria-disabled") === "true")) {
    if (control.getAttribute("data-loading") !== null) continue;
    const reasonId = control.getAttribute("aria-describedby");
    const reason = reasonId ? browser.document.getElementById(reasonId) : null;
    expect({ control: clean(control), reason: reason ? clean(reason).trim() || null : null }).toEqual({ control: clean(control), reason: expect.any(String) });
  }
}

// --- Tests -------------------------------------------------------------------------------------------------------
describe("layout and empty states", () => {
  test("the five empty states keep the upload tile; the tab lives in the URL", async () => {
    server = freshServer();
    await mount();
    expect(browser.innerWidth).toBe(360);
    expect(text()).toContain("Asset library");
    expect(text()).toContain("No fonts yet");
    expect(text()).toContain("Upload a font to use it in captions, text and brand kits.");
    expect(text()).toContain("No media yet");
    expect(text()).toContain("Upload images, videos and audio to use in any clip.");
    // The upload tiles carry their name and formats in the label; the formats show as a tooltip, not text below.
    expect(button("Upload font. TTF, OTF or WOFF2, up to 20 MB.")).toBeDefined();
    expect(buttons().some((entry) => entry.getAttribute("aria-label")?.startsWith("Upload media. PNG, JPG"))).toBe(true);
    expect(text()).not.toContain("Upload font");
    expect(text()).not.toContain("Upload media");
    expect(text(section("Fonts"))).toContain("1/3");

    const tab = (label: string) => buttons().find((entry) => entry.getAttribute("role") === "tab" && clean(entry) === label);
    expect(tab("All")?.getAttribute("aria-selected")).toBe("true");
    await click(tab("Images"));
    expect(browser.location.search).toBe("?tab=images");
    expect(tab("Images")?.getAttribute("aria-selected")).toBe("true");
    expect(text()).toContain("No images yet");
    expect(text()).toContain("Upload a PNG, JPG, WebP, SVG or GIF.");
    expect(buttons().some((entry) => entry.getAttribute("aria-label")?.startsWith("Upload image. "))).toBe(true);
    const accept = (section("Media").querySelector('input[type="file"]') as HTMLInputElement).getAttribute("accept") ?? "";
    expect(accept).toContain(".svg");
    expect(accept).toContain(".gif");
    expect(accept).not.toContain(".mp4");
    expect(section("Media").querySelector('input[type="file"]')?.hasAttribute("multiple")).toBe(true);
    await click(tab("Videos"));
    expect(browser.location.search).toBe("?tab=videos");
    expect(text()).toContain("No videos yet");
    expect(text()).toContain("Upload an MP4 or MOV.");
    await click(tab("Audio"));
    expect(text()).toContain("No audio yet");
    expect(text()).toContain("Upload an MP3, WAV or M4A.");
    expect(server.calls).toContain("GET /asset-library/media?kind=audio&limit=48");
    await click(tab("All"));
    expect(browser.location.search).toBe("");
    expect((section("Fonts").querySelector('input[type="file"]') as HTMLInputElement).getAttribute("accept")).toContain(".woff2");
    expectNoSilentDisabled();
  });

  test("a tab in the URL opens on that tab", async () => {
    server = freshServer();
    browser.history.replaceState(null, "", "/asset-library?tab=videos");
    await mount();
    const selected = buttons().find((entry) => entry.getAttribute("role") === "tab" && entry.getAttribute("aria-selected") === "true");
    expect(selected ? clean(selected) : null).toBe("Videos");
    expect(server.calls).toContain("GET /asset-library/media?kind=video&limit=48");
  });

  test("the tab follows the URL when it changes on a mounted page (back, forward, a link)", async () => {
    server = freshServer();
    const page = await mount();
    const selected = () => {
      const tab = buttons().find((entry) => entry.getAttribute("role") === "tab" && entry.getAttribute("aria-selected") === "true");
      return tab ? clean(tab) : null;
    };
    expect(selected()).toBe("All");
    browser.history.replaceState(null, "", "/asset-library?tab=videos");
    await page.setUploads([]);
    expect(selected()).toBe("Videos");
    expect(text()).toContain("No videos yet");
    expect(server.calls).toContain("GET /asset-library/media?kind=video&limit=48");
    browser.history.replaceState(null, "", "/asset-library");
    await page.setUploads([]);
    expect(selected()).toBe("All");
    expect(text()).toContain("No media yet");
    // A click still moves the tab and the URL together.
    await click(buttons().find((entry) => entry.getAttribute("role") === "tab" && clean(entry) === "Audio"));
    expect(selected()).toBe("Audio");
    expect(browser.location.search).toBe("?tab=audio");
  });

  test("tiles: duration and GIF badges, the audio icon, names that keep the extension and never widen the tile", async () => {
    server = freshServer();
    const long = `${"a".repeat(200)}.mp4`;
    server.pages.all = [[
      mediaRow(1, { kind: "video", title: long, durationSec: 3723, contentType: "video/mp4" }),
      mediaRow(2, { animated: true, title: "loop.gif", contentType: "image/gif" }),
      mediaRow(3, { kind: "audio", title: "song.mp3", durationSec: 42, thumbnailUrl: null, width: null, height: null }),
      mediaRow(4, { thumbnailUrl: null, title: "plain.png" }),
    ]];
    await mount();
    const tile = (label: string) => browser.document.querySelector(`[role="group"][aria-label="${label}"]`) as unknown as HTMLElement;
    expect(text(tile(`${long}, video`))).toContain("1:02:03");
    expect(text(tile("loop.gif, animated image"))).toContain("GIF");
    expect(text(tile("song.mp3, audio"))).toContain("0:42");
    expect(tile("song.mp3, audio").querySelector("img")).toBeNull();
    expect(tile("plain.png, image").querySelector("img")).toBeNull();
    const name = tile(`${long}, video`).querySelector(`[title="${long}"]`) as HTMLElement;
    const parts = [...name.children].filter((child) => child.tagName !== "STYLE").map((child) => clean(child));
    expect(parts).toEqual(["a".repeat(200), ".mp4"]);
  });
});

describe("storage meter", () => {
  async function meterFor(usedBytes: number, limitBytes = 100 * GB) {
    server = freshServer();
    server.summary = summary({ storage: { usedBytes, reservedBytes: 0, limitBytes } });
    await mount();
    const meter = browser.document.querySelector('[role="meter"]') as unknown as HTMLElement;
    const tone = meter.closest("[data-tone]")?.getAttribute("data-tone");
    const label = meter.getAttribute("aria-valuetext");
    await act(async () => root?.unmount());
    root = null;
    browser.document.body.replaceChildren();
    return { tone, label };
  }

  test("accent, warning from 90%, danger with the real figures over the limit", async () => {
    expect(await meterFor(12.4 * GB)).toEqual({ tone: "accent", label: "12.4 GB of 100 GB" });
    expect(await meterFor(512 * MB)).toEqual({ tone: "accent", label: "512 MB of 100 GB" });
    expect(await meterFor(92 * GB)).toEqual({ tone: "warning", label: "92.0 GB of 100 GB" });
    expect(await meterFor(182 * GB)).toEqual({ tone: "danger", label: "182 GB of 100 GB" });
  });

  test("a failed summary shows the lists' failure, never a 0 meter", async () => {
    server = freshServer();
    server.summary = new ApiError({ code: "internal", status: 500, message: "boom" });
    await mount();
    expect(browser.document.querySelector('[role="meter"]')).toBeNull();
    expect(text().match(/Couldn't load your files/g)?.length).toBe(2);
    server.summary = summary();
    await click(button("Try again"));
    expect(browser.document.querySelector('[role="meter"]')).not.toBeNull();
  });

  test("a delete reads the meter again", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    await mount();
    const before = server.calls.filter((call) => call.startsWith("GET /asset-library/summary")).length;
    await chooseMenuItem("file-1.png", "Delete");
    await click(button("Delete"));
    expect(server.calls.filter((call) => call.startsWith("GET /asset-library/summary")).length).toBeGreaterThan(before);
  });
});

describe("tile menu", () => {
  test("a mouse click opens a tile's menu, and its trigger keeps the id focus returns to", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    await mount();
    const trigger = button("More actions for file-1.png")!;
    // A mouse press, not a key: the menu must find its own trigger to tell a press on it from one outside.
    await act(async () => {
      for (const type of ["pointerdown", "pointerup"]) {
        trigger.dispatchEvent(new browser.PointerEvent(type, { bubbles: true, button: 0, pointerType: "mouse", clientX: 1, clientY: 1 }) as unknown as Event);
      }
      trigger.click();
    });
    await settle(3);
    expect(browser.document.querySelector('[role="menu"][data-state="open"]')).not.toBeNull();
    expect(trigger.id).toBe(`asset-menu-${mediaRow(1).id}`);
    expect(browser.document.getElementById(trigger.getAttribute("aria-controls") ?? "")?.getAttribute("role")).toBe("menu");
    // Placed next to its trigger: a menu that cannot find its trigger never gets a position and opens out of sight.
    const positioner = browser.document.querySelector('[role="menu"][data-state="open"]')!.parentElement as unknown as HTMLElement;
    expect(positioner.getAttribute("style")).toContain("--x:");
  });
});

describe("roles and plans", () => {
  test("viewer: no upload tile, no Delete, Download works, a drop says why", async () => {
    server = freshServer();
    server.summary = summary({ canManage: false });
    server.pages.all = [[mediaRow(1)]];
    server.fonts = [fontRow(9)];
    const page = await mount();
    expect(text()).not.toContain("Add or drag files");
    const items = await openMenu("file-1.png");
    expect(items.map((item) => clean(item).trim())).toEqual(["Download"]);
    const clicks: string[] = [];
    const original = browser.HTMLAnchorElement.prototype.click;
    browser.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      clicks.push(this.href);
    };
    await act(async () => {
      items[0]!.click();
    });
    await settle(4);
    browser.HTMLAnchorElement.prototype.click = original;
    expect(server.calls).toContain(`GET /asset-library/media/${uuid(1)}/access?kind=visual&download=1`);
    expect(clicks).toEqual([`https://files.test/${uuid(1)}?download=1`]);

    await dragOver(section("Media"));
    expect(section("Media").hasAttribute("data-dragging")).toBe(false);
    await drop(section("Media"), [fileOf("a.png")]);
    expect(toasts.at(-1)).toMatchObject({ title: "You can't upload here", description: "Ask an owner, admin or editor." });
    expect(page.added).toEqual([]);
  });

  test("a download that can't start says so", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    server.routes[`GET /asset-library/media/${uuid(1)}/access`] = () => new ApiError({ code: "internal", status: 500, message: "x" });
    await mount();
    await chooseMenuItem("file-1.png", "Download");
    expect(toasts.at(-1)).toMatchObject({ type: "error", title: "Couldn't start the download", description: "Try again." });
  });

  test("locked and empty: the upgrade hero names the plan", async () => {
    server = freshServer();
    server.summary = summary({ storage: { usedBytes: 0, reservedBytes: 0, limitBytes: 0 }, fonts: { used: 0, limit: 0 }, requirement: { requiredTier: "pro", message: "Needs Pro" } });
    await mount();
    expect(text()).toContain("Your own fonts and media");
    expect(text()).toContain("Upload fonts, images, videos and audio once and use them in every clip. Included in Pro.");
    expect(text()).toContain("Upgrade to Pro");
    expect(text()).not.toContain("Add or drag files");
  });

  test("locked and empty in a team Workspace offers Business", async () => {
    server = freshServer();
    server.summary = summary({ storage: { usedBytes: 0, reservedBytes: 0, limitBytes: 0 }, fonts: { used: 0, limit: 0 }, requirement: { requiredTier: "business", message: "Needs Business" } });
    await mount();
    expect(text()).toContain("Upgrade to Business");
    expect(text()).toContain("Included in Business.");
  });

  test("locked with files: the banner, no upload tile, Download and Delete stay; a drop opens the upgrade", async () => {
    server = freshServer();
    server.summary = summary({ storage: { usedBytes: 2 * GB, reservedBytes: 0, limitBytes: 0 }, fonts: { used: 0, limit: 0 }, requirement: { requiredTier: "pro", message: "Needs Pro" } });
    server.pages.all = [[mediaRow(1)]];
    await mount();
    expect(text()).toContain("Your plan no longer includes the Asset library. Your files are kept and clips that already use them keep working. Upgrade to add files or use them in new clips.");
    expect(text()).not.toContain("Add or drag files");
    expect(browser.document.querySelector('[role="meter"]')).toBeNull();
    const items = await openMenu("file-1.png");
    expect(items.map((item) => clean(item).trim())).toEqual(["Download", "Delete"]);
    await act(async () => {
      browser.document.body.dispatchEvent(new browser.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
    });
    await drop(section("Media"), [fileOf("a.png")]);
    expect(upgrades.at(-1)).toMatchObject({ tier: "pro" });
    await click(button("Upgrade"));
    expect(upgrades.length).toBe(2);
  });
});

describe("uploads", () => {
  test("dragging tints the section; a drop hands the files over with the section", async () => {
    server = freshServer();
    const page = await mount();
    await dragOver(section("Media"));
    expect(section("Media").hasAttribute("data-dragging")).toBe(true);
    expect(text(section("Media"))).toContain("Drop to upload");
    await drop(section("Media"), [fileOf("a.png"), fileOf("b.mp4")]);
    expect(section("Media").hasAttribute("data-dragging")).toBe(false);
    expect(page.added).toEqual([{ files: ["a.png", "b.mp4"], options: { section: "media" } }]);
  });

  test("a media file on Fonts goes to the engine as a font (and is refused there); fonts ask for the licence first", async () => {
    server = freshServer();
    const page = await mount();
    await drop(section("Fonts"), [fileOf("clip.mp4")]);
    expect(page.added).toEqual([{ files: ["clip.mp4"], options: { section: "font" } }]);
    expect(dialog()).toBeNull();

    await drop(section("Fonts"), [fileOf("Brand.ttf")]);
    expect(page.added.length).toBe(1);
    expect(text(dialog()!)).toContain("I have permission to use and embed this font in videos.");
    expectNoSilentDisabled();
    const upload = button("Upload font")!;
    expect(upload.disabled).toBe(true);
    const checkbox = dialog()!.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await click(checkbox);
    expect(button("Upload font")!.disabled).toBe(false);
    await click(button("Upload font"));
    expect(page.added.at(-1)).toEqual({ files: ["Brand.ttf"], options: { section: "font", licenseConfirmed: true } });
  });

  test("a drop on Fonts keeps the first 20 files and says so once, before the licence question", async () => {
    server = freshServer();
    const page = await mount();
    const tooMany = { type: "info", title: "Add up to 20 files at a time", description: "The first 20 were added." };
    const pictures = (count: number) => Array.from({ length: count }, (_, index) => fileOf(`p${index + 1}.png`));
    // 20 pictures then a font: the font is the 21st file and is not added.
    await drop(section("Fonts"), [...pictures(20), fileOf("twenty-first.ttf")]);
    expect(toasts).toEqual([tooMany]);
    expect(page.added).toEqual([{ files: pictures(20).map((file) => file.name), options: { section: "font" } }]);
    expect(dialog()).toBeNull();

    // Mixed: fonts inside the first 20 ask for the licence, the rest go to the engine, the 21st is dropped.
    toasts.length = 0;
    page.added.length = 0;
    await drop(section("Fonts"), [fileOf("a.ttf"), ...pictures(18), fileOf("b.otf"), fileOf("c.ttf")]);
    expect(toasts).toEqual([tooMany]);
    expect(page.added).toEqual([{ files: pictures(18).map((file) => file.name), options: { section: "font" } }]);
    expect(text(dialog()!)).toContain("Upload 2 fonts");
    await click(dialog()!.querySelector('input[type="checkbox"]'));
    await click(button("Upload fonts"));
    expect(page.added.at(-1)).toEqual({ files: ["a.ttf", "b.otf"], options: { section: "font", licenseConfirmed: true } });
    expect(toasts).toEqual([tooMany]);

    // Twenty files or fewer: no notice.
    toasts.length = 0;
    await drop(section("Fonts"), pictures(20));
    expect(toasts).toEqual([]);
  });

  test("a font dropped on the Images tab goes with that tab's section", async () => {
    server = freshServer();
    browser.history.replaceState(null, "", "/asset-library?tab=images");
    const page = await mount();
    await drop(section("Media"), [fileOf("Brand.ttf")]);
    expect(page.added).toEqual([{ files: ["Brand.ttf"], options: { section: "image" } }]);
  });

  test("files dropped outside both sections do nothing and the browser does not open them", async () => {
    server = freshServer();
    const page = await mount();
    const event = await drop(browser.document.body as unknown as Element, [fileOf("a.png")]);
    expect(event.defaultPrevented).toBe(true);
    expect(page.added).toEqual([]);
  });

  test("files in flight: the six phases with their actions", async () => {
    server = freshServer();
    const scope = { userId: USER, workspaceId: WS_A };
    const item = (overrides: Partial<UploadItem> & Pick<UploadItem, "id" | "phase">): UploadItem => ({
      name: `${overrides.id}.png`,
      sizeBytes: 10,
      kind: "image",
      section: "media",
      scope,
      progress: 0,
      message: null,
      canCancel: false,
      canRetry: false,
      canCheckAgain: false,
      asset: null,
      ...overrides,
    });
    const page = await mount({
      uploads: [
        item({ id: "hash", phase: "preparing", canCancel: true }),
        item({ id: "put", phase: "uploading", progress: 0.42, canCancel: true }),
        item({ id: "check", phase: "checking" }),
        item({ id: "slow", phase: "stalled", canCheckAgain: true }),
        item({ id: "net", phase: "failed", canRetry: true, message: { title: "Upload interrupted", description: "Check your connection and try again." } }),
        item({ id: "full", phase: "failed", message: { title: "Your library is full", description: "This file needs 3 GB and you have 1 GB left. Delete files or upgrade to Business for 250 GB.", upgradeTier: "business" } }),
        item({ id: "font", phase: "failed", kind: "font", section: "font", message: { title: "You've used all 3 fonts", description: "Business includes 20 fonts.", upgradeTier: "business" } }),
        item({ id: "done", phase: "ready" }),
      ],
    });
    const media = text(section("Media"));
    expect(media).toContain("Preparing…");
    expect(media).toContain("Uploading… 42%");
    expect(media).toContain("Checking…");
    expect(media).toContain("Still checking…");
    expect(media).toContain("Upload interrupted");
    expect(media).toContain("Your library is full");
    expect(media).not.toContain("done.png");
    expect(text(section("Fonts"))).toContain("You've used all 3 fonts");
    expect(text(section("Fonts"))).toContain("Business includes 20 fonts.");
    await click(button("Cancel put.png"));
    await click(button("Check again"));
    await click(button("Try again"));
    await click(button("Dismiss net.png"));
    await click(section("Fonts").querySelector("button:not([aria-label])") as HTMLElement | null);
    expect(page.actions).toEqual(["cancel:put", "check:slow", "retry:net", "dismiss:net", "upgrade:business"]);
  });

  test("an upload shows on its card whatever Media tab is open (this page has no tray)", async () => {
    server = freshServer();
    const scope = { userId: USER, workspaceId: WS_A };
    const video: UploadItem = { id: "clip", name: "clip.mp4", sizeBytes: 10, kind: "video", section: "media", scope, phase: "uploading", progress: 0.3, message: null, canCancel: true, canRetry: false, canCheckAgain: false, asset: null };
    const bad: UploadItem = { ...video, id: "bad", name: "bad.mp4", phase: "failed", canCancel: false, canRetry: true, message: { title: "Upload interrupted", description: "Check your connection and try again." } };
    await mount({ uploads: [video, bad] });
    const tab = (label: string) => buttons().find((entry) => entry.getAttribute("role") === "tab" && clean(entry) === label);
    await click(tab("Images"));
    await settle();
    expect(text(section("Media"))).toContain("clip.mp4");
    expect(text(section("Media"))).toContain("Upload interrupted");
    await click(tab("Audio"));
    await settle();
    expect(text(section("Media"))).toContain("clip.mp4");
  });

  test("a finished file and a duplicate are pinned at the front, highlighted, and never shown twice", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1), mediaRow(2)], [mediaRow(3)]];
    const page = await mount();
    const names = () => [...section("Media").querySelectorAll('[role="group"]')].map((group) => group.getAttribute("aria-label"));
    expect(names()).toEqual(["file-1.png, image", "file-2.png, image"]);
    // A duplicate of a file on a page that is not loaded: pinned, nothing fetched to find it.
    const callsBefore = server.calls.length;
    await act(async () => {
      for (const listener of page.ready) listener({ taskId: "t", section: "media", duplicate: true, asset: { kind: "media", row: mediaRow(3) as never } });
    });
    await settle(2);
    expect(names()).toEqual(["file-3.png, image", "file-1.png, image", "file-2.png, image"]);
    expect(section("Media").querySelector('[data-highlighted][aria-label="file-3.png, image"]')).not.toBeNull();
    expect(server.calls.slice(callsBefore).filter((call) => call.includes("cursor"))).toEqual([]);
    // A duplicate already on the loaded page moves to the front once.
    await act(async () => {
      for (const listener of page.ready) listener({ taskId: "t2", section: "media", duplicate: true, asset: { kind: "media", row: mediaRow(2) as never } });
    });
    await settle(2);
    expect(names()).toEqual(["file-2.png, image", "file-3.png, image", "file-1.png, image"]);
    // Loading the next page does not repeat a pinned row.
    await act(async () => {
      for (const callback of [...intersections]) callback([{ isIntersecting: true }]);
    });
    await settle();
    expect(names()).toEqual(["file-2.png, image", "file-3.png, image", "file-1.png, image"]);
    // The highlight is brief.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, HIGHLIGHT_MS + 50));
    });
    expect(section("Media").querySelector("[data-highlighted]")).toBeNull();
  }, 10_000);

  test("a ready font is pinned and highlighted in Fonts", async () => {
    server = freshServer();
    const page = await mount();
    await act(async () => {
      for (const listener of page.ready) listener({ taskId: "t", section: "font", duplicate: false, asset: { kind: "font", row: fontRow(7) as never } });
    });
    await settle();
    expect(section("Fonts").querySelector('[data-highlighted], [aria-label="Family 7 Regular, font"]')).not.toBeNull();
    expect(text(section("Fonts"))).not.toContain("No fonts yet");
  });
});

describe("lists", () => {
  test("pages load from a sentinel; a failed page offers Try again in place of the skeletons", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)], new Error("page 2 failed") as never, [mediaRow(3)]];
    server.routes["GET /asset-library/media"] = ({ url }) => {
      const index = Number(url.searchParams.get("cursor") ?? "0");
      if (index === 1 && !server.routes.secondPageHeals) return new ApiError({ code: "internal", status: 500, message: "x" });
      const pages = [[mediaRow(1)], [mediaRow(2)], [mediaRow(3)]];
      return { items: pages[index], nextCursor: index + 1 < pages.length ? String(index + 1) : null };
    };
    await mount();
    expect(intersections.length).toBe(1);
    await act(async () => intersections[0]!([{ isIntersecting: true }]));
    await settle();
    expect(text(section("Media"))).toContain("Couldn't load your files");
    expect(section("Media").querySelector("[data-skeleton-tile]")).toBeNull();
    server.routes.secondPageHeals = () => null;
    await click(button("Try again"));
    expect(text(section("Media"))).toContain("file-2.png");
    expect(text(section("Media"))).not.toContain("Couldn't load your files");
  });

  test("six skeleton tiles while the first page loads", async () => {
    server = freshServer();
    let release: () => void = () => {};
    server.routes["GET /asset-library/media"] = () => new Promise((resolve) => {
      release = () => resolve({ items: [], nextCursor: null });
    });
    await mount();
    expect(section("Media").querySelectorAll("[data-skeleton-tile]").length).toBe(6);
    await act(async () => release());
    await settle();
    expect(section("Media").querySelectorAll("[data-skeleton-tile]").length).toBe(0);
  });

  test("fonts draw in their own face, a skeleton until loaded, the family name when loading fails", async () => {
    server = freshServer();
    server.fonts = [fontRow(1), fontRow(2, { face: null })];
    await mount();
    const tile = (n: number) => section("Fonts").querySelector(`[aria-label="Family ${n} Regular, font"]`) as unknown as HTMLElement;
    expect(tile(1).getAttribute("data-font-state")).toBe("ready");
    expect(text(tile(1))).toContain("Aa Bb Cc 123");
    expect(text(tile(1))).toContain("The quick brown fox");
    expect(server.calls).toContain(`GET /asset-library/fonts/${uuid(1)}/access`);
    expect(tile(2).getAttribute("data-font-state")).toBe("failed");
    expect(text(tile(2))).toContain("Family 2");
    expect(text(tile(2))).not.toContain("Aa Bb Cc 123");
  });

  test("deleting a file another tab already deleted succeeds here, with no error", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1), mediaRow(2)]];
    await mount();
    await chooseMenuItem("file-2.png", "Delete");
    server.pages.all = [[mediaRow(1)]];
    await click(button("Delete"));
    expect(toasts.at(-1)).toMatchObject({ type: "success", title: "File deleted" });
    expect(text(section("Media"))).not.toContain("file-2.png");
    expect(toasts.filter((toast) => toast.type === "error")).toEqual([]);
  });

  test("pinned files take the server's fresh rows and drop out once the server no longer has them", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)], [mediaRow(5)]];
    server.fonts = [fontRow(1)];
    const page = await mount();
    const names = () => [...section("Media").querySelectorAll('[role="group"]')].map((group) => group.getAttribute("aria-label"));
    const picture = (name: string) =>
      section("Media").querySelector(`[aria-label="${name}, image"] img`)?.getAttribute("src") ?? null;
    const fontTile = (n: number) => section("Fonts").querySelector(`[aria-label="Family ${n} Regular, font"]`);
    // Stale snapshots: a duplicate on the loaded page, a finished file on a page that is not loaded, and a font
    // the cached font list does not have yet.
    await act(async () => {
      for (const listener of page.ready) {
        listener({ taskId: "t1", section: "media", duplicate: true, asset: { kind: "media", row: mediaRow(1, { thumbnailUrl: "https://cdn.test/stale-1.webp" }) as never } });
        listener({ taskId: "t5", section: "media", duplicate: false, asset: { kind: "media", row: mediaRow(5, { thumbnailUrl: "https://cdn.test/stale-5.webp" }) as never } });
        listener({ taskId: "t7", section: "font", duplicate: true, asset: { kind: "font", row: fontRow(7) as never } });
      }
    });
    await settle();
    expect(names()).toEqual(["file-5.png, image", "file-1.png, image"]);
    expect(picture("file-1.png")).toBe("https://cdn.test/thumb-1.webp");
    expect(picture("file-5.png")).toBe("https://cdn.test/thumb-5.webp");
    expect(server.calls).toContain(`GET /asset-library/media/${uuid(5)}?kind=visual`);
    expect(server.calls).not.toContain(`GET /asset-library/media/${uuid(1)}?kind=visual`);
    expect(fontTile(7)).not.toBeNull();
    expect(fontTile(1)).not.toBeNull();

    // A refreshed page brings a fresh thumbnail URL for a pinned file; the duplicate font is on the server's list.
    server.pages.all = [[mediaRow(1, { thumbnailUrl: "https://cdn.test/fresh-1.webp" })], [mediaRow(5)]];
    server.fonts = [fontRow(1), fontRow(7, { style: "Bold" })];
    await act(async () => page.queryClient.refetchQueries({ type: "active" }));
    await settle();
    expect(names()).toEqual(["file-5.png, image", "file-1.png, image"]);
    expect(picture("file-1.png")).toBe("https://cdn.test/fresh-1.webp");
    expect(section("Fonts").querySelector('[aria-label="Family 7 Bold, font"]')).not.toBeNull();

    // Deleted in another tab: the next successful read drops the pins, with no error.
    server.pages.all = [[]];
    server.fonts = [];
    await act(async () => page.queryClient.refetchQueries({ type: "active" }));
    await settle();
    expect(names()).toEqual([]);
    expect(section("Fonts").querySelector('[aria-label^="Family 7"]')).toBeNull();
    expect(fontTile(1)).toBeNull();
    expect(text(section("Fonts"))).toContain("No fonts yet");
    expect(text(section("Media"))).toContain("No media yet");
    expect(toasts.filter((toast) => toast.type === "error")).toEqual([]);
  });

  test("a Workspace switch shows only the new Workspace's files, pins and meter", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)], [mediaRow(5)]];
    const page = await mount();
    await act(async () => {
      for (const listener of page.ready) listener({ taskId: "t", section: "media", duplicate: false, asset: { kind: "media", row: mediaRow(5) as never } });
    });
    await settle(2);
    expect(text(section("Media"))).toContain("file-5.png");
    server.pages.all = [[mediaRow(8)]];
    server.summary = summary({ storage: { usedBytes: 512 * MB, reservedBytes: 0, limitBytes: 250 * GB } });
    await page.remount(WS_B);
    expect(text(section("Media"))).not.toContain("file-5.png");
    expect(text(section("Media"))).not.toContain("file-1.png");
    expect(text(section("Media"))).toContain("file-8.png");
    expect(browser.document.querySelector('[role="meter"]')?.getAttribute("aria-valuetext")).toBe("512 MB of 250 GB");
  });
});

describe("upload tile", () => {
  test("clicking the tile opens the file picker", async () => {
    server = freshServer();
    await mount();
    const input = section("Fonts").querySelector('input[type="file"]') as HTMLInputElement;
    let opened = 0;
    input.addEventListener("click", () => {
      opened += 1;
    });
    await click(button("Upload font. TTF, OTF or WOFF2, up to 20 MB."));
    expect(opened).toBe(1);
  });
});

describe("no dead ends", () => {
  test("no disabled control without a visible reason, in every page state", async () => {
    const states: (() => void)[] = [
      () => {
        server = freshServer();
        server.pages.all = [[mediaRow(1)]];
        server.fonts = [fontRow(2)];
      },
      () => {
        server = freshServer();
        server.summary = summary({ canManage: false });
        server.pages.all = [[mediaRow(1)]];
      },
      () => {
        server = freshServer();
        server.summary = summary({ storage: { usedBytes: GB, reservedBytes: 0, limitBytes: 0 }, requirement: { requiredTier: "pro", message: "Needs Pro" } });
        server.pages.all = [[mediaRow(1)]];
      },
      () => {
        server = freshServer();
        server.summary = summary({ storage: { usedBytes: 0, reservedBytes: 0, limitBytes: 0 }, fonts: { used: 0, limit: 0 }, requirement: { requiredTier: "pro", message: "Needs Pro" } });
      },
    ];
    for (const setUp of states) {
      setUp();
      await mount();
      expectNoSilentDisabled();
      await act(async () => root?.unmount());
      root = null;
      browser.document.body.replaceChildren();
    }
  });
});

describe("delete dialog", () => {
  async function openDelete(name: string) {
    await chooseMenuItem(name, "Delete");
    return dialog();
  }

  test("while usage loads: a skeleton and a disabled Delete that says why", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    let release: () => void = () => {};
    server.routes[`GET /asset-library/media/${uuid(1)}/usage`] = () => new Promise((resolve) => {
      release = () => resolve({ clips: [], moreClips: 0, sceneTemplates: [], brandKits: [], exporting: false });
    });
    await mount();
    const open = await openDelete("file-1.png");
    expect(open?.querySelector("[data-usage-skeleton]")).not.toBeNull();
    expect(button("Delete")?.disabled).toBe(true);
    expectNoSilentDisabled();
    await act(async () => release());
    await settle();
    expect(button("Delete")?.disabled).toBe(false);
  });

  test("not in use", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1, { sizeBytes: 340 * MB })]];
    await mount();
    const open = await openDelete("file-1.png");
    expect(text(open!)).toContain("Delete this file?");
    expect(text(open!)).toContain("Image · 340 MB");
    expect(text(open!)).toContain("Not used anywhere. Frees 340 MB.");
    await click(button("Delete"));
    expect(server.calls).toContain(`DELETE /asset-library/media/${uuid(1)}?kind=visual`);
    expect(toasts.at(-1)).toMatchObject({ title: "File deleted" });
    expect(text(section("Media"))).not.toContain("file-1.png");
    expect(dialog()).toBeNull();
  });

  test("a track in brand kits only: each kit opens at Music", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1, { kind: "audio", title: "song.mp3", contentType: "audio/mpeg", durationSec: 42, thumbnailUrl: null, width: null, height: null })]];
    server.mediaUsage[uuid(1)] = { clips: [], moreClips: 0, sceneTemplates: [], brandKits: [{ id: uuid(300), name: "Acme" }, { id: uuid(301), name: "Beta" }], exporting: false };
    await mount();
    const open = await openDelete("song.mp3");
    expect(text(open!)).toContain("Also removed from 2 brand kits. Frees 3 MB.");
    expect(text(open!)).toContain("AcmeBrand kit · leaves its Music");
    expect([...open!.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([`/brand-kit/${uuid(300)}?section=music`, `/brand-kit/${uuid(301)}?section=music`]);
    expect(button("Delete")?.disabled).toBe(false);
  });

  test("in use by clips and Scene Templates: five links, the rest counted, Close only", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    const clips = Array.from({ length: 5 }, (_, index) => ({ clipId: uuid(100 + index), projectId: uuid(200), title: `Clip ${index + 1}` }));
    server.mediaUsage[uuid(1)] = { clips, moreClips: 2, sceneTemplates: [{ id: uuid(400), name: "Intro", brandKitId: uuid(300) }], brandKits: [], exporting: false };
    await mount();
    const open = await openDelete("file-1.png");
    expect(text(open!)).toContain("This file is in use");
    expect(text(open!)).toContain("Remove it here first, then delete it.");
    expect(text(open!)).toContain("and 2 more clips");
    const links = [...open!.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links).toEqual([...clips.map((clip) => `/projects/${uuid(200)}/clips/${clip.clipId}/studio`), `/brand-kit/${uuid(300)}?section=intro-outro`]);
    expect(text(open!)).toContain("and 2 more");
    expect(text(open!)).toContain("IntroScene Template · Intro & outro");
    expect(button("Delete")).toBeUndefined();
    await click(button("Close"));
    expect(dialog()).toBeNull();
  });

  test("a Scene Template link goes to its kit's Intro & outro and closes the dialog without freezing the page", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    server.mediaUsage[uuid(1)] = { clips: [], moreClips: 0, sceneTemplates: [{ id: uuid(400), name: "Intro", brandKitId: uuid(300) }], brandKits: [], exporting: false };
    await mount();
    const open = await openDelete("file-1.png");
    expect(text(open!)).toContain("IntroScene Template · Intro & outro");
    const link = [...open!.querySelectorAll("a")].find((anchor) => anchor.getAttribute("aria-label") === "Open Intro");
    expect(link?.getAttribute("href")).toBe(`/brand-kit/${uuid(300)}?section=intro-outro`);
    // Stand in for the navigation: the link's own default action is not followed here.
    link!.addEventListener("click", (event) => event.preventDefault());
    await click(link);
    await settle(4);
    expect(dialog()).toBeNull();
    expectPageNotInert();
  });

  test("being exported", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    server.mediaUsage[uuid(1)] = { clips: [], moreClips: 0, sceneTemplates: [], brandKits: [], exporting: true };
    await mount();
    const open = await openDelete("file-1.png");
    expect(text(open!)).toContain("This file is being exported");
    expect(text(open!)).toContain("Try again when the export finishes.");
    expect(button("Delete")).toBeUndefined();
  });

  test("a delete that races a new use switches to the in-use variant", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    server.routes[`DELETE /asset-library/media/${uuid(1)}`] = () =>
      conflict("asset_library_asset_in_use", { clips: [{ clipId: uuid(50), projectId: uuid(60), title: "Launch" }], moreClips: 0, sceneTemplates: [], exporting: false });
    await mount();
    const open = await openDelete("file-1.png");
    expect(text(open!)).toContain("Delete this file?");
    await click(button("Delete"));
    expect(text(dialog()!)).toContain("This file is in use");
    expect(text(dialog()!)).toContain("LaunchClip");
    expect(text(dialog()!)).toContain("Launch");
    expect(text(section("Media"))).toContain("file-1.png");
    expect(toasts.filter((toast) => toast.title === "File deleted")).toEqual([]);
  });

  test("a second click on Delete while the dialog fades out sends no second request and no second toast", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    let requests = 0;
    server.routes[`DELETE /asset-library/media/${uuid(1)}`] = () => {
      requests += 1;
      return null;
    };
    await mount();
    await openDelete("file-1.png");
    const delete_ = button("Delete")!;
    await act(async () => {
      delete_.click();
      await Promise.resolve();
    });
    await act(async () => {
      delete_.click();
      delete_.click();
    });
    await settle(4);
    expect(requests).toBe(1);
    expect(toasts.filter((toast) => toast.title === "File deleted")).toHaveLength(1);
  });

  test("font used by a brand kit: a plain Delete that names the kit; the kit falls back to the default font", async () => {
    server = freshServer();
    server.fonts = [fontRow(1)];
    server.fontUsage[uuid(1)] = { brandKits: [{ id: uuid(300), name: "Acme" }], sceneTemplates: [], brandTemplates: [] };
    let body: unknown = null;
    server.routes[`DELETE /brand-fonts/${uuid(1)}`] = ({ body: sent }) => {
      body = sent;
      return { ok: true };
    };
    await mount();
    const open = await openDelete("Family 1 Regular");
    expect(text(open!)).toContain("Also removed from 1 brand kit.");
    expect(text(open!)).toContain("AcmeBrand kit · switches to the default font");
    expect([...open!.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([`/brand-kit/${uuid(300)}?section=fonts`]);
    expect(open!.querySelector("select")).toBeNull();
    expect(button("Delete")?.disabled).toBe(false);
    await click(button("Delete"));
    expect(body).toEqual({});
    expect(toasts.at(-1)).toMatchObject({ title: "File deleted" });
    expect(text(section("Fonts"))).not.toContain("Family 1");
  });

  test("cancelling a font delete closes the dialog and keeps the page (the alert dialog focuses Cancel, not a missing close trigger)", async () => {
    server = freshServer();
    server.fonts = [fontRow(1)];
    server.fontUsage[uuid(1)] = { brandKits: [{ id: uuid(300), name: "Acme" }], sceneTemplates: [], brandTemplates: [] };
    await mount();
    await openDelete("Family 1 Regular");
    await click(button("Cancel"));
    await settle(4);
    expect(dialog()).toBeNull();
    expect(text(section("Fonts"))).toContain("Family 1");
  });

  test("font used by a template: names, Close only", async () => {
    server = freshServer();
    server.fonts = [fontRow(1)];
    server.fontUsage[uuid(1)] = {
      brandKits: [],
      sceneTemplates: [{ id: uuid(400), name: "Intro card", brandKitId: uuid(300) }],
      brandTemplates: [{ id: uuid(401), name: "Bold captions", brandKitId: uuid(300) }, { id: uuid(402), name: "Loose look", brandKitId: null }],
    };
    await mount();
    const open = await openDelete("Family 1 Regular");
    expect(text(open!)).toContain("This font is in use");
    expect(text(open!)).toContain("Change the font here first, then delete it.");
    expect(text(open!)).toContain("Intro cardScene Template · Intro & outro");
    expect([...open!.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([
      `/brand-kit/${uuid(300)}?section=intro-outro`,
      `/brand-kit/${uuid(300)}?section=looks&template=${uuid(401)}`,
      `/brand-kit/styles/${uuid(402)}`,
    ]);
    expect(button("Delete")).toBeUndefined();
    expect(button("Close")).toBeDefined();
  });

  test("a font delete refused for a template switches to the template variant", async () => {
    server = freshServer();
    server.fonts = [fontRow(1)];
    server.routes[`DELETE /brand-fonts/${uuid(1)}`] = () => conflict("brand_font_in_use", { sceneTemplates: [{ id: uuid(400), name: "Outro", brandKitId: uuid(300) }], brandTemplates: [] });
    await mount();
    await openDelete("Family 1 Regular");
    await click(button("Delete"));
    expect(text(dialog()!)).toContain("This font is in use");
    expect(text(dialog()!)).toContain("OutroScene Template · Intro & outro");
  });

  test("closing returns focus to the tile's menu button", async () => {
    server = freshServer();
    server.pages.all = [[mediaRow(1)]];
    await mount();
    await openDelete("file-1.png");
    await click(button("Cancel"));
    await settle(4);
    expect(dialog()).toBeNull();
    expect(browser.document.activeElement?.getAttribute("aria-label")).toBe("More actions for file-1.png");
  });
});

