import { describe, expect, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";
import { toClipSnapshot } from "./clip.service";

/** A stored detected clip of `durationSec`, speaking from its start to just short of its end. */
function clipRow(durationSec: number, wholeSource = false): Parameters<typeof toClipSnapshot>[0] {
  const startSec = 10, endSec = startSec + durationSec;
  const words = [
    { word: "Start.", startSec, endSec: startSec + 1, confidence: null },
    { word: "end.", startSec: endSec - 1, endSec: endSec - 0.25, confidence: null },
  ];
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: startSec,
    clipEndSec: endSec,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker A", startSec, endSec: endSec - 0.25, text: "Start. end.", confidence: null, words }],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl: null,
    deletedRanges: [],
  });
  return {
    ...encodeClipEditorDocumentForStorage(document, { durationSec: 600, wholeSource }),
    id: "clip-1",
    projectId: "project-1",
    editorRevision: 0,
    index: 0,
    wholeSource,
    status: "detected",
    title: "Title",
    hookText: "Start.",
    brollCues: null,
    viralityScore: 70,
    previewStorageKey: null,
    createdAt: new Date("2026-12-11T00:00:00Z"),
    renders: [],
    project: { sourceDurationSeconds: 600, sourceProbe: null },
  } as unknown as Parameters<typeof toClipSnapshot>[0];
}

describe("clip snapshot", () => {
  test.each([150, 180])("reports a stored %i s clip at its full length", (durationSec) => {
    expect(toClipSnapshot(clipRow(durationSec))).toMatchObject({ startSec: 10, endSec: 10 + durationSec, durationSec });
  });

  test("reports a whole-source clip up to its own limit, which a longest clip of 15 minutes did not move", () => {
    expect(toClipSnapshot(clipRow(180.4, true))).toMatchObject({ startSec: 10, endSec: 190, durationSec: 180 });
    expect(toClipSnapshot(clipRow(400))).toMatchObject({ startSec: 10, endSec: 410, durationSec: 400 });
  });
});
