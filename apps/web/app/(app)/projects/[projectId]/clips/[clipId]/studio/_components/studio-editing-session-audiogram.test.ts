import { expect, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { createStudioEditingSession, type StudioSessionDependencies } from "./studio-editing-session";

// The server retires an audio-only proxy when the highlight colour string changes at all (its preview
// identity compares exact strings), so the Studio fingerprint must too, case included.
test("an acknowledged case-only colour edit drops the proxy retired by the server", async () => {
  const document = editorDocumentSchema.parse({
    version: 1, clipStartSec: 10, clipEndSec: 40,
    captionPreset: { ...DEFAULT_CAPTION_PRESET, highlightColor: "#FFE11A" },
    transcriptSlice: [], studioEdits: studioEditsSchema.parse(undefined), brollUrl: null, deletedRanges: [],
  });
  const next = { ...document, captionPreset: { ...document.captionPreset, highlightColor: "#ffe11a" } };
  let retired = false;
  let cloud = document;
  let revision = 3;
  let nextTimer = 0;
  const dependencies: StudioSessionDependencies = {
    drafts: { load: async () => null, write: async () => "written", remove: async () => "removed" },
    coordination: { start: async () => ({ kind: "writer", generation: 1 }), takeOver: async () => ({ kind: "acquired", generation: 2, forced: false }), close: () => undefined },
    cloud: {
      loadHead: async () => ({ revision, document: cloud }),
      save: async ({ document: saved }) => {
        retired = saved.captionPreset.highlightColor !== cloud.captionPreset.highlightColor;
        cloud = structuredClone(saved);
        return { kind: "saved", revision: ++revision, document: cloud };
      },
    },
    preview: {
      fetchProxyStatus: async () => ({ previewUrl: null, previewStartSec: 0, previewDurationSec: null, waveformPeaksUrl: null }),
      fetchLayout: async () => ({ evidence: null, preparing: false }),
    },
    runtime: { now: () => 100, createId: () => "writer", random: () => 0.5, isOnline: () => true, setTimeout: () => ++nextTimer, clearTimeout: () => undefined },
  };
  const session = createStudioEditingSession({
    userId: "user", projectId: "project", clipId: "clip", cloudRevision: 3, document, segments: [],
    preview: { audioOnly: true, sourceUrl: "https://cdn.example.com/source.mp3", sourcePurged: false,
      proxy: { url: "https://cdn.example.com/red.mp4", startSec: 6, durationSec: 38, waveformPeaksUrl: null }, layoutEvidence: null },
  }, dependencies);
  if (session.getSnapshot().status !== "ready") {
    await new Promise<void>(resolve => {
      const unsubscribe = session.subscribe(() => {
        if (session.getSnapshot().status === "ready") { unsubscribe(); resolve(); }
      });
    });
  }
  session.dispatch({ type: "document.edit", action: { type: "setCaptionPreset", captionPreset: next.captionPreset } });
  expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({ kind: "cloud-current", revision: 4 });
  expect(retired).toBe(true);
  expect(session.getSnapshot().preview.proxy).toBeNull();
});
