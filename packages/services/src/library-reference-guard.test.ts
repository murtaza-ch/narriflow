import { describe, expect, test } from "bun:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@prisma/client";
import pg from "pg";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  libraryMediaReferences,
  type EditorDocument,
} from "@narriflow/validators";
import {
  acquireLibraryLockShared,
  guardLibraryReferences,
  libraryDocumentCheck,
  libraryLockKey,
  liveLibraryReferences,
  lockLibraryForDelete,
  settleLibraryChecks,
  unionLibraryIds,
} from "./library-reference-guard";
import { withSerializableTransaction } from "./serializable-transaction";

const WORKSPACE = "3a7c1e2d-4b5f-4c6d-8e9f-0a1b2c3d4e5f";
const USER = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const workspaceOwner = { userId: null, workspaceId: WORKSPACE } as const;
const personalOwner = { userId: USER, workspaceId: null } as const;

const ID = {
  overlayAsset: "a1000000-0000-4000-8000-000000000001",
  otherAsset: "a1000000-0000-4000-8000-000000000002",
  brollAsset: "a1000000-0000-4000-8000-000000000003",
  graphicAsset: "a1000000-0000-4000-8000-000000000004",
  sceneAsset: "a1000000-0000-4000-8000-000000000005",
  musicAsset: "b1000000-0000-4000-8000-000000000001",
  sfxAsset: "b1000000-0000-4000-8000-000000000002",
  curatedAsset: "b1000000-0000-4000-8000-000000000003",
  overlay: "d1000000-0000-4000-8000-000000000001",
  overlay2: "d1000000-0000-4000-8000-000000000002",
  broll: "d1000000-0000-4000-8000-000000000003",
  scene: "c1000000-0000-4000-8000-000000000001",
} as const;
const fingerprint = "e".repeat(32);
const asset = (id: string) => ({ kind: "visual_asset" as const, id, fingerprint });

function doc(studioEdits: Record<string, unknown> = {}, sceneBlocks: unknown[] = []): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 40,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    brollUrl: null,
    deletedRanges: [],
    sceneBlocks,
    studioEdits,
  });
}

const overlay = (id: string, assetId: string, startSec = 1) => ({ id, asset: asset(assetId), startSec, endSec: startSec + 2 });
const sceneBlock = (assetId: string) => ({
  schemaVersion: 1, id: ID.scene, anchorSec: 0, durationSec: 3, templateSnapshot: null,
  content: { kind: "image", asset: asset(assetId), fit: "contain", backgroundColor: "#000000" },
  motion: { entrance: "none", exit: "none", durationSec: 0.5 },
});

/** A transaction that records each statement's text and answers by what it asks for. */
function fakeTx(live: { visual?: string[]; audio?: string[]; curated?: string[] } = {}) {
  const log: Array<{ text: string; values: unknown[] }> = [];
  const tx = {
    $queryRaw: async (first: TemplateStringsArray | Prisma.Sql, ...rest: unknown[]) => {
      const sql = Array.isArray(first) ? Prisma.sql(first as unknown as TemplateStringsArray, ...rest) : (first as Prisma.Sql);
      log.push({ text: sql.text, values: sql.values });
      if (sql.text.includes("pg_advisory")) return [{ locked: false }];
      if (sql.text.includes('FROM "VisualAsset"')) return (live.visual ?? []).map((id) => ({ id }));
      if (sql.text.includes('"userId" IS NOT NULL')) return (live.audio ?? []).map((id) => ({ id }));
      if (sql.text.includes('"userId" IS NULL')) return (live.curated ?? []).map((id) => ({ id }));
      return [];
    },
  };
  return { tx: tx as never, log };
}

describe("the library lock statements", () => {
  test("the key is per Workspace; writers take it shared and the delete takes it exclusive", async () => {
    expect(libraryLockKey(WORKSPACE)).toBe(`asset-library-refs:${WORKSPACE}`);
    const shared = fakeTx();
    await acquireLibraryLockShared(shared.tx, WORKSPACE);
    expect(shared.log).toEqual([{ text: expect.stringContaining("pg_advisory_xact_lock_shared(hashtextextended($1, 0))"), values: [libraryLockKey(WORKSPACE)] }]);
    const exclusive = fakeTx();
    await lockLibraryForDelete(exclusive.tx, WORKSPACE);
    expect(exclusive.log).toHaveLength(1);
    expect(exclusive.log[0]!.text).toContain("pg_advisory_xact_lock(hashtextextended($1, 0))");
    expect(exclusive.log[0]!.text).not.toContain("shared");
    expect(exclusive.log[0]!.values).toEqual([libraryLockKey(WORKSPACE)]);
  });
});

describe("guardLibraryReferences", () => {
  test("both lists empty: no statement and no lock", async () => {
    const { tx, log } = fakeTx();
    const result = await guardLibraryReferences(tx, { workspaceId: WORKSPACE, owner: workspaceOwner }, { visualIds: [], audioIds: [] });
    expect(log).toEqual([]);
    expect([...result.liveVisualIds, ...result.liveAudioIds]).toEqual([]);
  });

  test("runs the lock, the visual rows, the user audio rows and the curated check, in that order", async () => {
    const { tx, log } = fakeTx({ visual: [ID.overlayAsset], audio: [ID.musicAsset], curated: [ID.curatedAsset] });
    const result = await guardLibraryReferences(
      tx,
      { workspaceId: WORKSPACE, owner: workspaceOwner },
      { visualIds: [ID.otherAsset, ID.overlayAsset, ID.otherAsset.toUpperCase()], audioIds: [ID.musicAsset, ID.curatedAsset] },
    );
    expect(log.map((entry) => entry.text)).toEqual([
      expect.stringContaining("pg_advisory_xact_lock_shared"),
      'SELECT "id" FROM "VisualAsset" WHERE "id" = ANY($1::uuid[]) AND "workspaceId" = $2::uuid AND "deletedAt" IS NULL ORDER BY "id" FOR SHARE',
      'SELECT "id" FROM "AudioAsset" WHERE "id" = ANY($1::uuid[]) AND "workspaceId" = $2::uuid AND "userId" IS NOT NULL AND "deletedAt" IS NULL ORDER BY "id" FOR SHARE',
      'SELECT "id" FROM "AudioAsset" WHERE "id" = ANY($1::uuid[]) AND "userId" IS NULL AND "deletedAt" IS NULL',
    ]);
    // De-duplicated (case-insensitively) and sorted; the owner is the Workspace.
    expect(log[1]!.values).toEqual([[ID.overlayAsset, ID.otherAsset], WORKSPACE]);
    expect(log[2]!.values).toEqual([[ID.musicAsset, ID.curatedAsset], WORKSPACE]);
    expect(log[3]!.values).toEqual([[ID.musicAsset, ID.curatedAsset]]);
    expect(result.liveVisualIds).toEqual(new Set([ID.overlayAsset]));
    expect(result.liveAudioIds).toEqual(new Set([ID.musicAsset, ID.curatedAsset]));
    // Only the curated statement takes no row lock, and no statement filters by provenance.
    expect(log.slice(1, 3).every((entry) => entry.text.endsWith("FOR SHARE"))).toBe(true);
    expect(log.some((entry) => entry.text.includes("provenance"))).toBe(false);
  });

  test("a personal Workspace's visual files are its owner's", async () => {
    const { tx, log } = fakeTx();
    await guardLibraryReferences(tx, { workspaceId: WORKSPACE, owner: personalOwner }, { visualIds: [ID.overlayAsset], audioIds: [] });
    expect(log).toHaveLength(2);
    expect(log[1]!.text).toContain('"userId" = $2::uuid');
    expect(log[1]!.values).toEqual([[ID.overlayAsset], USER]);
  });

  test("an empty list skips its statements, but the lock is still taken for the other", async () => {
    const visualOnly = fakeTx();
    await guardLibraryReferences(visualOnly.tx, { workspaceId: WORKSPACE, owner: workspaceOwner }, { visualIds: [ID.overlayAsset], audioIds: [] });
    expect(visualOnly.log).toHaveLength(2);
    const audioOnly = fakeTx();
    await guardLibraryReferences(audioOnly.tx, { workspaceId: WORKSPACE, owner: workspaceOwner }, { visualIds: [], audioIds: [ID.musicAsset] });
    expect(audioOnly.log).toHaveLength(3);
    expect(audioOnly.log[0]!.text).toContain("pg_advisory_xact_lock_shared");
  });

  test("a file the Workspace does not own is simply not live, whatever its provenance", async () => {
    const { tx } = fakeTx({ visual: [], audio: [] });
    const result = await guardLibraryReferences(tx, { workspaceId: WORKSPACE, owner: workspaceOwner }, { visualIds: [ID.otherAsset], audioIds: [ID.sfxAsset] });
    expect(result.liveVisualIds.size + result.liveAudioIds.size).toBe(0);
  });

  test("a caller that learns its ids later takes the lock first and asks liveness under it", async () => {
    const { tx, log } = fakeTx({ visual: [ID.overlayAsset] });
    await acquireLibraryLockShared(tx, WORKSPACE);
    const live = await liveLibraryReferences(tx, { workspaceId: WORKSPACE, owner: workspaceOwner }, { visualIds: [ID.overlayAsset], audioIds: [] });
    expect(log).toHaveLength(2);
    expect(log[0]!.text).toContain("pg_advisory_xact_lock_shared");
    expect(log[1]!.text).toContain('FROM "VisualAsset"');
    expect(live.liveVisualIds.has(ID.overlayAsset)).toBe(true);
  });
});

/** A pg pool with no server whose locking reads fail with SQLSTATE `sqlState` the first `failures` times. */
class ConflictingPool extends pg.Pool {
  statements: string[] = [];
  private shareAttempts = 0;
  constructor(private readonly failures: number) {
    super({ connectionString: "postgresql://user:password@localhost:1/none" });
  }
  private answer = async (query: string | { text: string }) => {
    const text = typeof query === "string" ? query : query.text;
    this.statements.push(text);
    if (text.includes("FOR SHARE")) {
      this.shareAttempts += 1;
      if (this.shareAttempts <= this.failures) {
        throw Object.assign(new Error("could not serialize access due to concurrent update"), { code: "40001", severity: "ERROR" });
      }
    }
    return { command: "SELECT", fields: [], rows: [], rowCount: 0 };
  };
  override connect = (async () => ({ query: this.answer, release() {}, on() {}, removeListener() {} })) as never;
  override query = this.answer as never;
}

describe("the guard inside a Serializable retry wrapper", () => {
  test("a stale snapshot (SQLSTATE 40001 on the raw FOR SHARE) runs the whole transaction again", async () => {
    const pool = new ConflictingPool(1);
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    const result = await withSerializableTransaction(prisma as never, (tx) =>
      guardLibraryReferences(tx, { workspaceId: WORKSPACE, owner: workspaceOwner }, { visualIds: [ID.overlayAsset], audioIds: [] }));
    expect(result.liveVisualIds.size).toBe(0);
    expect(pool.statements.filter((text) => text.includes("pg_advisory_xact_lock_shared"))).toHaveLength(2);
    expect(pool.statements.filter((text) => text.includes("FOR SHARE"))).toHaveLength(2);
  });
});

describe("libraryDocumentCheck", () => {
  const live = (visual: string[] = [], audio: string[] = []) => ({ liveVisualIds: new Set(visual), liveAudioIds: new Set(audio) });

  test("a document that names no library file has no check, so no guard statement runs", () => {
    expect(libraryDocumentCheck(doc(), doc(), "replace")).toBeNull();
    expect(libraryDocumentCheck(doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] }), doc(), "replace")).toBeNull();
  });

  test("lists every file the new document names, once, sorted", () => {
    const next = doc({
      mediaOverlays: [overlay(ID.overlay, ID.overlayAsset), overlay(ID.overlay2, ID.overlayAsset, 5)],
      visualBroll: [{ id: ID.broll, asset: asset(ID.brollAsset), startSec: 6, endSec: 8, fit: "cover" }],
      music: { blocks: [{ id: "m1", assetId: ID.musicAsset, title: null, startSec: 0, endSec: 5 }], ducking: false },
      sfx: [{ id: "s1", assetId: ID.sfxAsset, startSec: 4 }],
    });
    expect(libraryDocumentCheck(doc(), next, "replace")!.ids).toEqual({
      visualIds: [ID.overlayAsset, ID.brollAsset].sort(),
      audioIds: [ID.musicAsset, ID.sfxAsset].sort(),
    });
  });

  test("a dead file that is introduced is a refusal naming every layer that uses it", () => {
    const next = doc({
      mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)],
      visualBroll: [{ id: ID.broll, asset: asset(ID.brollAsset), startSec: 6, endSec: 8, fit: "cover" }],
      music: { blocks: [{ id: "m1", assetId: ID.musicAsset, title: null, startSec: 0, endSec: 5 }], ducking: false },
      sfx: [{ id: "s1", assetId: ID.sfxAsset, startSec: 4 }],
      motionGraphics: [{ id: "g1", templateId: "big-number-classic", startSec: 2, endSec: 5, images: { photo: asset(ID.graphicAsset) } }],
    }, [sceneBlock(ID.sceneAsset)]);
    const settlement = libraryDocumentCheck(doc(), next, "replace")!.settle(live([ID.brollAsset]));
    expect(settlement.missing).toEqual({
      overlayIds: [ID.overlay],
      sceneBlockIds: [ID.scene],
      placementIds: [],
      graphicIds: ["g1"],
      graphicSlots: [{ graphicId: "g1", slot: "photo" }],
      musicBlockIds: ["m1"],
      sfxIds: ["s1"],
    });
    expect(settlement.document).toBe(next);
  });

  test("a graphic with a live and a dead slot: the refusal names only the dead slot, and clearing it saves", () => {
    const graphic = (images: Record<string, ReturnType<typeof asset>>) =>
      ({ id: "g1", templateId: "big-number-classic", startSec: 2, endSec: 5, images });
    const next = doc({ motionGraphics: [graphic({ photo: asset(ID.graphicAsset), logo: asset(ID.otherAsset) })] });
    const alive = live([ID.otherAsset]);
    const missing = libraryDocumentCheck(doc(), next, "replace")!.settle(alive).missing;
    expect(missing?.graphicIds).toEqual(["g1"]);
    expect(missing?.graphicSlots).toEqual([{ graphicId: "g1", slot: "photo" }]);
    // The Studio clears exactly that slot and saves again: nothing dead is introduced any more.
    const cleared = doc({ motionGraphics: [graphic({ logo: asset(ID.otherAsset) })] });
    expect(libraryDocumentCheck(doc(), cleared, "replace")!.settle(alive)).toEqual({ document: cleared, removed: 0, missing: null });
  });

  test("a dead file the stored document already named stays, so a draft with a Missing file saves", () => {
    const current = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] });
    const moved = doc({ mediaOverlays: [{ ...overlay(ID.overlay, ID.overlayAsset), centerXPct: 20 }] });
    expect(libraryDocumentCheck(current, moved, "replace")!.settle(live()).missing).toBeNull();
  });

  test("a dead file whose count goes up is introduced: a duplicate, or a swap to a dead file", () => {
    const current = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] });
    const duplicated = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset), overlay(ID.overlay2, ID.overlayAsset, 5)] });
    expect(libraryDocumentCheck(current, duplicated, "replace")!.settle(live()).missing?.overlayIds).toEqual([ID.overlay, ID.overlay2]);
    const swapped = doc({ mediaOverlays: [overlay(ID.overlay, ID.otherAsset)] });
    expect(libraryDocumentCheck(current, swapped, "replace")!.settle(live([ID.overlayAsset])).missing?.overlayIds).toEqual([ID.overlay]);
  });

  test("a live file is never a refusal", () => {
    const next = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)], sfx: [{ id: "s1", assetId: ID.sfxAsset, startSec: 4 }] });
    const settlement = libraryDocumentCheck(doc(), next, "replace")!.settle(live([ID.overlayAsset], [ID.sfxAsset]));
    expect(settlement).toEqual({ document: next, removed: 0, missing: null });
  });

  test("ids are compared as Postgres compares uuids, whatever their case", () => {
    const next = doc({ mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)] });
    expect(libraryDocumentCheck(doc(), next, "replace")!.settle(live([ID.overlayAsset.toLowerCase()])).missing).toBeNull();
  });

  test("a reset never refuses: the restored original loses the layers whose file is gone", () => {
    const original = doc({
      mediaOverlays: [overlay(ID.overlay, ID.overlayAsset)],
      sfx: [{ id: "s1", assetId: ID.sfxAsset, startSec: 4 }],
    });
    const settlement = libraryDocumentCheck(doc(), original, "reset")!.settle(live([], [ID.sfxAsset]));
    expect(settlement.missing).toBeNull();
    expect(settlement.removed).toBe(1);
    expect(libraryMediaReferences(settlement.document).map((reference) => reference.assetId)).toEqual([ID.sfxAsset]);
    // Nothing dead: the original is written as is.
    expect(libraryDocumentCheck(doc(), original, "reset")!.settle(live([ID.overlayAsset], [ID.sfxAsset]))).toEqual({ document: original, removed: 0, missing: null });
  });
});

describe("settleLibraryChecks", () => {
  const clip = (clipId: string, assetId: string) => ({
    clipId,
    check: libraryDocumentCheck(doc(), doc({ mediaOverlays: [overlay(ID.overlay, assetId)] }), "patch_studio_edits"),
  });

  test("the union of ids has each file once", () => {
    const entries = [clip("a", ID.overlayAsset), clip("b", ID.overlayAsset), clip("c", ID.otherAsset), { clipId: "d", check: null }];
    expect(unionLibraryIds(entries)).toEqual({ visualIds: [ID.overlayAsset, ID.otherAsset].sort(), audioIds: [] });
  });

  test("one refusal names every clip that introduces a dead file, and none of the others", () => {
    const entries = [clip("a", ID.overlayAsset), clip("b", ID.otherAsset), clip("c", ID.overlayAsset), { clipId: "d", check: null }];
    const { refusal, documents } = settleLibraryChecks(entries, { liveVisualIds: new Set([ID.otherAsset]), liveAudioIds: new Set() }, { clipIds: true });
    expect(refusal).toMatchObject({ code: "library_media_missing", kind: "unprocessable", details: { clipIds: ["a", "c"], overlayIds: [ID.overlay] } });
    expect([...documents.keys()]).toEqual(["a", "b", "c"]);
  });

  test("no refusal when every file is live; clipIds are left out on a single save", () => {
    const entries = [clip("a", ID.overlayAsset)];
    expect(settleLibraryChecks(entries, { liveVisualIds: new Set([ID.overlayAsset]), liveAudioIds: new Set() }, { clipIds: true }).refusal).toBeNull();
    const single = settleLibraryChecks(entries, { liveVisualIds: new Set(), liveAudioIds: new Set() }, { clipIds: false });
    expect(single.refusal?.details).toEqual({ overlayIds: [ID.overlay], sceneBlockIds: [], placementIds: [], graphicIds: [], graphicSlots: [], musicBlockIds: [], sfxIds: [] });
  });

  test("graphic slots are merged across clips, each slot once", () => {
    const graphicClip = (clipId: string) => ({
      clipId,
      check: libraryDocumentCheck(doc(), doc({
        motionGraphics: [{ id: "g1", templateId: "big-number-classic", startSec: 2, endSec: 5, images: { photo: asset(ID.graphicAsset) } }],
      }), "patch_studio_edits"),
    });
    const { refusal } = settleLibraryChecks([graphicClip("a"), graphicClip("b")], { liveVisualIds: new Set(), liveAudioIds: new Set() }, { clipIds: true });
    expect(refusal?.details).toMatchObject({ clipIds: ["a", "b"], graphicIds: ["g1"], graphicSlots: [{ graphicId: "g1", slot: "photo" }] });
  });
});
