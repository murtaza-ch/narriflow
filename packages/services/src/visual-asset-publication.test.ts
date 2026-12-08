import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import * as dispatch from "./execution-dispatch";
import { libraryStorageUsage } from "./asset-library-storage";
import { ThumbnailFrameExecution, thumbnailFrameExecutionInputHash } from "./thumbnail-frame-execution";
import { publishVisualAssetRow, type VisualAssetFacts, type VisualAssetOwner } from "./visual-asset-publication";

const OWNER_ID = "00000000-0000-4000-8000-0000000000e1";
const WORKSPACE = "00000000-0000-4000-8000-0000000000a1";
const FP = "a".repeat(64);
const owner: VisualAssetOwner = { userId: OWNER_ID, workspaceId: null };

type Row = Record<string, unknown> & { id: string };
/** `VisualAsset` rows with the live partial unique index: a second live row for one owner and fingerprint throws. */
function rows(initial: Row[] = [], hooks: { beforeUpdate?: (all: Row[]) => void } = {}) {
  const all = initial;
  const filters: Array<Record<string, unknown>> = [];
  const writes: Array<{ op: "create" | "update"; data: Record<string, unknown> }> = [];
  let count = 0;
  const visualAsset = {
    findFirst: async ({ where }: { where: Record<string, unknown> }) => { filters.push(where); return all.find((row) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null; },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      if (all.some((row) => !row.deletedAt && !data.deletedAt && row.fingerprint === data.fingerprint && row.userId === data.userId && row.workspaceId === data.workspaceId)) throw new Error("unique violation");
      const row = { thumbnailStorageKey: null, ...data, id: `new-${++count}` } as Row;
      all.push(row); writes.push({ op: "create", data });
      return row;
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = all.find((candidate) => candidate.id === where.id)!;
      Object.assign(row, data); writes.push({ op: "update", data });
      return row;
    },
    /** As Postgres at Read Committed: a delete that commits first is seen, and a row it ended no longer matches. */
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      hooks.beforeUpdate?.(all);
      const matched = all.filter((row) => Object.entries(where).every(([key, value]) => row[key] === value));
      for (const row of matched) { Object.assign(row, data); writes.push({ op: "update", data }); }
      return { count: matched.length };
    },
  };
  return { all, filters, writes, tx: { visualAsset } as never };
}

const facts = (over: Partial<VisualAssetFacts> = {}): VisualAssetFacts => ({
  createdByUserId: OWNER_ID, title: "Title", kind: "image", storageKey: "keys/new", thumbnailStorageKey: "keys/new-tile", contentType: "image/png", sizeBytes: 100n,
  width: 10, height: 10, durationSec: null, fingerprint: FP, provenance: "uploaded", ...over,
});
const existing = (over: Record<string, unknown> = {}): Row => ({ id: "old", userId: OWNER_ID, workspaceId: null, fingerprint: FP, deletedAt: null, provenance: "generated",
  storageKey: "keys/old", thumbnailStorageKey: null, title: "Old", ...over });

describe("publishVisualAssetRow", () => {
  test("no row: creates one with the publisher's keys and facts, for the owner", async () => {
    const library = rows();
    expect(await publishVisualAssetRow(library.tx, owner, facts())).toEqual({ id: "new-1", fingerprint: FP, outcome: "created" });
    expect(library.writes).toEqual([{ op: "create", data: { ...owner, ...facts(), deletedAt: null } }]);
  });

  test("it reads only the live row of this owner and fingerprint", async () => {
    const library = rows();
    await publishVisualAssetRow(library.tx, owner, facts());
    expect(library.filters).toEqual([{ userId: OWNER_ID, workspaceId: null, fingerprint: FP, deletedAt: null }]);
    const team = rows();
    await publishVisualAssetRow(team.tx, { userId: null, workspaceId: WORKSPACE }, facts());
    expect(team.filters).toEqual([{ userId: null, workspaceId: WORKSPACE, fingerprint: FP, deletedAt: null }]);
  });

  test.each(["uploaded", "generated", "extracted_frame"] as const)("a deleted row is invisible to a %s publisher: a new row, the deleted one untouched", async (provenance) => {
    const deleted = existing({ deletedAt: new Date(7), provenance: "uploaded" });
    const library = rows([deleted]);
    const result = await publishVisualAssetRow(library.tx, owner, facts({ provenance }));
    expect(result).toMatchObject({ id: "new-1", outcome: "created" });
    expect(library.all).toHaveLength(2);
    expect(library.all[0]).toEqual(existing({ deletedAt: new Date(7), provenance: "uploaded" }));
    expect(library.all[1]).toMatchObject({ storageKey: "keys/new", deletedAt: null, provenance });
  });

  test.each(["generated", "extracted_frame"])("an upload promotes a live %s row: provenance, title and a missing tile; never the storage key", async (provenance) => {
    const library = rows([existing({ provenance })]);
    expect(await publishVisualAssetRow(library.tx, owner, facts({ title: "Mine" }))).toEqual({ id: "old", fingerprint: FP, outcome: "promoted" });
    expect(library.writes).toEqual([{ op: "update", data: { provenance: "uploaded", title: "Mine", thumbnailStorageKey: "keys/new-tile" } }]);
    expect(library.all[0]).toMatchObject({ provenance: "uploaded", title: "Mine", storageKey: "keys/old", thumbnailStorageKey: "keys/new-tile" });
  });

  test("a promotion never replaces a tile the row already has", async () => {
    const library = rows([existing({ thumbnailStorageKey: "keys/old-tile" })]);
    await publishVisualAssetRow(library.tx, owner, facts());
    expect(library.writes[0]!.data).toEqual({ provenance: "uploaded", title: "Title" });
    expect(library.all[0]!.thumbnailStorageKey).toBe("keys/old-tile");
    const noTile = rows([existing()]);
    await publishVisualAssetRow(noTile.tx, owner, facts({ thumbnailStorageKey: null }));
    expect(noTile.writes[0]!.data).toEqual({ provenance: "uploaded", title: "Title" });
  });

  test.each([
    ["uploaded", "uploaded"], ["uploaded", "generated"], ["uploaded", "extracted_frame"],
    ["generated", "generated"], ["generated", "extracted_frame"], ["extracted_frame", "generated"], ["extracted_frame", "extracted_frame"],
  ] as const)("a live %s row met by a %s publisher is returned unchanged", async (live, publisher) => {
    const library = rows([existing({ provenance: live })]);
    expect(await publishVisualAssetRow(library.tx, owner, facts({ provenance: publisher }))).toEqual({ id: "old", fingerprint: FP, outcome: "reused" });
    expect(library.writes).toEqual([]);
    expect(library.all[0]).toEqual(existing({ provenance: live }));
  });

  test("no statement writes a storage key over an existing row", async () => {
    for (const live of ["generated", "extracted_frame", "uploaded"]) {
      for (const publisher of ["uploaded", "generated", "extracted_frame"] as const) {
        const library = rows([existing({ provenance: live })]);
        await publishVisualAssetRow(library.tx, owner, facts({ provenance: publisher }));
        for (const write of library.writes.filter((entry) => entry.op === "update")) expect(write.data).not.toHaveProperty("storageKey");
        expect(library.all[0]!.storageKey).toBe("keys/old");
      }
    }
  });

  test("generation first, then the upload: one live row, uploaded, with the generation's key", async () => {
    const library = rows();
    await publishVisualAssetRow(library.tx, owner, facts({ provenance: "generated", storageKey: "generation/bin", thumbnailStorageKey: null, title: "A cat" }));
    const upload = await publishVisualAssetRow(library.tx, owner, facts({ provenance: "uploaded", storageKey: "upload/bin", title: "cat.png" }));
    expect(upload.outcome).toBe("promoted");
    expect(library.all).toHaveLength(1);
    expect(library.all[0]).toMatchObject({ provenance: "uploaded", storageKey: "generation/bin", title: "cat.png", thumbnailStorageKey: "keys/new-tile" });
  });

  test("the upload first, then the generation: one live row, still uploaded, with the upload's key", async () => {
    const library = rows();
    await publishVisualAssetRow(library.tx, owner, facts({ provenance: "uploaded", storageKey: "upload/bin", title: "cat.png" }));
    const generation = await publishVisualAssetRow(library.tx, owner, facts({ provenance: "generated", storageKey: "generation/bin", thumbnailStorageKey: null, title: "A cat" }));
    expect(generation).toMatchObject({ id: "new-1", outcome: "reused" });
    expect(library.all).toHaveLength(1);
    expect(library.all[0]).toMatchObject({ provenance: "uploaded", storageKey: "upload/bin", title: "cat.png" });
  });

  test("a delete that commits between the read and the promotion: a new live row from the upload's own keys, as if the delete came first", async () => {
    const deleted = new Date(9);
    const library = rows([existing()], { beforeUpdate: (all) => { if (!all[0]!.deletedAt) all[0]!.deletedAt = deleted; } });
    const result = await publishVisualAssetRow(library.tx, owner, facts({ title: "Mine" }));
    expect(result).toEqual({ id: "new-1", fingerprint: FP, outcome: "created" });
    // The deleted generated row keeps its deletion, keys, title and provenance: the promotion wrote nothing to it.
    expect(library.all[0]).toEqual(existing({ deletedAt: deleted }));
    expect(library.all[1]).toMatchObject({ id: "new-1", provenance: "uploaded", title: "Mine", storageKey: "keys/new", thumbnailStorageKey: "keys/new-tile", deletedAt: null });
    expect(library.writes).toEqual([{ op: "create", data: { ...owner, ...facts({ title: "Mine" }), deletedAt: null } }]);
    // The promotion was conditional on the row still being live, and the decision was made again.
    expect(library.filters).toEqual([{ ...owner, fingerprint: FP, deletedAt: null }, { ...owner, fingerprint: FP, deletedAt: null }]);
  });

  test("the same outcome as the serial order delete-then-upload", async () => {
    const serial = rows([existing({ deletedAt: new Date(9) })]);
    const serialResult = await publishVisualAssetRow(serial.tx, owner, facts({ title: "Mine" }));
    const raced = rows([existing()], { beforeUpdate: (all) => { if (!all[0]!.deletedAt) all[0]!.deletedAt = new Date(9); } });
    expect(await publishVisualAssetRow(raced.tx, owner, facts({ title: "Mine" }))).toEqual(serialResult);
    expect(raced.all).toEqual(serial.all);
  });

  test("a promotion that loses twice is not retried forever: it surfaces", async () => {
    const library = rows([existing()]);
    const stuck = { visualAsset: { ...(library.tx as never as { visualAsset: object }).visualAsset, updateMany: async () => ({ count: 0 }) } } as never;
    await expect(publishVisualAssetRow(stuck, owner, facts())).rejects.toThrow("visual_asset_publication_lost");
    expect(library.all).toEqual([existing()]);
  });

  test("a unique violation is not retried: it surfaces", async () => {
    const library = rows();
    const racing = { visualAsset: { ...(library.tx as never as { visualAsset: object }).visualAsset, findFirst: async () => null, create: async () => { throw new Error("unique violation"); } } } as never;
    await expect(publishVisualAssetRow(racing, owner, facts())).rejects.toThrow("unique violation");
  });

  test("a promoted row counts in Library Storage: it is now an uploaded, live row, which the usage statement sums", async () => {
    const library = rows([existing({ sizeBytes: 5000n })]);
    await publishVisualAssetRow(library.tx, owner, facts());
    const seen: Prisma.Sql[] = [];
    const tx = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => { seen.push(Prisma.sql(strings, ...(values as Prisma.Sql[]))); return [{ usedBytes: 0n, reservedBytes: 0n }]; } };
    await libraryStorageUsage(tx, { workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER_ID, isPersonalWorkspace: true });
    // The statement's visual clause, exactly the predicate a promoted row now satisfies.
    expect(seen[0]!.sql).toContain(`FROM "VisualAsset" WHERE "userId" = ?::uuid AND "provenance" = 'uploaded' AND "deletedAt" IS NULL`);
    const [row] = library.all;
    expect([row!.userId, row!.provenance, row!.deletedAt, row!.sizeBytes]).toEqual([OWNER_ID, "uploaded", null, 5000n]);
  });
});

describe("the three publishers share the helper and keep no find of their own", () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
  test.each(["generated-media-execution.ts", "thumbnail-frame-execution.ts"])("%s", (file) => {
    const text = source(file);
    expect(text).toContain("publishVisualAssetRow(");
    expect(text).not.toMatch(/visualAsset\.(findFirst|upsert|create|update)/);
  });
  test("asset-upload.service.ts publishes through the helper", () => {
    const text = source("asset-upload.service.ts");
    const publish = text.slice(text.indexOf("export async function publishAssetUploadWithin"), text.indexOf("function toRow"));
    expect(publish).toContain("publishVisualAssetRow(");
    expect(publish).not.toMatch(/visualAsset\.(findFirst|upsert|create|update)/);
  });
  test("the helper writes no storage key in an update and keeps no retry", () => {
    const text = source("visual-asset-publication.ts");
    const update = text.slice(text.indexOf("visualAsset.update"));
    expect(update.slice(0, update.indexOf("return"))).not.toContain("storageKey");
    expect(text).not.toMatch(/catch|retry\(|P2002/);
  });
});

describe("the thumbnail-frame publisher", () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

  function commit(library: ReturnType<typeof rows>) {
    spies.push(spyOn(dispatch, "appendExecutionDispatch").mockResolvedValue({ reference: { dispatchId: "d1" } } as never));
    const job = { id: "op", workspaceId: WORKSPACE, projectId: "p", clipId: "c", createdByUserId: OWNER_ID, sourceTimeMs: 1500, status: "processing", claimId: "t1", executorOwner: "x", generation: 1, deploymentEpoch: 1,
      requestFingerprint: "r", exportFingerprint: "e", operationDeadlineAt: new Date(1e13), validationState: {} as unknown };
    const updates: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: async () => [{ now: new Date(1e12) }],
      thumbnailFrameOperation: { findFirst: async () => job, update: async ({ data }: { data: Record<string, unknown> }) => { updates.push(data); if ("validationState" in data && data.validationState !== Prisma.DbNull) job.validationState = data.validationState; return job; } },
      executionArtifact: { findFirst: async () => ({ id: "other" }) },
      workspace: { findUniqueOrThrow: async () => ({ id: WORKSPACE, personalOwnerUserId: OWNER_ID }) },
      projectAnalyticsEvent: { create: async () => ({}) },
      visualAsset: (library.tx as never as { visualAsset: object }).visualAsset,
    };
    const service = new ThumbnailFrameExecution({} as never, { head: async () => ({}) as never, register: async () => {} } as never);
    const hash = thumbnailFrameExecutionInputHash(job as never);
    const context = { attemptToken: "t1", owner: "x", reference: { deploymentEpoch: 1, generation: 1 } } as never;
    const ref = { id: "op", attemptToken: "t1", generation: 1, deploymentEpoch: 1 };
    const frame = { artifactId: "frame", role: "thumbnail", storageKey: "execution/frame", contentType: "image/jpeg", byteLength: 900n, sha256: FP, etag: "e", bindingHash: hash } as never;
    const evidence = { artifactId: "probe", role: "probe", storageKey: "execution/probe", contentType: "application/json", byteLength: 200n, sha256: "b".repeat(64), etag: "e", bindingHash: hash,
      evidence: { kind: "thumbnail", sha256: FP, byteLength: 900, contentType: "image/jpeg", mediaKind: "image", width: 20, height: 30, durationSec: null } } as never;
    return { updates, run: async () => { await service.commitArtifactExecution(tx as never, ref, context, frame); await service.commitArtifactExecution(tx as never, ref, context, evidence); } };
  }

  test("a new frame creates an extracted_frame row", async () => {
    const library = rows();
    await commit(library).run();
    expect(library.all).toHaveLength(1);
    expect(library.all[0]).toMatchObject({ provenance: "extracted_frame", storageKey: "execution/frame", contentType: "image/jpeg", title: "Frame at 1.5s", width: 20, height: 30, deletedAt: null });
  });

  test("a frame whose bytes match a live uploaded file returns that file unchanged", async () => {
    const live = existing({ provenance: "uploaded" });
    const library = rows([live]);
    const run = commit(library);
    await run.run();
    expect(library.writes).toEqual([]);
    expect(run.updates.find((data) => data.resultAssetId)).toMatchObject({ resultAssetId: "old", status: "completed" });
  });

  test("a frame whose bytes match a deleted file makes a new row and leaves the deleted one alone", async () => {
    const library = rows([existing({ provenance: "uploaded", deletedAt: new Date(3) })]);
    await commit(library).run();
    expect(library.all).toHaveLength(2);
    expect(library.all[0]).toEqual(existing({ provenance: "uploaded", deletedAt: new Date(3) }));
  });
});
