import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { DEFAULT_BRAND_TITLE, studioEditsSchema, studioTextLayerSchema } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { createApiRuntime } from "@narriflow/api-client/core";
import { assetLibraryQueries } from "@narriflow/api-client/asset-library";
import { QueryClientProvider } from "@tanstack/react-query";

let fields: Record<string, unknown> = {};
mock.module("./studio-shell", () => ({ useStudio: () => fields }));
mock.module("./project-brand-title", () => ({ useProjectBrandTitle: () => DEFAULT_BRAND_TITLE }));
// The library panel lists the Workspace's files through the shared runtime; the list is seeded, never fetched.
const libraryRuntime = createApiRuntime({ baseUrl: "https://api.test", getToken: async () => "token", fetch: (async () => new Response(null, { status: 503 })) as unknown as typeof fetch });
const libraryScope = { userId: "user_1", workspaceId: "ws_1" };
mock.module("../../../../../../../_components/api-provider", () => ({ useApiRuntime: () => libraryRuntime, useWorkspaceScope: () => libraryScope }));

const { ReadOnlyPanelNotice } = await import("./tool-sidebar");
const { ExportLockNotice } = await import("./studio-export-menu");
const { ScenesPanel } = await import("./tool-panels/scenes-panel");
const { TextPanel, MAX_TEXT_LAYERS } = await import("./tool-panels/text-panel");
const { showTextPanelTab } = await import("./text-panel-tab");
const { MAX_VISUAL_BROLL } = await import("./tool-panels/generated-images-panel");
const { studioUpgradePrompts } = await import("./studio-upgrade");
const { LibraryPanel } = await import("./tool-panels/library-panel");
const { TOOLS, RAIL_TOOLS } = await import("./tool-sidebar");

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);

const clock = { getSnapshot: () => 0, getServerSnapshot: () => 0, subscribe: () => () => undefined };
const noop = () => undefined;

function textLayer(index: number, style: Record<string, unknown> = {}) {
  return studioTextLayerSchema.parse({
    id: `layer-${index}`,
    role: index === 0 ? "title" : "body",
    text: `Layer ${index}`,
    startSec: 0,
    endSec: null,
    style,
  });
}

/** What the Text panel reads from the Studio; a selection opens Settings, as the select command does. */
function textPanelFields(layers: readonly ReturnType<typeof textLayer>[], selectedTextLayerId: string | null) {
  showTextPanelTab(selectedTextLayerId ? "settings" : "presets");
  return {
    studioEdits: { textLayers: layers },
    setStudioEdits: noop,
    endCoalesce: noop,
    playbackClock: clock,
    selectedTextLayerId,
    selectTextLayer: noop,
    deselectTextLayer: noop,
    setActiveTool: noop,
    compositeToBaseEdited: (time: number) => time,
    baseEditedToComposite: (time: number) => time,
    editedTimeMap: { editedDurationSec: 30 },
    clipInfo: { clipTitle: "A clip", title: "hook" },
    seekTo: noop,
    upgradePrompts: { uploads: null },
  };
}

function scene(id: string, anchorSec: number) {
  return {
    schemaVersion: 1,
    id,
    anchorSec,
    durationSec: 3,
    content: { kind: "color", color: "#1D4ED8" },
    motion: { entrance: "none", exit: "none", durationSec: 0.5 },
    templateSnapshot: null,
  };
}

describe("Studio read-only tab", () => {
  test("tool panels say why edits are refused and offer the take-over", () => {
    const markup = render(<ReadOnlyPanelNotice onTakeOver={noop} />);
    expect(markup).toContain("Read-only here");
    expect(markup).toContain("Take over");
  });
});

describe("Studio export with motion graphics the plan lost", () => {
  test("names the plan and offers both ways out", () => {
    const markup = render(<ExportLockNotice feature="motion graphics" planName="Creator" removeLabel="Remove motion graphics" onRemove={noop} onUpgrade={noop} />);
    expect(markup).toContain("needs Creator to export");
    expect(markup).toContain("Remove motion graphics");
    expect(markup).toContain("Upgrade");
  });
});

describe("Scenes after a downgrade", () => {
  const prompts = studioUpgradePrompts("free", { requiredTier: "creator" });

  function renderScenes() {
    fields = {
      deleteSceneBlock: noop,
      duplicateSceneBlock: noop,
      duration: 30,
      editedTimeMap: {},
      editorDocument: { transcriptSlice: [] },
      insertSceneBlock: noop,
      moveSceneBlock: noop,
      playbackClock: clock,
      replaceSceneBlock: noop,
      sceneBlocks: [scene("00000000-0000-4000-8000-000000000001", 0), scene("00000000-0000-4000-8000-000000000002", 10)],
      sceneFonts: [],
      sceneTemplates: [],
      sceneWriteCapabilities: { cards: false, images: false, videos: false, templates: false },
      seekTo: noop,
      trimSceneBlock: noop,
      updateSceneMotion: noop,
      upgradePrompts: prompts,
      visualAssets: [],
    };
    return render(<ScenesPanel />);
  }

  test("any scene can be removed on a locked plan", () => {
    const markup = renderScenes();
    const deletes = [...markup.matchAll(/<button[^>]*aria-label="Delete scene"[^>]*>/g)].map((match) => match[0]);
    expect(deletes).toHaveLength(2);
    expect(deletes.every((button) => !button.includes("disabled"))).toBe(true);
  });

  test("locked edits open the upgrade instead of greying out", () => {
    const markup = renderScenes();
    const moves = [...markup.matchAll(/<button[^>]*aria-label="Move scene to start"[^>]*>/g)].map((match) => match[0]);
    expect(moves.every((button) => !button.includes("disabled") && button.includes('aria-haspopup="dialog"'))).toBe(true);
    expect(markup).toContain("Editing scenes needs Creator");
    expect(markup).toContain("Upgrade to edit scenes");
  });
});

describe("Scenes on a plan without the upload entitlement", () => {
  const upload = (id: string, title: string, provenance: "uploaded" | "generated") => ({ id, title, kind: "image", fingerprint: "a".repeat(64), durationSec: null, accessUrl: `https://assets.test/${id}.png`, missing: false, insertable: true, provenance });
  const uploaded = upload("11111111-1111-4111-8111-111111111111", "My photo", "uploaded");
  const generated = upload("22222222-2222-4222-8222-222222222222", "AI frame", "generated");
  const brandScene = {
    id: "template-1",
    name: "Photo sting",
    revision: 1,
    fingerprint: "f".repeat(64),
    role: "outro",
    definition: { schemaVersion: 1, durationSec: 4, content: { kind: "image", asset: { kind: "visual_asset", id: uploaded.id, fingerprint: uploaded.fingerprint }, fit: "cover", backgroundColor: "#000000" }, motion: { entrance: "fade", exit: "fade", durationSec: 0.5 } },
  };

  function renderScenes(tier: "creator" | "pro") {
    fields = {
      deleteSceneBlock: noop,
      duplicateSceneBlock: noop,
      duration: 30,
      editedTimeMap: {},
      editorDocument: { transcriptSlice: [] },
      insertSceneBlock: noop,
      moveSceneBlock: noop,
      playbackClock: clock,
      replaceSceneBlock: noop,
      sceneBlocks: [],
      sceneFonts: [],
      sceneTemplates: [brandScene],
      sceneWriteCapabilities: { cards: true, images: true, videos: true, templates: true },
      seekTo: noop,
      trimSceneBlock: noop,
      updateSceneMotion: noop,
      upgradePrompts: studioUpgradePrompts(tier, null, tier === "creator" ? { requiredTier: "pro" } : null),
      visualAssets: [uploaded, generated],
    };
    return render(<ScenesPanel />);
  }

  test("Creator can't newly pick an upload: it leaves the list, generated media stays, and the upgrade is offered", () => {
    const markup = renderScenes("creator");
    expect(markup).toContain("AI frame");
    expect(markup).not.toContain("My photo");
    expect(markup).toContain("need Pro to add to new scenes");
    expect(markup).toContain("Upgrade to use uploads");
  });

  test("a brand scene built on an upload says the plan is what's missing, not the file", () => {
    const markup = renderScenes("creator");
    expect(markup).toContain("Photo sting");
    expect(markup).toContain("Needs Pro");
    expect(markup).not.toContain("Asset missing");
  });

  describe("Duplicate scene", () => {
    const font = { kind: "brand_font", id: "33333333-3333-4333-8333-333333333333", fingerprint: "b".repeat(64) };
    const image = (id: string, assetId: string) => ({
      ...scene(id, 0),
      content: { kind: "image", asset: { kind: "visual_asset", id: assetId, fingerprint: "a".repeat(64) }, fit: "cover", backgroundColor: "#000000" },
    });
    const withFont = { ...scene("00000000-0000-4000-8000-0000000000f1", 0), content: { kind: "text", text: "Hello", fontAsset: font } };
    const sceneIds = {
      uploadedImage: "00000000-0000-4000-8000-0000000000a1",
      generatedImage: "00000000-0000-4000-8000-0000000000a2",
      colour: "00000000-0000-4000-8000-0000000000a3",
    };

    function duplicates(tier: "creator" | "pro") {
      renderScenes(tier);
      fields = {
        ...fields,
        sceneBlocks: [image(sceneIds.uploadedImage, uploaded.id), image(sceneIds.generatedImage, generated.id), scene(sceneIds.colour, 5), withFont],
      };
      const markup = render(<ScenesPanel />);
      const button = (label: string) => [...markup.matchAll(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`, "g"))].map((match) => match[0]);
      return { duplicate: button("Duplicate scene"), move: button("Move scene to start") };
    }

    test("on Creator a scene holding an upload or an uploaded font opens the uploads upgrade; the rest duplicate", () => {
      const { duplicate, move } = duplicates("creator");
      expect(duplicate).toHaveLength(4);
      const popups = duplicate.map((button) => button.includes('aria-haspopup="dialog"'));
      expect(popups).toEqual([true, false, false, true]);
      // Moving what a scene already holds stays a normal action.
      expect(move.every((button) => !button.includes("aria-haspopup") && !button.includes("disabled"))).toBe(true);
    });

    test("Pro duplicates every scene", () => {
      expect(duplicates("pro").duplicate.every((button) => !button.includes("aria-haspopup"))).toBe(true);
    });
  });

  test("Pro lists every upload and its brand scenes", () => {
    const markup = renderScenes("pro");
    expect(markup).toContain("My photo");
    expect(markup).toContain("AI frame");
    expect(markup).not.toContain("Needs Pro");
    expect(markup).not.toContain("Upgrade to use uploads");
  });
});

describe("Document caps the save would refuse", () => {
  test("panel caps match the editor schema", () => {
    const base = studioEditsSchema.parse({});
    const layers = (count: number) => Array.from({ length: count }, (_, index) => textLayer(index));
    expect(studioEditsSchema.safeParse({ ...base, textLayers: layers(MAX_TEXT_LAYERS) }).success).toBe(true);
    expect(studioEditsSchema.safeParse({ ...base, textLayers: layers(MAX_TEXT_LAYERS + 1) }).success).toBe(false);
    const placements = (count: number) => Array.from({ length: count }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      asset: { kind: "visual_asset", id: "00000000-0000-4000-8000-000000000999", fingerprint: "a".repeat(64) },
      startSec: index * 4,
      endSec: index * 4 + 4,
      fit: "cover",
    }));
    expect(studioEditsSchema.safeParse({ ...base, visualBroll: placements(MAX_VISUAL_BROLL) }).success).toBe(true);
    expect(studioEditsSchema.safeParse({ ...base, visualBroll: placements(MAX_VISUAL_BROLL + 1) }).success).toBe(false);
  });

  test("a full text layer list says why nothing more can be added", () => {
    fields = textPanelFields(Array.from({ length: MAX_TEXT_LAYERS }, (_, index) => textLayer(index + 1)), null);
    const markup = render(<TextPanel />);
    expect(markup).toContain(`up to ${MAX_TEXT_LAYERS} text layers`);
    expect(markup).toContain('aria-disabled="true"');
  });
});

describe("Text panel Settings", () => {
  test("an effect that is off offers + and hides its controls; Corners and Box display need a background", () => {
    fields = textPanelFields([textLayer(1, { background: null, shadow: null, stroke: null })], "layer-1");
    const markup = render(<TextPanel />);
    expect(markup).toContain('aria-label="Add shadow"');
    expect(markup).toContain('aria-label="Add stroke"');
    expect(markup).toContain('aria-label="Add background"');
    expect(markup).not.toContain("Corners");
    expect(markup).not.toContain("Box display");
    expect(markup).not.toContain("Apply to all clips");
  });

  test("an effect that is on offers − and its controls; a title offers Apply to all clips", () => {
    fields = textPanelFields([textLayer(0, { background: { color: "#FFFFFF", opacity: 1, corners: "rounded", display: "line" } })], "layer-0");
    const markup = render(<TextPanel />);
    expect(markup).toContain('aria-label="Remove background"');
    expect(markup).toContain('aria-label="Background colour"');
    expect(markup).toContain('aria-label="Text colour"');
    expect(markup).toContain("Corners");
    expect(markup).toContain("Box display");
    expect(markup).toContain("Apply to all clips");
  });

  test("near the 280-character limit the text box shows its count", () => {
    fields = textPanelFields([studioTextLayerSchema.parse({ id: "long", text: "x".repeat(250) })], "long");
    expect(render(<TextPanel />)).toContain("250 / 280");
    fields = textPanelFields([studioTextLayerSchema.parse({ id: "short", text: "Short" })], "short");
    expect(render(<TextPanel />)).not.toContain("/ 280");
  });
});

describe("My library", () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const row = (n: number, kind: "image" | "video" | "audio") => ({
    id: uuid(n), kind, animated: false, title: `file-${n}`, contentType: kind === "video" ? "video/mp4" : kind === "audio" ? "audio/mpeg" : "image/png",
    sizeBytes: 1, width: kind === "audio" ? null : 640, height: kind === "audio" ? null : 360, durationSec: kind === "image" ? null : 9,
    fingerprint: "a".repeat(64), thumbnailUrl: null, createdAt: "2026-12-07T10:00:00.000Z",
  });
  libraryRuntime.queryClient.setQueryData(assetLibraryQueries({ transport: libraryRuntime.transport, scope: libraryScope }).media({ kind: "all", limit: 48 }).queryKey, {
    pages: [{ items: [row(1, "image"), row(2, "video"), row(3, "audio")], nextCursor: null }],
    pageParams: [null],
  });

  function renderLibrary(options: { writable?: boolean; uploads?: boolean; scenes?: boolean }) {
    const prompts = studioUpgradePrompts("free", options.scenes === false ? { requiredTier: "creator" } : null, options.uploads === false ? { requiredTier: "pro" } : null);
    fields = {
      toolTarget: null, clearToolTarget: noop, saveIssue: null, getEditorDocument: () => ({}), documentWritable: options.writable ?? true, setStudioEdits: noop,
      insertSceneBlock: noop, seekTo: noop, playbackClock: clock, compositeToBaseEdited: (time: number) => time, editedTimeMap: { editedDurationSec: 30 },
      visualAssets: [], registerVisualAsset: noop, selectMusicBlock: noop, upgradePrompts: prompts,
      sceneWriteCapabilities: options.scenes === false ? { cards: false, images: false, videos: false, templates: false } : { cards: true, images: true, videos: true, templates: true },
      studioEdits: studioEditsSchema.parse({}), selectedMediaOverlayId: null, selectMediaOverlay: noop, retryMediaAccess: noop, endCoalesce: noop,
    };
    return render(
      <QueryClientProvider client={libraryRuntime.queryClient}>
        <LibraryPanel />
      </QueryClientProvider>,
    );
  }
  const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*>/g)].map((match) => match[0]);

  test("a rail tool after the media tools, titled My library", () => {
    const ids = RAIL_TOOLS.map((tool) => tool.id);
    expect(ids.indexOf("library")).toBe(ids.indexOf("scenes") + 1);
    expect(TOOLS.find((tool) => tool.id === "library")).toMatchObject({ label: "My library", railLabel: "Library" });
  });

  test("no control is disabled: entitled, locked and read-only", () => {
    for (const options of [{}, { uploads: false, scenes: false }, { writable: false }]) {
      const markup = renderLibrary(options);
      expect(markup).toContain("file-1");
      expect(buttons(markup).filter((button) => / disabled(=|>| )|aria-disabled="true"/.test(button))).toEqual([]);
    }
  });

  test("locked: the upload tile says why and opens the upgrade; read-only: no upload at all", () => {
    const locked = renderLibrary({ uploads: false });
    expect(locked).toContain("Adding your own files needs Pro.");
    expect(buttons(locked).some((button) => button.includes('aria-label="Upload files (plan upgrade needed)"') && button.includes('aria-haspopup="dialog"'))).toBe(true);
    expect(renderLibrary({ writable: false })).not.toContain("Upload files");
  });
});
