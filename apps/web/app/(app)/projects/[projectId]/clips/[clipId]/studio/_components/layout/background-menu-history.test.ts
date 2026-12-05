import { describe, expect, test } from "bun:test";
import {
  backgroundLookAt,
  DEFAULT_BACKGROUND_LOOK,
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  type EditorDocument,
  studioEditsSchema,
} from "@narriflow/validators";
import { createStudioEditingSession } from "../studio-editing-session";
import { applyLookToSameLayout, resetSameLayout, setSceneLook } from "./background-menu-model";
import type { LayoutTrackScene } from "./layout-menu-model";

/** The Studio session driven through the model exactly as the menu does: one `document.edit` per change. */
const scene = (id: string, startSec: number, endSec: number, kind: "fill" | "split"): LayoutTrackScene => ({
  id,
  startSec,
  endSec,
  layout: { kind, source: "ai", editId: null, range: { startSec, endSec } },
  editRange: { startSec, endSec },
});
const A = scene("a", 0, 4, "fill");
const B = scene("b", 4, 8, "fill");
const C = scene("c", 8, 12, "split");
const TRACK = [A, B, C];
const ASPECT = "9:16";

function makeSession() {
  const document: EditorDocument = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 12,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl: null,
    deletedRanges: [],
  });
  return createStudioEditingSession({ document, segments: [{ id: "segment", label: "Clip", startSec: 0, endSec: 12 }] });
}

let counter = 0;
const newId = () => `id-${++counter}`;

describe("the Background menu through Studio history", () => {
  const background = (session: ReturnType<typeof makeSession>) => session.getSnapshot().document.studioEdits.background;
  const write = (session: ReturnType<typeof makeSession>, change: ReturnType<typeof setSceneLook>, coalesceKey?: string) => {
    if (change === null || change === "limit") throw new Error("expected an edit");
    return session.dispatch({
      type: "document.edit",
      action: { type: "setStudioEdits", studioEdits: { ...session.getSnapshot().document.studioEdits, background: change } },
      coalesceKey,
    });
  };
  const lookOf = (session: ReturnType<typeof makeSession>, target: LayoutTrackScene) =>
    backgroundLookAt(background(session), ASPECT, target.editRange!.startSec, target.editRange!.endSec);

  test("Apply is one undo step, and redo brings it back", () => {
    const session = makeSession();
    write(session, setSceneLook(background(session), ASPECT, TRACK, A, { paddingPct: 6 }, newId));
    write(session, applyLookToSameLayout(background(session), ASPECT, TRACK, A, newId));
    expect(lookOf(session, B).paddingPct).toBe(6);
    expect(lookOf(session, C)).toEqual(DEFAULT_BACKGROUND_LOOK);

    session.dispatch({ type: "history.undo" });
    expect(lookOf(session, A).paddingPct).toBe(6);
    expect(lookOf(session, B)).toEqual(DEFAULT_BACKGROUND_LOOK);
    session.dispatch({ type: "history.redo" });
    expect(lookOf(session, B).paddingPct).toBe(6);
  });

  test("Reset is one undo step", () => {
    const session = makeSession();
    write(session, setSceneLook(background(session), ASPECT, TRACK, A, { paddingPct: 6 }, newId));
    write(session, applyLookToSameLayout(background(session), ASPECT, TRACK, A, newId));
    write(session, resetSameLayout(background(session), ASPECT, TRACK, A, newId));
    expect(background(session).scenes).toEqual([]);

    session.dispatch({ type: "history.undo" });
    expect(lookOf(session, A).paddingPct).toBe(6);
    expect(lookOf(session, B).paddingPct).toBe(6);
  });

  test("a slider drag is one undo step, and the next drag is another", () => {
    const session = makeSession();
    for (const cornerPct of [4, 9, 15]) {
      write(session, setSceneLook(background(session), ASPECT, TRACK, A, { cornerPct }, newId), "background-corner");
    }
    session.dispatch({ type: "gesture.end" });
    write(session, setSceneLook(background(session), ASPECT, TRACK, A, { cornerPct: 30 }, newId), "background-corner");
    session.dispatch({ type: "gesture.end" });
    expect(lookOf(session, A).cornerPct).toBe(30);

    session.dispatch({ type: "history.undo" });
    expect(lookOf(session, A).cornerPct).toBe(15);
    session.dispatch({ type: "history.undo" });
    expect(lookOf(session, A)).toEqual(DEFAULT_BACKGROUND_LOOK);
  });
});
