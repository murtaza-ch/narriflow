import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode, useState } from "react";
import type { Root } from "react-dom/client";
import type { AssetUploadContextValue } from "@/lib/asset-upload/asset-upload-provider";
import type { AddFilesOptions, ReadyEvent, ReadyListener, UploadItem } from "@/lib/asset-upload/upload-engine";
import type { BrandApiValue } from "./brand-api";
import type { BrandFontChoice } from "./brand-fonts";

/**
 * The brand kit's three uploads (a font slot, the scene dialog's image picker, the music picker) mounted with real
 * React, Chakra and TanStack Query against a fake upload engine that honours `isCurrent()` as the real one does. Run by
 * `library-uploads-browser.test.ts` in its own process.
 */

const browser = new Window({ url: "http://localhost:3000/brand-kit/p1", width: 1280, height: 900 });

const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...navigation,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, prefetch() {} }),
  useParams: () => ({ id: "p1" }),
  usePathname: () => "/brand-kit/p1",
}));
const toasts: { type?: string; title?: string }[] = [];
const toasterModule = await import("@narriflow/ui/components/toaster");
mock.module("@narriflow/ui/components/toaster", () => ({
  ...toasterModule,
  toaster: { ...toasterModule.toaster, create: (toast: (typeof toasts)[number]) => toasts.push(toast) },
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
    history: browser.history,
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
    File: browser.File,
    Audio: class {
      addEventListener() {}
      removeEventListener() {}
      pause() {}
    },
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

const PROFILE = "30000000-0000-4000-8000-000000000001";
const OTHER_PROFILE = "30000000-0000-4000-8000-000000000002";
const FONT_ID = "40000000-0000-4000-8000-000000000001";
const MEDIA_ID = "50000000-0000-4000-8000-000000000001";
const AUDIO_ID = "60000000-0000-4000-8000-000000000001";

const face = { name: "Acme", file: "", assName: "Acme", weight: 400, style: "normal", ascent: 0.9, descent: 0.2, capHeight: 0.7 };
const libraryFont = (n: number): BrandFontChoice => ({
  id: `40000000-0000-4000-8000-00000000010${n}`,
  family: `Family ${n}`,
  style: "Regular",
  weight: 400,
  fingerprint: "a".repeat(64),
  accessUrl: null,
  face: face as unknown as BrandFontChoice["face"],
});
const fontEvent = (taskId: string): ReadyEvent => ({
  taskId,
  section: "font",
  duplicate: false,
  asset: { kind: "font", row: { id: FONT_ID, family: "Acme Sans" } as never },
});
const mediaEvent = (taskId: string, kind: "image" | "audio", id: string, title = "file"): ReadyEvent => ({
  taskId,
  section: kind,
  duplicate: false,
  asset: { kind: "media", row: { id, kind, title } as never },
});

// --- The fake engine ---------------------------------------------------------------------------------------------
interface Engine {
  added: { files: string[]; options: AddFilesOptions }[];
  listeners: { listener: ReadyListener; isCurrent?: () => boolean }[];
  actions: string[];
  /** Finishes a file the way the engine does: only listeners whose `isCurrent()` holds hear it. */
  finish(event: ReadyEvent): Promise<void>;
  setUploads(items: UploadItem[]): Promise<void>;
}

let engine: Engine;
let rerender: () => Promise<void>;
let root: Root | null = null;

function fakeEngine(): { engine: Engine; value: () => AssetUploadContextValue } {
  let uploads: UploadItem[] = [];
  let next = 0;
  const state: Engine = {
    added: [],
    listeners: [],
    actions: [],
    async finish(event) {
      await act(async () => {
        for (const entry of [...state.listeners]) {
          if (entry.isCurrent && !entry.isCurrent()) continue;
          entry.listener(event);
        }
      });
      await settle();
    },
    async setUploads(items) {
      uploads = items;
      await rerender();
      await settle();
    },
  };
  const value = (): AssetUploadContextValue => ({
    uploads,
    addFiles: (files, options) => {
      state.added.push({ files: Array.from(files, (file) => file.name), options });
      next += 1;
      return [`task-${next}`];
    },
    cancel: (id) => state.actions.push(`cancel:${id}`),
    retry: (id) => state.actions.push(`retry:${id}`),
    checkAgain: (id) => state.actions.push(`check:${id}`),
    dismiss: (id) => state.actions.push(`dismiss:${id}`),
    onReady: (listener, isCurrent) => {
      const entry = { listener, isCurrent };
      state.listeners.push(entry);
      return () => {
        const index = state.listeners.indexOf(entry);
        if (index >= 0) state.listeners.splice(index, 1);
      };
    },
    openUpgrade: (tier) => state.actions.push(`upgrade:${tier}`),
  });
  return { engine: state, value };
}

const item = (overrides: Partial<UploadItem>): UploadItem => ({
  id: "task-1",
  name: "file",
  sizeBytes: 1024,
  kind: "font",
  section: "font",
  scope: { userId: "user_1", workspaceId: "w1" },
  phase: "uploading",
  progress: 0,
  message: null,
  canCancel: true,
  canRetry: false,
  canCheckAgain: false,
  asset: null,
  ...overrides,
});

// --- The brand API -----------------------------------------------------------------------------------------------
const memberships: { profileId: string; body: Record<string, unknown> }[] = [];
/** The membership write the brand API makes; a test may hold it to model a slow request. */
const held = {
  setProfileMembership: async (profileId: string, body: Record<string, unknown>) => {
    memberships.push({ profileId, body });
    return { id: profileId };
  },
};
let ownAudio: Record<string, unknown>[] = [];
/** Pages of the Workspace's own audio after the first (`ownAudio`), fetched by Load more; one may fail once. */
let ownAudioMore: Record<string, unknown>[][] = [];
let failNextOwnPage = false;
let curatedAudio: Record<string, unknown>[] = [];

function brandApi(QueryClient: typeof import("@tanstack/react-query").QueryClient): BrandApiValue {
  return {
    scope: { userId: "user_1", workspaceId: "w1" },
    queries: {
      // Like the server: a curated-only request carries no user rows.
      audioAssets: (filters: { scope?: string }) => ({ queryKey: ["brand", "audio", filters], queryFn: async () => ({ assets: filters.scope === "curated" ? curatedAudio.filter((row) => row.scope !== "user") : curatedAudio, nextOffset: null }) }),
      validationJob: (id: string) => ({ queryKey: ["brand", "job", id], queryFn: async () => null }),
    },
    library: {
      media: (filters: unknown) => ({
        queryKey: ["library", "media", filters],
        initialPageParam: null,
        queryFn: async ({ pageParam }: { pageParam: number | null }) => {
          const index = pageParam ?? 0;
          if (index > 0 && failNextOwnPage) {
            failNextOwnPage = false;
            throw new Error("offline");
          }
          const items = index === 0 ? ownAudio : (ownAudioMore[index - 1] ?? []);
          return { items, nextCursor: index < ownAudioMore.length ? index + 1 : null };
        },
        getNextPageParam: (last: { nextCursor: number | null }) => last.nextCursor,
      }),
    },
    mutations: {
      setProfileMembership: (profileId: string, body: Record<string, unknown>) => held.setProfileMembership(profileId, body),
    },
    queryClient: new QueryClient(),
    invalidate: async () => {},
    applyProfile: async () => {},
    applyLook: async () => {},
    createIntent: () => ({ keyFor: () => "key", complete: () => {} }),
  } as unknown as BrandApiValue;
}

// --- Mounting ----------------------------------------------------------------------------------------------------
let createRoot: typeof import("react-dom/client").createRoot;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let QueryClient: typeof import("@tanstack/react-query").QueryClient;
let QueryClientProvider: typeof import("@tanstack/react-query").QueryClientProvider;
let AssetUploadContext: typeof import("@/lib/asset-upload/asset-upload-provider").AssetUploadContext;
let BrandApiContext: typeof import("./brand-api").BrandApiContext;
let ProfileFontRoles: typeof import("./profile-font-roles").ProfileFontRoles;
let ProfileAudioPicker: typeof import("./profile-audio-picker").ProfileAudioPicker;
let SceneEditor: typeof import("../[id]/scene-dialog").SceneEditor;
let textContent: typeof import("./scene-media").textContent;

beforeAll(async () => {
  installBrowserGlobals();
  ({ createRoot } = await import("react-dom/client"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
  ({ QueryClient, QueryClientProvider } = await import("@tanstack/react-query"));
  ({ AssetUploadContext } = await import("@/lib/asset-upload/asset-upload-provider"));
  ({ BrandApiContext } = await import("./brand-api"));
  ({ ProfileFontRoles } = await import("./profile-font-roles"));
  ({ ProfileAudioPicker } = await import("./profile-audio-picker"));
  ({ SceneEditor } = await import("../[id]/scene-dialog"));
  ({ textContent } = await import("./scene-media"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  memberships.length = 0;
  toasts.length = 0;
  ownAudio = [];
  ownAudioMore = [];
  failNextOwnPage = false;
  curatedAudio = [];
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

/** Mounts `view()` (read again on each rerender) inside the providers, with a fresh fake engine. */
async function mount(view: () => ReactNode) {
  const container = browser.document.createElement("div") as unknown as HTMLElement;
  browser.document.body.appendChild(container as unknown as never);
  root = createRoot(container);
  const fake = fakeEngine();
  engine = fake.engine;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const api = brandApi(QueryClient);
  rerender = () =>
    act(async () =>
      root?.render(
        <ChakraProvider value={system}>
          <QueryClientProvider client={queryClient}>
            <BrandApiContext.Provider value={api}>
              <AssetUploadContext.Provider value={fake.value()}>{view()}</AssetUploadContext.Provider>
            </BrandApiContext.Provider>
          </QueryClientProvider>
        </ChakraProvider>,
      ),
    );
  await rerender();
  await settle();
}

async function unmount() {
  await act(async () => root?.unmount());
  root = null;
}

function clean(node: Element | ParentNode): string {
  const copy = (node as unknown as HTMLElement).cloneNode(true) as HTMLElement;
  for (const style of [...copy.querySelectorAll("style")]) style.remove();
  return copy.textContent ?? "";
}
const text = () => clean(browser.document.body as unknown as ParentNode);
const button = (name: string) =>
  ([...browser.document.querySelectorAll("button")] as unknown as HTMLButtonElement[]).find(
    (entry) => entry.getAttribute("aria-label") === name || clean(entry).trim() === name,
  );

async function click(target: Element | undefined | null) {
  if (!target) throw new Error("Nothing to click");
  await act(async () => {
    (target as HTMLElement).click();
  });
  await settle(3);
}

async function pick(input: Element | null | undefined, name: string) {
  if (!input) throw new Error("No file input");
  const file = new browser.File(["x"], name) as unknown as File;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new browser.Event("change", { bubbles: true }) as unknown as Event);
  });
  await settle(3);
}

// --- Font slots --------------------------------------------------------------------------------------------------
function fontRoles({ profileId = PROFILE, fonts = [] as BrandFontChoice[], tier = "pro", canManage = true } = {}) {
  return () => (
    <ProfileFontRoles
      key={profileId}
      profileId={profileId}
      memberships={[]}
      fonts={fonts}
      canManage={canManage}
      requirement={null}
      upgrade={null}
      tier={tier}
    />
  );
}

async function uploadDisplayFont() {
  const before = engine.added.length;
  await click(button("Upload a Display font"));
  const input = browser.document.querySelector('input[type="file"][accept*=".woff2"]');
  await pick(input, "Acme.ttf");
  // The licence comes first.
  expect(text()).toContain("I have permission to use and embed this font in videos.");
  expect(engine.added).toHaveLength(before);
  await click(browser.document.querySelector('input[type="checkbox"]'));
  await click(button("Upload font"));
}

describe("a kit's font slot", () => {
  test("asks for the licence, uploads through the engine, then puts the ready font in that slot", async () => {
    let profileId = PROFILE;
    let view = fontRoles({ profileId });
    await mount(() => view());
    await uploadDisplayFont();
    expect(engine.added).toEqual([{ files: ["Acme.ttf"], options: { section: "font", licenseConfirmed: true } }]);
    expect(engine.listeners.length).toBeGreaterThan(0);
    expect(engine.listeners.every((entry) => entry.isCurrent?.() === true)).toBe(true);

    await engine.setUploads([item({ id: "task-1", name: "Acme.ttf", phase: "uploading", progress: 0.4 })]);
    expect(text()).toContain("Uploading… 40%");

    await engine.finish(fontEvent("task-1"));
    expect(memberships).toEqual([{ profileId: PROFILE, body: { kind: "font", role: "display", resourceId: FONT_ID, position: 0 } }]);

    // A file of another task (another slot's) is never applied here.
    memberships.length = 0;
    await engine.finish(fontEvent("task-99"));
    expect(memberships).toEqual([]);

    // The screen moves to another kit while a second upload is running: it lands in the library only.
    await uploadDisplayFont();
    profileId = OTHER_PROFILE;
    view = fontRoles({ profileId });
    await rerender();
    await settle();
    await engine.finish(fontEvent("task-2"));
    expect(memberships).toEqual([]);
  });

  test("a file that is not a font is refused at once, without the licence question", async () => {
    await mount(fontRoles());
    await click(button("Upload a Display font"));
    await pick(browser.document.querySelector('input[type="file"][accept*=".woff2"]'), "notes.txt");
    expect(text()).not.toContain("I have permission");
    // Handed to the engine unconfirmed: it shows the refusal.
    expect(engine.added).toEqual([{ files: ["notes.txt"], options: { section: "font" } }]);
  });

  test("a slot unmounted while its font is checked applies nothing: its isCurrent() turns false", async () => {
    await mount(fontRoles());
    await uploadDisplayFont();
    const guards = engine.listeners.map((entry) => entry.isCurrent);
    await unmount();
    expect(guards.length).toBeGreaterThan(0);
    expect(guards.every((guard) => guard?.() === false)).toBe(true);
    await engine.finish(fontEvent("task-1"));
    expect(memberships).toEqual([]);
  });

  test("a refused or cancelled upload leaves the slot unchanged and shows the engine's message", async () => {
    await mount(fontRoles());
    await uploadDisplayFont();
    await engine.setUploads([
      item({ id: "task-1", name: "Acme.ttf", phase: "failed", message: { title: "“Acme.ttf” couldn't be read", description: "The file is damaged or isn't a real font." }, canRetry: false }),
    ]);
    expect(text()).toContain("“Acme.ttf” couldn't be read");
    expect(text()).toContain("The file is damaged or isn't a real font.");
    expect(memberships).toEqual([]);
    await click(button("Dismiss"));
    expect(engine.actions).toContain("dismiss:task-1");

    // Cancelled from the tray: the file leaves the list and the slot shows nothing more.
    await engine.setUploads([]);
    expect(text()).not.toContain("couldn't be read");
    expect(memberships).toEqual([]);
  });

  test("at Pro's font limit the slot says so before any upload starts, with Upgrade", async () => {
    await mount(fontRoles({ fonts: [libraryFont(1), libraryFont(2), libraryFont(3)], tier: "pro" }));
    await click(button("Upload a Display font"));
    expect(text()).toContain("You've used all 3 fonts");
    expect(text()).toContain("Business includes 20 fonts.");
    expect(text()).not.toContain("I have permission");
    await click(button("Upgrade"));
    expect(engine.actions).toContain("upgrade:business");
    expect(engine.added).toHaveLength(0);
  });

  test("at Business's font limit the slot asks for a delete", async () => {
    const fonts = Array.from({ length: 20 }, (_, index) => ({ ...libraryFont(1), id: `40000000-0000-4000-8000-0000000002${String(index).padStart(2, "0")}` }));
    await mount(fontRoles({ fonts, tier: "business" }));
    await click(button("Upload a Display font"));
    expect(text()).toContain("You've reached 20 fonts");
    expect(text()).toContain("Delete a font to add another.");
    expect(button("Upgrade")).toBeUndefined();
  });

  test("a viewer gets no upload control; Manage fonts opens the Asset library", async () => {
    await mount(fontRoles({ canManage: false }));
    expect(button("Upload a Display font")).toBeUndefined();
    expect(browser.document.querySelector('input[type="file"]')).toBeNull();
    const manage = [...browser.document.querySelectorAll("a")].find((anchor) => clean(anchor as unknown as Element).includes("Manage fonts"));
    expect(manage?.getAttribute("href")).toBe("/asset-library");
  });
});

// --- The scene dialog's picker -----------------------------------------------------------------------------------
const colors = { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: "#2438E8" };
function sceneEditor() {
  const context = { profileId: PROFILE, scenes: [], assets: [], colors, font: null, canManageDefaults: true, defaultsNotice: null };
  const draft = { name: "Intro", role: "intro" as const, durationSec: 3, makeDefault: true, kind: "image" as const, text: textContent(colors, null), media: null };
  return () => <SceneEditor draft={draft} onChange={() => {}} context={context} isNew heading={null} />;
}

/** The scene editor with its draft held in state, as the dialog holds it, recording every asset it picks. */
const scenePicks: string[] = [];
let sceneAssets: Record<string, unknown>[] = [];
let setSceneKind: (kind: "image" | "video") => void = () => {};
function statefulSceneEditor() {
  function Stateful() {
    const [draft, setDraft] = useState({ name: "Intro", role: "intro" as const, durationSec: 3, makeDefault: true, kind: "image" as "image" | "video", text: textContent(colors, null), media: null } as Parameters<typeof SceneEditor>[0]["draft"]);
    setSceneKind = (kind) => setDraft((prior) => ({ ...prior, kind }));
    const context = { profileId: PROFILE, scenes: [], assets: sceneAssets as never, colors, font: null, canManageDefaults: true, defaultsNotice: null };
    return (
      <SceneEditor
        draft={draft}
        onChange={(next) => {
          if (next.media && next.media.kind !== "color" && next.media !== draft.media) scenePicks.push(next.media.asset.id);
          setDraft(next);
        }}
        context={context}
        isNew
        heading={null}
      />
    );
  }
  return () => <Stateful />;
}
const sceneImage = (id: string) => ({ id, title: id, kind: "image", fingerprint: "f", accessUrl: null, durationSec: null, missing: false });
const IMAGE_A = "50000000-0000-4000-8000-00000000000a";
const IMAGE_B = "50000000-0000-4000-8000-00000000000b";

describe("the scene dialog's upload", () => {
  test("goes through the engine, shows its progress, and adds the ready image to the brand", async () => {
    await mount(sceneEditor());
    const input = browser.document.querySelector('input[type="file"]');
    expect(input?.getAttribute("accept")).toContain(".gif");
    await pick(input, "Loop.gif");
    expect(engine.added).toEqual([{ files: ["Loop.gif"], options: { section: "image" } }]);
    await engine.setUploads([item({ id: "task-1", name: "Loop.gif", kind: "image", section: "image", phase: "checking" })]);
    expect(text()).toContain("Checking…");
    await engine.finish(mediaEvent("task-1", "image", MEDIA_ID));
    expect(memberships).toEqual([{ profileId: PROFILE, body: { kind: "asset", resourceId: MEDIA_ID, role: "image", position: 0 } }]);
  });

  test("closed while the file is checked: the file stays in the library and nothing is selected", async () => {
    await mount(sceneEditor());
    await pick(browser.document.querySelector('input[type="file"]'), "Still.png");
    const guards = engine.listeners.map((entry) => entry.isCurrent);
    await unmount();
    expect(guards.every((guard) => guard?.() === false)).toBe(true);
    await engine.finish(mediaEvent("task-1", "image", MEDIA_ID));
    expect(memberships).toEqual([]);
  });

  test("an older upload that stalled and finishes after a newer one never replaces the newer pick", async () => {
    scenePicks.length = 0;
    sceneAssets = [];
    await mount(statefulSceneEditor());
    await pick(browser.document.querySelector('input[type="file"]'), "A.png");
    // A stalls, which frees the Upload tile; B goes up and finishes first.
    await engine.setUploads([item({ id: "task-1", name: "A.png", kind: "image", section: "image", phase: "stalled", canCheckAgain: true })]);
    await pick(browser.document.querySelector('input[type="file"]'), "B.png");
    expect(engine.added.map((entry) => entry.files[0])).toEqual(["A.png", "B.png"]);
    await engine.finish(mediaEvent("task-2", "image", IMAGE_B));
    sceneAssets = [sceneImage(IMAGE_B)];
    await rerender();
    await settle();
    expect(scenePicks).toEqual([IMAGE_B]);

    // Check again in the tray finishes A: it still lands in the brand, but B stays picked.
    await engine.finish(mediaEvent("task-1", "image", IMAGE_A));
    sceneAssets = [sceneImage(IMAGE_B), sceneImage(IMAGE_A)];
    await rerender();
    await settle();
    expect(memberships.map((entry) => entry.body.resourceId)).toEqual([IMAGE_B, IMAGE_A]);
    expect(scenePicks).toEqual([IMAGE_B]);
  });

  test("an older upload that finishes before the brand refresh lists the newer one still leaves the newer pick", async () => {
    scenePicks.length = 0;
    sceneAssets = [];
    await mount(statefulSceneEditor());
    await pick(browser.document.querySelector('input[type="file"]'), "A.png");
    await engine.setUploads([item({ id: "task-1", name: "A.png", kind: "image", section: "image", phase: "stalled", canCheckAgain: true })]);
    await pick(browser.document.querySelector('input[type="file"]'), "B.png");
    // B joins the brand, but the refresh that lists it has not arrived when A finishes.
    await engine.finish(mediaEvent("task-2", "image", IMAGE_B));
    await settle();
    await engine.finish(mediaEvent("task-1", "image", IMAGE_A));
    await settle();
    expect(scenePicks).toEqual([]);
    sceneAssets = [sceneImage(IMAGE_B), sceneImage(IMAGE_A)];
    await rerender();
    await settle();
    expect(memberships.map((entry) => entry.body.resourceId)).toEqual([IMAGE_B, IMAGE_A]);
    expect(scenePicks).toEqual([IMAGE_B]);
  });

  test("switching Image to Video and back while the file uploads: it stays in the library, unattached and unpicked", async () => {
    scenePicks.length = 0;
    sceneAssets = [];
    await mount(statefulSceneEditor());
    await pick(browser.document.querySelector('input[type="file"]'), "A.png");
    await act(async () => setSceneKind("video"));
    await settle();
    await act(async () => setSceneKind("image"));
    await settle();
    await engine.finish(mediaEvent("task-1", "image", IMAGE_A));
    sceneAssets = [sceneImage(IMAGE_A)];
    await rerender();
    await settle();
    expect(memberships).toEqual([]);
    expect(scenePicks).toEqual([]);
  });

  test("a file uploading for Image is not shown on the Video picker, and Video's Upload stays usable", async () => {
    sceneAssets = [];
    await mount(statefulSceneEditor());
    await pick(browser.document.querySelector('input[type="file"]'), "Banner.png");
    await engine.setUploads([item({ id: "task-1", name: "Banner.png", kind: "image", section: "image", phase: "uploading", progress: 0.4 })]);
    expect(text()).toContain("Banner.png");
    await act(async () => setSceneKind("video"));
    await settle();
    expect(text()).not.toContain("Banner.png");
    expect(button("Upload")?.hasAttribute("disabled") ?? false).toBe(false);
  });

  test("a picker that leaves the kind while its file is being added picks nothing when it comes back", async () => {
    scenePicks.length = 0;
    sceneAssets = [];
    await mount(statefulSceneEditor());
    await pick(browser.document.querySelector('input[type="file"]'), "A.png");
    // The membership write is in flight when the person switches to Video and back.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = held.setProfileMembership;
    held.setProfileMembership = async (profileId, body) => {
      await gate;
      return original(profileId, body);
    };
    try {
      await engine.finish(mediaEvent("task-1", "image", IMAGE_A));
      await act(async () => setSceneKind("video"));
      await settle();
      await act(async () => setSceneKind("image"));
      await settle();
      await act(async () => release());
      sceneAssets = [sceneImage(IMAGE_A)];
      await rerender();
      await settle();
      expect(memberships.map((entry) => entry.body.resourceId)).toEqual([IMAGE_A]);
      expect(scenePicks).toEqual([]);
    } finally {
      held.setProfileMembership = original;
    }
  });
});

// --- The music picker --------------------------------------------------------------------------------------------
describe("the kit music picker", () => {
  test("lists the Workspace's own audio from the Asset library and uploads with the picker's kind", async () => {
    ownAudio = [{ id: AUDIO_ID, kind: "audio", title: "My jingle", durationSec: 12, animated: false, contentType: "audio/mpeg", sizeBytes: 1, width: null, height: null, fingerprint: "f", thumbnailUrl: null, createdAt: "2026-12-07T00:00:00.000Z" }];
    curatedAudio = [
      { id: "70000000-0000-4000-8000-000000000001", title: "Curated beat", durationSec: 30, moodTags: ["calm"], scope: "curated" },
      // An unfiltered audio list would carry the Workspace's own rows: the picker asks for curated ones, and lists its own once, from the Asset library.
      { id: AUDIO_ID, title: "My jingle", durationSec: 12, moodTags: [], scope: "user" },
    ];
    await mount(() => <ProfileAudioPicker profileId={PROFILE} attachedIds={[]} nextPosition={2} />);
    await click(button("Add audio"));
    expect(text()).toContain("Your audio");
    expect(text()).toContain("Curated beat");
    expect(text().split("My jingle")).toHaveLength(2);

    await click(button("Add My jingle"));
    expect(memberships).toEqual([{ profileId: PROFILE, body: { kind: "audio", resourceId: AUDIO_ID, position: 2 } }]);
    memberships.length = 0;

    await pick(browser.document.querySelector('input[type="file"]'), "Theme.mp3");
    expect(engine.added).toEqual([{ files: ["Theme.mp3"], options: { section: "audio", audioKind: "music" } }]);
    await engine.finish(mediaEvent("task-1", "audio", "60000000-0000-4000-8000-000000000002", "Theme"));
    expect(memberships).toEqual([{ profileId: PROFILE, body: { kind: "audio", resourceId: "60000000-0000-4000-8000-000000000002", position: 2 } }]);
    expect(toasts.some((toast) => toast.title === "Added Theme")).toBe(true);
  });

  test("a search that matches nothing loaded keeps Load more, and finds the track on a later page", async () => {
    const audioRow = (n: number, title: string) => ({ id: `60000000-0000-4000-8000-0000000${String(n).padStart(5, "0")}`, kind: "audio", title, durationSec: 12, animated: false, contentType: "audio/mpeg", sizeBytes: 1, width: null, height: null, fingerprint: "f", thumbnailUrl: null, createdAt: "2026-12-07T00:00:00.000Z" });
    ownAudio = Array.from({ length: 48 }, (_, index) => audioRow(index + 1, `Take ${index + 1}`));
    ownAudioMore = [[audioRow(49, "Old anthem")]];
    failNextOwnPage = true;
    await mount(() => <ProfileAudioPicker profileId={PROFILE} attachedIds={[]} nextPosition={0} />);
    await click(button("Add audio"));
    expect(button("Load more of yours")).toBeDefined();

    const input = browser.document.querySelector('input[aria-label="Search audio"]') as unknown as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, "value")!.set!.call(input, "anthem");
      input.dispatchEvent(new browser.Event("input", { bubbles: true }) as unknown as Event);
    });
    await act(async () => Bun.sleep(300));
    await settle();
    expect(text()).not.toContain("Take 1");
    expect(text()).not.toContain("No matching audio.");
    expect(text()).toContain("Nothing matches in the audio loaded so far.");

    // The next page fails once: it says so and Load more tries again.
    await click(button("Load more of yours"));
    expect(text()).toContain("Couldn't load more of your audio.");
    await click(button("Load more of yours"));
    expect(text()).toContain("Old anthem");
    expect(button("Load more of yours")).toBeUndefined();
    expect(button("Add Old anthem")).toBeDefined();
  });

  test("without the upload entitlement it keeps listing kept audio and Upload opens the upgrade", async () => {
    ownAudio = [{ id: AUDIO_ID, kind: "audio", title: "Kept track", durationSec: 12, animated: false, contentType: "audio/mpeg", sizeBytes: 1, width: null, height: null, fingerprint: "f", thumbnailUrl: null, createdAt: "2026-12-07T00:00:00.000Z" }];
    const uploadLock = { message: "Uploads are on Pro.", upgrade: { tier: "pro" as const, headline: "Upgrade to upload your own audio" } };
    await mount(() => <ProfileAudioPicker profileId={PROFILE} attachedIds={[]} nextPosition={0} uploadLock={uploadLock} />);
    await click(button("Add audio"));
    expect(text()).toContain("Kept track");
    expect(browser.document.querySelector('input[type="file"]')).toBeNull();
    expect(button("Add Kept track")).toBeDefined();
  });
});
