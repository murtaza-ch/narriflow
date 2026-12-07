import { describe, expect, test } from "bun:test";
import {
  captionPresetSchema,
  editorDocumentSchema,
  studioEditsSchema,
  type EditorDocument,
} from "@narriflow/validators";
import { assertEditorDocumentFeatureDelta } from "./scene-document-mutation";

const blockId = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Transitions = { auto: { enabled: boolean; type: string }; seams: Array<{ sourceMs: number; type: string; durationSec?: number }> };
type Animations = {
  autoZoom: { enabled: boolean; style: string };
  blocks: Array<{ id: string; type: string; startSec: number; endSec: number; auto?: boolean }>;
};

function documentWith(edits: { transitions?: Transitions; animations?: Animations } = {}): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 60,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(edits),
    brollUrl: null,
    deletedRanges: [],
  });
}

const off: Transitions = { auto: { enabled: false, type: "flash-black" }, seams: [] };
const noZoom: Animations = { autoZoom: { enabled: false, style: "slow-push" }, blocks: [] };
const block = (n: number, type = "zoom-in", startSec = 1, endSec = 3, auto = false) => ({ id: blockId(n), type, startSec, endSec, auto });

const required = (feature: string) => expect.objectContaining({ code: "plan_feature_required", details: expect.objectContaining({ feature }) });
const delta = (tier: string, current: EditorDocument, next: EditorDocument) => () => assertEditorDocumentFeatureDelta(tier, current, next);

describe("picture effect plan gate on save", () => {
  describe("editor.transitions", () => {
    test("a new non-none seam record needs it", () => {
      const next = documentWith({ transitions: { ...off, seams: [{ sourceMs: 4000, type: "wink" }] } });
      expect(delta("free", documentWith(), next)).toThrow(required("editor.transitions"));
      expect(delta("creator", documentWith(), next)).not.toThrow();
    });

    test("changing a record's type or duration needs it; keeping it as is does not", () => {
      const current = documentWith({ transitions: { ...off, seams: [{ sourceMs: 4000, type: "wink" }] } });
      const retyped = documentWith({ transitions: { ...off, seams: [{ sourceMs: 4000, type: "blur" }] } });
      const longer = documentWith({ transitions: { ...off, seams: [{ sourceMs: 4000, type: "wink", durationSec: 1 }] } });
      expect(delta("free", current, retyped)).toThrow(required("editor.transitions"));
      expect(delta("free", current, longer)).toThrow(required("editor.transitions"));
      expect(delta("free", current, documentWith({ transitions: { ...off, seams: [{ sourceMs: 4000, type: "wink" }] } }))).not.toThrow();
    });

    test("setting none, removing a record and adding a none record never need it", () => {
      const current = documentWith({ transitions: { ...off, seams: [{ sourceMs: 4000, type: "wink" }] } });
      expect(delta("free", current, documentWith({ transitions: { ...off, seams: [{ sourceMs: 4000, type: "none" }] } }))).not.toThrow();
      expect(delta("free", current, documentWith())).not.toThrow();
      expect(delta("free", documentWith(), documentWith({ transitions: { ...off, seams: [{ sourceMs: 9000, type: "none" }] } }))).not.toThrow();
    });

    test("enabling Auto transitions or changing their style needs it; turning them off does not", () => {
      const on = documentWith({ transitions: { auto: { enabled: true, type: "wink" }, seams: [] } });
      expect(delta("free", documentWith(), on)).toThrow(required("editor.transitions"));
      expect(delta("creator", documentWith(), on)).not.toThrow();
      const restyled = documentWith({ transitions: { auto: { enabled: true, type: "blur" }, seams: [] } });
      expect(delta("free", on, restyled)).toThrow(required("editor.transitions"));
      expect(delta("free", on, documentWith({ transitions: { auto: { enabled: false, type: "wink" }, seams: [] } }))).not.toThrow();
      expect(delta("free", on, on)).not.toThrow();
      // A style picked while off applies nothing; resetting to the defaults stays free after a downgrade.
      const offWink = documentWith({ transitions: { auto: { enabled: false, type: "wink" }, seams: [] } });
      const offBlur = documentWith({ transitions: { auto: { enabled: false, type: "blur" }, seams: [] } });
      expect(delta("free", offWink, offBlur)).not.toThrow();
      expect(delta("free", on, documentWith())).not.toThrow();
      expect(delta("free", offBlur, on)).toThrow(required("editor.transitions"));
    });

    test("a block with a new id or a changed type needs it", () => {
      const current = documentWith({ animations: { ...noZoom, blocks: [block(1)] } });
      const added = documentWith({ animations: { ...noZoom, blocks: [block(1), block(2, "fade-in", 5, 6)] } });
      const retyped = documentWith({ animations: { ...noZoom, blocks: [block(1, "zoom-out")] } });
      expect(delta("free", current, added)).toThrow(required("editor.transitions"));
      expect(delta("free", current, retyped)).toThrow(required("editor.transitions"));
      expect(delta("creator", current, added)).not.toThrow();
      expect(delta("creator", current, retyped)).not.toThrow();
    });

    test("moving, resizing and removing blocks never need it, so a downgraded Workspace can clean up", () => {
      const current = documentWith({ animations: { ...noZoom, blocks: [block(1), block(2, "fade-in", 5, 6)] } });
      const moved = documentWith({ animations: { ...noZoom, blocks: [block(1, "zoom-in", 2, 4), block(2, "fade-in", 5, 6)] } });
      const resized = documentWith({ animations: { ...noZoom, blocks: [block(1, "zoom-in", 1, 2.5), block(2, "fade-in", 5, 6)] } });
      const removed = documentWith({ animations: { ...noZoom, blocks: [block(2, "fade-in", 5, 6)] } });
      for (const next of [moved, resized, removed, documentWith()]) expect(delta("free", current, next)).not.toThrow();
    });
  });

  describe("editor.autoZoom", () => {
    const zoomOn: Animations = { autoZoom: { enabled: true, style: "slow-push" }, blocks: [] };

    test("enabling Auto zoom needs it", () => {
      expect(delta("creator", documentWith(), documentWith({ animations: zoomOn }))).toThrow(required("editor.autoZoom"));
      expect(delta("pro", documentWith(), documentWith({ animations: zoomOn }))).not.toThrow();
    });

    test("a new auto block needs it on top of transitions; a manual block does not", () => {
      const auto = documentWith({ animations: { ...zoomOn, blocks: [block(1, "slow-push", 1, 3, true)] } });
      expect(delta("creator", documentWith({ animations: zoomOn }), auto)).toThrow(required("editor.autoZoom"));
      expect(delta("free", documentWith({ animations: zoomOn }), auto)).toThrow(required("editor.transitions"));
      expect(delta("pro", documentWith({ animations: zoomOn }), auto)).not.toThrow();
      const manual = documentWith({ animations: { ...noZoom, blocks: [block(1)] } });
      expect(delta("creator", documentWith(), manual)).not.toThrow();
    });

    test("turning it off, removing its blocks and editing a kept one never need it", () => {
      const current = documentWith({ animations: { ...zoomOn, blocks: [block(1, "slow-push", 1, 3, true)] } });
      expect(delta("free", current, documentWith({ animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [block(1, "slow-push", 1, 3, true)] } }))).not.toThrow();
      expect(delta("free", current, documentWith())).not.toThrow();
      // Dragging a kept auto block turns `auto` off: a move, not a new block.
      expect(delta("free", current, documentWith({ animations: { ...zoomOn, blocks: [block(1, "slow-push", 2, 4, false)] } }))).not.toThrow();
    });

    test("marking a kept manual block as auto needs it", () => {
      const current = documentWith({ animations: { ...noZoom, blocks: [block(1, "slow-push")] } });
      const marked = documentWith({ animations: { ...noZoom, blocks: [block(1, "slow-push", 1, 3, true)] } });
      expect(delta("creator", current, marked)).toThrow(required("editor.autoZoom"));
      expect(delta("pro", current, marked)).not.toThrow();
    });

    test("a downgraded Workspace can reset animations from a non-default style", () => {
      const punchOn = documentWith({ animations: { autoZoom: { enabled: true, style: "punch-in" }, blocks: [block(1, "punch-in", 1, 3, true)] } });
      expect(delta("free", punchOn, documentWith())).not.toThrow();
      expect(delta("creator", punchOn, documentWith({ animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [] } }))).not.toThrow();
    });
  });
});
