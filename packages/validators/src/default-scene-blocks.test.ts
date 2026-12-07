import { describe, expect, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET } from "./caption-preset";
import { buildEditedTimeMap } from "./edit-ranges";
import { EDITOR_DOCUMENT_VERSION, applyEditorAction, editorDocumentSchema, insertDefaultSceneBlocks, sceneBoundaryAnchorSec } from "./editor-document";
import { studioEditsSchema } from "./studio-edits";

const document = (clipEndSec: number, deletedRanges: { startSec: number; endSec: number }[] = []) => editorDocumentSchema.parse({
  version: EDITOR_DOCUMENT_VERSION, clipStartSec: 10, clipEndSec, captionPreset: DEFAULT_CAPTION_PRESET, transcriptSlice: [],
  studioEdits: studioEditsSchema.parse(undefined), brollUrl: null, deletedRanges, sceneBlocks: [], censorSegments: [], mediaMotions: [],
});
const scene = (id: string, durationSec: number) => ({ id, schemaVersion: 1 as const, anchorSec: 0, durationSec, content: { kind: "color" as const, color: "#111827" },
  motion: { entrance: "none" as const, exit: "none" as const }, templateSnapshot: null });
const intro = scene("5ce4e000-0000-4000-8000-000000000001", 3);
const outro = scene("5ce4e000-0000-4000-8000-000000000002", 4);
const anchors = (doc: ReturnType<typeof document>) => doc.sceneBlocks.map((block) => [block.id, block.anchorSec]);

describe("default intro and outro insertion", () => {
  test("intro only lands at zero", () => {
    expect(anchors(insertDefaultSceneBlocks(document(40), { intro, outro: null }))).toEqual([[intro.id, 0]]);
  });

  test("outro only lands on the clip's end", () => {
    expect(anchors(insertDefaultSceneBlocks(document(40), { intro: null, outro }))).toEqual([[outro.id, 30]]);
  });

  test("both: the outro lands after the source and the inserted intro", () => {
    expect(anchors(insertDefaultSceneBlocks(document(40), { intro, outro }))).toEqual([[intro.id, 0], [outro.id, 33]]);
  });

  test("the end anchor comes from the canonical cut plan, not the raw edit map", () => {
    // A 50 ms fragment survives at the window start; the cut plan drops it, the raw map keeps it.
    const cut = document(40, [{ startSec: 10.05, endSec: 20 }]);
    const raw = buildEditedTimeMap(cut.deletedRanges, { startSec: 10, endSec: 40 }).editedDurationSec;
    expect(raw).toBeCloseTo(20.05, 6);
    expect(sceneBoundaryAnchorSec(cut, "end")).toBeCloseTo(20, 6);
    // The raw anchor lies past the timeline, so the action refuses it.
    expect(applyEditorAction(cut, { type: "insertSceneBlock", scene: { ...outro, anchorSec: raw } })).toBe(cut);
    expect(anchors(insertDefaultSceneBlocks(cut, { intro: null, outro }))).toEqual([[outro.id, sceneBoundaryAnchorSec(cut, "end")]]);
  });

  test("a block that cannot fit the added-scenes cap is skipped and the other is kept", () => {
    // 30 s of source with 110 s of scenes already added; added scenes can total 120 s.
    const existing = [30, 30, 30, 20].map((durationSec, index) => ({
      ...scene(`5ce4e000-0000-4000-8000-00000000001${index}`, durationSec),
      anchorSec: 30 + [0, 30, 60, 90][index]!,
    }));
    const full = editorDocumentSchema.parse({ ...document(40), sceneBlocks: existing });
    const seeded = insertDefaultSceneBlocks(full, { intro: scene(intro.id, 15), outro });
    expect(anchors(seeded)).toEqual([...anchors(full), [outro.id, 140]]);
    expect(insertDefaultSceneBlocks(full, { intro: scene(intro.id, 15), outro: null })).toBe(full);
  });
});
