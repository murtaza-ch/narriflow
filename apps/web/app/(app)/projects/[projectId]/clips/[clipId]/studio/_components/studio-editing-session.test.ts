import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPTION_PRESET,
  EDITOR_HISTORY_LIMIT,
  editorDocumentSchema,
  studioEditsSchema,
  type EditorDocument,
} from "@narriflow/validators";
import { applyStudioMotionPreview, baseEditedRangeToCompositeRanges, createStudioEditingSession } from "./studio-editing-session";
import type { TimelineSegment } from "./studio-types";

function makeDocument(): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 40,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl: null,
    deletedRanges: [],
  });
}

const initialSegments: TimelineSegment[] = [
  { id: "segment", label: "Clip", startSec: 0, endSec: 30 },
];

function makeSession() {
  const document = makeDocument();
  return createStudioEditingSession({
    document,
    segments: initialSegments,
  });
}

describe("StudioEditingSession document and history seam", () => {
  test("owns ephemeral motion preview without cloning or dirtying the document", () => {
    const session = makeSession();
    const documentBefore = session.getSnapshot().document;
    expect(session.dispatch({
      type: "preview.set-motion",
      motion: { kind: "transition", transition: { type: "wipe-left", durationSec: 0.4 } },
    })).toEqual({ accepted: true });
    const snapshot = session.getSnapshot();
    expect(snapshot.document).toBe(documentBefore);
    expect(snapshot.cloud.dirty).toBe(false);
    expect(applyStudioMotionPreview(snapshot.document as EditorDocument, snapshot.preview.motion).studioEdits.transition).toEqual({
      type: "wipe-left",
      durationSec: 0.4,
    });
  });

	test("splits source-backed ranges around intro and midroll scenes", () => {
		const document = editorDocumentSchema.parse({
			...makeDocument(),
			sceneBlocks: [
				{ id: crypto.randomUUID(), schemaVersion: 1, anchorSec: 0, durationSec: 2, content: { kind: "color", color: "#111827" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null },
				{ id: crypto.randomUUID(), schemaVersion: 1, anchorSec: 7, durationSec: 2, content: { kind: "color", color: "#1D4ED8" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null },
			],
		});
		expect(baseEditedRangeToCompositeRanges(document, 0, 10)).toEqual([
			{ baseStartSec: 0, baseEndSec: 5, startSec: 2, endSec: 7 },
			{ baseStartSec: 5, baseEndSec: 10, startSec: 9, endSec: 14 },
		]);
	});

  test("publishes an accepted document edit synchronously", () => {
    const session = makeSession();
    let notifications = 0;
    session.subscribe(() => {
      notifications += 1;
    });

    const receipt = session.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
    });

    expect(receipt).toEqual({ accepted: true });
    expect(session.getSnapshot().document.brollUrl).toBe(
      "https://cdn.example.com/a.mp4",
    );
    expect(session.getSnapshot().history.canUndo).toBe(true);
    expect(notifications).toBe(1);
  });

  test("keeps scene layout edits in undo and redo history", () => {
    const session = makeSession();
    const current = session.getSnapshot().document.studioEdits;
    session.dispatch({
      type: "document.edit",
      action: {
        type: "setStudioEdits",
        studioEdits: {
          ...current,
          layout: {
            ...current.layout,
            scenes: [
              {
                id: "scene-layout-test",
                aspectRatio: "9:16",
                startSec: 0,
                endSec: 30,
                layout: "split",
              },
            ],
          },
        },
      },
    });

    expect(session.getSnapshot().document.studioEdits.layout.scenes[0]?.layout).toBe("split");
    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document.studioEdits.layout.scenes).toEqual([]);
    session.dispatch({ type: "history.redo" });
    expect(session.getSnapshot().document.studioEdits.layout.scenes[0]?.layout).toBe("split");
  });

  test("undoes a named history step only while it is still the newest (the layout reset toast's Undo)", () => {
    const session = makeSession();
    const pin = {
      id: "scene-layout-test",
      aspectRatio: "9:16" as const,
      startSec: 0,
      endSec: 30,
      layout: "split" as const,
    };
    const layoutEdit = (scenes: (typeof pin)[]) =>
      session.dispatch({
        type: "document.edit",
        action: { type: "setStudioEdits", studioEdits: { ...session.getSnapshot().document.studioEdits, layout: { ...session.getSnapshot().document.studioEdits.layout, scenes } } as never },
      });
    layoutEdit([pin]);
    // The reset clears the pin; the toast remembers that step.
    layoutEdit([]);
    const resetStep = session.latestHistoryStep();
    // A newer, unrelated edit lands before the toast's Undo is pressed.
    session.dispatch({
      type: "document.edit",
      action: { type: "setStudioEdits", studioEdits: { ...session.getSnapshot().document.studioEdits, background: { ...session.getSnapshot().document.studioEdits.background, imageUrl: "https://cdn.example/bg.png" } } as never },
    });
    const withBackground = session.getSnapshot().document;
    session.dispatch({ type: "history.undo", onlyStep: resetStep });
    expect(session.getSnapshot().document).toBe(withBackground);
    expect(session.getSnapshot().document.studioEdits.layout.scenes).toEqual([]);

    // Right after the reset, the same call undoes it, once.
    const fresh = makeSession();
    const step = (scenes: (typeof pin)[]) =>
      fresh.dispatch({
        type: "document.edit",
        action: { type: "setStudioEdits", studioEdits: { ...fresh.getSnapshot().document.studioEdits, layout: { ...fresh.getSnapshot().document.studioEdits.layout, scenes } } as never },
      });
    step([pin]);
    step([]);
    const resetOnly = fresh.latestHistoryStep();
    fresh.dispatch({ type: "history.undo", onlyStep: resetOnly });
    expect(fresh.getSnapshot().document.studioEdits.layout.scenes).toEqual([pin]);
    fresh.dispatch({ type: "history.undo", onlyStep: resetOnly });
    expect(fresh.getSnapshot().document.studioEdits.layout.scenes).toEqual([pin]);
  });

  test("keeps the public snapshot stable for a no-op edit", () => {
    const session = makeSession();
    const before = session.getSnapshot();
    let notifications = 0;
    session.subscribe(() => {
      notifications += 1;
    });

    expect(
      session.dispatch({
        type: "document.edit",
        action: { type: "setBrollUrl", brollUrl: null },
      }),
    ).toEqual({ accepted: true });

    expect(session.getSnapshot()).toBe(before);
    expect(notifications).toBe(0);
  });

  test("keeps the public snapshot stable for empty undo and redo", () => {
    const session = makeSession();
    const before = session.getSnapshot();
    let notifications = 0;
    session.subscribe(() => {
      notifications += 1;
    });

    expect(session.dispatch({ type: "history.undo" })).toEqual({
      accepted: true,
    });
    expect(session.dispatch({ type: "history.redo" })).toEqual({
      accepted: true,
    });

    expect(session.getSnapshot()).toBe(before);
    expect(notifications).toBe(0);
  });

  test("owns its input values and exposes an immutable snapshot", () => {
    const document = makeDocument();
    const segments: TimelineSegment[] = [
      { id: "segment", label: "Clip", startSec: 0, endSec: 30 },
    ];
    const session = createStudioEditingSession({ document, segments });

    document.brollUrl = "https://cdn.example.com/outside.mp4";
    segments[0]!.label = "Changed outside";

    expect(session.getSnapshot().document.brollUrl).toBeNull();
    expect(session.getSnapshot().segments[0]?.label).toBe("Clip");

    const exposed = session.getSnapshot() as unknown as {
      document: EditorDocument;
      segments: TimelineSegment[];
    };
    expect(() => {
      exposed.document.brollUrl = "https://cdn.example.com/mutated.mp4";
    }).toThrow();
    expect(() => {
      exposed.segments[0]!.label = "Mutated snapshot";
    }).toThrow();
  });

  test("interleaves document and segment history through one interface", () => {
    const session = makeSession();
    const split: TimelineSegment[] = [
      { id: "a", label: "A", startSec: 0, endSec: 15 },
      { id: "b", label: "B", startSec: 15, endSec: 30 },
    ];
    session.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
    });
    session.dispatch({ type: "segments.replace", segments: split });

    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().segments).toEqual(initialSegments);
    expect(session.getSnapshot().document.brollUrl).toBe(
      "https://cdn.example.com/a.mp4",
    );

    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document.brollUrl).toBeNull();

    session.dispatch({ type: "history.redo" });
    expect(session.getSnapshot().document.brollUrl).toBe(
      "https://cdn.example.com/a.mp4",
    );
    session.dispatch({ type: "history.redo" });
    expect(session.getSnapshot().segments).toEqual(split);
  });

  test("keeps scene, censor, and media-motion edits in the unified history", () => {
    const session = makeSession();
    const sceneId = "8ab9d330-688f-4574-932c-27ac661245c1";
    const censorId = "dbb670b3-e28a-4514-bf2d-63e56608a4d0";
    const motionId = "2adf79cc-35b2-4de5-85dc-c9ed197763e4";

    session.dispatch({
      type: "document.edit",
      action: {
        type: "insertSceneBlock",
        scene: {
          schemaVersion: 1,
          id: sceneId,
          anchorSec: 4,
          durationSec: 2,
          content: { kind: "color", color: "#111827" },
          motion: { entrance: "fade", exit: "scale-out", durationSec: 0.5 },
          templateSnapshot: null,
        },
      },
    });
    session.dispatch({
      type: "document.edit",
      action: {
        type: "insertCensorSegment",
        segment: {
          schemaVersion: 1,
          id: censorId,
          sourceWordIds: ["word-1"],
          sourceStartSec: 14,
          sourceEndSec: 14.5,
          treatment: "beep",
          paddingSec: 0.1,
          beepSettings: { frequencyHz: 1_000, levelDb: -12 },
          captionMaskPolicy: null,
          suggestionFingerprint: "a".repeat(64),
          policyVersion: "profanity-v1",
          enabled: true,
        },
      },
    });
    session.dispatch({
      type: "document.edit",
      action: {
        type: "insertMediaMotion",
        motion: {
          schemaVersion: 1,
          id: motionId,
          target: { kind: "scene_block", sceneBlockId: sceneId },
          startSec: 4,
          endSec: 6,
          entrance: "scale-in",
          exit: "fade",
          enabled: true,
        },
      },
    });

    expect(session.getSnapshot().document).toMatchObject({
      sceneBlocks: [{ id: sceneId }],
      censorSegments: [{ id: censorId }],
      mediaMotions: [{ id: motionId }],
    });
    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document.mediaMotions).toEqual([]);
    session.dispatch({ type: "history.redo" });
    expect(session.getSnapshot().document.mediaMotions[0]?.id).toBe(motionId);
  });

  test("applies reviewed censor suggestions through one session history entry", () => {
    const session = makeSession();
    const segment = (id: string, sourceStartSec: number) => ({
      schemaVersion: 1 as const,
      id,
      sourceWordIds: [`word:${id}`],
      sourceStartSec,
      sourceEndSec: sourceStartSec + 0.4,
      treatment: "mute" as const,
      paddingSec: 0.05,
      beepSettings: null,
      captionMaskPolicy: null,
      suggestionFingerprint: "d".repeat(64),
      policyVersion: "auto-censor-v1",
      enabled: true,
    });
    session.dispatch({
      type: "document.edit",
      action: {
        type: "setCensorSegments",
        segments: [
          segment("40000000-0000-4000-8000-000000000001", 12),
          segment("40000000-0000-4000-8000-000000000002", 16),
        ],
      },
    });

    expect(session.getSnapshot().document.censorSegments).toHaveLength(2);
    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document.censorSegments).toEqual([]);
    expect(session.getSnapshot().history.canUndo).toBe(false);
    session.dispatch({ type: "history.redo" });
    expect(session.getSnapshot().document.censorSegments).toHaveLength(2);
  });

  test("gesture completion prevents later edits from coalescing", () => {
    const session = makeSession();
    session.dispatch({
      type: "document.edit",
      action: {
        type: "setCaptionPreset",
        captionPreset: { ...session.getSnapshot().document.captionPreset, fontSize: 40 },
      },
      coalesceKey: "caption.fontSize",
    });
    session.dispatch({ type: "gesture.end" });
    session.dispatch({
      type: "document.edit",
      action: {
        type: "setCaptionPreset",
        captionPreset: { ...session.getSnapshot().document.captionPreset, fontSize: 42 },
      },
      coalesceKey: "caption.fontSize",
    });

    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document.captionPreset.fontSize).toBe(40);
    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document.captionPreset.fontSize).toBe(DEFAULT_CAPTION_PRESET.fontSize);
  });

  test("coalesces continuous edits with the same gesture key", () => {
    const session = makeSession();
    session.dispatch({
      type: "document.edit",
      action: {
        type: "setCaptionPreset",
        captionPreset: { ...session.getSnapshot().document.captionPreset, fontSize: 38 },
      },
      coalesceKey: "caption.fontSize",
    });
    session.dispatch({
      type: "document.edit",
      action: {
        type: "setCaptionPreset",
        captionPreset: { ...session.getSnapshot().document.captionPreset, fontSize: 40 },
      },
      coalesceKey: "caption.fontSize",
    });

    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document.captionPreset.fontSize).toBe(DEFAULT_CAPTION_PRESET.fontSize);
    expect(session.getSnapshot().history.canUndo).toBe(false);
  });

  test("stops notifying a subscriber after it unsubscribes", () => {
    const session = makeSession();
    let notifications = 0;
    const unsubscribe = session.subscribe(() => {
      notifications += 1;
    });

    session.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
    });
    unsubscribe();
    session.dispatch({ type: "history.undo" });

    expect(notifications).toBe(1);
  });

  test("exposes only the document history retained by the history cap", () => {
    const session = makeSession();
    for (let index = 0; index < EDITOR_HISTORY_LIMIT + 10; index += 1) {
      session.dispatch({
        type: "document.edit",
        action: {
          type: "setBrollUrl",
          brollUrl: `https://cdn.example.com/${index}.mp4`,
        },
      });
    }

    for (let index = 0; index < EDITOR_HISTORY_LIMIT; index += 1) {
      session.dispatch({ type: "history.undo" });
    }

    expect(session.getSnapshot().document.brollUrl).toBe(
      "https://cdn.example.com/9.mp4",
    );
    expect(session.getSnapshot().history.canUndo).toBe(false);
  });

  test("does not coalesce a document gesture across a segment mutation", () => {
    const session = makeSession();
    const split: TimelineSegment[] = [
      { id: "a", label: "A", startSec: 0, endSec: 15 },
      { id: "b", label: "B", startSec: 15, endSec: 30 },
    ];
    session.dispatch({
      type: "document.edit",
      action: {
        type: "setCaptionPreset",
        captionPreset: { ...session.getSnapshot().document.captionPreset, fontSize: 37 },
      },
      coalesceKey: "caption.fontSize",
    });
    session.dispatch({ type: "segments.replace", segments: split });
    session.dispatch({
      type: "document.edit",
      action: {
        type: "setCaptionPreset",
        captionPreset: { ...session.getSnapshot().document.captionPreset, fontSize: 38 },
      },
      coalesceKey: "caption.fontSize",
    });

    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document.captionPreset.fontSize).toBe(37);
    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().segments).toEqual(initialSegments);
    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document.captionPreset.fontSize).toBe(DEFAULT_CAPTION_PRESET.fontSize);
  });

  test("clears redo when a new mutation follows undo", () => {
    const session = makeSession();
    session.dispatch({
      type: "document.edit",
      action: { type: "setBrollUrl", brollUrl: "https://cdn.example.com/a.mp4" },
    });
    session.dispatch({ type: "segments.replace", segments: [] });
    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().history.canRedo).toBe(true);

    session.dispatch({ type: "segments.replace", segments: initialSegments });

    expect(session.getSnapshot().history.canRedo).toBe(false);
  });

  test("trim replaces stale segment history without adding a second undo step", async () => {
    const session = makeSession();
    session.dispatch({
      type: "segments.replace",
      segments: [
        { id: "a", label: "A", startSec: 0, endSec: 15 },
        { id: "b", label: "B", startSec: 15, endSec: 30 },
      ],
    });
    const trimmedSegments: TimelineSegment[] = [
      { id: "trimmed", label: "Trimmed", startSec: 0, endSec: 26 },
    ];

    expect(
      await session.perform({
        type: "trim",
        startSec: 12,
        endSec: 38,
        transcriptSlice: [],
        segments: trimmedSegments,
      }),
    ).toEqual({ kind: "trimmed" });

    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().document).toMatchObject({
      clipStartSec: 10,
      clipEndSec: 40,
    });
    expect(session.getSnapshot().segments).toEqual(trimmedSegments);
    expect(session.getSnapshot().history.canUndo).toBe(false);
  });
});
