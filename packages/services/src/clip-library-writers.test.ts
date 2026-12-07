import { describe, expect, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { Prisma } from "@prisma/client";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  type EditorDocument,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { ClipService, planDuplicateCopyAdoption, planStudioEditsForClipFromSelection, type ClipCreationAcceptance } from "./clip.service";
import { encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";

const OWNER = { userId: null, workspaceId: "workspace-1" } as const;
const SCOPE = { actorUserId: "editor-1", workspaceId: "workspace-1" };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const CLIP = "00000000-0000-4000-8000-0000000000c1";
const RUN = "00000000-0000-4000-8000-0000000000d1";
const ID = {
  overlayAsset: "a1000000-0000-4000-8000-000000000001",
  deadOverlayAsset: "a1000000-0000-4000-8000-000000000002",
  music: "b1000000-0000-4000-8000-000000000001",
  overlay: "d1000000-0000-4000-8000-000000000001",
  deadOverlay: "d1000000-0000-4000-8000-000000000002",
} as const;
const fingerprint = "e".repeat(64);
const WINDOW = { durationSec: 60, wholeSource: false };

const overlay = (id: string, assetId: string) => ({ id, asset: { kind: "visual_asset", id: assetId, fingerprint }, startSec: 1, endSec: 3 });
function doc(studioEdits: Record<string, unknown> = {}): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: 10, clipEndSec: 30, captionPreset: DEFAULT_CAPTION_PRESET, transcriptSlice: [], brollUrl: null, deletedRanges: [], studioEdits,
  });
}
const musicBlock = { id: "m1", assetId: ID.music, title: "Kit track", startSec: 0, endSec: null, sourceStartSec: 0 };
const kit = {
  version: 1, profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db", profileRevision: 3, name: "Kit", identity: {}, voice: {}, approvalRule: "none", style: null,
  audio: { music: [{ assetId: ID.music, title: "Kit track", durationSec: 120 }], sfx: [] },
};
const slice: TranscriptUtterance[] = [{
  index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 10, endSec: 30, text: "So we go", confidence: null,
  words: [{ word: "So", startSec: 10, endSec: 11, confidence: null }, { word: "we", startSec: 11, endSec: 12, confidence: null }, { word: "go", startSec: 12, endSec: 30, confidence: null }],
}];

/** The clip service over a fake database whose transaction logs the guard's statements and the writes, in order. */
function fixture(options: { live?: { visual?: string[]; audio?: string[]; curated?: string[] }; source?: EditorDocument; kit?: unknown; acceptance?: boolean } = {}) {
  const log: string[] = [];
  const created: Array<Record<string, unknown>> = [];
  const sourceRow = {
    ...encodeClipEditorDocumentForStorage(options.source ?? doc(), WINDOW),
    id: CLIP, projectId: PROJECT, workflowRunId: RUN, index: 2, title: "Source", hookText: "Hook", payoffText: null, reasoning: "r", category: "story",
    platformFit: ["tiktok"], brollCues: null, previewStorageKey: null, previewStartSec: null, previewDurationSec: null, viralityScore: 70,
    hookStrengthScore: 50, emotionalIntensityScore: 50, storyCompletenessScore: 50, pacingScore: 50, durationOptimalityScore: 50, tiktokScore: 50,
    youtubeScore: 50, instagramScore: 50, llmProvider: "openai", llmModel: "m", llmTokensUsed: 1, wholeSource: false, editorRevision: 3,
    project: { sourceDurationSeconds: 60, sourceProbe: null }, renders: [],
  };
  const projectRow = {
    sourceDurationSeconds: 60, sourceProbe: null, brandSnapshot: null, brandProfileSnapshot: options.kit ?? null,
    transcript: { utterancesJson: slice }, clips: [{ workflowRunId: RUN, index: 2 }],
  };
  const client = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(client),
    $queryRaw: async (first: TemplateStringsArray | Prisma.Sql) => {
      const sql = Array.isArray(first) ? (first as unknown as string[]).join("?") : (first as Prisma.Sql).text;
      if (sql.includes("pg_advisory_xact_lock_shared")) { log.push("library lock shared"); return [{ locked: false }]; }
      if (sql.includes('FROM "VisualAsset"')) { log.push("visual rows FOR SHARE"); return (options.live?.visual ?? []).map((id) => ({ id })); }
      if (sql.includes('"userId" IS NOT NULL')) { log.push("user audio rows FOR SHARE"); return (options.live?.audio ?? []).map((id) => ({ id })); }
      if (sql.includes('"userId" IS NULL')) { log.push("curated audio check"); return (options.live?.curated ?? []).map((id) => ({ id })); }
      return [];
    },
    clip: {
      findFirst: async () => sourceRow,
      aggregate: async () => { log.push("clip aggregate"); return { _max: { index: 4 } }; },
      create: async ({ data }: { data: Record<string, unknown> }) => { log.push("clip create"); created.push(data); return data; },
      findUniqueOrThrow: async () => ({
        ...created[0], createdAt: new Date(0), editorRevision: 0, previewStorageKey: null, renders: [], project: { sourceDurationSeconds: 60, sourceProbe: null },
        emphasisWords: null,
      }),
    },
    project: { findFirst: async () => projectRow },
    workflowRun: { findUnique: async () => ({ contentPack: { captionPreset: null, addEmojis: false } }) },
    mediaCleanupObligation: { updateMany: async () => ({ count: 0 }) },
  };
  const databaseScope = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
  const service = new ClipService({ authorizeActor: async () => {}, libraryOwner: async () => OWNER });
  const acceptance: ClipCreationAcceptance | undefined = options.acceptance
    ? { accept: async (write) => { log.push("acceptance begins"); return write(client as never); } }
    : undefined;
  return { service, log, created, acceptance, run: <T>(operation: () => Promise<T>) => withDatabaseScope(databaseScope, operation) };
}

const studioEditsOf = (row: Record<string, unknown> | undefined) => row?.studioEdits as { mediaOverlays: Array<{ id: string }>; music: { blocks: Array<{ assetId: string | null }> } };

describe("duplicate clip", () => {
  const source = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset), overlay(ID.deadOverlay, ID.deadOverlayAsset)], music: { blocks: [musicBlock], ducking: false } });

  test("the guard is the insert's first statement; a Missing file overlay is dropped and every other layer is kept", async () => {
    const f = fixture({ source, live: { visual: [ID.overlayAsset], curated: [ID.music] } });
    await f.run(() => f.service.duplicateClip(SCOPE, PROJECT, CLIP));
    expect(f.log.slice(0, 4)).toEqual(["library lock shared", "visual rows FOR SHARE", "user audio rows FOR SHARE", "curated audio check"]);
    expect(f.log.indexOf("clip create")).toBeGreaterThan(f.log.indexOf("curated audio check"));
    const edits = studioEditsOf(f.created[0]);
    expect(edits.mediaOverlays.map((entry) => entry.id)).toEqual([ID.overlay]);
    expect(edits.music.blocks.map((block) => block.assetId)).toEqual([ID.music]);
  });

  test("when every file is live the copy is the source document exactly, and a copy never asks about the upload entitlement", async () => {
    const f = fixture({ source, live: { visual: [ID.overlayAsset, ID.deadOverlayAsset], curated: [ID.music] } });
    await f.run(() => f.service.duplicateClip(SCOPE, PROJECT, CLIP));
    expect(studioEditsOf(f.created[0]).mediaOverlays.map((entry) => entry.id)).toEqual([ID.overlay, ID.deadOverlay]);
    expect(f.created[0]).toMatchObject(encodeClipEditorDocumentForStorage(source, WINDOW));
  });

  test("a source that names no library file runs no guard statement", async () => {
    const f = fixture({ source: doc() });
    await f.run(() => f.service.duplicateClip(SCOPE, PROJECT, CLIP));
    expect(f.log).toEqual(["clip aggregate", "clip create"]);
  });

  test("through an acceptance the same guard runs inside the insert, after the acceptance began", async () => {
    const f = fixture({ source, live: { visual: [ID.overlayAsset], curated: [ID.music] }, acceptance: true });
    await f.run(() => f.service.duplicateClip(SCOPE, PROJECT, CLIP, f.acceptance));
    expect(f.log[0]).toBe("acceptance begins");
    expect(f.log[1]).toBe("library lock shared");
    expect(studioEditsOf(f.created[0]).mediaOverlays.map((entry) => entry.id)).toEqual([ID.overlay]);
  });

  test("a copy whose document lost layers keeps none of the source's renders; the preview proxy is kept", () => {
    const copied = [
      { objectKey: "render-a", value: { kind: "render" } },
      { objectKey: "render-b", value: { kind: "render" } },
      { objectKey: "preview", value: { kind: "preview" } },
    ];
    expect(planDuplicateCopyAdoption(copied, false)).toEqual({ kept: copied, droppedRenderKeys: [] });
    const stripped = planDuplicateCopyAdoption(copied, true);
    expect(stripped.kept.map((plan) => plan.objectKey)).toEqual(["preview"]);
    expect(stripped.droppedRenderKeys).toEqual(["render-a", "render-b"]);
  });
});

describe("new clip from a range or a selection", () => {
  test("a range with kit music that was deleted: the clip is created without music", async () => {
    const f = fixture({ kit, live: {} });
    await f.run(() => f.service.createClipFromRange(SCOPE, PROJECT, { startSec: 10, endSec: 30 }));
    expect(f.log.slice(0, 4)).toEqual(["library lock shared", "user audio rows FOR SHARE", "curated audio check", "clip aggregate"]);
    expect(studioEditsOf(f.created[0]).music.blocks).toEqual([]);
  });

  test("a range with live kit music keeps it; the guard ran before the row was written", async () => {
    const f = fixture({ kit, live: { curated: [ID.music] } });
    await f.run(() => f.service.createClipFromRange(SCOPE, PROJECT, { startSec: 10, endSec: 30 }));
    expect(studioEditsOf(f.created[0]).music.blocks.map((block) => block.assetId)).toEqual([ID.music]);
    expect(f.log.indexOf("curated audio check")).toBeLessThan(f.log.indexOf("clip create"));
  });

  test("a range from a Project without kit music runs no guard statement", async () => {
    const f = fixture({ kit: null });
    await f.run(() => f.service.createClipFromRange(SCOPE, PROJECT, { startSec: 10, endSec: 30 }));
    expect(f.log).toEqual(["clip aggregate", "clip create"]);
  });

  test("a selection shares the same insert: the source clip's music is dropped when its file is not live", async () => {
    const f = fixture({ source: doc({ music: { blocks: [musicBlock], ducking: false } }), live: {} });
    await f.run(() => f.service.createClipFromSelection(SCOPE, PROJECT, CLIP, { startSec: 10, endSec: 30 }));
    expect(f.log[0]).toBe("library lock shared");
    expect(studioEditsOf(f.created[0]).music.blocks).toEqual([]);
  });

  test("through an acceptance the guard still runs inside the insert", async () => {
    const f = fixture({ kit, live: { curated: [ID.music] }, acceptance: true });
    await f.run(() => f.service.createClipFromRange(SCOPE, PROJECT, { startSec: 10, endSec: 30 }, f.acceptance));
    expect(f.log.slice(0, 2)).toEqual(["acceptance begins", "library lock shared"]);
  });

  test("a selection does not carry the source clip's Media Overlays: their times belong to the source window", () => {
    const edits = planStudioEditsForClipFromSelection(doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] }).studioEdits, null);
    expect(edits.mediaOverlays).toEqual([]);
  });
});
