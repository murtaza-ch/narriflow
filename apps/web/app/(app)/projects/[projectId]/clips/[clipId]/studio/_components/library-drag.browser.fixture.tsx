import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { createApiRuntime } from "@narriflow/api-client/core";
import {
  applyEditorAction,
  captionPresetSchema,
  type EditorDocument,
  editorDocumentSchema,
  type SceneBlock,
  type StudioEdits,
  type StudioMediaOverlay,
  type StudioMusicBlock,
  studioEditsSchema,
} from "@narriflow/validators";
import { Window } from "happy-dom";
import { act, useRef } from "react";
import type { Root } from "react-dom/client";
import type { AssetUploadContextValue } from "@/lib/asset-upload/asset-upload-provider";
import type { DropBand } from "./library-drag";
import type { StudioVisualAsset } from "./studio-shell";

/**
 * Dragging a "My library" tile onto the timeline, mounted: the real panel, the real actions and overlay commands,
 * the real drag session, chip and drop layer, over a fake Studio whose document changes through the editor's own
 * actions and a small stand-in timeline that registers through `useLibraryDropSurface` exactly as `timeline.tsx`
 * does. Run by `library-drag-layer.test.ts` in its own process.
 *
 * On screen: the strip spans x 100..900, y 500..800; composition time 0 is at x 120; 10 px per second.
 * Lanes (client y): Video 530..570, Scenes 574..604 (with scenes), Media 610..636 (with overlays or a visual drag),
 * Music 700..730.
 */

const browser = new Window({ url: "http://localhost:3000/studio", width: 1280, height: 900 });

// --- Fixtures ----------------------------------------------------------------------------------------------------
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FP = "d".repeat(64);
const pro = { tier: "pro" as const, headline: "Upgrade to add your own uploads", highlight: "Uploads" };
const creator = { tier: "creator" as const, headline: "Upgrade to add scenes", highlight: "Scenes" };

function mediaRow(n: number, kind: "image" | "gif" | "video" | "audio", overrides: Record<string, unknown> = {}) {
  const fileKind = kind === "gif" ? "image" : kind;
  return {
    id: uuid(n),
    kind: fileKind,
    animated: kind === "gif",
    title: kind === "audio" ? `track-${n}.mp3` : kind === "video" ? `clip-${n}.mp4` : kind === "gif" ? `loop-${n}.gif` : `photo-${n}.png`,
    contentType: kind === "video" ? "video/mp4" : kind === "audio" ? "audio/mpeg" : kind === "gif" ? "image/gif" : "image/png",
    sizeBytes: 1000,
    width: kind === "audio" ? null : 1280,
    height: kind === "audio" ? null : 720,
    durationSec: kind === "image" ? null : kind === "gif" ? 4 : 12,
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

function overlay(n: number, startSec: number, endSec: number): StudioMediaOverlay {
  return {
    id: uuid(n),
    asset: { kind: "visual_asset", id: uuid(99), fingerprint: FP },
    startSec,
    endSec,
    sourceStartSec: 0,
    centerXPct: 50,
    centerYPct: 50,
    scale: 1,
    rotationDeg: 0,
    crop: { x: 0, y: 0, width: 1, height: 1 },
  };
}

function musicBlock(n: number, startSec: number, endSec: number | null): StudioMusicBlock {
  return { id: uuid(n), assetId: uuid(50), url: null, title: "Bed", startSec, endSec, sourceStartSec: 0, volume: 35, fadeInSec: 0, fadeOutSec: 0 };
}

function editorDocument(options: { clipEndSec?: number; sceneBlocks?: SceneBlock[]; studioEdits?: Partial<StudioEdits> } = {}): EditorDocument {
  const parsed = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: options.clipEndSec ?? 60, captionPreset: captionPresetSchema.parse({}), transcriptSlice: [],
    studioEdits: { ...studioEditsSchema.parse({}), ...options.studioEdits }, brollUrl: null, deletedRanges: [],
  });
  return (options.sceneBlocks ?? []).reduce((doc, scene) => applyEditorAction(doc, { type: "insertSceneBlock", scene }), parsed);
}
const withMusic = (blocks: StudioMusicBlock[]) => ({ music: { ...studioEditsSchema.parse({}).music, blocks } });

// --- The fake server ---------------------------------------------------------------------------------------------
let rows: Row[] = [];
const requests: URL[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const apiRuntime = createApiRuntime({
  baseUrl: "https://api.test",
  getToken: async () => "token",
  fetch: (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    requests.push(url);
    if (url.pathname.endsWith("/asset-library/media")) return json({ items: rows, nextCursor: null });
    throw new Error(`Unexpected request ${url.pathname}`);
  }) as typeof fetch,
});
apiRuntime.queryClient.setDefaultOptions({ queries: { retry: false } });
apiRuntime.setIdentity("user_1");
apiRuntime.selectWorkspace("ws_1");
mock.module("../../../../../../../_components/api-provider", () => ({
  useApiRuntime: () => apiRuntime,
  useWorkspaceScope: () => ({ userId: "user_1", workspaceId: "ws_1" }),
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

// Scene ids from `crypto.randomUUID`, made repeatable so two paths can be compared document for document.
let idCounter = 0;
spyOn(crypto, "randomUUID").mockImplementation(() => uuid(5000 + idCounter++) as `${string}-${string}-${string}-${string}-${string}`);

// --- The fake Studio -----------------------------------------------------------------------------------------------
interface FakeStudio extends Record<string, unknown> {
  doc: EditorDocument;
  visualAssets: StudioVisualAsset[];
}
let playhead = 0;
const seeks: number[] = [];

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
    // The Studio's own clock helpers over the fixture's document (the Music lane draws with them).
    compositeToBaseEdited: (sec: number) => clock.compositeToBaseEdited(s.doc, sec),
    baseEditedToComposite: (sec: number) => clock.baseEditedToComposite(s.doc, sec),
    // The real Music lane's other needs; none of its gestures run here.
    deselectMusicBlock: () => {
      s.selectedMusicBlockId = null;
    },
    splitSelectedMusicBlock: () => undefined,
    deleteSelectedMusicBlock: () => undefined,
    setActiveTool: () => undefined,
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
    get sceneBlocks() {
      return s.doc.sceneBlocks;
    },
    timelineSnapping: true,
    isInsertedSceneTime: (sec: number) => s.doc.sceneBlocks.some((scene) => sec >= scene.anchorSec && sec < scene.anchorSec + scene.durationSec),
    toolTarget: null,
    clearToolTarget: () => undefined,
    saveIssue: null,
    openTool: () => undefined,
  };
  return s;
}
let studio = freshStudio();
mock.module("./studio-shell", () => ({ useStudio: () => studio }));

// --- Mounting ----------------------------------------------------------------------------------------------------
let createRoot: typeof import("react-dom/client").createRoot;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let QueryClientProvider: typeof import("@tanstack/react-query").QueryClientProvider;
let AssetUploadContext: typeof import("@/lib/asset-upload/asset-upload-provider").AssetUploadContext;
let LibraryPanel: typeof import("./tool-panels/library-panel").LibraryPanel;
let layerModule: typeof import("./library-drag-layer");
let musicLaneModule: typeof import("./music-lane");
let clock: typeof import("./studio-editing-session");
let laneModule: typeof import("./media-lane");
let laneModel: typeof import("./media-lane-model");
let dragModule: typeof import("./library-drag");
let root: Root | null = null;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator, location: browser.location,
    HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement, HTMLButtonElement: browser.HTMLButtonElement,
    HTMLImageElement: browser.HTMLImageElement,
    Element: browser.Element, Node: browser.Node, Event: browser.Event, MouseEvent: browser.MouseEvent, PointerEvent: browser.PointerEvent,
    KeyboardEvent: browser.KeyboardEvent, FocusEvent: browser.FocusEvent, DragEvent: browser.DragEvent ?? browser.Event, File: browser.File,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
    },
    getComputedStyle: browser.getComputedStyle.bind(browser), CSS: browser.CSS,
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  ({ createRoot } = await import("react-dom/client"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
  ({ QueryClientProvider } = await import("@tanstack/react-query"));
  ({ AssetUploadContext } = await import("@/lib/asset-upload/asset-upload-provider"));
  ({ LibraryPanel } = await import("./tool-panels/library-panel"));
  layerModule = await import("./library-drag-layer");
  musicLaneModule = await import("./music-lane");
  clock = await import("./studio-editing-session");
  laneModule = await import("./media-lane");
  laneModel = await import("./media-lane-model");
  dragModule = await import("./library-drag");
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  apiRuntime.queryClient.clear();
  rows = [];
  requests.length = 0;
  studio = freshStudio();
  playhead = 0;
  toasts.length = 0;
  upgrades.length = 0;
  seeks.length = 0;
  idCounter = 0;
  timelineRenders = 0;
  showTimeline = true;
});
afterAll(() => browser.happyDOM.abort());

const uploads: AssetUploadContextValue = {
  uploads: [],
  addFiles: () => [],
  cancel: () => undefined,
  retry: () => undefined,
  checkAgain: () => undefined,
  dismiss: () => undefined,
  onReady: () => () => undefined,
  openUpgrade: () => undefined,
};

const STRIP = { left: 100, right: 900, top: 500, bottom: 800 };
const GUTTER = 20;
const PX_PER_SEC = 10;
const LANE = { video: 30, scenes: 74, media: 110, music: 200 } as const;
const laneY = (lane: keyof typeof LANE) => STRIP.top + LANE[lane] + 5;
const xAt = (compositeSec: number, scrollLeft = 0) => STRIP.left + GUTTER + compositeSec * PX_PER_SEC - scrollLeft;
let timelineRenders = 0;
let showTimeline = true;

const rect = (box: { left: number; right: number; top: number; bottom: number }) =>
  ({ ...box, x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top, toJSON: () => box }) as DOMRect;

/**
 * A stand-in for `timeline.tsx`'s drop wiring: the same hook, the same layer, the same drop-row rule, and the real
 * Media lane (ticket 21) and Music lane mounted as `timeline.tsx` mounts them, so a ghost can be compared with the
 * block the lane then paints.
 */
function FakeTimeline() {
  timelineRenders += 1;
  const stripRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const kind = layerModule.useLibraryDragKind();
  const doc = studio.doc;
  const total = doc.clipEndSec - doc.clipStartSec + doc.sceneBlocks.reduce((sum, scene) => sum + scene.durationSec, 0);
  const showMedia = doc.studioEdits.mediaOverlays.length > 0 || kind === "visual";
  const mediaRows = laneModel.mediaOverlayRows(doc.studioEdits.mediaOverlays, doc.clipEndSec - doc.clipStartSec);
  const mediaHeight = laneModule.mediaLaneHeight(mediaRows.count);
  const musicHeight = doc.studioEdits.music.blocks.length > 0 ? musicLaneModule.MUSIC_LANE_HEIGHT : musicLaneModule.MUSIC_LANE_EMPTY_HEIGHT;
  const bands: DropBand[] = [
    { lane: "video", top: LANE.video, height: 40 },
    ...(doc.sceneBlocks.length > 0 ? [{ lane: "scenes" as const, top: LANE.scenes, height: 30 }] : []),
    ...(showMedia ? [{ lane: "media" as const, top: LANE.media, height: mediaHeight }] : []),
    { lane: "music", top: LANE.music, height: musicHeight },
  ];
  const handle = layerModule.useLibraryDropSurface({
    stripRef,
    contentRef,
    layout: { leftGutter: GUTTER, pxPerSec: PX_PER_SEC, durationSec: total, width: total * PX_PER_SEC, snapping: true, bands },
  });
  return (
    <div
      data-strip=""
      data-media-row={showMedia ? "shown" : "hidden"}
      ref={(element) => {
        stripRef.current = element;
        if (!element) return;
        element.getBoundingClientRect = () => rect(STRIP);
        Object.defineProperty(element, "clientWidth", { configurable: true, value: STRIP.right - STRIP.left });
      }}
    >
      <div
        ref={(element) => {
          contentRef.current = element;
          if (!element) return;
          element.getBoundingClientRect = () => {
            const scroll = stripRef.current?.scrollLeft ?? 0;
            return rect({ left: STRIP.left - scroll, right: STRIP.left - scroll + 4000, top: STRIP.top, bottom: STRIP.bottom });
          };
        }}
      >
        <layerModule.LibraryDropLayer handle={handle} />
        {showMedia ? (
          <laneModule.MediaLane
            left={GUTTER}
            top={LANE.media}
            width={total * PX_PER_SEC}
            height={mediaHeight}
            rows={mediaRows.rows}
            pxPerSec={PX_PER_SEC}
            guideTop={0}
            guideHeight={300}
          />
        ) : null}
        <musicLaneModule.MusicLane
          left={GUTTER}
          top={LANE.music}
          width={total * PX_PER_SEC}
          height={musicHeight}
          pxPerSec={PX_PER_SEC}
          clipDurationSec={doc.clipEndSec - doc.clipStartSec}
          timelineDurationSec={total}
          visibleRange={{ startSec: 0, endSec: total }}
          guideTop={0}
          guideHeight={300}
        />
      </div>
    </div>
  );
}

function Studio() {
  return (
    <>
      <LibraryPanel />
      {showTimeline ? <FakeTimeline /> : null}
    </>
  );
}

async function settle(rounds = 4) {
  for (let index = 0; index < rounds; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function render() {
  await act(async () =>
    root?.render(
      <ChakraProvider value={system}>
        <QueryClientProvider client={apiRuntime.queryClient}>
          <AssetUploadContext.Provider value={uploads}>
            <Studio />
          </AssetUploadContext.Provider>
        </QueryClientProvider>
      </ChakraProvider>,
    ),
  );
}

async function mount(files: Row[], doc?: EditorDocument) {
  rows = files;
  apiRuntime.queryClient.clear();
  if (doc) studio = freshStudio(doc);
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await render();
  await settle();
}

function clean(node: Element | ParentNode): string {
  const copy = (node as unknown as HTMLElement).cloneNode(true) as HTMLElement;
  for (const style of [...copy.querySelectorAll("style")]) style.remove();
  return copy.textContent ?? "";
}
const q = <T extends Element = HTMLElement>(selector: string) => browser.document.querySelector(selector) as unknown as T | null;
const tile = (title: string) => q<HTMLButtonElement>(`button[aria-label^="${title},"]`);
const chip = () => q("[data-library-drag-chip]")!;
const ghost = () => q("[data-drop-ghost]") as HTMLElement;
const tint = (lane: string) => q(`[data-drop-tint="${lane}"]`) as HTMLElement;
const status = () => q("[data-library-drop-status]")!;
const openMenu = () => q('[role="menu"][data-state="open"]');
const cursorStyle = () => q("#library-drag-cursor")?.textContent ?? null;

function pointer(type: string, x: number, y: number, extra: Record<string, unknown> = {}) {
  return new browser.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, ...extra }) as unknown as Event;
}

/** Presses a tile, moves past the threshold and on to (x, y). Returns while still dragging. */
async function dragTo(title: string, x: number, y: number) {
  const element = tile(title);
  if (!element) throw new Error(`No tile ${title}`);
  await act(async () => {
    element.dispatchEvent(pointer("pointerdown", 10, 10));
    browser.dispatchEvent(pointer("pointermove", 30, 30));
  });
  await act(async () => {
    browser.dispatchEvent(pointer("pointermove", x, y));
  });
  return element;
}

/** Releases at (x, y) and returns what the document was right after the release handler ran, before any await. */
async function releaseAt(x: number, y: number): Promise<EditorDocument> {
  let seen: EditorDocument | null = null;
  await act(async () => {
    browser.dispatchEvent(pointer("pointerup", x, y));
    seen = studio.doc;
    // The click that follows a release on the tile must not open its menu.
    tile(rows[0]!.title)?.click();
  });
  await settle(2);
  return seen!;
}

function expectClean() {
  expect(chip().hasAttribute("data-dragging")).toBe(false);
  // The timeline may be gone (another clip): nothing of the drag is left either way.
  for (const lane of ["video", "scenes", "media", "music"]) expect(tint(lane)?.style.display ?? "none").toBe("none");
  expect(ghost()?.style.display ?? "none").toBe("none");
  expect(cursorStyle()).toBeNull();
  expect(dragModule.libraryDragKind()).toBeNull();
  for (const element of browser.document.querySelectorAll("[data-library-tile]")) expect((element as unknown as HTMLElement).style.opacity).toBe("");
}

// --- Tests -------------------------------------------------------------------------------------------------------
describe("starting", () => {
  test("a click with no movement opens the tile's menu; no drag starts", async () => {
    await mount([mediaRow(1, "image")]);
    await act(async () => {
      tile("photo-1.png")!.dispatchEvent(pointer("pointerdown", 10, 10));
      browser.dispatchEvent(pointer("pointermove", 13, 12));
      browser.dispatchEvent(pointer("pointerup", 13, 12));
      tile("photo-1.png")!.click();
    });
    await settle(2);
    expect(openMenu()).not.toBeNull();
    expectClean();
  });

  test("past 6 px: the chip follows with the file name, the tile dims, valid lanes tint and the Media drop row shows", async () => {
    await mount([mediaRow(1, "image")]);
    expect(q("[data-strip]")!.getAttribute("data-media-row")).toBe("hidden");
    const element = await dragTo("photo-1.png", xAt(20), laneY("media"));
    expect(chip().hasAttribute("data-dragging")).toBe(true);
    expect(chip().getAttribute("aria-hidden")).toBe("true");
    expect(clean(chip())).toContain("photo-1.png");
    expect(element.style.opacity).toBe("0.45");
    expect(q("[data-strip]")!.getAttribute("data-media-row")).toBe("shown");
    expect(tint("media").style.display).toBe("block");
    expect(tint("media").hasAttribute("data-active")).toBe(true);
    expect(tint("video").style.display).toBe("block");
    expect(tint("music").style.display).toBe("none");
    expect(ghost().getAttribute("data-tone")).toBe("ok");
    expect(ghost().getAttribute("aria-hidden")).toBe("true");
    expect(ghost().style.left).toBe(`${GUTTER + 200}px`);
    expect(ghost().style.width).toBe("20px");
    expect(clean(ghost())).toBe("0:20.0");
    await act(async () => {
      browser.document.dispatchEvent(new browser.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
    });
    expectClean();
  });

  test("moves paint without rendering the timeline again", async () => {
    await mount([mediaRow(1, "image")]);
    await dragTo("photo-1.png", xAt(10), laneY("media"));
    await settle(1);
    const renders = timelineRenders;
    for (let step = 0; step < 20; step += 1) {
      await act(async () => {
        browser.dispatchEvent(pointer("pointermove", xAt(10 + step), step % 2 ? laneY("media") : laneY("video")));
      });
    }
    expect(timelineRenders).toBe(renders);
    await releaseAt(500, 300);
  });

  test("touch never starts a drag; a read-only Studio starts none", async () => {
    await mount([mediaRow(1, "image")]);
    await act(async () => {
      tile("photo-1.png")!.dispatchEvent(pointer("pointerdown", 10, 10, { pointerType: "touch" }));
      browser.dispatchEvent(pointer("pointermove", xAt(20), laneY("media"), { pointerType: "touch" }));
    });
    expect(chip().hasAttribute("data-dragging")).toBe(false);
    await act(async () => browser.dispatchEvent(pointer("pointerup", xAt(20), laneY("media"), { pointerType: "touch" })));
    await act(async () => root?.unmount());
    root = null;
    studio.documentWritable = false;
    await mount([mediaRow(1, "image")]);
    const before = studio.doc;
    await dragTo("photo-1.png", xAt(20), laneY("media"));
    expect(chip().hasAttribute("data-dragging")).toBe(false);
    expect(await releaseAt(xAt(20), laneY("media"))).toBe(before);
  });

  test("without the upload entitlement: starting a drag opens the uploads prompt; no drag, no menu", async () => {
    studio.upgradePrompts = { uploads: pro, scenes: null };
    await mount([mediaRow(1, "image")]);
    const before = studio.doc;
    await dragTo("photo-1.png", xAt(20), laneY("media"));
    expect(upgrades).toEqual([pro]);
    expect(chip().hasAttribute("data-dragging")).toBe(false);
    expect(dragModule.libraryDragKind()).toBeNull();
    expect(await releaseAt(xAt(20), laneY("media"))).toBe(before);
    expect(openMenu()).toBeNull();
    expect(upgrades).toEqual([pro]);
  });

  test("a release outside the window after the press was refused leaves no listener to swallow the next click", async () => {
    studio.upgradePrompts = { uploads: pro, scenes: null };
    await mount([mediaRow(1, "image")]);
    await act(async () => {
      tile("photo-1.png")!.dispatchEvent(pointer("pointerdown", 10, 10));
      browser.dispatchEvent(pointer("pointermove", 30, 30));
    });
    expect(upgrades).toEqual([pro]);
    // The button was released out of sight; the next press and click (anywhere) must go through.
    await act(async () => browser.dispatchEvent(pointer("pointermove", 40, 40, { buttons: 0 })));
    const click = new browser.MouseEvent("click", { bubbles: true, cancelable: true }) as unknown as MouseEvent;
    await act(async () => {
      browser.dispatchEvent(pointer("pointerup", 40, 40));
      browser.document.body.dispatchEvent(click as unknown as Event);
    });
    expect(click.defaultPrevented).toBe(false);
  });

  test("a move with no button while the press is still waiting starts no drag", async () => {
    await mount([mediaRow(1, "image")]);
    await act(async () => {
      tile("photo-1.png")!.dispatchEvent(pointer("pointerdown", 10, 10));
      browser.dispatchEvent(pointer("pointermove", 12, 12, { buttons: 0 }));
      browser.dispatchEvent(pointer("pointermove", 80, 80, { buttons: 0 }));
    });
    expectClean();
  });
});

describe("dropping a visual tile", () => {
  test("on the Media lane: an overlay at the drop time, selected, written in the release handler; announced", async () => {
    await mount([mediaRow(1, "image")]);
    await dragTo("photo-1.png", xAt(20), laneY("media"));
    const after = await releaseAt(xAt(20), laneY("media"));
    expect(after.studioEdits.mediaOverlays).toHaveLength(1);
    expect(after.studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 20, endSec: 22, asset: { id: uuid(1) } });
    expect(studio.selectedMediaOverlayId).toBe(after.studioEdits.mediaOverlays[0]!.id);
    expect(studio.visualAssets[0]).toMatchObject({ id: uuid(1), accessUrl: null });
    expect(clean(status())).toBe("Added photo-1.png at 0:20.0");
    expect(toasts).toEqual([]);
    expect(openMenu()).toBeNull();
    expect(requests.filter((url) => !url.pathname.endsWith("/asset-library/media"))).toEqual([]);
    expectClean();
  });

  test("dropped inside an inserted scene, the overlay starts right after it", async () => {
    await mount([mediaRow(1, "image")], editorDocument({ sceneBlocks: [colorScene(1, 10, 5)] }));
    await dragTo("photo-1.png", xAt(12), laneY("media"));
    expect(ghost().style.left).toBe(`${GUTTER + 150}px`);
    const after = await releaseAt(xAt(12), laneY("media"));
    expect(after.studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 10, endSec: 12 });
    // Said where it landed (after the scene), not where the pointer was.
    expect(clean(status())).toBe("Added photo-1.png at 0:15.0");
  });

  test("within half a second of the clip end, it starts half a second before the end", async () => {
    await mount([mediaRow(1, "image")]);
    await dragTo("photo-1.png", xAt(59.7), laneY("media"));
    // Snapped to the clip end (60) and moved back so the minimum fits.
    expect(ghost().style.left).toBe(`${GUTTER + 595}px`);
    const after = await releaseAt(xAt(59.7), laneY("media"));
    expect(after.studioEdits.mediaOverlays[0]).toMatchObject({ startSec: 59.5, endSec: 60 });
    expect(clean(status())).toBe("Added photo-1.png at 0:59.5");
  });

  test("the real Media lane opens as the drop row, and the block it paints sits where the ghost was", async () => {
    await mount([mediaRow(3, "video")]);
    expect(q("[data-media-lane]")).toBeNull();
    await dragTo("clip-3.mp4", xAt(23.4), laneY("media"));
    expect(q("[data-media-lane]")).not.toBeNull();
    expect(q("[data-media-block]")).toBeNull();
    const ghostLeft = Number.parseFloat(ghost().style.left);
    const ghostWidth = Number.parseFloat(ghost().style.width);
    await releaseAt(xAt(23.4), laneY("media"));
    const block = q("[data-media-block]")!;
    const lane = q("[data-media-lane]")!;
    expect(block).not.toBeNull();
    // The lane sits at the gutter; its blocks are placed from the lane's left.
    expect(Number.parseFloat(lane.style.left || "0") + Number.parseFloat(block.style.left)).toBe(ghostLeft);
    expect(Number.parseFloat(block.style.width)).toBe(ghostWidth);
  });

  test("the 65th scene: the danger ghost says so, and release agrees (nothing added)", async () => {
    await mount([mediaRow(1, "image")], editorDocument({ sceneBlocks: Array.from({ length: 64 }, (_, index) => colorScene(200 + index, 0, 1)) }));
    await dragTo("photo-1.png", xAt(10), laneY("video"));
    expect(ghost().getAttribute("data-tone")).toBe("danger");
    expect(clean(ghost())).toBe("64 scenes");
    const before = studio.doc;
    expect(await releaseAt(xAt(10), laneY("video"))).toBe(before);
    expect(toasts.at(-1)?.title).toBe("Your clip is unchanged");
    expect(clean(status())).toBe("");
  });

  test("refusals: the danger ghost says why; release shows the toast and changes nothing", async () => {
    const cases = [
      { doc: editorDocument({ studioEdits: { mediaOverlays: Array.from({ length: 20 }, (_, index) => overlay(100 + index, index * 3, index * 3 + 1)) } }), file: mediaRow(1, "image"), reason: "20 overlays", toast: "This clip has 20 overlays" },
      { doc: editorDocument({ studioEdits: { mediaOverlays: [1, 2, 3, 4].map((n) => overlay(100 + n, 10, 30)) } }), file: mediaRow(1, "image"), reason: "4 at once", toast: "Too many overlays at once" },
      { doc: editorDocument(), file: mediaRow(3, "video", { durationSec: 0.3 }), reason: "Too short", toast: "This video is too short" },
    ];
    for (const { doc, file, reason, toast } of cases) {
      await mount([file], doc);
      await dragTo(file.title, xAt(20.4), laneY("media"));
      expect(ghost().getAttribute("data-tone")).toBe("danger");
      expect(clean(ghost())).toBe(reason);
      expect(cursorStyle()).toContain("no-drop");
      const before = studio.doc;
      expect(await releaseAt(xAt(20.4), laneY("media"))).toBe(before);
      expect(toasts.at(-1)?.title).toBe(toast);
      expectClean();
      await act(async () => root?.unmount());
      root = null;
      toasts.length = 0;
    }
  });

  test("on the main track: exactly the menu's Add to main track, for an image, a GIF and a video, at any x", async () => {
    const start = editorDocument({ clipEndSec: 90, sceneBlocks: [colorScene(1, 0, 5)] });
    for (const file of [mediaRow(1, "image"), mediaRow(2, "gif"), mediaRow(3, "video")]) {
      // The menu's result from the same document.
      await mount([file], start);
      idCounter = 0;
      await act(async () => tile(file.title)!.click());
      await settle(2);
      const item = [...browser.document.querySelectorAll('[role="menuitem"]')].find((entry) => clean(entry).trim() === "Add to main track") as unknown as HTMLElement;
      await act(async () => {
        for (const type of ["pointermove", "pointerenter", "pointerover"]) item.dispatchEvent(pointer(type, 1, 1));
      });
      await act(async () => item.click());
      await settle(2);
      const menu = studio.doc;
      const menuToast = toasts.at(-1);
      expect(menu.sceneBlocks).toHaveLength(2);
      await act(async () => root?.unmount());
      root = null;

      for (const [x, lane] of [[xAt(1), "video"], [xAt(40), "video"], [xAt(70), "scenes"]] as const) {
        toasts.length = 0;
        await mount([file], start);
        idCounter = 0;
        await dragTo(file.title, x, laneY(lane));
        expect(ghost().getAttribute("data-lane")).toBe("video");
        expect(clean(ghost())).toBe("Add to end");
        // At the clip end (composite 95), wherever the pointer is.
        expect(ghost().style.left).toBe(`${GUTTER + 950}px`);
        const after = await releaseAt(x, laneY(lane));
        expect(after).toEqual(menu);
        expect(toasts.at(-1)).toEqual(menuToast);
        expect(clean(status())).toBe(`Added ${file.title} to the end of your clip`);
        expectClean();
        await act(async () => root?.unmount());
        root = null;
      }
    }
  });

  test("on the main track: a 3-minute video adds its first 2:00; with 2:00 of scenes, No room", async () => {
    await mount([mediaRow(3, "video", { durationSec: 180 })]);
    await dragTo("clip-3.mp4", xAt(10), laneY("video"));
    const after = await releaseAt(xAt(10), laneY("video"));
    expect(after.sceneBlocks[0]).toMatchObject({ anchorSec: 60, durationSec: 120 });
    expect(toasts.at(-1)).toEqual({ type: "success", title: "Added the first 2:00", description: "Added scenes can total up to 2:00." });
    await act(async () => root?.unmount());
    root = null;

    await mount([mediaRow(1, "image")], editorDocument({ sceneBlocks: [1, 2, 3, 4].map((n) => colorScene(n, 0, 30)) }));
    await dragTo("photo-1.png", xAt(10), laneY("video"));
    expect(ghost().getAttribute("data-tone")).toBe("danger");
    expect(clean(ghost())).toBe("No room");
    const before = studio.doc;
    expect(await releaseAt(xAt(10), laneY("video"))).toBe(before);
    expect(toasts.at(-1)?.title).toBe("No room to add this");
  });

  test("on the main track without the scenes entitlement: the scenes prompt, nothing added", async () => {
    studio.upgradePrompts = { uploads: null, scenes: creator };
    studio.sceneWriteCapabilities = { cards: false, images: false, videos: false, templates: false };
    await mount([mediaRow(1, "image")]);
    await dragTo("photo-1.png", xAt(10), laneY("video"));
    const before = studio.doc;
    expect(await releaseAt(xAt(10), laneY("video"))).toBe(before);
    expect(upgrades).toEqual([creator]);
  });

  test("anywhere else: the Music lane, the ruler, outside the timeline: nothing changes, no toast", async () => {
    await mount([mediaRow(1, "image")]);
    for (const [x, y] of [[xAt(10), laneY("music")], [xAt(10), STRIP.top + 5], [xAt(10), STRIP.top + 170], [1000, 300], [50, laneY("media")]]) {
      await dragTo("photo-1.png", x!, y!);
      expect(cursorStyle()).toContain("not-allowed");
      expect(ghost().style.display).toBe("none");
      const before = studio.doc;
      expect(await releaseAt(x!, y!)).toBe(before);
      expectClean();
    }
    expect(toasts).toEqual([]);
  });
});

describe("dropping an audio tile", () => {
  test("no music yet: the track becomes the clip's bed", async () => {
    await mount([mediaRow(4, "audio")]);
    await dragTo("track-4.mp3", xAt(20), laneY("music"));
    expect(tint("music").hasAttribute("data-active")).toBe(true);
    expect(tint("media").style.display).toBe("none");
    expect(q("[data-strip]")!.getAttribute("data-media-row")).toBe("hidden");
    const after = await releaseAt(xAt(20), laneY("music"));
    expect(after.studioEdits.music.blocks).toEqual([expect.objectContaining({ assetId: uuid(4), startSec: 0, endSec: null })]);
    // The bed starts at 0, wherever it was dropped.
    expect(clean(status())).toBe("Added track-4.mp3 at 0:00.0");
  });

  test("on empty time: from there to the next block; on a block: that block's track is swapped", async () => {
    await mount([mediaRow(4, "audio")], editorDocument({ studioEdits: withMusic([musicBlock(60, 0, 5), musicBlock(61, 30, 40)]) }));
    await dragTo("track-4.mp3", xAt(12), laneY("music"));
    expect(clean(ghost())).toBe("0:12.0");
    let after = await releaseAt(xAt(12), laneY("music"));
    expect(after.studioEdits.music.blocks.map(({ startSec, endSec, assetId }) => ({ startSec, endSec, assetId }))).toEqual([
      { startSec: 0, endSec: 5, assetId: uuid(50) },
      { startSec: 12, endSec: 30, assetId: uuid(4) },
      { startSec: 30, endSec: 40, assetId: uuid(50) },
    ]);
    expect(studio.selectedMusicBlockId).toBe(after.studioEdits.music.blocks[1]!.id);
    expect(clean(status())).toBe("Added track-4.mp3 at 0:12.0");

    await dragTo("track-4.mp3", xAt(35), laneY("music"));
    expect(clean(ghost())).toBe("Replace");
    expect(ghost().getAttribute("data-replace")).toBe(uuid(61));
    after = await releaseAt(xAt(35), laneY("music"));
    expect(after.studioEdits.music.blocks[2]).toMatchObject({ id: uuid(61), assetId: uuid(4), startSec: 30, endSec: 40 });
    // A swap is said at the block's start, not the pointer's time.
    expect(clean(status())).toBe("Added track-4.mp3 at 0:30.0");
  });

  test("with one 5 s scene at the start, a drop at composition 12 s lands at base 7 s; the ghost was at 12 s", async () => {
    await mount([mediaRow(4, "audio")], editorDocument({ sceneBlocks: [colorScene(1, 0, 5)], studioEdits: withMusic([musicBlock(60, 0, 2)]) }));
    playhead = 50;
    await dragTo("track-4.mp3", xAt(12), laneY("music"));
    expect(ghost().style.left).toBe(`${GUTTER + 120}px`);
    const after = await releaseAt(xAt(12), laneY("music"));
    expect(after.studioEdits.music.blocks[1]).toMatchObject({ startSec: 7, endSec: null, assetId: uuid(4) });
    expect(clean(status())).toBe("Added track-4.mp3 at 0:12.0");
  });

  test("too little room before the next block: the Music panel's message, nothing added", async () => {
    await mount([mediaRow(4, "audio")], editorDocument({ studioEdits: withMusic([musicBlock(60, 0, 5), musicBlock(61, 10, 40)]) }));
    await dragTo("track-4.mp3", xAt(9.6), laneY("music"));
    expect(ghost().getAttribute("data-tone")).toBe("danger");
    expect(clean(ghost())).toBe("No room here");
    const before = studio.doc;
    expect(await releaseAt(xAt(9.6), laneY("music"))).toBe(before);
    expect(toasts.at(-1)?.title).toBe("No room for a track here");
  });

  test("on the Media, Video or Scenes lane: nothing changes", async () => {
    await mount([mediaRow(4, "audio")], editorDocument({ sceneBlocks: [colorScene(1, 0, 5)], studioEdits: { mediaOverlays: [overlay(100, 0, 3)] } }));
    for (const lane of ["media", "video", "scenes"] as const) {
      await dragTo("track-4.mp3", xAt(20), laneY(lane));
      expect(cursorStyle()).toContain("not-allowed");
      const before = studio.doc;
      expect(await releaseAt(xAt(20), laneY(lane))).toBe(before);
    }
    expect(toasts).toEqual([]);
  });
});

// Sol round 2: the Music ghost must sit on the block the real Music lane then paints, scenes at block edges included.
describe("the music ghost and the real Music lane", () => {
  /** The block the Music lane paints for `title`, from the gutter (the lane's left plus the block's left), and its width. */
  function paintedBlock(title: string) {
    const lane = q("[data-music-lane]")!;
    const block = [...lane.querySelectorAll('[role="button"]')].find((entry) => entry.getAttribute("aria-label")?.startsWith(`${title}, music`)) as unknown as HTMLElement | undefined;
    if (!block) throw new Error(`The Music lane paints no ${title}`);
    return { left: Number.parseFloat(lane.style.left) + Number.parseFloat(block.style.left), width: Number.parseFloat(block.style.width) };
  }
  const ghostBox = () => ({ left: Number.parseFloat(ghost().style.left), width: Number.parseFloat(ghost().style.width) });

  test("the bed, with a 5 s outro anchored at the clip end: the ghost runs to 65 s, as the lane paints it", async () => {
    await mount([mediaRow(4, "audio")], editorDocument({ sceneBlocks: [colorScene(1, 60, 5)] }));
    await dragTo("track-4.mp3", xAt(20), laneY("music"));
    const shown = ghostBox();
    expect(shown).toEqual({ left: GUTTER, width: 650 });
    await releaseAt(xAt(20), laneY("music"));
    expect(studio.doc.studioEdits.music.blocks).toEqual([expect.objectContaining({ startSec: 0, endSec: null })]);
    expect(paintedBlock("track-4.mp3")).toEqual(shown);
  });

  test("replacing a block at a scene boundary: the ghost covers the block as the lane paints it", async () => {
    // m1 0–30 and m2 30–40 (base); a 5 s scene anchored at 30 sits between them on the composition clock.
    await mount(
      [mediaRow(4, "audio")],
      editorDocument({ sceneBlocks: [colorScene(1, 30, 5)], studioEdits: withMusic([musicBlock(60, 0, 30), musicBlock(61, 30, 40)]) }),
    );
    // Before: the lane paints m1 to 35 (the scene at its end is inside it) and m2 from 35 to 45.
    expect(paintedBlock("Bed")).toEqual({ left: GUTTER, width: 350 });
    await dragTo("track-4.mp3", xAt(40), laneY("music"));
    expect(clean(ghost())).toBe("Replace");
    expect(ghost().getAttribute("data-replace")).toBe(uuid(61));
    const shown = ghostBox();
    expect(shown).toEqual({ left: GUTTER + 350, width: 100 });
    await releaseAt(xAt(40), laneY("music"));
    expect(paintedBlock("track-4.mp3")).toEqual(shown);

    // And over m1, whose end touches the scene.
    await dragTo("track-4.mp3", xAt(10), laneY("music"));
    const first = ghostBox();
    expect(first).toEqual({ left: GUTTER, width: 350 });
    await releaseAt(xAt(10), laneY("music"));
    const painted = [...q("[data-music-lane]")!.querySelectorAll('[role="button"]')].map((entry) => (entry as unknown as HTMLElement).style.width);
    expect(painted).toEqual(["350px", "100px"]);
  });
});

describe("ending without a drop", () => {
  const endings: [string, () => void][] = [
    ["Escape", () => browser.document.dispatchEvent(new browser.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event)],
    ["the window losing focus", () => browser.dispatchEvent(new browser.Event("blur") as unknown as Event)],
    ["a cancelled pointer", () => browser.dispatchEvent(pointer("pointercancel", xAt(20), laneY("media")))],
    ["a release outside the window (a move with no button)", () => browser.dispatchEvent(pointer("pointermove", xAt(20), laneY("media"), { buttons: 0 }))],
  ];
  for (const [name, end] of endings) {
    test(`${name}: the session ends cleanly and nothing changes`, async () => {
      await mount([mediaRow(1, "image")]);
      await dragTo("photo-1.png", xAt(20), laneY("media"));
      const before = studio.doc;
      await act(async () => end());
      expectClean();
      expect(await releaseAt(xAt(20), laneY("media"))).toBe(before);
      expect(toasts).toEqual([]);
    });
  }

  test("the clip switched mid-drag (the timeline goes away): cancelled; nothing is added to either clip", async () => {
    await mount([mediaRow(1, "image")]);
    await dragTo("photo-1.png", xAt(20), laneY("media"));
    const before = studio.doc;
    showTimeline = false;
    await render();
    expectClean();
    showTimeline = true;
    studio = freshStudio();
    const other = studio.doc;
    await render();
    await act(async () => browser.dispatchEvent(pointer("pointerup", xAt(20), laneY("media"))));
    expect(studio.doc).toBe(other);
    expect(before.studioEdits.mediaOverlays).toHaveLength(0);
  });
});

describe("the timeline around a drag", () => {
  test("near the strip's right edge the timeline scrolls", async () => {
    await mount([mediaRow(1, "image")]);
    await dragTo("photo-1.png", STRIP.right - 5, laneY("media"));
    await settle(3);
    expect((q("[data-strip]") as HTMLElement).scrollLeft).toBeGreaterThan(0);
    await act(async () => browser.dispatchEvent(pointer("pointermove", 500, laneY("media"))));
    await releaseAt(500, 300);
  });

  test("resting on the main track for 400 ms brings the clip end into view", async () => {
    await mount([mediaRow(1, "image")], editorDocument({ clipEndSec: 200 }));
    await dragTo("photo-1.png", xAt(10), laneY("video"));
    expect((q("[data-strip]") as HTMLElement).scrollLeft).toBe(0);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, dragModule.MAIN_TRACK_REVEAL_MS + 50));
    });
    // The ghost ends at 203 s → x 20 + 2030 = 2050: scrolled so it shows inside the 800 px strip.
    const scrolled = (q("[data-strip]") as HTMLElement).scrollLeft;
    expect(scrolled).toBeGreaterThan(2050 - 800);
    await releaseAt(500, 300);
  });
});
