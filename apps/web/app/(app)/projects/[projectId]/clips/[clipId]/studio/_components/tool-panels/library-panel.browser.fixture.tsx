import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { createApiRuntime } from "@narriflow/api-client/core";
import {
  applyEditorAction,
  captionPresetSchema,
  type EditorDocument,
  editorDocumentSchema,
  type SceneBlock,
  type StudioEdits,
  studioEditsSchema,
} from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { AssetUploadContextValue } from "@/lib/asset-upload/asset-upload-provider";
import type { ReadyListener, UploadItem } from "@/lib/asset-upload/upload-engine";
import type { StudioVisualAsset } from "../studio-shell";

/**
 * The Studio's "My library" panel and a Motion Graphic image slot, mounted with real React, Chakra, TanStack Query,
 * the real API client and the real overlay commands, over a fake Studio whose document changes through the
 * editor's own actions. Run by `library-panel.test.ts` in its own process.
 */

const browser = new Window({ url: "http://localhost:3000/studio", width: 1280, height: 900 });

// --- Fixtures ----------------------------------------------------------------------------------------------------
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FP = "d".repeat(64);
const pro = { tier: "pro" as const, headline: "Upgrade to add your own uploads", highlight: "Uploads" };
const creator = { tier: "creator" as const, headline: "Upgrade to add scenes", highlight: "Scenes" };

function mediaRow(n: number, kind: "image" | "video" | "audio", overrides: Record<string, unknown> = {}) {
  const animated = overrides.animated === true;
  return {
    id: uuid(n),
    kind,
    animated: false,
    title: kind === "audio" ? `track-${n}.mp3` : kind === "video" ? `clip-${n}.mp4` : animated ? `loop-${n}.gif` : `photo-${n}.png`,
    contentType: kind === "video" ? "video/mp4" : kind === "audio" ? "audio/mpeg" : animated ? "image/gif" : "image/png",
    sizeBytes: 1000,
    width: kind === "audio" ? null : 1280,
    height: kind === "audio" ? null : 720,
    durationSec: kind === "image" ? (animated ? 1.5 : null) : 12,
    fingerprint: FP,
    thumbnailUrl: kind === "audio" ? null : `https://cdn.test/${n}.webp`,
    createdAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}
type Row = ReturnType<typeof mediaRow>;

function colorScene(id: number, anchorSec: number, durationSec: number): SceneBlock {
  return { schemaVersion: 1, id: uuid(id), anchorSec, durationSec, content: { kind: "color", color: "#112233" }, motion: { entrance: "none", exit: "none", durationSec: 0.5 }, templateSnapshot: null };
}

function editorDocument(options: { clipEndSec?: number; sceneBlocks?: SceneBlock[]; studioEdits?: Partial<StudioEdits> } = {}): EditorDocument {
  const parsed = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: options.clipEndSec ?? 60, captionPreset: captionPresetSchema.parse({}), transcriptSlice: [],
    studioEdits: { ...studioEditsSchema.parse({}), ...options.studioEdits }, brollUrl: null, deletedRanges: [],
  });
  return (options.sceneBlocks ?? []).reduce((doc, scene) => applyEditorAction(doc, { type: "insertSceneBlock", scene }), parsed);
}

// --- The fake server ---------------------------------------------------------------------------------------------
interface Server {
  /** Pages by tab; an Error makes that page fail. */
  pages: Record<string, (Row[] | Error)[]>;
  requests: URL[];
}
let server: Server = { pages: {}, requests: [] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function answer(url: URL): Promise<Response> {
  const path = url.pathname.replace(/^\/api/, "");
  server.requests.push(url);
  if (path === "/asset-library/media") {
    const kind = url.searchParams.get("kind") ?? "all";
    const index = Number(url.searchParams.get("cursor") ?? "0");
    const pages = server.pages[kind] ?? [[]];
    const page = pages[index] ?? [];
    if (page instanceof Error) return json({ error: { code: "internal", message: "boom" } }, 503);
    return json({ items: page, nextCursor: index + 1 < pages.length ? String(index + 1) : null });
  }
  throw new Error(`Unexpected request ${url.pathname}`);
}
const mediaRequests = (kind?: string) => server.requests.filter((url) => url.pathname.endsWith("/asset-library/media") && (kind === undefined || url.searchParams.get("kind") === kind));

const apiRuntime = createApiRuntime({
  baseUrl: "https://api.test",
  getToken: async () => "token",
  fetch: ((input: RequestInfo | URL) => answer(new URL(String(input instanceof Request ? input.url : input)))) as typeof fetch,
});
apiRuntime.queryClient.setDefaultOptions({ queries: { retry: false } });
apiRuntime.setIdentity("user_1");
apiRuntime.selectWorkspace("ws_1");
const workspaceScope = { userId: "user_1", workspaceId: "ws_1" };
mock.module("../../../../../../../../_components/api-provider", () => ({
  useApiRuntime: () => apiRuntime,
  useWorkspaceScope: () => workspaceScope,
}));

const toasts: { type?: string; title?: string; description?: string }[] = [];
const toasterModule = await import("@narriflow/ui/components/toaster");
mock.module("@narriflow/ui/components/toaster", () => ({
  ...toasterModule,
  toaster: { ...toasterModule.toaster, create: (toast: (typeof toasts)[number]) => toasts.push(toast) },
}));
const upgrades: unknown[] = [];
mock.module("@/app/(app)/_components/upgrade", () => ({
  useUpgrade: () => ({ openUpgrade: (prompt: unknown) => upgrades.push(prompt), currentTier: "pro", billingMode: "billing", canManageBilling: true }),
}));

// --- The fake Studio -----------------------------------------------------------------------------------------------
interface FakeStudio extends Record<string, unknown> {
  doc: EditorDocument;
  visualAssets: StudioVisualAsset[];
}
let playhead = 0;
const seeks: number[] = [];
const opened: unknown[] = [];
let studio: FakeStudio;

function freshStudio(doc = editorDocument()): FakeStudio {
  const s: FakeStudio = {
    doc,
    visualAssets: [],
    get studioEdits() {
      return s.doc.studioEdits;
    },
    get editorDocument() {
      return s.doc;
    },
    selectedMediaOverlayId: null,
    selectMediaOverlay: (id: string | null) => {
      s.selectedMediaOverlayId = id;
    },
    documentWritable: true,
    getEditorDocument: () => s.doc,
    setStudioEdits: (update: StudioEdits | ((current: StudioEdits) => StudioEdits)) => {
      const next = typeof update === "function" ? update(s.doc.studioEdits) : update;
      s.doc = applyEditorAction(s.doc, { type: "setStudioEdits", studioEdits: next });
      return { accepted: true };
    },
    insertSceneBlock: (scene: SceneBlock) => {
      s.doc = applyEditorAction(s.doc, { type: "insertSceneBlock", scene });
    },
    seekTo: (sec: number) => seeks.push(sec),
    playbackClock: { getSnapshot: () => playhead, subscribe: () => () => undefined },
    editedTimeMap: { get editedDurationSec() { return s.doc.clipEndSec - s.doc.clipStartSec; } },
    // The Studio's composite → base conversion: Scene Blocks before the time are taken out (a time inside one maps to its anchor).
    compositeToBaseEdited: (sec: number) => {
      let inserted = 0;
      for (const scene of [...s.doc.sceneBlocks].sort((a, b) => a.anchorSec - b.anchorSec)) {
        if (scene.anchorSec >= sec) break;
        inserted += Math.min(scene.durationSec, sec - scene.anchorSec);
      }
      return sec - inserted;
    },
    registerVisualAsset: (asset: StudioVisualAsset) => {
      s.visualAssets = [asset, ...s.visualAssets.filter((candidate) => candidate.id !== asset.id)];
    },
    retryMediaAccess: () => undefined,
    endCoalesce: () => undefined,
    selectedMusicBlockId: null,
    selectMusicBlock: (id: string) => {
      s.selectedMusicBlockId = id;
    },
    upgradePrompts: { uploads: null, scenes: null },
    sceneWriteCapabilities: { cards: true, images: true, videos: true, templates: true },
    toolTarget: null,
    clearToolTarget: mock(() => {
      s.toolTarget = null;
    }),
    saveIssue: null,
    openTool: (opening: unknown) => opened.push(opening),
  };
  return s;
}
studio = freshStudio();
mock.module("../studio-shell", () => ({ useStudio: () => studio }));

// --- Browser globals ---------------------------------------------------------------------------------------------
const intersections = new Set<(entries: { isIntersecting: boolean }[]) => void>();
class FakeIntersectionObserver {
  constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    intersections.add(this.callback);
  }
  disconnect() {
    intersections.delete(this.callback);
  }
  unobserve() {}
  takeRecords() {
    return [];
  }
}
const windowOpens: unknown[][] = [];

let createRoot: typeof import("react-dom/client").createRoot;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let QueryClientProvider: typeof import("@tanstack/react-query").QueryClientProvider;
let focusManager: typeof import("@tanstack/react-query").focusManager;
let AssetUploadContext: typeof import("@/lib/asset-upload/asset-upload-provider").AssetUploadContext;
let LibraryPanel: typeof import("./library-panel").LibraryPanel;
let GraphicImageSlot: typeof import("./graphic-image-slot").GraphicImageSlot;
let root: Root | null = null;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator, location: browser.location,
    HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement, HTMLButtonElement: browser.HTMLButtonElement,
    Element: browser.Element, Node: browser.Node, Event: browser.Event, MouseEvent: browser.MouseEvent, PointerEvent: browser.PointerEvent,
    KeyboardEvent: browser.KeyboardEvent, FocusEvent: browser.FocusEvent, DragEvent: browser.DragEvent ?? browser.Event, File: browser.File,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver, IntersectionObserver: FakeIntersectionObserver,
    getComputedStyle: browser.getComputedStyle.bind(browser), CSS: browser.CSS,
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  browser.open = ((...args: unknown[]) => {
    windowOpens.push(args);
    return null;
  }) as unknown as typeof browser.open;
  ({ createRoot } = await import("react-dom/client"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
  ({ QueryClientProvider, focusManager } = await import("@tanstack/react-query"));
  ({ AssetUploadContext } = await import("@/lib/asset-upload/asset-upload-provider"));
  ({ LibraryPanel } = await import("./library-panel"));
  ({ GraphicImageSlot } = await import("./graphic-image-slot"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  apiRuntime.queryClient.clear();
  server = { pages: {}, requests: [] };
  studio = freshStudio();
  playhead = 0;
  toasts.length = 0;
  upgrades.length = 0;
  seeks.length = 0;
  opened.length = 0;
  windowOpens.length = 0;
  intersections.clear();
});
afterAll(() => browser.happyDOM.abort());

// --- Mounting ----------------------------------------------------------------------------------------------------
interface Engine {
  added: { files: string[]; options: unknown }[];
  ready: { listener: ReadyListener; isCurrent?: () => boolean }[];
  uploads: UploadItem[];
  nextIds: string[];
}
let engine: Engine;

function uploadContext(): AssetUploadContextValue {
  return {
    uploads: engine.uploads,
    addFiles: (files, options) => {
      engine.added.push({ files: Array.from(files, (file) => file.name), options });
      const id = engine.nextIds.shift();
      return id ? [id] : [];
    },
    cancel: () => undefined,
    retry: () => undefined,
    checkAgain: () => undefined,
    dismiss: () => undefined,
    onReady: (listener, isCurrent) => {
      const entry = { listener, isCurrent };
      engine.ready.push(entry);
      return () => {
        engine.ready = engine.ready.filter((candidate) => candidate !== entry);
      };
    },
    openUpgrade: () => undefined,
  };
}

/** What the engine does when a file is ready: every listener whose `isCurrent` holds hears it. */
async function finishUpload(taskId: string, row: Row) {
  await act(async () => {
    for (const { listener, isCurrent } of [...engine.ready]) {
      if (isCurrent && !isCurrent()) continue;
      listener({ taskId, section: "image", asset: { kind: "media", row: row as never }, duplicate: false });
    }
  });
}

async function settle(rounds = 4) {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

let current: React.ReactNode = null;
async function render(node: React.ReactNode = current) {
  current = node;
  await act(async () =>
    root?.render(
      <ChakraProvider value={system}>
        <QueryClientProvider client={apiRuntime.queryClient}>
          <AssetUploadContext.Provider value={uploadContext()}>{node}</AssetUploadContext.Provider>
        </QueryClientProvider>
      </ChakraProvider>,
    ),
  );
}

async function mount(node: React.ReactNode, uploads: UploadItem[] = []) {
  engine = { added: [], ready: [], uploads, nextIds: ["task-1", "task-2"] };
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await render(node);
  await settle();
  return container as unknown as HTMLElement;
}
const mountPanel = (uploads: UploadItem[] = []) => mount(<LibraryPanel />, uploads);

function clean(node: Element | ParentNode): string {
  const copy = (node as unknown as HTMLElement).cloneNode(true) as HTMLElement;
  for (const style of [...copy.querySelectorAll("style")]) style.remove();
  return copy.textContent ?? "";
}
const text = () => clean(browser.document.body as unknown as ParentNode);
const allButtons = () => [...browser.document.querySelectorAll("button")] as unknown as HTMLButtonElement[];
const button = (name: string) => allButtons().find((entry) => entry.getAttribute("aria-label") === name || clean(entry).trim() === name);
const tile = (name: string) => browser.document.querySelector(`button[aria-label^="${name},"]`) as unknown as HTMLButtonElement | null;

async function click(target: Element | null | undefined) {
  if (!target) throw new Error("Nothing to click");
  await act(async () => {
    (target as HTMLElement).click();
  });
  await settle(2);
}

async function openMenu(name: string): Promise<HTMLElement[]> {
  const trigger = tile(name);
  if (!trigger) throw new Error(`No tile ${name}`);
  await click(trigger);
  return [...browser.document.querySelectorAll('[role="menu"][data-state="open"] [role="menuitem"]')] as unknown as HTMLElement[];
}

/**
 * Chooses a menu item and reports what `probe` saw in the same synchronous run as the item's select handler: the
 * menu fires the action from its select event, and a listener added after the menu's own runs right after it,
 * before any request, timer or microtask could. So a probe that sees the change proves the action did not wait.
 */
async function choose<T>(name: string, label: string, probe: () => T): Promise<T> {
  const items = await openMenu(name);
  const target = items.find((entry) => clean(entry).trim().replace(/\(needs \w+\)$/, "") === label);
  if (!target) throw new Error(`No ${label} in ${name}'s menu: ${items.map((entry) => clean(entry)).join(", ")}`);
  await act(async () => {
    for (const type of ["pointermove", "pointerenter", "pointerover"]) {
      target.dispatchEvent(new browser.PointerEvent(type, { bubbles: true, pointerType: "mouse", clientX: 1, clientY: 1 }) as unknown as Event);
    }
  });
  await settle(1);
  let seen: { value: T } | null = null;
  const listener = () => {
    seen = { value: probe() };
  };
  target.addEventListener("menu:select", listener);
  await act(async () => {
    target.click();
  });
  target.removeEventListener("menu:select", listener);
  await settle(2);
  if (!seen) throw new Error(`${label} was not selected`);
  return (seen as { value: T }).value;
}

const menuLabels = async (name: string) => {
  const labels = (await openMenu(name)).map((entry) => clean(entry).trim().replace(/\(needs \w+\)$/, ""));
  await act(async () => {
    browser.document.dispatchEvent(new browser.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
  });
  await settle(1);
  return labels;
};

async function pickFiles(files: File[]) {
  const input = browser.document.querySelector("input[data-library-upload-input]") as unknown as HTMLInputElement;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  await act(async () => {
    input.dispatchEvent(new browser.Event("change", { bubbles: true }) as unknown as Event);
  });
}
const file = (name: string, type = "") => new browser.File(["x"], name, { type }) as unknown as File;

// --- The panel ---------------------------------------------------------------------------------------------------
describe("the panel", () => {
  test("tabs, the upload tile first, the shared tile with its badges, 48 per page", async () => {
    server.pages.all = [[mediaRow(1, "image"), mediaRow(2, "image", { animated: true }), mediaRow(3, "video"), mediaRow(4, "audio")]];
    await mountPanel();
    expect([...browser.document.querySelectorAll('[role="tab"]')].map((tab) => clean(tab).trim())).toEqual(["All", "Images", "Videos", "Audio"]);
    const cells = [...browser.document.querySelectorAll("ul > li")];
    expect(clean(cells[0]!)).toContain("Upload files");
    expect(tile("photo-1.png")).not.toBeNull();
    expect(tile("loop-2.gif")?.getAttribute("aria-label")).toBe("loop-2.gif, animated image");
    expect(clean(tile("loop-2.gif")!)).toContain("GIF");
    expect(clean(tile("clip-3.mp4")!)).toContain("0:12");
    expect(clean(tile("track-4.mp3")!)).toContain("0:12");
    expect(mediaRequests().every((url) => url.searchParams.get("limit") === "48")).toBe(true);
  });

  test("the sentinel loads the next page; a failed page says so and tries again", async () => {
    server.pages.all = [[mediaRow(1, "image")], new Error("down")];
    await mountPanel();
    expect(intersections.size).toBe(1);
    await act(async () => {
      for (const callback of [...intersections]) callback([{ isIntersecting: true }]);
    });
    await settle();
    expect(text()).toContain("Couldn't load your files");
    server.pages.all = [[mediaRow(1, "image")], [mediaRow(2, "video")]];
    await click(button("Try again"));
    await settle();
    expect(tile("clip-2.mp4")).not.toBeNull();
    expect(text()).not.toContain("Couldn't load your files");
  });

  test("a tab lists only its kind", async () => {
    server.pages.video = [[mediaRow(3, "video")]];
    await mountPanel();
    const videos = [...browser.document.querySelectorAll('[role="tab"]')].find((tab) => clean(tab).trim() === "Videos");
    await click(videos);
    await settle();
    expect(mediaRequests("video")).toHaveLength(1);
    expect(tile("clip-3.mp4")).not.toBeNull();
  });

  test("opened from the Music panel on Audio: the Audio tab, and the target is consumed", async () => {
    studio.toolTarget = { tool: "library", tab: "audio" };
    server.pages.audio = [[mediaRow(4, "audio")]];
    await mountPanel();
    expect(mediaRequests("audio")).toHaveLength(1);
    expect(mediaRequests("all")).toHaveLength(0);
    expect((studio.clearToolTarget as ReturnType<typeof mock>).mock.calls).toHaveLength(1);
    const selected = browser.document.querySelector('[role="tab"][aria-selected="true"]');
    expect(clean(selected!).trim()).toBe("Audio");
  });

  test("empty: the message and the upload tile; a failed list: the message and Try again", async () => {
    await mountPanel();
    expect(text()).toContain("Nothing here yet");
    expect(text()).toContain("Upload images, videos and audio to use in this clip.");
    expect(button("Upload files")).toBeDefined();
    await act(async () => root?.unmount());
    apiRuntime.queryClient.clear();
    server.pages.all = [new Error("down")];
    root = createRoot(browser.document.body.appendChild(browser.document.createElement("div")) as unknown as HTMLElement);
    await render(<LibraryPanel />);
    await settle();
    expect(text()).toContain("Couldn't load your files");
    server.pages.all = [[mediaRow(1, "image")]];
    await click(button("Try again"));
    await settle();
    expect(tile("photo-1.png")).not.toBeNull();
  });

  test("the list is read again when the window regains focus", async () => {
    server.pages.all = [[mediaRow(1, "image")]];
    await mountPanel();
    const before = mediaRequests().length;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await settle();
    expect(mediaRequests().length).toBeGreaterThan(before);
    focusManager.setFocused(undefined);
  });
});

describe("uploading", () => {
  test("the picker and a drop go to the engine with the tab's section; the clip is unchanged", async () => {
    await mountPanel();
    const before = studio.doc;
    await pickFiles([file("a.png"), file("b.mp4")]);
    expect(engine.added).toEqual([{ files: ["a.png", "b.mp4"], options: { section: "media" } }]);
    const panel = browser.document.querySelector("[data-library-panel]")!;
    const dataTransfer = { types: ["Files"], files: [file("c.mp3")], dropEffect: "none" };
    await act(async () => {
      const over = new browser.Event("dragover", { bubbles: true, cancelable: true });
      Object.defineProperty(over, "dataTransfer", { value: dataTransfer });
      panel.dispatchEvent(over);
    });
    expect(text()).toContain("Drop to upload");
    await act(async () => {
      const drop = new browser.Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", { value: dataTransfer });
      panel.dispatchEvent(drop);
    });
    expect(engine.added[1]).toEqual({ files: ["c.mp3"], options: { section: "media" } });
    expect(studio.doc).toBe(before);
    expect(text()).not.toContain("Drop to upload");
  });

  test("files in flight show as tiles", async () => {
    const uploading = { id: "u1", name: "big.mov", sizeBytes: 10, kind: "video", section: "media", scope: workspaceScope, phase: "uploading", progress: 0.4, message: null, canCancel: true, canRetry: false, canCheckAgain: false, asset: null } as unknown as UploadItem;
    const font = { ...uploading, id: "u2", name: "Font.ttf", kind: "font", section: "font" } as unknown as UploadItem;
    await mountPanel([uploading, font]);
    expect(text()).toContain("big.mov");
    expect(text()).toContain("Uploading… 40%");
    expect(text()).not.toContain("Font.ttf");
  });
});

describe("tile menus and actions", () => {
  test("visual tiles and audio tiles offer their own actions; Manage assets opens the library in a new tab", async () => {
    server.pages.all = [[mediaRow(1, "image"), mediaRow(2, "image", { animated: true }), mediaRow(3, "video"), mediaRow(4, "audio")]];
    await mountPanel();
    for (const name of ["photo-1.png", "loop-2.gif", "clip-3.mp4"]) expect(await menuLabels(name)).toEqual(["Add to timeline", "Add to main track", "Manage assets"]);
    expect(await menuLabels("track-4.mp3")).toEqual(["Add to timeline", "Add as sound effect", "Manage assets"]);
    await choose("photo-1.png", "Manage assets", () => null);
    expect(windowOpens).toEqual([["/asset-library", "_blank", "noopener"]]);
    // The panel stays.
    expect(tile("photo-1.png")).not.toBeNull();
  });

  test("Add to timeline (visual): the overlay is there before the click returns, from the tile's facts, with no request", async () => {
    server.pages.all = [[mediaRow(3, "video")]];
    await mountPanel();
    playhead = 5;
    const requests = server.requests.length;
    const changed = await choose("clip-3.mp4", "Add to timeline", () => studio.doc.studioEdits.mediaOverlays.length);
    expect(changed).toBe(1);
    expect(studio.doc.studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 5, asset: { id: uuid(3) } });
    expect(studio.visualAssets[0]).toMatchObject({ id: uuid(3), kind: "video", accessUrl: null, durationSec: 12, thumbnailUrl: "https://cdn.test/3.webp" });
    expect(studio.selectedMediaOverlayId).toBe(studio.doc.studioEdits.mediaOverlays[0]!.id);
    expect(server.requests.length).toBe(requests);
    expect(tile("clip-3.mp4")).not.toBeNull();
  });

  test("overlay refusals: 20 overlays, 4 at once, a video under half a second", async () => {
    server.pages.all = [[mediaRow(1, "image"), mediaRow(3, "video", { durationSec: 0.3 })]];
    await mountPanel();
    // Built through the real add command, so every overlay is one the schema keeps.
    const commands = (await import("../use-media-overlay-commands")).bindMediaOverlayCommands({
      getDocument: () => studio.doc,
      writeEdits: (next) => (studio.setStudioEdits as (n: StudioEdits) => { accepted: true })(next),
      playheadSec: () => playhead,
      clipBaseDurationSec: () => 60,
      visualAssets: () => studio.visualAssets,
      registerVisualAsset: studio.registerVisualAsset as (asset: StudioVisualAsset) => void,
      selectMediaOverlay: () => undefined,
      endCoalesce: () => undefined,
    });
    const facts = { id: uuid(80), title: "x.png", fingerprint: FP, mediaKind: "image" as const, contentType: "image/png", width: 100, height: 100, durationSec: null, thumbnailUrl: null };
    for (let index = 0; index < 4; index += 1) commands.addOverlayAtCompositeTime(facts, 0);
    playhead = 0;
    await choose("photo-1.png", "Add to timeline", () => null);
    expect(toasts.at(-1)).toEqual({ type: "info", title: "Too many overlays at once", description: "Up to 4 can show at the same time. Move the playhead or shorten one." });
    for (let index = 0; index < 16; index += 1) commands.addOverlayAtCompositeTime(facts, 10 + index * 3);
    expect(studio.doc.studioEdits.mediaOverlays).toHaveLength(20);
    playhead = 5;
    const sawToast = await choose("photo-1.png", "Add to timeline", () => toasts.at(-1)?.title);
    expect(sawToast).toBe("This clip has 20 overlays");
    expect(toasts.at(-1)?.description).toBe("Remove one to add another.");
    studio.doc = editorDocument();
    await choose("clip-3.mp4", "Add to timeline", () => null);
    expect(toasts.at(-1)).toEqual({ type: "info", title: "This video is too short", description: "An overlay needs at least half a second of video." });
  });

  test("Add to main track: the Scene Block is there before the click returns; playhead to its start; the toast", async () => {
    server.pages.all = [[mediaRow(3, "video", { durationSec: 90 })]];
    studio = freshStudio(editorDocument({ clipEndSec: 300 }));
    await mountPanel();
    const inserted = await choose("clip-3.mp4", "Add to main track", () => studio.doc.sceneBlocks.length);
    expect(inserted).toBe(1);
    expect(studio.doc.sceneBlocks[0]).toMatchObject({ anchorSec: 300, durationSec: 90, content: { kind: "video", fit: "contain", volume: 100, muted: false } });
    expect(seeks).toEqual([300]);
    expect(studio.visualAssets[0]).toMatchObject({ id: uuid(3), accessUrl: null });
    expect(toasts.at(-1)).toEqual({ type: "success", title: "Added to the end of your clip" });
  });

  test("Add to main track: shortened, and no room", async () => {
    server.pages.all = [[mediaRow(3, "video", { durationSec: 100 }), mediaRow(1, "image")]];
    studio = freshStudio(editorDocument({ sceneBlocks: [colorScene(1, 0, 30), colorScene(2, 0, 30), colorScene(3, 0, 29.5)] }));
    await mountPanel();
    await choose("clip-3.mp4", "Add to main track", () => null);
    expect(toasts.at(-1)).toEqual({ type: "success", title: "Added the first 0:30", description: "Added scenes can total up to 2:00." });
    const before = studio.doc;
    const shown = await choose("photo-1.png", "Add to main track", () => toasts.at(-1)?.title);
    expect(shown).toBe("No room to add this");
    expect(toasts.at(-1)?.description).toBe("This clip's added scenes already total 2:00. Shorten or remove one first.");
    expect(studio.doc).toBe(before);
  });

  test("Add to timeline (audio): base time from the composition playhead, written before the click returns", async () => {
    const bed = { id: "bed", assetId: uuid(50), url: null, title: "Bed", startSec: 0, endSec: 3, sourceStartSec: 0, volume: 35, fadeInSec: 0, fadeOutSec: 0 };
    studio = freshStudio(editorDocument({ sceneBlocks: [colorScene(1, 0, 5)], studioEdits: { music: { ...studioEditsSchema.parse({}).music, blocks: [bed] } } }));
    server.pages.all = [[mediaRow(4, "audio")]];
    await mountPanel();
    playhead = 12;
    const count = await choose("track-4.mp3", "Add to timeline", () => studio.doc.studioEdits.music.blocks.length);
    expect(count).toBe(2);
    expect(studio.doc.studioEdits.music.blocks.find((block) => block.assetId === uuid(4))).toMatchObject({ startSec: 7, url: null });
    expect(studio.selectedMusicBlockId).not.toBeNull();
  });

  test("audio the music lane can't take: the Music panel's message, nothing changes", async () => {
    const blocks = Array.from({ length: 12 }, (_, index) => ({ id: `b${index}`, assetId: uuid(60 + index), url: null, title: null, startSec: index * 2, endSec: index * 2 + 1, sourceStartSec: 0, volume: 35, fadeInSec: 0, fadeOutSec: 0 }));
    studio = freshStudio(editorDocument({ studioEdits: { music: { ...studioEditsSchema.parse({}).music, blocks } } }));
    server.pages.all = [[mediaRow(4, "audio")]];
    await mountPanel();
    playhead = 50;
    const before = studio.doc;
    const title = await choose("track-4.mp3", "Add to timeline", () => toasts.at(-1)?.title);
    expect(title).toBe("The music lane is full");
    expect(studio.doc).toBe(before);
    playhead = 0.5;
    await choose("track-4.mp3", "Add to timeline", () => null);
    // Inside a block: that block takes the track ("replaced").
    expect(studio.doc.studioEdits.music.blocks[0]!.assetId).toBe(uuid(4));
  });

  test("Add as sound effect: at the playhead, volume 80, before the click returns; the limit message at 20", async () => {
    server.pages.all = [[mediaRow(4, "audio")]];
    await mountPanel();
    playhead = 2.5;
    const count = await choose("track-4.mp3", "Add as sound effect", () => studio.doc.studioEdits.sfx.length);
    expect(count).toBe(1);
    expect(studio.doc.studioEdits.sfx[0]).toMatchObject({ assetId: uuid(4), startSec: 2.5, volume: 80 });
    studio.doc = editorDocument({ studioEdits: { sfx: Array.from({ length: 20 }, (_, index) => ({ id: `s${index}`, assetId: uuid(70), title: null, startSec: index, volume: 80 })) } });
    const title = await choose("track-4.mp3", "Add as sound effect", () => toasts.at(-1)?.title);
    expect(title).toBe("This clip has 20 sound effects");
    expect(studio.doc.studioEdits.sfx).toHaveLength(20);
  });

  test("a file deleted in another tab: added locally; the refused save makes the list read again", async () => {
    server.pages.all = [[mediaRow(1, "image")]];
    await mountPanel();
    await choose("photo-1.png", "Add to timeline", () => null);
    expect(studio.doc.studioEdits.mediaOverlays).toHaveLength(1);
    const before = mediaRequests().length;
    server.pages.all = [[]];
    studio.saveIssue = { kind: "missing-media", message: "A file was deleted", layers: { overlayIds: [studio.doc.studioEdits.mediaOverlays[0]!.id] } };
    await render();
    await settle();
    expect(mediaRequests().length).toBeGreaterThan(before);
    expect(tile("photo-1.png")).toBeNull();
  });
});

describe("gates and states", () => {
  test("without the upload entitlement: tiles show; uploading and every Add open the uploads prompt", async () => {
    studio.upgradePrompts = { uploads: pro, scenes: null };
    server.pages.all = [[mediaRow(1, "image"), mediaRow(4, "audio")]];
    await mountPanel();
    expect(tile("photo-1.png")).not.toBeNull();
    expect(text()).toContain("Adding your own files needs Pro.");
    await click(button("Upload files (plan upgrade needed)"));
    expect(upgrades).toEqual([pro]);
    expect(engine.added).toEqual([]);
    const before = studio.doc;
    for (const label of ["Add to timeline", "Add to main track"]) await choose("photo-1.png", label, () => null);
    for (const label of ["Add to timeline", "Add as sound effect"]) await choose("track-4.mp3", label, () => null);
    expect(upgrades).toEqual([pro, pro, pro, pro, pro]);
    expect(studio.doc).toBe(before);
  });

  test("Add to main track without scenes opens the scenes prompt; overlays still add", async () => {
    studio.upgradePrompts = { uploads: null, scenes: creator };
    studio.sceneWriteCapabilities = { cards: false, images: false, videos: false, templates: false };
    server.pages.all = [[mediaRow(1, "image")]];
    await mountPanel();
    await choose("photo-1.png", "Add to main track", () => null);
    expect(upgrades).toEqual([creator]);
    expect(studio.doc.sceneBlocks).toHaveLength(0);
    await choose("photo-1.png", "Add to timeline", () => null);
    expect(studio.doc.studioEdits.mediaOverlays).toHaveLength(1);
  });

  test("read-only: tiles show, no upload, only Manage assets", async () => {
    studio.documentWritable = false;
    server.pages.all = [[mediaRow(1, "image"), mediaRow(4, "audio")]];
    await mountPanel();
    expect(tile("photo-1.png")).not.toBeNull();
    expect(button("Upload files")).toBeUndefined();
    expect(browser.document.querySelector("input[data-library-upload-input]")).toBeNull();
    expect(await menuLabels("photo-1.png")).toEqual(["Manage assets"]);
    expect(await menuLabels("track-4.mp3")).toEqual(["Manage assets"]);
  });

  test("no control in the panel is disabled", async () => {
    studio.upgradePrompts = { uploads: pro, scenes: creator };
    server.pages.all = [[mediaRow(1, "image")]];
    await mountPanel();
    expect(allButtons().filter((entry) => entry.disabled || entry.getAttribute("aria-disabled") === "true")).toEqual([]);
  });
});

// --- The Motion Graphic image slot ---------------------------------------------------------------------------------
describe("graphic image slot", () => {
  const onChange = mock((_image: unknown) => {});
  afterEach(() => onChange.mockReset());
  const slot = (target = "graphic-a:photo", change: (image: unknown) => void = onChange) => <GraphicImageSlot target={target} label="Photo" shape="rounded" initials="" value={null} onChange={change} />;
  async function pick(name: string, type: string) {
    const input = browser.document.querySelector('input[aria-label="Upload Photo"]') as unknown as HTMLInputElement;
    Object.defineProperty(input, "files", { value: [file(name, type)], configurable: true });
    await act(async () => {
      input.dispatchEvent(new browser.Event("change", { bubbles: true }) as unknown as Event);
    });
  }

  test("an animated GIF is refused before any upload", async () => {
    await mount(slot());
    await pick("loop.gif", "image/gif");
    expect(text()).toContain("Choose a still image.");
    expect(engine.added).toEqual([]);
  });

  test("a still image goes through the engine and fills the slot when it is ready", async () => {
    await mount(slot());
    await pick("face.png", "image/png");
    expect(engine.added).toEqual([{ files: ["face.png"], options: { section: "image" } }]);
    await finishUpload("task-1", mediaRow(7, "image"));
    expect(onChange.mock.calls).toEqual([[{ kind: "visual_asset", id: uuid(7), fingerprint: FP }]]);
    expect(studio.visualAssets[0]).toMatchObject({ id: uuid(7), accessUrl: null, provenance: "uploaded" });
    // Another file's answer is not this slot's.
    await finishUpload("task-9", mediaRow(8, "image"));
    expect(onChange.mock.calls).toHaveLength(1);
  });

  test("while uploading the slot says so; cancelled from the tray, it stops waiting", async () => {
    await mount(slot());
    await pick("face.png", "image/png");
    engine.uploads = [{ id: "task-1", name: "face.png", sizeBytes: 1, kind: "image", section: "image", scope: workspaceScope, phase: "uploading", progress: 0.5, message: null, canCancel: true, canRetry: false, canCheckAgain: false, asset: null } as unknown as UploadItem];
    await render();
    expect(text()).toContain("Uploading… 50% face.png");
    engine.uploads = [];
    await render();
    await settle(1);
    await finishUpload("task-1", mediaRow(7, "image"));
    expect(onChange).not.toHaveBeenCalled();
  });

  // Two graphics of the same template share the settings form, so selecting B keeps this slot mounted with B's callback.
  test("an upload started on graphic A and finishing while graphic B is selected fills neither", async () => {
    const onB = mock((_image: unknown) => {});
    await mount(slot());
    await pick("face.png", "image/png");
    engine.uploads = [{ id: "task-1", name: "face.png", sizeBytes: 1, kind: "image", section: "image", scope: workspaceScope, phase: "uploading", progress: 0.5, message: null, canCancel: true, canRetry: false, canCheckAgain: false, asset: null } as unknown as UploadItem];
    await render(slot("graphic-b:photo", onB));
    expect(text()).not.toContain("face.png");
    await finishUpload("task-1", mediaRow(7, "image"));
    expect(onB).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(studio.visualAssets).toEqual([]);
  });

  test("an upload started on graphic A is not applied after switching to B and back to A", async () => {
    const onB = mock((_image: unknown) => {});
    await mount(slot());
    await pick("face.png", "image/png");
    await render(slot("graphic-b:photo", onB));
    await render(slot());
    await finishUpload("task-1", mediaRow(7, "image"));
    expect(onB).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    expect(studio.visualAssets).toEqual([]);
    // The slot is free again: a new upload on A fills A.
    await pick("face2.png", "image/png");
    await finishUpload("task-2", mediaRow(8, "image"));
    expect(onChange.mock.calls).toEqual([[{ kind: "visual_asset", id: uuid(8), fingerprint: FP }]]);
  });

  test("an upload that finishes after the graphic was deleted is not applied", async () => {
    await mount(slot());
    await pick("face.png", "image/png");
    // Deleting the graphic closes its settings, which unmounts the slot.
    await render(null);
    await finishUpload("task-1", mediaRow(7, "image"));
    expect(onChange).not.toHaveBeenCalled();
    expect(studio.visualAssets).toEqual([]);
  });
});
