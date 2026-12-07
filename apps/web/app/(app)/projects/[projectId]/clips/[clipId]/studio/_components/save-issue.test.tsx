import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_CAPTION_PRESET, editorDocumentSchema, libraryMediaReferences, type EditorDocument } from "@narriflow/validators";
import { missingMediaToast, removedMissingMediaOf, saveIssueFor, withoutMissingMedia, type MissingMediaLayers, type SaveIssue } from "./save-issue";
import { SaveIssueBody, type SaveIssueActions } from "./save-issue-panel";
import type { StudioSessionSnapshot } from "./studio-editing-session";

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);

type Cloud = StudioSessionSnapshot["cloud"];
const cloud = (overrides: Partial<Cloud>): Cloud => ({
  state: "rejected",
  revision: 3,
  dirty: true,
  rejectionCode: null,
  ...overrides,
});

const actions = (overrides: Partial<SaveIssueActions> = {}): SaveIssueActions => ({
  undo: mock(() => undefined),
  upgrade: mock(() => undefined),
  retry: mock(() => undefined),
  loadLastSaved: mock(() => undefined),
  removeMissingMedia: mock(() => undefined),
  resolveConflict: mock(() => undefined),
  openSignIn: mock(() => undefined),
  backToProject: mock(() => undefined),
  ...overrides,
});

describe("save issue from the session's cloud state", () => {
  test("a healthy save has no issue", () => {
    expect(saveIssueFor(cloud({ state: "current", dirty: false }), "ready")).toBeNull();
    expect(saveIssueFor(cloud({ state: "retrying" }), "ready")).toBeNull();
  });

  test("auth, missing clip and conflicts map to their own causes", () => {
    expect(saveIssueFor(cloud({ state: "authentication-lost" }), "ready")).toEqual({ kind: "signed-out" });
    expect(saveIssueFor(cloud({ state: "missing" }), "ready")).toEqual({ kind: "missing" });
    expect(saveIssueFor(cloud({ state: "revision-conflict" }), "conflict")).toEqual({ kind: "conflict", resolvable: true });
    expect(saveIssueFor(cloud({ state: "revision-conflict" }), "starting")).toEqual({ kind: "conflict", resolvable: false });
  });

  test("a plan refusal a higher plan lifts becomes an upgrade", () => {
    const issue = saveIssueFor(
      cloud({
        rejectionCode: "plan_feature_required",
        rejection: {
          message: "Upgrade to Creator to add scenes",
          details: { feature: "brand.scenes", currentTier: "free", requiredTier: "creator" },
        },
      }),
      "ready",
    );
    expect(issue).toMatchObject({ kind: "plan", message: "Upgrade to Creator to add scenes", prompt: { tier: "creator" } });
  });

  test("a plan refusal no plan lifts is a plain rejection", () => {
    const issue = saveIssueFor(
      cloud({
        rejectionCode: "plan_limit_reached",
        rejection: { message: "At the limit", details: { currentTier: "business", requiredTier: null, limit: "scenes" } },
      }),
      "ready",
    );
    expect(issue?.kind).toBe("rejected");
  });

  test("a deleted B-roll image names the placements to remove", () => {
    expect(
      saveIssueFor(
        cloud({
          rejectionCode: "visual_broll_asset_invalid",
          rejection: { message: null, details: { placementIds: ["a", "b"] } },
        }),
        "ready",
      ),
    ).toEqual({
      kind: "missing-media",
      message: "A B-roll image was deleted or changed. Remove it from the clip.",
      layers: { overlayIds: [], sceneBlockIds: [], placementIds: ["a", "b"], graphicSlots: [], musicBlockIds: [], sfxIds: [] },
    });
  });

  test("a deleted library file and an unusable overlay file name the layers to remove", () => {
    const library = saveIssueFor(
      cloud({
        rejectionCode: "library_media_missing",
        rejection: {
          message: "A file in this clip was deleted from the library. Remove it from the clip.",
          details: {
            overlayIds: ["o"], sceneBlockIds: ["s"], placementIds: [], graphicIds: ["g"],
            graphicSlots: [{ graphicId: "g", slot: "photo" }, { graphicId: "g" }, "junk"], musicBlockIds: ["m"], sfxIds: ["x"], clipIds: ["c"],
          },
        },
      }),
      "ready",
    );
    expect(library).toEqual({
      kind: "missing-media",
      message: "A file in this clip was deleted from your library. Remove it from the clip to keep saving.",
      layers: { overlayIds: ["o"], sceneBlockIds: ["s"], placementIds: [], graphicSlots: [{ graphicId: "g", slot: "photo" }], musicBlockIds: ["m"], sfxIds: ["x"] },
    });
    const overlay = saveIssueFor(
      cloud({ rejectionCode: "media_overlay_asset_invalid", rejection: { message: null, details: { overlayIds: ["o"] } } }),
      "ready",
    );
    expect(overlay).toMatchObject({ kind: "missing-media", layers: { overlayIds: ["o"] } });
    expect(overlay?.kind === "missing-media" && overlay.message).toContain("Remove it from the clip");
  });

  test("a refusal naming only a dead graphic slot is missing media", () => {
    expect(
      saveIssueFor(cloud({ rejectionCode: "library_media_missing", rejection: { message: null, details: { graphicIds: ["g"], graphicSlots: [{ graphicId: "g", slot: "logo" }] } } }), "ready"),
    ).toMatchObject({ kind: "missing-media", layers: { graphicSlots: [{ graphicId: "g", slot: "logo" }] } });
  });

  test("a missing-media refusal that names no layer is a plain rejection", () => {
    expect(
      saveIssueFor(cloud({ rejectionCode: "library_media_missing", rejection: { message: null, details: { overlayIds: [] } } }), "ready"),
    ).toMatchObject({ kind: "rejected" });
  });

  test("other rejections use the catalog copy, never the raw code", () => {
    expect(saveIssueFor(cloud({ rejectionCode: "editor_document_empty_timeline" }), "ready")).toEqual({
      kind: "rejected",
      message: "That edit would remove the entire clip. Keep at least one frame of footage.",
    });
    expect(saveIssueFor(cloud({ rejectionCode: "something_new" }), "ready")).toEqual({
      kind: "rejected",
      message: "This change can't be saved.",
    });
  });
});

describe("save issue popover", () => {
  test("a plan refusal leads with the upgrade and keeps both ways back", () => {
    const issue: SaveIssue = {
      kind: "plan",
      message: "Upgrade to Creator to add scenes",
      prompt: { tier: "creator", headline: "Upgrade to Creator", highlight: "Scenes" },
    };
    const markup = render(<SaveIssueBody issue={issue} actions={actions()} />);
    expect(markup).toContain("Upgrade to Creator to add scenes");
    expect(markup).toContain("See plans");
    expect(markup).toContain("Try saving again");
    expect(markup).toContain("Undo last change");
    expect(markup).toContain("Load last saved version");
  });

  test("a rejection leads with undo, or the saved version when there is nothing to undo", () => {
    const issue: SaveIssue = { kind: "rejected", message: "That edit would remove the entire clip." };
    const withUndo = render(<SaveIssueBody issue={issue} actions={actions()} />);
    expect(withUndo).toContain("Undo last change");
    expect(withUndo).toContain("Try saving again");
    expect(withUndo).toContain("Load last saved version");
    const withoutUndo = render(<SaveIssueBody issue={issue} actions={actions({ undo: null })} />);
    expect(withoutUndo).not.toContain("Undo last change");
    expect(withoutUndo).toContain("Try saving again");
    expect(withoutUndo).toContain("Load last saved version");
  });

  test("missing media offers to remove it", () => {
    const issue: SaveIssue = { kind: "missing-media", message: "A file in this clip was deleted from your library.", layers: layers({ overlayIds: ["a"] }) };
    const markup = render(<SaveIssueBody issue={issue} actions={actions()} />);
    expect(markup).toContain("A file in this clip was deleted from your library.");
    expect(markup).toContain("Remove missing media");
  });

  test("signed out offers to sign in again", () => {
    const markup = render(<SaveIssueBody issue={{ kind: "signed-out" }} actions={actions()} />);
    expect(markup).toContain("You were signed out");
    expect(markup).toContain("Sign in again");
  });

  test("a missing clip goes back to the project", () => {
    const markup = render(<SaveIssueBody issue={{ kind: "missing" }} actions={actions()} />);
    expect(markup).toContain("no longer available");
    expect(markup).toContain("Back to project");
  });

  test("a revision conflict leads with keeping mine", () => {
    const markup = render(
      <SaveIssueBody issue={{ kind: "conflict", resolvable: true }} actions={actions()} />,
    );
    expect(markup).toContain("Load latest");
    expect(markup).toContain("Keep mine");
    expect(markup.indexOf("Keep mine")).toBeLessThan(markup.indexOf("Load latest"));
    const loading = render(
      <SaveIssueBody issue={{ kind: "conflict", resolvable: false }} actions={actions()} />,
    );
    expect(loading).toContain("Checking for a newer version");
    expect(loading).not.toContain("Load latest");
  });
});

const layers = (named: Partial<MissingMediaLayers>): MissingMediaLayers => ({
  overlayIds: [],
  sceneBlockIds: [],
  placementIds: [],
  graphicSlots: [],
  musicBlockIds: [],
  sfxIds: [],
  ...named,
});

describe("Remove missing media", () => {
  const fingerprint = "e".repeat(32);
  const asset = (id: string) => ({ kind: "visual_asset" as const, id, fingerprint });
  const ID = {
    sceneAsset: "a1000000-0000-4000-8000-000000000001",
    brollAsset: "a1000000-0000-4000-8000-000000000003",
    photo: "a1000000-0000-4000-8000-000000000004",
    logo: "a1000000-0000-4000-8000-000000000005",
    overlayAsset: "a1000000-0000-4000-8000-000000000006",
    scene: "c1000000-0000-4000-8000-000000000001",
    otherScene: "c1000000-0000-4000-8000-000000000002",
    broll: "d1000000-0000-4000-8000-000000000001",
    overlay: "d1000000-0000-4000-8000-000000000002",
    otherOverlay: "d1000000-0000-4000-8000-000000000003",
    gone: "d1000000-0000-4000-8000-000000000009",
  } as const;

  /** A clip that uses every layer kind a refusal can name, plus one of each that it does not. */
  function document(): EditorDocument {
    return editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 10,
      clipEndSec: 40,
      captionPreset: DEFAULT_CAPTION_PRESET,
      transcriptSlice: [],
      brollUrl: null,
      deletedRanges: [],
      sceneBlocks: [
        {
          schemaVersion: 1, id: ID.scene, anchorSec: 0, durationSec: 2, templateSnapshot: null,
          content: { kind: "image", asset: asset(ID.sceneAsset), fit: "contain", backgroundColor: "#000000" },
          motion: { entrance: "none", exit: "none", durationSec: 0.5 },
        },
        {
          schemaVersion: 1, id: ID.otherScene, anchorSec: 20, durationSec: 1, templateSnapshot: null,
          content: { kind: "color", color: "#1D4ED8" },
          motion: { entrance: "none", exit: "none", durationSec: 0.5 },
        },
      ],
      studioEdits: {
        visualBroll: [{ id: ID.broll, asset: asset(ID.brollAsset), startSec: 6, endSec: 8, fit: "cover" }],
        motionGraphics: [
          { id: "graphic-1", templateId: "big-number-classic", startSec: 2, endSec: 5, images: { photo: asset(ID.photo), logo: asset(ID.logo) } },
          { id: "graphic-2", templateId: "big-number-classic", startSec: 2, endSec: 5, images: { photo: asset(ID.photo) } },
        ],
        mediaOverlays: [
          { id: ID.overlay, asset: asset(ID.overlayAsset), startSec: 3, endSec: 7 },
          { id: ID.otherOverlay, asset: asset(ID.overlayAsset), startSec: 9, endSec: 11 },
        ],
        music: { blocks: [{ id: "music-1", assetId: ID.sceneAsset, title: "Bed", startSec: 0, endSec: 10 }, { id: "music-2", assetId: ID.sceneAsset, title: "Two", startSec: 10, endSec: 12 }], ducking: true },
        sfx: [{ id: "sfx-1", assetId: ID.sceneAsset, startSec: 4 }, { id: "sfx-2", assetId: ID.sceneAsset, startSec: 5 }],
      },
    });
  }

  test("removes exactly the named layers of every kind and keeps the rest", () => {
    const named = layers({
      overlayIds: [ID.overlay],
      sceneBlockIds: [ID.scene],
      placementIds: [ID.broll],
      graphicSlots: [{ graphicId: "graphic-1", slot: "logo" }],
      musicBlockIds: ["music-1"],
      sfxIds: ["sfx-1"],
    });
    const { sceneBlockIds, studioEdits } = withoutMissingMedia(document(), named);
    expect(sceneBlockIds).toEqual([ID.scene]);
    expect(studioEdits.mediaOverlays.map((overlay) => overlay.id)).toEqual([ID.otherOverlay]);
    expect(studioEdits.visualBroll).toEqual([]);
    // Only the dead slot goes; the graphic and its live slot stay, and an unnamed graphic is untouched.
    expect(Object.keys(studioEdits.motionGraphics[0]!.images)).toEqual(["photo"]);
    expect(Object.keys(studioEdits.motionGraphics[1]!.images)).toEqual(["photo"]);
    expect(studioEdits.music.blocks.map((block) => block.id)).toEqual(["music-2"]);
    expect(studioEdits.sfx.map((placement) => placement.id)).toEqual(["sfx-2"]);
  });

  test("a graphic with a live and a dead slot loses only the slot the server named, whatever the registry believes", () => {
    // Stale registry: the Studio still lists the deleted logo file as live and has never seen the photo file. Neither
    // matters: the removal reads only the refusal's slots, so the valid photo stays and the deleted logo goes.
    const before = document();
    const { studioEdits } = withoutMissingMedia(before, layers({ graphicSlots: [{ graphicId: "graphic-1", slot: "logo" }] }));
    expect(studioEdits.motionGraphics[0]!.images).toEqual({ photo: asset(ID.photo) });
    expect(studioEdits.motionGraphics[1]).toBe(before.studioEdits.motionGraphics[1]!);
    // The second save no longer introduces the dead file: the cleaned document names it nowhere and keeps every live one.
    const after = libraryMediaReferences({ ...before, studioEdits }).map((reference) => reference.assetId);
    expect(after).not.toContain(ID.logo);
    expect(after.filter((id) => id === ID.photo)).toHaveLength(2);
  });

  test("a slot named for a graphic or slot the document no longer has changes nothing", () => {
    const before = document();
    const { studioEdits } = withoutMissingMedia(before, layers({ graphicSlots: [{ graphicId: "graphic-9", slot: "photo" }, { graphicId: "graphic-2", slot: "logo" }] }));
    expect(studioEdits.motionGraphics).toEqual(before.studioEdits.motionGraphics);
  });

  test("an id the document no longer has is ignored and the rest removed", () => {
    const { sceneBlockIds, studioEdits } = withoutMissingMedia(
      document(),
      layers({ overlayIds: [ID.gone, ID.overlay], sceneBlockIds: [ID.gone], sfxIds: ["sfx-gone"] }),
    );
    expect(sceneBlockIds).toEqual([]);
    expect(studioEdits.mediaOverlays.map((overlay) => overlay.id)).toEqual([ID.otherOverlay]);
    expect(studioEdits.sfx).toHaveLength(2);
  });
});

describe("the reset notice", () => {
  test("names what a reset left out", () => {
    expect(missingMediaToast(0)).toBeNull();
    expect(missingMediaToast(1)).toEqual({ title: "Reset finished", description: "1 item used a file that was deleted and was left out." });
    expect(missingMediaToast(3)).toEqual({ title: "Reset finished", description: "3 items used files that were deleted and were left out." });
  });

  test("reads removedMissingMedia from the reset response", () => {
    expect(removedMissingMediaOf({ revision: 4, removedMissingMedia: 2 })).toBe(2);
    expect(removedMissingMediaOf({ revision: 4 })).toBe(0);
    expect(removedMissingMediaOf(null)).toBe(0);
    expect(removedMissingMediaOf({ removedMissingMedia: "2" })).toBe(0);
  });
});
