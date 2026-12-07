import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { DEFAULT_CAPTION_PRESET, editorDocumentSchema, type SceneBlock } from "@narriflow/validators";
import * as clipPreparation from "./clip-preparation";
import { encodeClipEditorDocumentForStorage } from "./clip-editor-document-persistence";
import { clipExportService } from "./clip-export.service";
import * as r2Storage from "./r2-storage";
import { withServiceEnvironment } from "./runtime-environment";
import { workspaceService } from "./workspace.service";

/**
 * Entry points of a manual retry (ordinary and dub) after a Scene file was deleted from the library and its object
 * cleaned. The Scene storage preflight would report the missing object; the library guard, which runs in the retry
 * transaction, must answer first, and nothing may be reset. The lifecycle is real; only the database and storage
 * reads are fakes.
 */

const SCOPE = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const CLIP = "00000000-0000-4000-8000-0000000000c1";
const EXPORT = "00000000-0000-4000-8000-0000000000e1";
const SCENE_ASSET = "a1000000-0000-4000-8000-000000000001";
const fingerprint = "e".repeat(64);

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
});

const scene: SceneBlock = {
  id: "d1000000-0000-4000-8000-000000000001", schemaVersion: 1, anchorSec: 0, durationSec: 2,
  content: { kind: "image", asset: { kind: "visual_asset", id: SCENE_ASSET, fingerprint }, fit: "contain", backgroundColor: "#000000" },
  motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
};
const snapshot = encodeClipEditorDocumentForStorage(
  editorDocumentSchema.parse({ version: 1, clipStartSec: 10, clipEndSec: 30, captionPreset: DEFAULT_CAPTION_PRESET, transcriptSlice: [], brollUrl: null, deletedRanges: [], sceneBlocks: [scene] }),
  { durationSec: 300, wholeSource: false },
);
const projectRow = { workspaceId: SCOPE.workspaceId, sourceDurationSeconds: 300, sourceProbe: null, workspace: { personalOwnerUserId: SCOPE.actorUserId, pricingTier: "business" } };

/** `sceneRowLive` is whether the Scene file's library row is live; its object is always missing from storage. */
function fixture(options: { sceneRowLive: boolean; dub: boolean }) {
  restores.push(spyOn(workspaceService, "requireActor").mockImplementation((async () => ({ ...SCOPE })) as never));
  restores.push(spyOn(clipPreparation, "projectHasLiveSource").mockImplementation((async () => true) as never));
  restores.push(spyOn(r2Storage, "headObject").mockImplementation((async () => { throw new Error("NotFound"); }) as never));
  const log: string[] = [];
  const tx = {
    $queryRaw: async (first: TemplateStringsArray | { text: string }) => {
      const sql = Array.isArray(first) ? (first as unknown as string[]).join("?") : (first as { text: string }).text;
      if (sql.includes("pg_advisory_xact_lock_shared")) { log.push("library lock shared"); return [{ locked: false }]; }
      if (sql.includes('FROM "VisualAsset"')) { log.push("visual rows FOR SHARE"); return options.sceneRowLive ? [{ id: SCENE_ASSET }] : []; }
      if (sql.includes('"ExecutionEpoch"')) { log.push("epoch share"); return [{ epoch: 1, admissionOpen: true }]; }
      if (sql.includes("pg_advisory_xact_lock")) { log.push("project lock"); return [{ locked: false }]; }
      return [];
    },
    clipExportVariant: { findMany: async () => [{ id: "variant-0" }] },
    clipRender: {
      findMany: async () => [{ clipSnapshot: snapshot }],
      updateMany: async () => { log.push("render reset"); throw new Error("the reset must not be reached"); },
    },
    project: { findUnique: async () => projectRow },
  };
  const owned = {
    id: EXPORT, projectId: PROJECT, clipId: CLIP, retryCount: 0, dubId: options.dub ? "dub-1" : null, project: projectRow,
    variants: [{ id: "variant-0", status: "failed", render: { clipSnapshot: snapshot } }],
  };
  const client = {
    $transaction: async (work: (client: unknown) => Promise<unknown>) => work(tx),
    clipExport: { findFirst: async () => owned },
    visualAsset: { findMany: async () => [{ id: SCENE_ASSET, fingerprint, kind: "image", storageKey: "library/gone.png" }] },
    brandFont: { findMany: async () => [] },
  };
  const database = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
  const run = <T>(work: () => Promise<T>) => withServiceEnvironment({ R2_BUCKET: "test-bucket" }, () => withDatabaseScope(database, work));
  return { log, run };
}

const retries = {
  ordinary: (run: ReturnType<typeof fixture>["run"]) => run(() => clipExportService.retryFailed(SCOPE, PROJECT, CLIP, EXPORT)),
  dub: (run: ReturnType<typeof fixture>["run"]) => run(() => clipExportService.retryDubExport(SCOPE, PROJECT, CLIP, EXPORT)),
};

describe.each([["ordinary", false], ["dub", true]] as const)("%s retry after Scene media cleanup", (name, dub) => {
  test("a deleted library row with a missing object is refused as asset_library_asset_deleted, with no reset", async () => {
    const { log, run } = fixture({ sceneRowLive: false, dub });
    await expect(retries[name](run)).rejects.toMatchObject({
      code: "asset_library_asset_deleted",
      message: "A file this clip uses was deleted from your library. Remove it in the editor, then export again.",
    });
    expect(log).toEqual(["library lock shared", "epoch share", "project lock", "visual rows FOR SHARE"]);
    expect(log).not.toContain("render reset");
  });

  test("a live library row whose object is missing still reports scene_asset_unavailable, after the library check and before any reset", async () => {
    const { log, run } = fixture({ sceneRowLive: true, dub });
    await expect(retries[name](run)).rejects.toMatchObject({ code: "scene_asset_unavailable" });
    expect(log).toEqual(["library lock shared", "epoch share", "project lock", "visual rows FOR SHARE"]);
    expect(log).not.toContain("render reset");
  });
});
