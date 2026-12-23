import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { createApiRuntime } from "@narriflow/api-client/core";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  MAX_4K_CLIP_SECONDS,
  studioEditsSchema,
  type EditorDocument,
} from "@narriflow/validators";
import { createStudioEditingSession } from "./studio-editing-session";
import { selectStudioPlaybackPresentation } from "./studio-editing-session-react";
import { studioUpgradePrompts } from "./studio-upgrade";

/** The export menu over the length a real Studio session reports. Real React and Chakra in happy-dom. */

let fields: Record<string, unknown> = {};
mock.module("./studio-shell", () => ({ useStudio: () => fields }));
const runtime = createApiRuntime({ baseUrl: "https://api.test", getToken: async () => "token", fetch: (async () => new Response(null, { status: 503 })) as unknown as typeof fetch });
mock.module("../../../../../../../_components/api-provider", () => ({ useApiRuntime: () => runtime, useWorkspaceScope: () => ({ userId: "user_1", workspaceId: "ws_1" }) }));

const win = new Window({ url: "http://localhost:3000/" });
const GLOBALS = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  MutationObserver: win.MutationObserver,
  ResizeObserver: win.ResizeObserver,
  getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
  cancelAnimationFrame: (id: number) => clearTimeout(id),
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

/** The popover positions itself and watches for outside presses from later frames: they must run inside happy-dom. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

const SCENE_SEC = 10;

/** A clip that plays `playsSec`, `SCENE_SEC` of it an inserted scene. */
function documentPlaying(playsSec: number): EditorDocument {
  return {
    ...editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 10,
      clipEndSec: 10 + playsSec - SCENE_SEC,
      captionPreset: DEFAULT_CAPTION_PRESET,
      transcriptSlice: [],
      studioEdits: studioEditsSchema.parse(undefined),
      brollUrl: null,
      deletedRanges: [],
    }),
    sceneBlocks: [{
      id: "8b16c1ce-6aaa-4fe0-88f2-6528a9193df1",
      schemaVersion: 1,
      anchorSec: 0,
      durationSec: SCENE_SEC,
      content: { kind: "color", color: "#111827" },
      motion: { entrance: "none", exit: "none" },
      templateSnapshot: null,
    }],
  };
}

function sessionDuration(document: EditorDocument): number {
  const session = createStudioEditingSession(
    { userId: "user", projectId: "project", clipId: "clip", cloudRevision: 1, document, segments: [],
      preview: { sourceUrl: "https://cdn.example.com/source.mp4", sourcePurged: false, proxy: null, layoutEvidence: null } },
    {
      drafts: { load: async () => null, write: async () => "written", remove: async () => "removed" },
      coordination: {
        start: async () => ({ kind: "writer", generation: 1 }),
        takeOver: async () => ({ kind: "acquired", generation: 2, forced: false }),
        close: () => undefined,
      },
      cloud: { loadHead: async () => ({ revision: 1, document }) },
      runtime: { now: () => 0, createId: () => "session", setTimeout: () => 0, clearTimeout: () => undefined },
      media: { subscribe: () => () => undefined, command: () => undefined },
    },
  );
  return selectStudioPlaybackPresentation(session.getSnapshot()).durationSec;
}

async function openMenu(document: EditorDocument) {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { QueryClientProvider } = await import("@tanstack/react-query");
  const { system } = await import("@narriflow/ui/theme");
  const { StudioExportMenu } = await import("./studio-export-menu");
  const plan = { can1080pExport: true, canExport4k: true };
  fields = {
    clipInfo: { ...plan, sourceSupports4k: true, sourceIsWide: true, exportHasWatermark: false, canUseMotionGraphics: true, canUseTransitions: true },
    aspectRatio: "9:16",
    exportState: "idle",
    compositionPlanStatus: { status: "ready" },
    handleExport: async () => undefined,
    upgradePrompts: studioUpgradePrompts("pro", { requiredTier: null }),
    editorDocument: document,
    setStudioEdits: () => undefined,
    studioEdits: document.studioEdits,
    duration: sessionDuration(document),
    sceneBlocks: document.sceneBlocks,
  };
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => root.render(
    <QueryClientProvider client={runtime.queryClient}>
      <ChakraProvider value={system}><StudioExportMenu /></ChakraProvider>
    </QueryClientProvider>,
  ));
  await act(async () => {
    (host.querySelector('[aria-label="Open export options"]') as unknown as HTMLElement).click();
    await settle();
  });
  const choices = () => [...win.document.querySelectorAll('[aria-label="Export resolution"] button')];
  const fourK = () => choices().find((choice) => choice.textContent === "4K")!;
  return {
    fourK,
    text: () => win.document.body.textContent,
    choose4k: () => act(async () => (fourK() as unknown as HTMLElement).click()),
    choose: (label: string) => act(async () => (choices().find((choice) => choice.textContent === label) as unknown as HTMLElement).click()),
    close: async () => {
      await act(async () => {
        root.unmount();
        await settle();
      });
      host.remove();
    },
  };
}

describe("4K in the export menu", () => {
  test("counts an inserted scene once", async () => {
    const document = documentPlaying(MAX_4K_CLIP_SECONDS);
    expect(sessionDuration(document)).toBe(MAX_4K_CLIP_SECONDS);
    const menu = await openMenu(document);
    expect(menu.fourK().getAttribute("aria-disabled")).toBeNull();
    await menu.choose4k();
    expect(menu.fourK().getAttribute("aria-pressed")).toBe("true");
    await menu.close();
  });

  test("each format shows the size it is delivered at", async () => {
    const menu = await openMenu(documentPlaying(30));
    expect(menu.text()).toContain("1080×1920");
    await menu.choose("720p");
    expect(menu.text()).toContain("720×1280");
    expect(menu.text()).not.toContain("1080×1920");
    await menu.choose4k();
    expect(menu.text()).toContain("2160×3840");
    await menu.close();
  });

  test("an inserted scene that takes the clip over the limit turns 4K off", async () => {
    const menu = await openMenu(documentPlaying(MAX_4K_CLIP_SECONDS + 1));
    expect(menu.fourK().getAttribute("aria-disabled")).toBe("true");
    await menu.close();
  });

  // The note also shows for a clip that is fitted into the tall frame, not cropped, so it must hold for both.
  test("the note on tall formats does not say this clip is cropped", async () => {
    const menu = await openMenu(documentPlaying(30));
    expect(menu.text()).not.toContain("4K mostly sharpens");
    await menu.choose4k();
    expect(menu.text()).toContain("When a tall format crops this wide video, 4K mostly sharpens captions and graphics.");
    await menu.close();
  });
});
