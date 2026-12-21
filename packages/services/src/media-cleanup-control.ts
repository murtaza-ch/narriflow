import { appendProjectPurgeWake } from "./project-retention-execution";
import { Prisma, type MediaCleanupObligation, type PrismaClient } from "@prisma/client";
import { executionDispatchReferenceSchema, type ExecutionDispatchReference } from "@narriflow/validators/execution";
import { appendExecutionDispatch, readExecutionDispatch } from "./execution-dispatch";
import { readExecutionAdmission } from "./execution-admission";
import { collectExecutionDispatch } from "./execution-dispatch-runtime";
import { executeExecutionPage, type ExecutionPageOutcome } from "./execution-page-receipt";
import { MEDIA_CLEANUP_CLASSES, MEDIA_CLEANUP_ORIGINS, type OBJECT_SUPERSEDED } from "./media-cleanup-contract";
import { sha256Hex } from "./execution-hash";
import { databaseNow } from "./execution-clock";

const LEASE_MS = 120_000;
export const MEDIA_CLEANUP_HTTP_TIMEOUT_MS = 30_000;
/** The most obligations one page claims. The binding would take 1,000 keys; the
 * bound is the claim transaction. A key's hold costs up to about nine sequential
 * reads, so 50 keys at a 25 ms round trip fit the hold budget below, and the
 * multipart drain is seven waves of eight. */
export const MEDIA_CLEANUP_PAGE_LIMIT = 50;
/** Hold evaluation stops here, well inside the 30 s transaction timeout. The rows
 * already evaluated commit with the receipt; a continuation takes the rest. */
export const MEDIA_CLEANUP_HOLD_BUDGET_MS = 12_000;
/** A page that schedules a later look rounds its time up to this grid, so every
 * page that sees the same next due time names the same page. */
export const MEDIA_CLEANUP_PAGE_GRID_MS = 10_000;
/** A row the page cannot evaluate is never deleted. It is asked again daily. */
const PARKED_REVISIT_MS = 86_400_000;
/** Pages scheduled by a page carry this tag. A producer's page carries its own random tag. */
const SCHEDULED_TAG = "0".repeat(32);
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Tx = Prisma.TransactionClient;
export class MediaCleanupControlError extends Error {
  constructor(readonly code: "cleanup_reference_invalid" | "cleanup_intent_invalid" | "cleanup_clock_unavailable") { super(code); }
}
export type MediaCleanupPageResult =
  | { kind: "sleep"; until: Date }
  | { kind: "superseded" | "complete" | "continue"; processed: number; deleted: number; dispatchIds: string[] };
/** Deletes exact keys and returns the keys R2 acknowledged. A key missing from
 * the result, or a thrown error, means the delete is unconfirmed. */
export interface MediaCleanupStorage { deleteBatch(storageKeys: readonly string[], options: { signal: AbortSignal }): Promise<ReadonlySet<string>> }
/** When a held row is asked again, or null to delete it. A plain Date parks the row as `object_retained`; a coded
 * hold parks it with its own code, which the hold reads back on the next look. */
export type MediaCleanupHold = (tx: Tx, intent: Readonly<MediaCleanupObligation>, now: Date) => Promise<Date | { until: Date; code: typeof OBJECT_SUPERSEDED } | null>;

function validateIntent(row: MediaCleanupObligation) {
  if (!(MEDIA_CLEANUP_ORIGINS as readonly string[]).includes(row.origin) || !(MEDIA_CLEANUP_CLASSES as readonly string[]).includes(row.cleanupClass) ||
    !/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,1023}$/.test(row.objectKey) || row.objectKey.split("/").some(part => !part || part === "." || part === "..")) throw new MediaCleanupControlError("cleanup_intent_invalid");
}
const invalidReference = () => new MediaCleanupControlError("cleanup_reference_invalid");
/** `mc1.<due ms>.<tag>`. Generation 1 is the page; each continuation adds one. */
function parsePage(id: string): Date {
  const match = /^mc1\.(0|[1-9][0-9]{0,15})\.([a-f0-9]{32})$/.exec(id);
  const at = match ? Number(match[1]) : Number.NaN;
  if (!match || !Number.isSafeInteger(at) || (match[2] === SCHEDULED_TAG && at % MEDIA_CLEANUP_PAGE_GRID_MS !== 0)) throw invalidReference();
  return new Date(at);
}
async function pageHash(epoch: number, id: string) {
  return await sha256Hex(JSON.stringify(["media-cleanup-page-v2", epoch, id]));
}
async function appendPage(tx: Tx, epoch: number, dueAt: Date, tag: string, generation = 1): Promise<ExecutionDispatchReference> {
  const id = `mc1.${dueAt.getTime()}.${tag}`;
  const record = await appendExecutionDispatch(tx, { deploymentEpoch: epoch, generation, kind: "maintenance", subject: { kind: "maintenance", id }, inputHash: await pageHash(epoch, id), dueAt });
  collectExecutionDispatch(tx, record.reference.dispatchId);
  return record.reference;
}
const gridAtOrAfter = (at: Date) => new Date(Math.ceil(at.getTime() / MEDIA_CLEANUP_PAGE_GRID_MS) * MEDIA_CLEANUP_PAGE_GRID_MS);
const gridAfter = (at: Date) => new Date((Math.floor(at.getTime() / MEDIA_CLEANUP_PAGE_GRID_MS) + 1) * MEDIA_CLEANUP_PAGE_GRID_MS);
const earliest = (dates: readonly Date[]) => new Date(Math.min(...dates.map(date => date.getTime())));

/** Producer calls this in the transaction that admitted, woke or rescheduled
 * these obligations. It appends one new page, due when the first of them can be
 * claimed. Every page claims whatever is due and schedules the next due time, so
 * that page reaches the rest. A new tag per call means the page runs after this
 * transaction commits, never before it. */
export async function queueMediaCleanupBatchWithinTransaction(tx: Tx, ids: readonly string[]): Promise<ExecutionDispatchReference[]> {
  if (ids.some(id => !UUID.test(id))) throw new MediaCleanupControlError("cleanup_intent_invalid");
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const [first] = await tx.$queryRaw<Array<{ at: Date | null }>>`SELECT MIN(CASE WHEN "claimId" IS NOT NULL AND "claimExpiresAt" > "nextAttemptAt" THEN "claimExpiresAt" ELSE "nextAttemptAt" END) AS at
    FROM "MediaCleanupObligation" WHERE id = ANY(${unique}::uuid[]) AND "completedAt" IS NULL`;
  if (!first?.at) return [];
  const epoch = await tx.executionEpoch.findUnique({ where: { id: 1 }, select: { epoch: true } });
  if (!epoch) throw new MediaCleanupControlError("cleanup_clock_unavailable");
  return [await appendPage(tx, epoch.epoch, first.at, crypto.randomUUID().replaceAll("-", ""))];
}

/** Releases this page's claim on each row and sets when it is asked again. */
async function reschedule(tx: Tx, claimId: string, rows: ReadonlyArray<{ id: string; at: Date; code: string }>) {
  if (!rows.length) return;
  await tx.$executeRaw`UPDATE "MediaCleanupObligation" AS m SET "nextAttemptAt" = v.at::timestamp, "claimId" = NULL, "claimExpiresAt" = NULL, "failureCode" = v.code,
    "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
    FROM unnest(${rows.map(row => row.id)}::text[], ${rows.map(row => row.at.toISOString())}::text[], ${rows.map(row => row.code)}::text[]) AS v(id, at, code)
    WHERE m.id = v.id::uuid AND m."claimId" = ${claimId}::uuid AND m."completedAt" IS NULL`;
}

type Claimed = { id: string; objectKey: string };
interface Prepared { outcome: ExecutionPageOutcome; claimId: string; rows: Claimed[] }

/** One page claims up to `limit` due obligations, deletes them in one R2 batch
 * and completes each one only under its own unexpired claim. No connection is
 * held across HTTP. The hold port performs only authoritative indexed reads. */
export function createMediaCleanupControl(options: { database: PrismaClient; register(ids: readonly string[]): Promise<void>; hold: MediaCleanupHold; storage: MediaCleanupStorage; limit?: number;
  /** Milliseconds, for the hold budget. Workers advance it across each query. */
  clock?: () => number }) {
  const limit = options.limit ?? MEDIA_CLEANUP_PAGE_LIMIT, clock = options.clock ?? Date.now;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MEDIA_CLEANUP_PAGE_LIMIT) throw invalidReference();

  /** Inside the page receipt. Rows locked by another transaction are skipped,
   * never waited on, and the page asks again on the next grid step. */
  async function claimDue(tx: Tx, epoch: number, reference: ExecutionDispatchReference, dueAt: Date): Promise<Prepared> {
    const started = clock(), now = await databaseNow(tx), claimId = crypto.randomUUID(), claimExpiresAt = new Date(now.getTime() + LEASE_MS);
    const locked = await tx.$queryRaw<MediaCleanupObligation[]>`SELECT * FROM "MediaCleanupObligation" WHERE "completedAt" IS NULL AND "nextAttemptAt" <= (${now}::timestamp)
      AND ("claimId" IS NULL OR "claimExpiresAt" IS NULL OR "claimExpiresAt" <= (${now}::timestamp)) ORDER BY "nextAttemptAt", id LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
    // Holds are read before the claim is written, so a page that runs out of
    // budget claims only the rows it evaluated. The rest stay untouched, and
    // their locks end with this transaction. At least one row always progresses.
    const later: Array<{ id: string; at: Date; code: string }> = [], deletable: Claimed[] = [], rows: MediaCleanupObligation[] = [];
    for (const row of locked) {
      if (rows.length && clock() - started >= MEDIA_CLEANUP_HOLD_BUDGET_MS) break;
      rows.push(row);
      let heldUntil: Date | null, heldCode = "object_retained";
      try {
        validateIntent(row);
        const held = await options.hold(tx, row, now);
        heldUntil = held instanceof Date || held === null ? held : held.until;
        if (held && !(held instanceof Date)) heldCode = held.code;
        if (heldUntil && (!Number.isFinite(heldUntil.getTime()) || heldUntil <= now)) throw new MediaCleanupControlError("cleanup_intent_invalid");
      } catch (error) {
        // One bad row must not stop the batch. It is kept, never deleted.
        const code = error instanceof MediaCleanupControlError ? error.code : "cleanup_hold_failed";
        console.warn(JSON.stringify({ level: "warn", message: "media_cleanup_obligation_parked", obligationId: row.id, failureCode: code }));
        later.push({ id: row.id, at: new Date(now.getTime() + PARKED_REVISIT_MS), code });
        continue;
      }
      if (heldUntil) later.push({ id: row.id, at: heldUntil, code: heldCode });
      else deletable.push({ id: row.id, objectKey: row.objectKey });
    }
    const outOfBudget = rows.length < locked.length;
    if (outOfBudget) console.warn(JSON.stringify({ level: "warn", message: "media_cleanup_hold_budget_reached", evaluated: rows.length, locked: locked.length }));
    if (rows.length) await tx.$executeRaw`UPDATE "MediaCleanupObligation" SET "claimId" = ${claimId}::uuid, "claimExpiresAt" = (${claimExpiresAt}::timestamp),
      "attemptCount" = "attemptCount" + 1, "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = ANY(${rows.map(row => row.id)}::uuid[])`;
    await reschedule(tx, claimId, later);
    const dispatchIds: string[] = [];
    const [left] = await tx.$queryRaw<Array<{ found: boolean }>>`SELECT EXISTS (SELECT 1 FROM "MediaCleanupObligation" WHERE "completedAt" IS NULL AND "nextAttemptAt" <= (${now}::timestamp)
      AND ("claimId" IS NULL OR "claimExpiresAt" IS NULL OR "claimExpiresAt" <= (${now}::timestamp))) AS found`;
    let kind: ExecutionPageOutcome["kind"] = "complete";
    if (left?.found && (outOfBudget || rows.length === limit)) {
      kind = "continue";
      dispatchIds.push((await appendPage(tx, epoch, dueAt, reference.subject.id.slice(-32), reference.generation + 1)).dispatchId);
    } else if (left?.found) {
      dispatchIds.push((await appendPage(tx, epoch, gridAfter(now), SCHEDULED_TAG)).dispatchId);
    } else {
      // The next time any open row can be claimed, this page's own claims
      // included. That page is the claim-expiry recovery for this batch.
      const [next] = await tx.$queryRaw<Array<{ at: Date | null }>>`SELECT LEAST(
        (SELECT MIN("nextAttemptAt") FROM "MediaCleanupObligation" WHERE "completedAt" IS NULL AND "nextAttemptAt" > (${now}::timestamp)),
        (SELECT MIN("claimExpiresAt") FROM "MediaCleanupObligation" WHERE "completedAt" IS NULL AND "nextAttemptAt" <= (${now}::timestamp)
          AND "claimId" IS NOT NULL AND "claimExpiresAt" > (${now}::timestamp))) AS at`;
      if (next?.at) dispatchIds.push((await appendPage(tx, epoch, gridAtOrAfter(next.at), SCHEDULED_TAG)).dispatchId);
    }
    return { outcome: { kind, processed: rows.length, dispatchIds }, claimId, rows: deletable };
  }

  async function run(value: ExecutionDispatchReference): Promise<MediaCleanupPageResult> {
    const parsed = executionDispatchReferenceSchema.safeParse(value);
    if (!parsed.success) throw invalidReference();
    const reference = parsed.data, prepared: { value?: Prepared } = {};
    const page = await options.database.$transaction(async (tx): Promise<MediaCleanupPageResult> => {
      const { epoch } = await readExecutionAdmission(tx), record = await readExecutionDispatch(tx, reference.dispatchId);
      if (!record || JSON.stringify(record.reference) !== JSON.stringify(reference) || reference.kind !== "maintenance" || reference.subject.kind !== "maintenance" ||
        record.wakeKind !== null || record.deadlineKind !== null) throw invalidReference();
      if (epoch !== reference.deploymentEpoch) return { kind: "superseded", processed: 0, deleted: 0, dispatchIds: [] };
      const dueAt = parsePage(reference.subject.id);
      if (reference.inputHash !== await pageHash(epoch, reference.subject.id) || record.dueAt.getTime() !== dueAt.getTime()) throw invalidReference();
      if (dueAt > await databaseNow(tx)) return { kind: "sleep", until: dueAt };
      const outcome = await executeExecutionPage(tx, reference, "maintenance-page", async () => {
        prepared.value = await claimDue(tx, epoch, reference, dueAt);
        return prepared.value.outcome;
      });
      return { kind: outcome.kind, processed: outcome.processed, deleted: 0, dispatchIds: outcome.dispatchIds };
    });
    if (page.kind === "sleep" || page.kind === "superseded") return page;
    // The next page, which recovers these claims when they expire, is durably
    // registered before any DELETE. A replayed receipt deletes nothing; its
    // claims wait for that page.
    if (page.dispatchIds.length) await options.register(page.dispatchIds);
    const claim = prepared.value;
    if (!claim?.rows.length) return page;
    const allowed = await options.database.$transaction(async tx => {
      const { epoch } = await readExecutionAdmission(tx);
      if (epoch !== reference.deploymentEpoch) return [];
      const now = await databaseNow(tx);
      const live = await tx.$queryRaw<Array<{ id: string }>>`SELECT id::text AS id FROM "MediaCleanupObligation" WHERE id = ANY(${claim.rows.map(row => row.id)}::uuid[])
        AND "claimId" = ${claim.claimId}::uuid AND "completedAt" IS NULL AND "claimExpiresAt" > (${new Date(now.getTime() + MEDIA_CLEANUP_HTTP_TIMEOUT_MS)}::timestamp)`;
      const ids = new Set(live.map(row => row.id));
      return claim.rows.filter(row => ids.has(row.id));
    });
    if (!allowed.length) return page;
    let acknowledged: ReadonlySet<string> = new Set();
    try {
      acknowledged = await options.storage.deleteBatch([...new Set(allowed.map(row => row.objectKey))], { signal: AbortSignal.timeout(MEDIA_CLEANUP_HTTP_TIMEOUT_MS) });
    } catch { /* No response, permission errors and aborts all retain intent. */ }
    const settled = await options.database.$transaction(async tx => {
      const { epoch } = await readExecutionAdmission(tx);
      if (epoch !== reference.deploymentEpoch) return { deleted: 0, dispatchIds: [] as string[] };
      // Lock in bytewise key order, as every other cleanup locker does.
      const locked = await tx.$queryRaw<MediaCleanupObligation[]>`SELECT * FROM "MediaCleanupObligation" WHERE id = ANY(${allowed.map(row => row.id)}::uuid[])
        ORDER BY "objectKey" COLLATE "C", origin COLLATE "C", "cleanupClass" COLLATE "C", id FOR UPDATE`;
      const now = await databaseNow(tx);
      const owned = locked.filter(row => row.claimId === claim.claimId && !row.completedAt && row.claimExpiresAt && row.claimExpiresAt > now);
      const done = owned.filter(row => acknowledged.has(row.objectKey)), failed = owned.filter(row => !acknowledged.has(row.objectKey));
      const dispatchIds: string[] = [];
      if (done.length) {
        await tx.$executeRaw`UPDATE "MediaCleanupObligation" SET "completedAt" = (${now}::timestamp), "claimId" = NULL, "claimExpiresAt" = NULL, "failureCode" = NULL,
          "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC' WHERE id = ANY(${done.map(row => row.id)}::uuid[]) AND "claimId" = ${claim.claimId}::uuid AND "completedAt" IS NULL`;
        for (const row of done) if (row.projectId) dispatchIds.push(...await appendProjectPurgeWake(tx, row.projectId, row.id, now));
      }
      if (failed.length) {
        const retries = failed.map(row => ({ id: row.id, at: new Date(now.getTime() + Math.min(5_000 * 2 ** Math.min(row.attemptCount - 1, 20), 21_600_000)), code: "storage_delete_unconfirmed" }));
        await reschedule(tx, claim.claimId, retries);
        dispatchIds.push((await appendPage(tx, epoch, gridAtOrAfter(earliest(retries.map(row => row.at))), SCHEDULED_TAG)).dispatchId);
      }
      return { deleted: done.length, dispatchIds };
    });
    if (settled.dispatchIds.length) await options.register(settled.dispatchIds);
    return { ...page, deleted: settled.deleted };
  }
  return { run };
}
