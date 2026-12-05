import { describe, expect, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { DEFAULT_CAPTION_PRESET, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { ClipService } from "./clip.service";
import { encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";

/**
 * `getClipSnapshot` and `listClips` read the same columns and render rows, so one clip answers
 * the same from both. A fake at the Prisma boundary applies each query's `select` or `include` and
 * render filter, as Prisma would, and records what was asked for.
 */

const SCOPE = { actorUserId: "user-1", workspaceId: "workspace-1" };
const document = editorDocumentSchema.parse({
  version: 1, clipStartSec: 10, clipEndSec: 30, captionPreset: DEFAULT_CAPTION_PRESET, brollUrl: null, deletedRanges: [],
  transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker A", startSec: 10, endSec: 11, text: "hello there", confidence: null,
    words: [{ word: "hello", startSec: 10, endSec: 10.5, confidence: null }, { word: "there", startSec: 10.5, endSec: 11, confidence: null }] }],
  studioEdits: studioEditsSchema.parse(undefined),
});

const render = (id: string, aspectRatio: string, exportVariantId: string | null) => ({
  id, clipId: "clip-1", aspectRatio, status: "completed", sizeBytes: 1000n, durationSec: 20, errorCode: null,
  completedAt: new Date("2026-12-01T00:00:00Z"), storageKey: `renders/${id}.mp4`, resolution: "1080p", captionDiagnostics: null,
  exportVariantId, clipSnapshot: { large: "x".repeat(1000) }, createdAt: new Date("2026-12-01T00:00:00Z"),
});

const clipRow = {
  ...encodeClipEditorDocumentForStorage(document, { durationSec: 300, wholeSource: false }),
  id: "clip-1", projectId: "project-1", editorRevision: 4, index: 0, status: "rendered", title: "Title", hookText: "Hook",
  payoffText: null, reasoning: "Because", category: "insight", platformFit: ["tiktok"], brollCues: null, viralityScore: 80,
  hookStrengthScore: 70, emotionalIntensityScore: 60, storyCompletenessScore: 50, pacingScore: 40, durationOptimalityScore: 30,
  tiktokScore: 81, youtubeScore: 72, instagramScore: 63, previewStorageKey: "previews/clip-1.mp4", createdAt: new Date("2026-11-30T00:00:00Z"),
  editorOriginal: { unread: true }, layoutEvidence: { unread: true }, llmModel: "model",
  project: { sourceDurationSeconds: 300, sourceProbe: null },
  renders: [render("r-16x9", "ratio_16_9", null), render("r-9x16", "ratio_9_16", null), render("r-export", "ratio_9_16", "variant-1")],
};

type Args = { select?: Record<string, unknown>; include?: Record<string, unknown> };
function shape(args: Args) {
  const renderArgs = (args.select?.renders ?? args.include?.renders) as true | { where?: { exportVariantId: null }; select?: Record<string, true> };
  const renders = clipRow.renders
    .filter((row) => renderArgs === true || renderArgs.where?.exportVariantId !== null || row.exportVariantId === null)
    .map((row) => (renderArgs === true || !renderArgs.select ? row : Object.fromEntries(Object.keys(renderArgs.select).map((key) => [key, row[key as keyof typeof row]]))));
  const columns = args.select
    ? Object.fromEntries(Object.keys(args.select).filter((key) => key !== "renders").map((key) => [key, clipRow[key as keyof typeof clipRow]]))
    : clipRow;
  return { ...columns, renders };
}

async function read() {
  const queries: Args[] = [];
  const client = {
    clip: {
      findFirst: async (args: Args) => { queries.push(args); return shape(args); },
      findMany: async (args: Args) => [shape(args)],
    },
  };
  const service = new ClipService({ authorizeActor: async () => {} });
  const database = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
  const [single, listed] = await withDatabaseScope(database, async () => [
    await service.getClipSnapshot(SCOPE, "project-1", "clip-1"),
    await service.listClips(SCOPE, "project-1"),
  ] as const);
  return { single, listed: listed[0], query: queries[0]! };
}

describe("getClipSnapshot", () => {
  test("answers exactly what listClips answers for the same clip", async () => {
    const { single, listed } = await read();
    expect(single).toEqual(listed!);
    expect(single.renderVariants.map((variant) => variant.aspectRatio)).toEqual(["9:16", "16:9"]);
  });

  test("reads only the snapshot columns and the clip's own renders, never a render's frozen snapshot", async () => {
    const { query } = await read();
    expect(query.include).toBeUndefined();
    expect(query.select?.renders).toMatchObject({ where: { exportVariantId: null } });
    expect(JSON.stringify(query)).not.toContain("clipSnapshot");
    expect(query.select).not.toHaveProperty("editorOriginal");
  });
});
