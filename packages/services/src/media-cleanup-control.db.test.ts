import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { assertExecutionDatabaseTestTarget } from "./execution-db-test-support";
import { createMediaCleanupControl, queueMediaCleanupBatchWithinTransaction, queueMediaCleanupWithinTransaction, type MediaCleanupStorage } from "./media-cleanup-control";
import { lockPlannedExecutionObject } from "./execution-object-cleanup";
import { mediaCleanupObjectRetainUntil } from "./media-cleanup-holds";
import { appendExecutionDispatch, readExecutionDispatch } from "./execution-dispatch";

const url = process.env.SERVERLESS_TEST_DATABASE_URL;
const suite = process.env.ALLOW_SERVERLESS_DB_TESTS === "1" && url ? describe : describe.skip;
/** A page claims every due row, so each test closes the rows it made. */
suite("Batched media cleanup authority", () => {
  let database: PrismaClient;
  const made: string[] = [];
  beforeAll(() => {
    const schema = process.env.SERVERLESS_TEST_DATABASE_SCHEMA!;
    assertExecutionDatabaseTestTarget(url, schema);
    database = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 5 }, { schema }), transactionOptions: { maxWait: 10_000, timeout: 30_000 } });
  });
  afterEach(async () => { await database.mediaCleanupObligation.deleteMany({ where: { id: { in: made.splice(0) } } }); });
  afterAll(async () => { await database?.$disconnect(); });
  async function rows(count: number, data: { origin?: "selection_execution"; cleanupClass?: "execution_input"; objectKey?: () => string } = {}) {
    const created = await database.mediaCleanupObligation.createManyAndReturn({ data: Array.from({ length: count }, () => ({ origin: data.origin ?? "clip_editor_document_persistence",
      cleanupClass: data.cleanupClass ?? "mutable_render", objectKey: data.objectKey?.() ?? `projects/${crypto.randomUUID()}/renders/${crypto.randomUUID()}.mp4`, nextAttemptAt: new Date(0) })) });
    made.push(...created.map(row => row.id));
    return created;
  }
  const queue = async (ids: string[]) => (await database.$transaction(tx => queueMediaCleanupBatchWithinTransaction(tx, ids)))[0]!;
  const acknowledge: MediaCleanupStorage = { async deleteBatch(keys) { return new Set(keys); } };

  test("one page claims the due rows, registers its recovery page before DELETE, and a replay issues no HTTP", async () => {
    const created = await rows(3), registered: string[][] = [], deletes: string[][] = [];
    const control = createMediaCleanupControl({ database, register: async ids => { registered.push([...ids]); }, hold: async () => null, storage: { async deleteBatch(keys) {
      deletes.push([...keys]);
      expect(registered).toHaveLength(1);
      expect((await readExecutionDispatch(database, registered[0]![0]!))!.reference.subject.id).toMatch(/^mc1\.[0-9]+\.0{32}$/);
      expect(await database.mediaCleanupObligation.count({ where: { id: { in: created.map(row => row.id) }, completedAt: null } })).toBe(3);
      return new Set(keys);
    } } });
    const reference = await queue(created.map(row => row.id));
    expect(await control.run(reference)).toMatchObject({ deleted: 3 });
    expect(deletes.flat().sort()).toEqual(created.map(row => row.objectKey).sort());
    expect(await control.run(reference)).toMatchObject({ deleted: 0 });
    expect(deletes).toHaveLength(1);
    expect(await database.mediaCleanupObligation.findMany({ where: { id: { in: created.map(row => row.id) } } })).toEqual(expect.arrayContaining(
      created.map(row => expect.objectContaining({ id: row.id, attemptCount: 1, claimId: null, completedAt: expect.any(Date) }))));
  });

  test("unacknowledged keys keep their rows open with a bounded retry page", async () => {
    const [lost, kept] = await rows(2), registered: string[][] = [];
    const control = createMediaCleanupControl({ database, register: async ids => { registered.push([...ids]); }, hold: async () => null,
      storage: { async deleteBatch(keys) { return new Set(keys.filter(key => key !== lost!.objectKey)); } } });
    await control.run(await queue([lost!.id, kept!.id]));
    expect(await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: lost!.id } })).toMatchObject({ completedAt: null, claimId: null, attemptCount: 1, failureCode: "storage_delete_unconfirmed" });
    expect((await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: kept!.id } })).completedAt).not.toBeNull();
    const retry = (await readExecutionDispatch(database, registered.at(-1)![0]!))!;
    expect(retry.dueAt.getTime()).toBeGreaterThan(Date.now());
  });

  test("a lost registration starts no DELETE and leaves the claims for the recovery page", async () => {
    const [row] = await rows(1); let deletes = 0;
    const control = createMediaCleanupControl({ database, register: async () => { throw new Error("registration unavailable"); }, hold: async () => null, storage: { async deleteBatch(keys) { deletes++; return new Set(keys); } } });
    await expect(control.run(await queue([row!.id]))).rejects.toThrow("registration unavailable");
    expect(deletes).toBe(0);
    const claimed = await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: row!.id } });
    expect(claimed.claimId).not.toBeNull();
    await database.mediaCleanupObligation.update({ where: { id: row!.id }, data: { claimExpiresAt: new Date(0) } });
    const recovered = createMediaCleanupControl({ database, register: async () => {}, hold: async () => null, storage: { async deleteBatch(keys) { deletes++; return new Set(keys); } } });
    expect(await recovered.run(await queue([row!.id]))).toMatchObject({ deleted: 1 });
    expect(await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: row!.id } })).toMatchObject({ attemptCount: 2, completedAt: expect.any(Date) });
  });

  test("concurrent pages claim disjoint rows and never delete one twice", async () => {
    const created = await rows(4); let release!: () => void, started!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { started = resolve; });
    const deleted: string[] = [];
    const slow = createMediaCleanupControl({ database, register: async () => {}, hold: async () => null, limit: 2, storage: { async deleteBatch(keys) { deleted.push(...keys); started(); await waiting; return new Set(keys); } } });
    const fast = createMediaCleanupControl({ database, register: async () => {}, hold: async () => null, storage: { async deleteBatch(keys) { deleted.push(...keys); return new Set(keys); } } });
    const ids = created.map(row => row.id), first = slow.run(await queue(ids));
    await ready;
    await fast.run(await queue(ids));
    release(); await first;
    expect(new Set(deleted).size).toBe(deleted.length);
    expect(await database.mediaCleanupObligation.count({ where: { id: { in: ids }, completedAt: null } })).toBe(0);
  });

  test("a held row reschedules itself and the next page waits for its hold", async () => {
    const [row] = await rows(1), until = new Date(Date.now() + 86_400_000), registered: string[][] = []; let deletes = 0;
    const control = createMediaCleanupControl({ database, register: async ids => { registered.push([...ids]); }, hold: async () => until, storage: { async deleteBatch(keys) { deletes++; return new Set(keys); } } });
    expect(await control.run(await queue([row!.id]))).toMatchObject({ processed: 1, deleted: 0 });
    expect(await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: row!.id } })).toMatchObject({ completedAt: null, claimId: null, nextAttemptAt: until, failureCode: "object_retained" });
    expect(deletes).toBe(0);
    const later = await queue([row!.id]);
    expect(await control.run(later)).toEqual({ kind: "sleep", until });
  });

  test("unknown DELETE rescheduling cannot make a previously claimed tentative destination adoptable again", async () => {
    const key = `projects/${crypto.randomUUID()}/selection/${crypto.randomUUID()}/${crypto.randomUUID()}/${"a".repeat(64)}.json`;
    const [row] = await rows(1, { origin: "selection_execution", cleanupClass: "execution_input", objectKey: () => key });
    const control = createMediaCleanupControl({ database, register: async () => {}, hold: async () => null, storage: { async deleteBatch() { throw new Error("DELETE response lost"); } } });
    await control.run(await queue([row!.id]));
    expect(await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: row!.id } })).toMatchObject({ claimId: null, completedAt: null, attemptCount: 1 });
    await expect(database.$transaction(tx => lockPlannedExecutionObject(tx, { origin: "selection_execution", storageKey: key }))).rejects.toMatchObject({ code: "execution_object_deletion_admitted" });
  });

  test("assigned output grants drain before deletion and a committed source survives until its Project reference is gone", async () => {
    const user = await database.user.create({ data: { clerkId: `cleanup-holds:${crypto.randomUUID()}` } });
    const workspace = await database.workspace.create({ data: { name: "Cleanup holds", ownerUserId: user.id } });
    const project = await database.project.create({ data: { title: "Cleanup source", sourceMediaUrl: "r2://fixture/source", workspaceId: workspace.id } });
    const job = await database.ingestJob.create({ data: { projectId: project.id, jobType: "upload_finalize", payload: {}, status: "completed" } });
    const epoch = await database.executionEpoch.findUniqueOrThrow({ where: { id: 1 } });
    const dispatch = await database.$transaction(tx => appendExecutionDispatch(tx, { deploymentEpoch: epoch.epoch, generation: 1, kind: "modal_execution", subject: { kind: "ingest_job", id: job.id }, inputHash: "a".repeat(64), dueAt: new Date(0) }));
    const token = crypto.randomUUID(), owner = crypto.randomUUID(), key = `execution/${epoch.epoch}/${token}/${owner}/${crypto.randomUUID()}`;
    await database.executionAttempt.create({ data: { attemptToken: token, dispatchId: dispatch.reference.dispatchId, deploymentEpoch: epoch.epoch, generation: 1, inputHash: dispatch.reference.inputHash, functionName: "fetch_source", createdAt: new Date(Date.now() - 900_000), operationDeadlineAt: new Date(Date.now() - 300_000), status: "completed", owner, leaseExpiresAt: new Date(Date.now() - 300_000), processStartedAt: new Date(Date.now() - 600_000), finishedAt: new Date(Date.now() - 299_000) } });
    const expiresAt = new Date(Date.now() + 60_000);
    const artifact = await database.executionArtifact.create({ data: { attemptToken: token, owner, role: "source_video", bindingHash: "a".repeat(64), storageKey: key, contentType: "video/mp4", maxBytes: 100n, createdAt: new Date(0), grantExpiresAt: expiresAt } });
    const intent = await database.mediaCleanupObligation.create({ data: { origin: "assigned_execution_artifact", cleanupClass: "assigned_artifact", objectKey: key, nextAttemptAt: new Date(0) } });
    made.push(intent.id);
    expect(await database.$transaction(tx => mediaCleanupObjectRetainUntil(tx, intent, new Date()))).toEqual(new Date(expiresAt.getTime() + 120_000));
    await database.executionArtifact.update({ where: { id: artifact.id }, data: { grantExpiresAt: new Date(1), committedAt: new Date(2), byteLength: 100n, checksumSha256: "a".repeat(64), etag: '"sealed"' } });
    await database.project.update({ where: { id: project.id }, data: { sourceStorageKey: key } });
    let deletes = 0;
    const control = createMediaCleanupControl({ database, register: async () => {}, hold: mediaCleanupObjectRetainUntil, storage: { async deleteBatch(keys) { deletes++; return new Set(keys); } } });
    await control.run((await database.$transaction(tx => queueMediaCleanupWithinTransaction(tx, intent.id)))!);
    expect(deletes).toBe(0);
    expect((await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: intent.id } })).failureCode).toBe("object_retained");
    await database.project.delete({ where: { id: project.id } });
    await database.mediaCleanupObligation.update({ where: { id: intent.id }, data: { nextAttemptAt: new Date(0) } });
    await control.run((await database.$transaction(tx => queueMediaCleanupWithinTransaction(tx, intent.id)))!);
    expect(deletes).toBe(1);
    expect((await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: intent.id } })).completedAt).not.toBeNull();
  });

  test("immutable dispatch inputs are checked before any claim or hold", async () => {
    const [row] = await rows(1); let calls = 0;
    const control = createMediaCleanupControl({ database, register: async () => {}, hold: async () => { calls++; return null; }, storage: acknowledge });
    const reference = await queue([row!.id]);
    await expect(control.run({ ...reference, inputHash: "0".repeat(64) })).rejects.toMatchObject({ code: "cleanup_reference_invalid" });
    expect(calls).toBe(0);
    expect((await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: row!.id } })).claimId).toBeNull();
  });
});
