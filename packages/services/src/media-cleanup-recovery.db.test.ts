import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { assertExecutionDatabaseTestTarget } from "./execution-db-test-support";
import { appendExecutionDispatch, createExecutionDispatch, readExecutionDispatch } from "./execution-dispatch";
import { ExecutionMaintenanceService, HOURLY_MAINTENANCE_PHASES, type MaintenancePage } from "./execution-maintenance";
import { recoverMediaCleanupPage } from "./execution-retention-pages";
import { recoverMediaCleanupWakePage } from "./execution-safety-pages";
import { createMediaCleanupControl, queueMediaCleanupBatchWithinTransaction, type MediaCleanupStorage } from "./media-cleanup-control";
import { mediaCleanupObjectRetainUntil } from "./media-cleanup-holds";

const url = process.env.SERVERLESS_TEST_DATABASE_URL;
const suite = process.env.ALLOW_SERVERLESS_DB_TESTS === "1" && url ? describe : describe.skip;
suite("Media cleanup independent safety pages", () => {
  let database: PrismaClient;
  const ids: string[] = [], tokens: string[] = [];
  beforeAll(() => {
    const schema = process.env.SERVERLESS_TEST_DATABASE_SCHEMA!;
    assertExecutionDatabaseTestTarget(url, schema);
    database = new PrismaClient({ adapter: new PrismaPg({ connectionString: url!, max: 1 }, { schema }), transactionOptions: { timeout: 5000, maxWait: 1000 } });
  });
  afterEach(async () => {
    ids.splice(0);
    await database.mediaCleanupObligation.deleteMany({ where: { objectKey: { startsWith: "cleanup-safety-fixture/" } } });
    const attempts = tokens.splice(0);
    await database.executionArtifact.deleteMany({ where: { attemptToken: { in: attempts } } });
    await database.executionAttempt.deleteMany({ where: { attemptToken: { in: attempts } } });
  });
  afterAll(async () => { await database?.$disconnect(); });
  async function page(after: MaintenancePage["after"] = null, limit = 32): Promise<MaintenancePage> {
    return { deploymentEpoch: (await database.executionEpoch.findUniqueOrThrow({ where: { id: 1 } })).epoch, cutoff: new Date(), after, limit };
  }
  async function fixture(options: { due?: Date; base?: boolean; claimExpiresAt?: Date; assigned?: boolean } = {}) {
    const row = await database.mediaCleanupObligation.create({ data: { origin: options.assigned ? "assigned_execution_artifact" : "clip_editor_document_persistence", cleanupClass: options.assigned ? "assigned_artifact" : "mutable_render", objectKey: `cleanup-safety-fixture/${crypto.randomUUID()}.mp4`,
      nextAttemptAt: options.due ?? new Date(0), ...(options.claimExpiresAt ? { claimId: crypto.randomUUID(), claimExpiresAt: options.claimExpiresAt } : {}) } });
    ids.push(row.id);
    const reference = options.base === false ? null : (await database.$transaction(tx => queueMediaCleanupBatchWithinTransaction(tx, [row.id])))[0]!;
    return { row, reference };
  }
  async function assignedOutput(objectKey: string, grant: Date) {
    const epoch = (await page()).deploymentEpoch, token = crypto.randomUUID(), owner = crypto.randomUUID(); tokens.push(token);
    const producer = await database.$transaction(tx => appendExecutionDispatch(tx, { deploymentEpoch: epoch, generation: 1, kind: "modal_execution", subject: { kind: "clip_preparation", id: crypto.randomUUID() }, inputHash: "a".repeat(64), dueAt: new Date(0) }));
    const attempt = await database.executionAttempt.create({ data: { attemptToken: token, dispatchId: producer.reference.dispatchId, deploymentEpoch: epoch, generation: 1, inputHash: producer.reference.inputHash, functionName: "prepare_clip", status: "completed", owner,
      createdAt: new Date(0), operationDeadlineAt: new Date(2), leaseExpiresAt: new Date(2), processStartedAt: new Date(1), finishedAt: new Date(2) } });
    await database.executionArtifact.create({ data: { attemptToken: token, owner, role: "preview_video", bindingHash: "a".repeat(64), storageKey: objectKey, contentType: "video/mp4", maxBytes: 100n, createdAt: new Date(0), grantExpiresAt: grant } });
    return attempt;
  }
  async function acknowledge(reference: NonNullable<Awaited<ReturnType<typeof fixture>>["reference"]>) {
    await database.executionDispatch.update({ where: { id: reference.dispatchId }, data: { acknowledgedAt: new Date(), destinationId: "errored-original-driver" } });
    return database.executionDispatch.findUniqueOrThrow({ where: { id: reference.dispatchId } });
  }

  const recording = (deleted: string[]): MediaCleanupStorage => ({ async deleteBatch(keys) { deleted.push(...keys); return new Set(keys); } });

  test("an acknowledged page that never ran is repaired by an independent hourly page", async () => {
    const f = await fixture({ assigned: true }), original = await acknowledge(f.reference!);
    const attempt = await assignedOutput(f.row.objectKey, new Date(1));
    const observation = await page();
    let schedules = 0;
    const dispatch = createExecutionDispatch({ database, scheduler: { deliver: async () => { schedules++; throw Error("Must not reschedule an acknowledged page"); } } });
    expect(await dispatch.deliver(f.reference!.dispatchId)).toMatchObject({ status: "acknowledged" });
    expect(schedules).toBe(0);
    const planned = await database.$transaction(tx => recoverMediaCleanupWakePage(tx, observation));
    expect(planned).toMatchObject({ processed: 1, next: null });
    const repair = (await readExecutionDispatch(database, planned.dispatchIds![0]!))!;
    expect(repair.reference.dispatchId).not.toBe(f.reference!.dispatchId);
    expect(repair.reference.subject.id).toMatch(/^mc1\.[0-9]+\.[a-f0-9]{32}$/);
    const deleted: string[] = [];
    const control = createMediaCleanupControl({ database, hold: mediaCleanupObjectRetainUntil, register: async () => {}, storage: recording(deleted) });
    await expect(control.run({ ...repair.reference, inputHash: "0".repeat(64) })).rejects.toMatchObject({ code: "cleanup_reference_invalid" });
    expect(await control.run(repair.reference)).toMatchObject({ deleted: 1 });
    expect(await control.run(repair.reference)).toMatchObject({ deleted: 0 });
    expect(deleted).toEqual([f.row.objectKey]);
    expect(await database.executionDispatch.findUniqueOrThrow({ where: { id: f.reference!.dispatchId } })).toEqual(original);
    expect(await database.executionAttempt.findUniqueOrThrow({ where: { attemptToken: attempt.attemptToken } })).toEqual(attempt);
  });

  test("the hourly page queues nothing for future, claimed and completed rows", async () => {
    await fixture({ due: new Date(Date.now() + 60_000) }); await fixture({ claimExpiresAt: new Date(Date.now() + 60_000) });
    const completed = await fixture();
    await database.mediaCleanupObligation.update({ where: { id: completed.row.id }, data: { completedAt: new Date() } });
    const before = await database.mediaCleanupObligation.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } });
    const observation = await page();
    expect(await database.$transaction(tx => recoverMediaCleanupWakePage(tx, observation))).toEqual({ processed: 0, next: null, dispatchIds: [] });
    expect(await database.mediaCleanupObligation.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" } })).toEqual(before);
    const missing = await fixture({ base: false });
    const dailyPage = { ...(await page()), limit: 32 };
    const daily = await database.$transaction(tx => recoverMediaCleanupPage(tx, dailyPage));
    expect(daily.dispatchIds!.length).toBeGreaterThan(0);
    expect((await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: missing.row.id } })).attemptCount).toBe(0);
  });

  test("registration loss replays the committed maintenance page and the same cleanup page", async () => {
    await fixture();
    let fail = false;
    const deliveries: string[][] = [];
    const phases = Object.fromEntries(HOURLY_MAINTENANCE_PHASES.map(name => [name, name === "cleanup_wakes" ? recoverMediaCleanupWakePage : async () => ({ processed: 0, next: null, dispatchIds: [] })]));
    const maintenance = new ExecutionMaintenanceService({ database, phases, register: async ids => { deliveries.push([...ids]); if (fail) throw Error("registration reply lost"); } });
    const root = await maintenance.start({ cadence: "hourly", scheduledAt: new Date() });
    fail = true;
    await expect(maintenance.run(root)).rejects.toThrow("registration reply lost");
    const first = deliveries.at(-1)!;
    fail = false;
    await maintenance.run(root);
    expect(deliveries.at(-1)).toEqual(first);
    const pages = await Promise.all(deliveries.flat().map(id => readExecutionDispatch(database, id)));
    expect(new Set(pages.filter(row => row?.reference.subject.id.startsWith("mc1.")).map(row => row!.reference.dispatchId)).size).toBe(1);
  });

  test("the real hold retains grants and a live claim taken after queueing still blocks deletion", async () => {
    const f = await fixture({ assigned: true });
    const grant = new Date(Date.now() + 60_000);
    const attempt = await assignedOutput(f.row.objectKey, grant);
    const deleted: string[] = [];
    const control = createMediaCleanupControl({ database, hold: mediaCleanupObjectRetainUntil, register: async () => {}, storage: recording(deleted) });
    await database.mediaCleanupObligation.update({ where: { id: f.row.id }, data: { claimId: crypto.randomUUID(), claimExpiresAt: new Date(Date.now() + 30_000) } });
    expect(await control.run(f.reference!)).toMatchObject({ processed: 0, deleted: 0 });
    await database.mediaCleanupObligation.update({ where: { id: f.row.id }, data: { claimId: null, claimExpiresAt: null } });
    expect(await control.run((await database.$transaction(tx => queueMediaCleanupBatchWithinTransaction(tx, [f.row.id])))[0]!)).toMatchObject({ processed: 1, deleted: 0 });
    expect(deleted).toEqual([]);
    expect(await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: f.row.id } })).toMatchObject({ failureCode: "object_retained", nextAttemptAt: new Date(grant.getTime() + 120_000) });
    expect(await database.executionAttempt.findUniqueOrThrow({ where: { attemptToken: attempt.attemptToken } })).toEqual(attempt);
  });

  test("old-epoch pages and stale input bindings never obtain cleanup authority", async () => {
    const f = await fixture();
    const deleted: string[] = [];
    const control = createMediaCleanupControl({ database, hold: mediaCleanupObjectRetainUntil, register: async () => {}, storage: recording(deleted) });
    const wrongBinding = await database.$transaction(tx => appendExecutionDispatch(tx, { ...f.reference!, inputHash: "0".repeat(64), generation: 9, dueAt: new Date(0) }));
    await expect(control.run(wrongBinding.reference)).rejects.toMatchObject({ code: "cleanup_reference_invalid" });
    await database.executionEpoch.update({ where: { id: 1 }, data: { epoch: { increment: 1 } } });
    expect(await control.run(f.reference!)).toMatchObject({ kind: "superseded" });
    expect((await database.mediaCleanupObligation.findUniqueOrThrow({ where: { id: f.row.id } })).attemptCount).toBe(0);
    expect(deleted).toEqual([]);
  });
});
