import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { createApiRuntime } from "@narriflow/api-client/core";
import {
  buildEditedTimeMap,
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  studioEditsSchema,
} from "@narriflow/validators";
import { Window } from "happy-dom";

/**
 * `VideoPreview` reads the playhead only through narrow selections (P0 §4): an ordinary playback tick inside one scene
 * commits no render of the preview itself; only the layers that follow time continuously re-render. Real React,
 * happy-dom, the real composition plan of an audio source with an inserted Scene.
 */

const GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLVideoElement",
  "Element",
  "Node",
  "Text",
  "DocumentFragment",
  "MutationObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;
const saved = new Map<string, unknown>();
let win: Window;

/** Renders of `VideoPreview` itself: the only `useStudio` caller that selects the media decks. */
const renders = { preview: 0 };
let fields: Record<string, unknown> = {};
mock.module("./studio-shell", () => ({
  useStudio: (...keys: string[]) => {
    if (keys.includes("mediaDeckRefs")) renders.preview += 1;
    return fields;
  },
}));
const runtime = createApiRuntime({
  baseUrl: "https://api.test",
  getToken: async () => "token",
  fetch: (async () => new Response(null, { status: 503 })) as unknown as typeof fetch,
});
const scope = { userId: "user_1", workspaceId: "ws_1" };
mock.module("../../../../../../../_components/api-provider", () => ({
  useApiRuntime: () => runtime,
  useWorkspaceScope: () => scope,
}));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    const value =
      key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : (win as unknown as Record<string, unknown>)[key];
    (globalThis as Record<string, unknown>)[key] = typeof value === "function" && key !== "HTMLElement" && key !== "HTMLVideoElement" && key !== "Element" && key !== "Node" && key !== "Text" && key !== "DocumentFragment" && key !== "MutationObserver" ? value.bind(win) : value;
  }
  saved.set("ResizeObserver", (globalThis as Record<string, unknown>).ResizeObserver);
  (globalThis as Record<string, unknown>).ResizeObserver = NoopResizeObserver;
  (win as unknown as { ResizeObserver: unknown }).ResizeObserver = NoopResizeObserver;
  saved.set("CSS", (globalThis as Record<string, unknown>).CSS);
  (globalThis as Record<string, unknown>).CSS = { supports: () => true, escape: (value: string) => value };
});

afterAll(async () => {
  // Let React's scheduled passive work finish while the DOM globals still exist.
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

const noop = () => undefined;

function makeClock() {
  let time = 1;
  const listeners = new Set<() => void>();
  const clock = {
    getSnapshot: () => time,
    getServerSnapshot: () => time,
    isPlaying: () => true,
    presentedTime: () => time,
    activeVideoElement: () => null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    clock,
    listeners,
    set(next: number) {
      time = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

async function mount() {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { compositeToBaseEdited } = await import("./studio-editing-session");
  const { VideoPreview } = await import("./video-preview");

  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 40,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl: null,
    deletedRanges: [],
  });
  document.sceneBlocks = [
    { id: "8b16c1ce-6aaa-4fe0-88f2-6528a9193df1", schemaVersion: 1, anchorSec: 5, durationSec: 3, content: { kind: "color", color: "#1D4ED8" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null },
  ] as typeof document.sceneBlocks;
  const { clock, listeners, set } = makeClock();
  const statuses: string[] = [];
  fields = {
    editorDocument: document,
    clipInfo: {
      id: "clip",
      projectId: "project",
      sourceKind: "audio",
      captionLanguage: "en",
      can1080pExport: true,
      canExport4k: true,
      sourceSupports4k: true,
      sourceIsWide: true,
      exportHasWatermark: false,
      renderFrameRate: { numerator: 30, denominator: 1 },
    },
    aspectRatio: "9:16",
    setAspectRatio: noop,
    reportLayoutTrack: noop,
    studioEdits: document.studioEdits,
    setStudioEdits: () => ({ accepted: true }),
    endCoalesce: noop,
    latestHistoryStep: () => null,
    undoHistoryStep: noop,
    togglePlay: noop,
    mediaDeckRefs: [noop, noop],
    playbackClock: clock,
    displayClock: clock,
    setSourceAudioEnvelope: noop,
    sourcePurged: false,
    reloadPlayback: async () => "refreshed",
    activeVideoUrl: "https://cdn.example.com/proxy.mp4",
    activeOffsetSec: 6,
    brollUrl: null,
    brollPreviewAsset: null,
    visualAssets: [],
    sceneFonts: [],
    setBrollPreviewAsset: noop,
    editedTimeMap: buildEditedTimeMap([], { startSec: 10, endSec: 40 }),
    compositeToBaseEdited: (timeSec: number) => compositeToBaseEdited(document, timeSec),
    deselectCaption: noop,
    deselectTextLayer: noop,
    selectedMotionGraphicId: null,
    deselectMotionGraphic: noop,
    isPlaying: true,
    duration: 33,
    brandLogo: null,
    layoutEvidence: null,
    layoutPreparing: false,
    reportCompositionPlanStatus: (status: string) => statuses.push(status),
    reportCaptionLayers: noop,
    compositionPlanQaFixture: null,
    retryMediaAccess: noop,
    selectedMediaOverlayId: null,
    selectMediaOverlay: noop,
  };

  const errors: unknown[] = [];
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement, {
    onUncaughtError: (error) => errors.push(error),
    onRecoverableError: (error) => errors.push(error),
  });
  flushSync(() =>
    root.render(React.createElement(ChakraProvider, { value: system }, React.createElement(VideoPreview))),
  );
  return {
    host,
    errors,
    statuses,
    listeners,
    tick: (timeSec: number) => flushSync(() => set(timeSec)),
    unmount: async () => {
      root.unmount();
      host.remove();
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
  };
}

describe("VideoPreview and the playback clock", () => {
  test("mounts two decks in anonymous CORS mode, out of layout but never undisplayed", async () => {
    const view = await mount();
    const decks = [...view.host.querySelectorAll("video")];
    // Only the two decks: no secondary tile or blurred-background element decodes the source.
    expect(decks).toHaveLength(2);
    for (const deck of decks) {
      expect(deck.getAttribute("crossorigin")).toBe("anonymous");
      const style = (deck as unknown as HTMLElement).style;
      expect(style.width).toBe("2px");
      expect(style.height).toBe("2px");
      expect(style.opacity).toBe("0.01");
      expect(style.display).not.toBe("none");
    }
    expect(view.errors).toEqual([]);
    await view.unmount();
  });

  test("the footage canvas sits unscaled in the picture-effect stage, under the overlay footage's animation box", async () => {
    const view = await mount();
    const canvas = view.host.querySelector("canvas");
    expect(canvas).not.toBeNull();
    // The canvas draws every effect itself: it is the stage's first child, beside (under) the animation box.
    const stage = canvas!.parentElement as unknown as HTMLElement;
    expect(stage.style.overflow).toBe("hidden");
    const animationBox = canvas!.nextElementSibling as unknown as HTMLElement;
    expect(animationBox.style.transformOrigin).toBe("50% 50%");
    expect(view.errors).toEqual([]);
    await view.unmount();
  });

  test("ordinary ticks inside one scene commit no render of the preview; a new scene renders it", async () => {
    const view = await mount();
    expect(view.statuses.at(-1)).toBe("ready");
    expect(view.listeners.size).toBeGreaterThan(0);
    // Mount effects (audio asset reconciliation) settle before the clock moves.
    await new Promise((resolve) => setTimeout(resolve, 20));
    view.tick(1);
    const settled = renders.preview;
    // Thirty fps of the first source scene (composite 1 s to 4.9 s).
    for (let step = 1; step <= 117; step += 1) view.tick(1 + step / 30);
    expect(renders.preview).toBe(settled);
    // The inserted Scene (composite 5 s to 8 s) is a new scene with its own layers: the preview renders for it.
    view.tick(5.5);
    const entered = renders.preview;
    expect(entered).toBeGreaterThan(settled);
    for (let step = 1; step <= 60; step += 1) view.tick(5.5 + step / 30);
    expect(renders.preview).toBe(entered);
    expect(view.errors).toEqual([]);
    await view.unmount();
  });
});
