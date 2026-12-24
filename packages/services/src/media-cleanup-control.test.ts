import { describe, expect, test } from "bun:test";
import type { MediaCleanupObligation } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { mediaCleanupObjectRetainUntil, SUPERSEDED_RENDER_PARK_MS } from "./media-cleanup-holds";
import { renderGroupExportIdentity } from "./render-group-contract";
import { createMediaCleanupControl, MEDIA_CLEANUP_HOLD_BUDGET_MS, MEDIA_CLEANUP_PAGE_GRID_MS, MEDIA_CLEANUP_PAGE_LIMIT, queueMediaCleanupBatchWithinTransaction, type MediaCleanupHold, type MediaCleanupStorage } from "./media-cleanup-control";

/** An in-memory stand-in for the statements the cleanup page sends. It answers
 * each statement by a fragment of its SQL, so a new statement fails loudly. */
type Dispatch = { id: string; kind: string; subjectKind: string; subjectId: string; generation: number; deploymentEpoch: number; inputHash: string; deliveryKey: string;
  dueAt: Date; nextDeliveryAt: Date; deliveryAttempts: number; acknowledgedAt: Date | null; destinationId: string | null; wakeKind: string | null; deadlineKind: string | null;
  observedDeadlineAt: Date | null; deadLetteredAt: Date | null; errorCode: string | null; createdAt: Date };
const EPOCH = 4;
const at = (ms: number) => new Date(Date.UTC(2026, 11, 20) + ms);

function fake(models: Record<string, unknown> = {}) {
  const clock = { now: at(0) };
  const rows = new Map<string, MediaCleanupObligation>(), dispatches = new Map<string, Dispatch>(), receipts = new Map<string, Record<string, unknown>>();
  const locked = new Set<string>(), log: string[] = [];
  const text = (strings: TemplateStringsArray) => strings.join("?");
  const open = (row: MediaCleanupObligation) => row.completedAt === null;
  const claimable = (row: MediaCleanupObligation, now: Date) => open(row) && row.nextAttemptAt <= now && (!row.claimId || !row.claimExpiresAt || row.claimExpiresAt <= now);
  const order = (a: MediaCleanupObligation, b: MediaCleanupObligation) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime() || a.id.localeCompare(b.id);
  const touch = (row: MediaCleanupObligation, data: Partial<MediaCleanupObligation>) => rows.set(row.id, { ...row, ...data, updatedAt: clock.now });
  const tx = {
    async $queryRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const sql = text(strings);
      if (sql.includes('"admissionOpen" FROM "ExecutionEpoch"')) return [{ epoch: EPOCH, admissionOpen: true }];
      if (sql.includes('SELECT "epoch" FROM "ExecutionEpoch"')) return [{ epoch: EPOCH }];
      if (sql.includes("clock_timestamp() AT TIME ZONE 'UTC' AS \"now\"")) return [{ now: clock.now }];
      if (sql.includes("pg_advisory_xact_lock")) return [{ locked: false }];
      if (sql.includes('SELECT * FROM "ExecutionDispatch" WHERE "id"')) { const row = dispatches.get(values[0] as string); return row ? [row] : []; }
      if (sql.includes('SELECT * FROM "ExecutionDispatch" WHERE "deliveryKey"')) return [...dispatches.values()].filter(row => row.deliveryKey === values[0]);
      if (sql.includes('INSERT INTO "ExecutionDispatch"')) {
        const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = values as [string, string, string, string, number, number, string, string, Date, string | null, string | null, Date | null];
        if ([...dispatches.values()].some(row => row.deliveryKey === deliveryKey)) return [];
        const row: Dispatch = { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, nextDeliveryAt: clock.now, deliveryAttempts: 0, acknowledgedAt: null,
          destinationId: null, wakeKind, deadlineKind, observedDeadlineAt, deadLetteredAt: null, errorCode: null, createdAt: clock.now };
        dispatches.set(id, row);
        return [row];
      }
      if (sql.includes("SELECT MIN(CASE WHEN")) {
        const ids = values[0] as string[], due = [...rows.values()].filter(row => ids.includes(row.id) && open(row))
          .map(row => row.claimId && row.claimExpiresAt && row.claimExpiresAt > row.nextAttemptAt ? row.claimExpiresAt : row.nextAttemptAt);
        return [{ at: due.length ? new Date(Math.min(...due.map(value => value.getTime()))) : null }];
      }
      if (sql.includes("FOR UPDATE SKIP LOCKED")) {
        const [now, , limit] = values as [Date, Date, number];
        log.push("claim");
        return [...rows.values()].filter(row => claimable(row, now) && !locked.has(row.id)).sort(order).slice(0, limit);
      }
      if (sql.includes("SELECT EXISTS")) return [{ found: [...rows.values()].some(row => claimable(row, values[0] as Date)) }];
      if (sql.includes("SELECT LEAST(")) {
        const now = values[0] as Date, times = [...rows.values()].filter(open).flatMap(row =>
          row.nextAttemptAt > now ? [row.nextAttemptAt] : row.claimId && row.claimExpiresAt && row.claimExpiresAt > now ? [row.claimExpiresAt] : []);
        return [{ at: times.length ? new Date(Math.min(...times.map(value => value.getTime()))) : null }];
      }
      if (sql.includes('SELECT id::text AS id FROM "MediaCleanupObligation" WHERE id = ANY')) {
        const [ids, claimId, after] = values as [string[], string, Date];
        log.push("verify");
        return [...rows.values()].filter(row => ids.includes(row.id) && row.claimId === claimId && open(row) && row.claimExpiresAt! > after).map(row => ({ id: row.id }));
      }
      if (sql.includes('ORDER BY "objectKey" COLLATE "C"')) return [...rows.values()].filter(row => (values[0] as string[]).includes(row.id));
      throw new Error(`unexpected query: ${sql}`);
    },
    async $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const sql = text(strings);
      if (sql.includes('"attemptCount" = "attemptCount" + 1')) {
        const [claimId, claimExpiresAt, ids] = values as [string, Date, string[]];
        for (const id of ids) touch(rows.get(id)!, { claimId, claimExpiresAt, attemptCount: rows.get(id)!.attemptCount + 1 });
        return ids.length;
      }
      if (sql.includes("FROM unnest(")) {
        const [ids, ats, codes, claimId] = values as [string[], string[], string[], string];
        let count = 0;
        ids.forEach((id, index) => { const row = rows.get(id)!; if (row.claimId === claimId && open(row)) { count++; touch(row, { nextAttemptAt: new Date(ats[index]!), claimId: null, claimExpiresAt: null, failureCode: codes[index]! }); } });
        return count;
      }
      if (sql.includes('SET "completedAt" =')) {
        const [now, ids, claimId] = values as [Date, string[], string];
        let count = 0;
        for (const id of ids) { const row = rows.get(id)!; if (row.claimId === claimId && open(row)) { count++; touch(row, { completedAt: now, claimId: null, claimExpiresAt: null, failureCode: null }); } }
        return count;
      }
      throw new Error(`unexpected statement: ${sql}`);
    },
    executionEpoch: { findUnique: async () => ({ epoch: EPOCH }) },
    executionDispatch: { findUniqueOrThrow: async ({ where }: { where: { id: string } }) => dispatches.get(where.id)! },
    executionInboxReceipt: {
      findUnique: async ({ where }: { where: { audience_deliveryId: { audience: string; deliveryId: string } } }) => receipts.get(`${where.audience_deliveryId.audience}:${where.audience_deliveryId.deliveryId}`) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => { receipts.set(`${data.audience}:${data.deliveryId}`, data); return data; },
    },
    project: { findUnique: async () => null },
    ...models,
  };
  const database = { $transaction: async <T>(run: (client: typeof tx) => Promise<T>) => run(tx) };
  let seq = 0;
  function add(data: Partial<MediaCleanupObligation> = {}) {
    const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
    const row: MediaCleanupObligation = { id, origin: "assigned_execution_artifact", cleanupClass: "assigned_artifact", projectId: null, clipId: null, objectKey: `execution/${seq}.mp4`,
      attemptCount: 0, nextAttemptAt: clock.now, claimId: null, claimExpiresAt: null, failureCode: null, completedAt: null, createdAt: clock.now, updatedAt: clock.now, ...data };
    rows.set(id, row);
    return row;
  }
  async function queue(ids: string[]) {
    const [reference] = await queueMediaCleanupBatchWithinTransaction(tx as never, ids);
    return reference!;
  }
  /** The page scheduled for `dueAt`, by its subject's due time. */
  const pageAt = (dueAt: Date) => [...dispatches.values()].find(row => row.subjectId.startsWith(`mc1.${dueAt.getTime()}.`));
  const reference = (row: Dispatch): ExecutionDispatchReference => ({ dispatchId: row.id, deploymentEpoch: row.deploymentEpoch, kind: row.kind as "maintenance",
    subject: { kind: "maintenance", id: row.subjectId }, generation: row.generation, inputHash: row.inputHash });
  return { clock, rows, dispatches, locked, log, database: database as never, add, queue, pageAt, reference };
}

const free: MediaCleanupHold = async () => null;
function control(f: ReturnType<typeof fake>, storage: MediaCleanupStorage, options: { hold?: MediaCleanupHold; limit?: number; clock?: () => number } = {}) {
  const registered: string[][] = [];
  return { registered, control: createMediaCleanupControl({ database: f.database, register: async ids => { registered.push([...ids]); }, hold: options.hold ?? free, storage, limit: options.limit, clock: options.clock }) };
}

describe("media cleanup page", () => {
  test("a batch where some deletes fail completes only the acknowledged keys and backs the rest off", async () => {
    const f = fake(), rows = [f.add(), f.add(), f.add()];
    const deletes: string[][] = [];
    const { control: page } = control(f, { async deleteBatch(keys) { deletes.push([...keys]); return new Set(keys.filter(key => key !== rows[1]!.objectKey)); } });
    expect(await page.run(await f.queue(rows.map(row => row.id)))).toMatchObject({ kind: "complete", processed: 3, deleted: 2 });
    expect(deletes).toEqual([rows.map(row => row.objectKey)]);
    expect(f.rows.get(rows[0]!.id)).toMatchObject({ completedAt: f.clock.now, claimId: null, attemptCount: 1 });
    expect(f.rows.get(rows[2]!.id)).toMatchObject({ completedAt: f.clock.now, claimId: null });
    // An obligation stays open until R2 acknowledges its key.
    expect(f.rows.get(rows[1]!.id)).toMatchObject({ completedAt: null, claimId: null, failureCode: "storage_delete_unconfirmed", nextAttemptAt: at(5_000) });
    expect(f.pageAt(at(MEDIA_CLEANUP_PAGE_GRID_MS))).toBeDefined();
  });

  test("a delete that throws leaves every row of the batch open", async () => {
    const f = fake(), rows = [f.add(), f.add()];
    const { control: page } = control(f, { async deleteBatch() { throw new Error("binding unavailable"); } });
    expect(await page.run(await f.queue(rows.map(row => row.id)))).toMatchObject({ deleted: 0 });
    for (const row of rows) expect(f.rows.get(row.id)).toMatchObject({ completedAt: null, claimId: null, failureCode: "storage_delete_unconfirmed" });
  });

  test("a claim that expires mid-batch is not completed, and the page at its expiry reclaims it", async () => {
    const f = fake(), rows = [f.add(), f.add()];
    let calls = 0;
    const { control: page, registered } = control(f, { async deleteBatch(keys) {
      if (++calls === 1) f.clock.now = at(125_000); // past the 120 s claim
      return new Set(keys);
    } });
    const first = await page.run(await f.queue(rows.map(row => row.id)));
    // The recovery page at the claim's expiry was registered before the DELETE.
    const recovery = f.pageAt(at(120_000))!;
    expect(registered[0]).toEqual([recovery.id]);
    expect(first).toMatchObject({ kind: "complete", deleted: 0 });
    for (const row of rows) expect(f.rows.get(row.id)).toMatchObject({ completedAt: null, attemptCount: 1, claimExpiresAt: at(120_000) });
    expect(await page.run(f.reference(recovery))).toMatchObject({ processed: 2, deleted: 2 });
    for (const row of rows) expect(f.rows.get(row.id)).toMatchObject({ completedAt: at(125_000), attemptCount: 2, claimId: null });
  });

  test("a claim too close to expiry is not deleted at all", async () => {
    const f = fake(), row = f.add();
    let deletes = 0;
    // The clock moves while the recovery page is registered, after the claim and
    // before the pre-DELETE check: 25 s of claim left is under the 30 s HTTP budget.
    const page = createMediaCleanupControl({ database: f.database, hold: free, register: async () => { f.clock.now = at(95_000); },
      storage: { async deleteBatch(keys) { deletes++; return new Set(keys); } } });
    expect(await page.run(await f.queue([row.id]))).toMatchObject({ deleted: 0 });
    expect(deletes).toBe(0);
    expect(f.rows.get(row.id)).toMatchObject({ completedAt: null, claimExpiresAt: expect.any(Date) });
  });

  test("a held row reschedules itself and the page follows it to its hold time", async () => {
    const f = fake(), held = f.add(), free = f.add(), until = at(3_600_000);
    const { control: page } = control(f, { async deleteBatch(keys) { return new Set(keys); } }, { hold: async (_tx, intent, now) => intent.id === held.id && now < until ? until : null });
    expect(await page.run(await f.queue([held.id, free.id]))).toMatchObject({ processed: 2, deleted: 1 });
    expect(f.rows.get(held.id)).toMatchObject({ completedAt: null, claimId: null, claimExpiresAt: null, failureCode: "object_retained", nextAttemptAt: until, attemptCount: 1 });
    expect(f.rows.get(free.id)).toMatchObject({ completedAt: at(0) });
    // The claim-expiry page runs, finds nothing due and schedules the hold time.
    f.clock.now = at(120_000);
    expect(await page.run(f.reference(f.pageAt(at(120_000))!))).toMatchObject({ processed: 0 });
    const later = f.pageAt(until)!;
    expect(await page.run(f.reference(later))).toEqual({ kind: "sleep", until });
    f.clock.now = until;
    expect(await page.run(f.reference(later))).toMatchObject({ processed: 1, deleted: 1 });
    expect(f.rows.get(held.id)).toMatchObject({ completedAt: until, attemptCount: 2 });
  });

  test("a bad row is parked, never deleted, and does not stop the batch", async () => {
    const f = fake(), bad = f.add({ origin: "unknown_origin" }), good = f.add();
    const deletes: string[][] = [];
    const { control: page } = control(f, { async deleteBatch(keys) { deletes.push([...keys]); return new Set(keys); } });
    expect(await page.run(await f.queue([bad.id, good.id]))).toMatchObject({ processed: 2, deleted: 1 });
    expect(deletes).toEqual([[good.objectKey]]);
    expect(f.rows.get(bad.id)).toMatchObject({ completedAt: null, claimId: null, failureCode: "cleanup_intent_invalid", nextAttemptAt: at(86_400_000) });
  });

  test("a page claims at most the batch size and continues for the rest", async () => {
    const f = fake();
    const rows = Array.from({ length: MEDIA_CLEANUP_PAGE_LIMIT + 1 }, () => f.add());
    const batches: number[] = [];
    const { control: page, registered } = control(f, { async deleteBatch(keys) { batches.push(keys.length); return new Set(keys); } });
    const reference = await f.queue(rows.map(row => row.id));
    expect(await page.run(reference)).toMatchObject({ kind: "continue", processed: MEDIA_CLEANUP_PAGE_LIMIT, deleted: MEDIA_CLEANUP_PAGE_LIMIT });
    const next = f.dispatches.get(registered[0]![0]!)!;
    expect(next).toMatchObject({ subjectId: reference.subject.id, generation: 2, dueAt: f.dispatches.get(reference.dispatchId)!.dueAt });
    expect(await page.run(f.reference(next))).toMatchObject({ processed: 1, deleted: 1 });
    expect(batches).toEqual([MEDIA_CLEANUP_PAGE_LIMIT, 1]);
    expect([...f.rows.values()].every(row => row.completedAt)).toBe(true);
    expect(() => createMediaCleanupControl({ database: f.database, register: async () => {}, hold: free, storage: { deleteBatch: async () => new Set() }, limit: MEDIA_CLEANUP_PAGE_LIMIT + 1 })).toThrow();
  });

  test("a page that runs out of hold budget commits the rows it evaluated and continues for the rest", async () => {
    const f = fake(), rows = [f.add(), f.add(), f.add()];
    // Each hold read costs 7 s of the budget: the first two rows fit, the third does not.
    let elapsed = 0, holds = 0;
    const slowHold: MediaCleanupHold = async () => { holds++; elapsed += 7_000; return null; };
    const deletes: string[][] = [];
    const { control: page, registered } = control(f, { async deleteBatch(keys) { deletes.push([...keys]); return new Set(keys); } }, { hold: slowHold, clock: () => elapsed });
    const reference = await f.queue(rows.map(row => row.id));
    expect(await page.run(reference)).toMatchObject({ kind: "continue", processed: 2, deleted: 2 });
    expect(holds).toBe(2);
    expect(elapsed).toBeGreaterThanOrEqual(MEDIA_CLEANUP_HOLD_BUDGET_MS);
    expect(deletes).toEqual([[rows[0]!.objectKey, rows[1]!.objectKey]]);
    for (const row of rows.slice(0, 2)) expect(f.rows.get(row.id)).toMatchObject({ completedAt: at(0), attemptCount: 1 });
    // The unevaluated row was never claimed, so the continuation can take it at once.
    expect(f.rows.get(rows[2]!.id)).toMatchObject({ completedAt: null, claimId: null, attemptCount: 0 });
    const next = f.dispatches.get(registered[0]![0]!)!;
    expect(next).toMatchObject({ subjectId: reference.subject.id, generation: 2 });
    elapsed = 0;
    expect(await page.run(f.reference(next))).toMatchObject({ kind: "complete", processed: 1, deleted: 1 });
    expect(f.rows.get(rows[2]!.id)).toMatchObject({ completedAt: at(0), attemptCount: 1 });
  });

  // Upload completed but its ACK was lost: never committed. Multipart leaves its completion intent; a single PUT
  // leaves only its plan, since R2 took the bytes without a further control call.
  for (const [upload, stored] of [
    ["multipart", { multipartCompleteIntentAt: at(-60_000), uploadByteLength: BigInt(32 * 1024 * 1024) }],
    ["a planned single PUT", { multipartCompleteIntentAt: null, uploadByteLength: BigInt(1024 * 1024) }],
  ] as const) for (const [usageStatus, status] of [["finalized", "completed"], ["released", "cancelled"]] as const)
  test(`the real hold keeps a recoverable uncommitted generated image (${upload}) until its job settles ${usageStatus}/${status}, then the batch deletes it`, async () => {
    const key = "execution/7/generated_media/recovered.png", jobId = "00000000-0000-4000-8000-0000000000aa";
    const artifact = { id: "00000000-0000-4000-8000-0000000000ab", attemptToken: "00000000-0000-4000-8000-0000000000ac", storageKey: key, role: "validated_asset",
      checksumSha256: "c".repeat(64), sourceEtag: null, ...stored, committedAt: null, grantExpiresAt: at(-600_000), attempt: { operationDeadlineAt: at(-600_000) } };
    // The schema's own states: the outcome is unknown while the job waits for reconciliation.
    const job = { projectId: "00000000-0000-4000-8000-0000000000ad", usageStatus: "reserved", outcomeUnknown: true, status: "waiting" };
    const none = { findUnique: async () => null };
    const f = fake({ visualAsset: none, audioAsset: none, brandFont: none,
      executionArtifact: { findUnique: async ({ where }: { where: { storageKey: string } }) => where.storageKey === key ? artifact : null },
      executionAttempt: { findUnique: async () => ({ dispatch: { subjectKind: "generated_media", subjectId: jobId } }) },
      generatedMediaJob: { findUnique: async ({ where }: { where: { id: string } }) => where.id === jobId ? { ...job } : null },
      project: { findUnique: async () => ({ purgeStartedAt: null, sourceStorageKey: null }) } });
    const row = f.add({ objectKey: key });
    const deletes: string[][] = [];
    const { control: page } = control(f, { async deleteBatch(keys) { deletes.push([...keys]); return new Set(keys); } }, { hold: mediaCleanupObjectRetainUntil });
    const run = async () => { f.rows.set(row.id, { ...f.rows.get(row.id)!, nextAttemptAt: f.clock.now }); return page.run(await f.queue([row.id])); };
    // Before reconciliation: the outcome is unknown.
    expect(await run()).toMatchObject({ processed: 1, deleted: 0 });
    expect(f.rows.get(row.id)).toMatchObject({ completedAt: null, failureCode: "object_retained" });
    // Reconciliation queued a recovery run that reads this exact key.
    Object.assign(job, { outcomeUnknown: false, status: "queued" });
    f.clock.now = at(1_000);
    expect(await run()).toMatchObject({ processed: 1, deleted: 0 });
    expect(deletes).toEqual([]);
    // The job settled and released the key: the batch deletes it.
    Object.assign(job, { usageStatus, status });
    f.clock.now = at(2_000);
    expect(await run()).toMatchObject({ processed: 1, deleted: 1 });
    expect(deletes).toEqual([[key]]);
    expect(f.rows.get(row.id)).toMatchObject({ completedAt: at(2_000) });
  });

  test("a row locked elsewhere is skipped, never waited on, and asked again on the next grid step", async () => {
    const f = fake(), busy = f.add(), row = f.add();
    f.locked.add(busy.id);
    const { control: page } = control(f, { async deleteBatch(keys) { return new Set(keys); } });
    expect(await page.run(await f.queue([busy.id, row.id]))).toMatchObject({ kind: "complete", processed: 1, deleted: 1 });
    expect(f.rows.get(busy.id)).toMatchObject({ completedAt: null, claimId: null });
    expect(f.pageAt(at(MEDIA_CLEANUP_PAGE_GRID_MS))).toBeDefined();
  });

  test("a replayed page deletes nothing; its claims wait for the recovery page", async () => {
    const f = fake(), row = f.add();
    let deletes = 0;
    const { control: page, registered } = control(f, { async deleteBatch(keys) { deletes++; throw Object.assign(new Error("lost"), { keys }); } });
    const reference = await f.queue([row.id]);
    await page.run(reference);
    f.rows.set(row.id, { ...f.rows.get(row.id)!, claimId: "11111111-1111-4111-8111-111111111111", claimExpiresAt: at(120_000) });
    expect(await page.run(reference)).toMatchObject({ processed: 1, deleted: 0 });
    expect(deletes).toBe(1);
    expect(registered.at(-1)).toEqual(registered[0]);
  });

  test("a producer page for later sleeps until it is due", async () => {
    const f = fake(), row = f.add({ nextAttemptAt: at(90_000) });
    const { control: page } = control(f, { async deleteBatch(keys) { return new Set(keys); } });
    const reference = await f.queue([row.id]);
    expect(await page.run(reference)).toEqual({ kind: "sleep", until: at(90_000) });
    expect(f.log).not.toContain("claim");
  });
});

describe("coded holds", () => {
  test("a coded hold parks with its code, and a plain Date still parks as object_retained", async () => {
    const f = fake(), coded = f.add(), plain = f.add(), until = at(3_600_000);
    const hold: MediaCleanupHold = async (_tx, intent) => intent.id === coded.id ? { until, code: "object_superseded" } : until;
    const { control: page } = control(f, { async deleteBatch(keys) { return new Set(keys); } }, { hold });
    expect(await page.run(await f.queue([coded.id, plain.id]))).toMatchObject({ processed: 2, deleted: 0 });
    expect(f.rows.get(coded.id)).toMatchObject({ completedAt: null, claimId: null, failureCode: "object_superseded", nextAttemptAt: until, updatedAt: at(0) });
    expect(f.rows.get(plain.id)).toMatchObject({ completedAt: null, claimId: null, failureCode: "object_retained", nextAttemptAt: until });
  });

  test("a coded hold at or before now is invalid, parked for a day and never deleted", async () => {
    const f = fake(), row = f.add();
    const { control: page } = control(f, { async deleteBatch() { throw new Error("must not delete"); } }, { hold: async (_tx, _intent, now) => ({ until: now, code: "object_superseded" }) });
    expect(await page.run(await f.queue([row.id]))).toMatchObject({ processed: 1, deleted: 0 });
    expect(f.rows.get(row.id)).toMatchObject({ completedAt: null, failureCode: "cleanup_intent_invalid", nextAttemptAt: at(86_400_000) });
  });

  test("a superseded render file is deleted one grace after its parking, and a hold between looks restarts the grace", async () => {
    const key = "execution/1/t/o/variant", group = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", clip = "88888888-8888-4888-8888-888888888888", project = "11111111-1111-4111-8111-111111111111";
    const exportIdentity = renderGroupExportIdentity({ clipId: clip, exportId: null, editorRevision: 1, resolution: "1080p", watermark: false });
    const renders: Array<{ clipId: string; exportVariantId: string | null; storageKey: string | null }> = [{ clipId: clip, exportVariantId: null, storageKey: "execution/1/t2/o/newer" }];
    const none = { findUnique: async () => null };
    const f = fake({ visualAsset: none, audioAsset: none, brandFont: none,
      executionArtifact: { findUnique: async ({ where }: { where: { storageKey: string } }) => where.storageKey === key
        ? { id: "artifact", storageKey: key, role: "render_variant", attemptToken: "token", committedAt: at(-1), grantExpiresAt: at(-200_000), attempt: { operationDeadlineAt: at(-200_000) } } : null },
      executionAttempt: { findUniqueOrThrow: async () => ({ dispatch: { subjectKind: "render_group", subjectId: group } }) },
      renderGroup: { findUnique: async () => ({ clipId: clip, exportIdentity, status: "completed", workflowRun: { projectId: project, status: "completed" } }) },
      project: { findUnique: async () => ({ purgeStartedAt: null, sourceStorageKey: "projects/p/source.mp4" }) },
      clip: { findFirst: async () => ({ id: clip }) },
      clipRender: { findFirst: async ({ where }: { where: Record<string, unknown> }) => renders.find(row => Object.entries(where).every(([column, value]) => row[column as keyof typeof row] === value)) ?? null },
      clipExportVariant: { findFirst: async () => null }, frozenPublicationState: { findFirst: async () => null } });
    const row = f.add({ objectKey: key });
    const deletes: string[][] = [];
    const { control: page } = control(f, { async deleteBatch(keys) { deletes.push([...keys]); return new Set(keys); } }, { hold: mediaCleanupObjectRetainUntil });
    const look = async (ms: number) => { f.clock.now = at(ms); return page.run(await f.queue([row.id])); };
    // First look: superseded, parked for the grace.
    expect(await look(0)).toMatchObject({ processed: 1, deleted: 0 });
    expect(f.rows.get(row.id)).toMatchObject({ failureCode: "object_superseded", nextAttemptAt: at(SUPERSEDED_RENDER_PARK_MS), updatedAt: at(0) });
    // A re-render started before the grace ended: the row is held, which restarts the grace.
    renders[0] = { ...renders[0]!, storageKey: null };
    expect(await look(SUPERSEDED_RENDER_PARK_MS)).toMatchObject({ processed: 1, deleted: 0 });
    expect(f.rows.get(row.id)).toMatchObject({ failureCode: "object_retained", nextAttemptAt: at(SUPERSEDED_RENDER_PARK_MS + 86_400_000) });
    // The re-render finished: superseded again, so a fresh grace, not a delete.
    renders[0] = { ...renders[0]!, storageKey: "execution/1/t3/o/newest" };
    const again = SUPERSEDED_RENDER_PARK_MS + 86_400_000;
    expect(await look(again)).toMatchObject({ processed: 1, deleted: 0 });
    expect(f.rows.get(row.id)).toMatchObject({ failureCode: "object_superseded", nextAttemptAt: at(again + SUPERSEDED_RENDER_PARK_MS), updatedAt: at(again) });
    expect(deletes).toEqual([]);
    // Still superseded one grace later: deleted.
    expect(await look(again + SUPERSEDED_RENDER_PARK_MS)).toMatchObject({ processed: 1, deleted: 1 });
    expect(deletes).toEqual([[key]]);
    expect(f.rows.get(row.id)).toMatchObject({ completedAt: at(again + SUPERSEDED_RENDER_PARK_MS) });
  });
});
