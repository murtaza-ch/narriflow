import { describe, expect, test } from "bun:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { createExecutorControl } from "./executor-control";
import type { VerifiedExecutionRequest } from "./execution-signature";
import { IngestJobLifecycle, ingestDownloadPercent, type IngestJobLifecycleDependencies } from "./ingest-job-lifecycle";
import { renderGroupExportIdentity } from "./render-group-contract";
import { RenderGroupLifecycle, renderGroupParentProgress, renderGroupParentSettlement, renderGroupProgress, renderRunProgress } from "./render-group-lifecycle";
import { bindServiceTestEnvironment } from "./runtime-test-support";

const NOW = new Date("2026-12-21T12:00:00.000Z");
const LATER = new Date(NOW.getTime() + 60 * 60_000);
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const PROJECT = uuid(1), WORKSPACE = uuid(2), JOB = uuid(3), RUN = uuid(4), GEN = uuid(5), OWNER = uuid(6);

type Row = Record<string, unknown>;
const KEYS: Record<string, (row: Row) => string> = {
  executionInboxReceipt: row => `${row.audience}:${row.deliveryId}`,
  executionAttempt: row => String(row.attemptToken),
  renderGroupVariantOutcome: row => `${row.token}:${row.clipRenderId}`,
  renderGroupMember: row => `${row.groupId}:${row.clipRenderId}`,
};
const keyOf = (table: string, row: Row) => KEYS[table]?.(row) ?? String(row.id);
const OPERATORS = ["in", "gt", "gte", "lt", "lte", "startsWith"];
const comparable = (value: unknown) => value instanceof Date ? value.getTime() : value as number | string;

/** A Prisma where clause over plain rows. Relation filters and OR trees are not
 * modelled: every row here satisfies them. */
function matches(row: Row, where: Row | undefined): boolean {
  for (const [key, expected] of Object.entries(where ?? {})) {
    if (key === "OR" || key === "AND" || key === "NOT") continue;
    const actual = row[key];
    if (expected instanceof Date) { if (!(actual instanceof Date) || actual.getTime() !== expected.getTime()) return false; continue; }
    if (expected && typeof expected === "object") {
      const filter = expected as Row;
      if (!Object.keys(filter).some(name => OPERATORS.includes(name))) {
        // A compound unique key such as `audience_deliveryId`; anything else is a relation filter.
        if (key.includes("_") && !matches(row, filter)) return false;
        continue;
      }
      if (actual === null || actual === undefined) return false;
      const value = comparable(actual);
      if ("in" in filter && !(filter.in as unknown[]).includes(actual)) return false;
      if ("gt" in filter && !(value > comparable(filter.gt))) return false;
      if ("gte" in filter && !(value >= comparable(filter.gte))) return false;
      if ("lt" in filter && !(value < comparable(filter.lt))) return false;
      if ("lte" in filter && !(value <= comparable(filter.lte))) return false;
      if ("startsWith" in filter && !String(actual).startsWith(String(filter.startsWith))) return false;
      continue;
    }
    if ((actual ?? null) !== expected) return false;
  }
  return true;
}

function applyData(row: Row, data: Row): Row {
  const next = { ...row };
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    next[key] = value && typeof value === "object" && "increment" in value ? (row[key] as number) + (value as { increment: number }).increment : value;
  }
  return next;
}

function ordered(rows: Row[], orderBy: unknown): Row[] {
  const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).map(entry => Object.entries(entry as Row)[0] as [string, string]);
  return [...rows].sort((a, b) => {
    for (const [key, direction] of keys) {
      const left = comparable(a[key]), right = comparable(b[key]);
      if (left !== right) return (left < right ? -1 : 1) * (direction === "desc" ? -1 : 1);
    }
    return 0;
  });
}

const tick = () => new Promise(resolve => setImmediate(resolve));

/**
 * One PostgreSQL-shaped store for every read and insert. Read committed: a
 * transaction sees committed rows and its own writes, which commit together.
 * The Project row lock is held from first take to commit. Raw SQL is routed by
 * its text. Every call yields, so concurrent commands interleave.
 */
class Store {
  readonly tables = new Map<string, Map<string, Row>>();
  readonly sql: string[] = [];
  readonly usageLocks: string[] = [];
  private readonly projectLocks = new Map<string, { owner: object; released: Promise<void>; release: () => void }>();
  private nextId = 0x10000;

  insert(table: string, ...rows: Row[]) {
    const map = this.tables.get(table) ?? new Map<string, Row>();
    for (const row of rows) map.set(keyOf(table, row), row);
    this.tables.set(table, map);
  }
  all(table: string): Row[] { return [...(this.tables.get(table)?.values() ?? [])]; }
  get database(): PrismaClient { return this.client(null) as PrismaClient; }

  private async lockProject(owner: object | null, projectId: string) {
    if (!owner) return;
    for (let held = this.projectLocks.get(projectId); held && held.owner !== owner; held = this.projectLocks.get(projectId)) await held.released;
    if (this.projectLocks.has(projectId)) return;
    let release = () => {};
    const released = new Promise<void>(resolve => { release = resolve; });
    this.projectLocks.set(projectId, { owner, released, release });
  }

  private client(overlay: Map<string, Map<string, Row>> | null): unknown {
    const rows = (table: string): Row[] => [...new Map([...(this.tables.get(table) ?? []), ...(overlay?.get(table) ?? [])]).values()];
    const write = (table: string, row: Row) => {
      if (!overlay) return this.insert(table, row);
      const map = overlay.get(table) ?? new Map<string, Row>();
      map.set(keyOf(table, row), row);
      overlay.set(table, map);
    };
    const model = (table: string) => new Proxy({}, { get: (_target, method: string) => async (args: Row = {}) => {
      await tick();
      const found = () => ordered(rows(table).filter(row => matches(row, args.where as Row | undefined)), args.orderBy);
      switch (method) {
        case "findUnique": case "findFirst": return found()[0] ?? null;
        case "findUniqueOrThrow": case "findFirstOrThrow": { const row = found()[0]; if (!row) throw new Error(`${table} not found`); return row; }
        case "findMany": return found();
        case "create": {
          const row = { id: uuid(this.nextId++), ...(args.data as Row) };
          if (table === "workflowEvent" && rows(table).some(other => other.dedupeKey === row.dedupeKey)) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
          write(table, row);
          return row;
        }
        case "update": case "updateMany": {
          const list = found();
          if (method === "update" && !list.length) throw new Error(`${table}.update found no row`);
          if (table === "project") for (const row of list) await this.lockProject(overlay, String(row.id));
          const next = list.map(row => applyData(row, args.data as Row));
          for (const row of next) write(table, row);
          return method === "update" ? next[0] : { count: next.length };
        }
        default: throw new Error(`unexpected ${table}.${method}`);
      }
    } });
    const queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      await tick();
      const sql = strings.join("?").replace(/\s+/g, " ").trim();
      this.sql.push(sql);
      if (/FROM "ExecutionEpoch"/.test(sql)) return [{ epoch: 1 }];
      if (/pg_advisory_xact_lock/.test(sql)) {
        if (String(values[0]).startsWith("processing_usage:")) this.usageLocks.push(sql.includes("_shared") ? "shared" : "exclusive");
        return [{ locked: false }];
      }
      if (/^SELECT clock_timestamp\(\)/.test(sql)) return [{ now: NOW }];
      if (/FROM "ExecutionAttempt" attempt JOIN "ExecutionDispatch"/.test(sql)) {
        const attempt = rows("executionAttempt").find(row => row.attemptToken === values[0]);
        if (!attempt) return [];
        const { dispatch, ...rest } = attempt as Row & { dispatch: Row };
        return [{ ...rest, dispatchKind: dispatch.kind, dispatchSubjectKind: dispatch.subjectKind, dispatchSubjectId: dispatch.subjectId }];
      }
      if (/^SELECT "id" FROM "Project" WHERE "id" = \?::uuid FOR UPDATE$/.test(sql)) {
        await this.lockProject(overlay, String(values[0]));
        return [{ id: values[0] }];
      }
      if (/^UPDATE "Project" SET "workflowEventSeq"/.test(sql)) {
        const projectId = String(values[1]);
        await this.lockProject(overlay, projectId);
        const project = rows("project").find(row => row.id === projectId)!;
        const highest = Math.max(0, ...rows("workflowEvent").filter(event => event.projectId === projectId).map(event => event.seq as number));
        const next = { ...project, workflowEventSeq: Math.max(project.workflowEventSeq as number, highest) + 1 };
        write("project", next);
        return [{ workflowEventSeq: next.workflowEventSeq }];
      }
      if (/^SELECT \(\? ORDER BY event.seq ASC LIMIT 1\) AS "first"/.test(sql)) {
        const projectId = (values[0] as Prisma.Sql).values[0];
        const owed = new Set(rows("executionDispatch").filter(row => row.subjectKind === "workflow_event").map(row => row.subjectId));
        const seqs = rows("workflowEvent").filter(event => event.projectId === projectId && event.progressRequired && !event.progressPublishedAt && owed.has(event.id))
          .map(event => event.seq as number).sort((a, b) => a - b);
        return [{ first: seqs[0] ?? null, last: seqs.at(-1) ?? null }];
      }
      if (/^INSERT INTO "ExecutionDispatch"/.test(sql)) {
        const [id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, wakeKind, deadlineKind, observedDeadlineAt] = values;
        if (rows("executionDispatch").some(row => row.deliveryKey === deliveryKey)) return [];
        const row = { id, kind, subjectKind, subjectId, generation, deploymentEpoch, inputHash, deliveryKey, dueAt, nextDeliveryAt: NOW, wakeKind, deadlineKind,
          observedDeadlineAt, deliveryAttempts: 0, acknowledgedAt: null, destinationId: null, deadLetteredAt: null, errorCode: null };
        write("executionDispatch", row);
        return [row];
      }
      if (/^SELECT \* FROM "ExecutionDispatch" WHERE "deliveryKey"/.test(sql)) return rows("executionDispatch").filter(row => row.deliveryKey === values[0]);
      if (/^SELECT id, "editorRevision" FROM "Clip"/.test(sql)) return rows("clip").filter(row => row.id === values[0]).map(row => ({ id: row.id, editorRevision: row.editorRevision }));
      if (/FOR (UPDATE|SHARE)$/.test(sql)) return [];
      throw new Error(`unexpected SQL: ${sql}`);
    };
    return new Proxy({}, { get: (_target, name: string) => {
      if (name === "then") return undefined;
      if (name === "$queryRaw") return queryRaw;
      if (name === "$transaction") return async (operation: (tx: unknown) => Promise<unknown>) => {
        const local = new Map<string, Map<string, Row>>();
        try {
          const result = await operation(this.client(local));
          for (const [table, changes] of local) this.insert(table, ...changes.values());
          return result;
        } finally {
          for (const [projectId, held] of this.projectLocks) if (held.owner === local) { this.projectLocks.delete(projectId); held.release(); }
        }
      };
      return model(name);
    } });
  }
}

function verified(deliveryId: string = crypto.randomUUID()) {
  return { requestHash: deliveryId.replaceAll("-", "").padEnd(64, "0"), metadata: { audience: "executor-control", deliveryId, keyId: "key" } } as unknown as VerifiedExecutionRequest;
}

/** The wakes control hands over, split by whether it waits for them. */
function wakeLog(failBackground = false) {
  const awaited: string[][] = [], background: string[][] = [];
  const deliverWakes = async (ids: readonly string[], mode?: "background") => {
    (mode === "background" ? background : awaited).push([...ids]);
    if (mode === "background" && failBackground) throw new Error("progress_destination_unavailable");
  };
  return { awaited, background, deliverWakes };
}

const dispatches = (store: Store, subjectKind: string) => store.all("executionDispatch").filter(row => row.subjectKind === subjectKind);

describe("ingest progress through executor control", () => {
  const TOKEN = uuid(10);
  const reference = { dispatchId: uuid(11), deploymentEpoch: 1, kind: "modal_execution", subject: { kind: "ingest_job", id: JOB }, generation: 1, inputHash: "a".repeat(64) } as ExecutionDispatchReference;
  const fence = { reference, attemptToken: TOKEN, owner: OWNER };
  function world(input: { jobType?: string; started?: boolean } = {}) {
    const store = new Store();
    store.insert("executionEpoch", { id: 1, epoch: 1 });
    store.insert("project", { id: PROJECT, workspaceId: WORKSPACE, sourceRevision: 1, workflowEventSeq: 0, expiresAt: null, purgeStartedAt: null, workspace: { status: "active" } });
    store.insert("ingestJob", { id: JOB, projectId: PROJECT, jobType: input.jobType ?? "link_import", status: "running", claimId: TOKEN, executorOwner: OWNER,
      claimExpiresAt: LATER, operationDeadlineAt: LATER, generation: 1, deploymentEpoch: 1, sourceRevision: 1, startedAt: input.started ? NOW : null, attemptCount: 0,
      project: { workspaceId: WORKSPACE } });
    store.insert("executionAttempt", { attemptToken: TOKEN, dispatchId: reference.dispatchId, deploymentEpoch: 1, generation: 1, inputHash: reference.inputHash,
      dispatch: { kind: reference.kind, subjectKind: "ingest_job", subjectId: JOB }, status: input.started ? "running" : "admitted", revokedAt: null, owner: OWNER,
      leaseExpiresAt: LATER, operationDeadlineAt: LATER, processStartedAt: input.started ? NOW : null, functionName: "fetch_source", failureCode: null });
    return store;
  }
  const control = (store: Store, wakes = wakeLog()) => createExecutorControl({ database: store.database, subjectKind: "ingest_job",
    domain: new IngestJobLifecycle({ now: () => NOW } as unknown as IngestJobLifecycleDependencies), deliverWakes: wakes.deliverWakes });
  const events = (store: Store) => ordered(store.all("workflowEvent"), { seq: "asc" }).map(event => [event.stage, event.progress]);
  function downloading(store: Store, progress: number, published = true) {
    store.insert("workflowEvent", { id: uuid(20), projectId: PROJECT, workflowRunId: null, ingestJobId: JOB, seq: 1, stage: "ingest_downloading", status: "running",
      progress, dedupeKey: `ingest:${JOB}:${TOKEN}:downloading`, progressRequired: true, progressPublishedAt: published ? NOW : null });
    store.insert("project", { ...store.all("project")[0]!, workflowEventSeq: 1 });
  }

  test("maps the downloaded share into the downloading band", () => {
    expect([0, 10, 50, 100, 140, Number.NaN].map(ingestDownloadPercent)).toEqual([10, 16, 40, 70, 70, 10]);
  });

  test("a start commits its phase event and answers started though that event's delivery fails", bindServiceTestEnvironment(async () => {
    for (const [jobType, expected] of [["link_import", ["ingest_downloading", 10]], ["upload_finalize", ["ingest_normalizing", 75]]] as const) {
      const store = world({ jobType }), wakes = wakeLog(true), request = verified();
      await expect(control(store, wakes).execute({ command: { action: "process-start", fence }, verifiedRequest: request })).resolves.toEqual({ disposition: "started" });
      expect(events(store)).toEqual([[...expected]]);
      const receipts = store.all("executionInboxReceipt");
      expect(receipts).toHaveLength(1);
      // The receipt owes one event obligation and its drain, handed over without waiting.
      expect([dispatches(store, "workflow_event").length, dispatches(store, "maintenance").length]).toEqual([1, 1]);
      expect(receipts[0]!.wakeDispatchIds).toEqual(dispatches(store, "maintenance").map(row => row.id));
      expect(wakes.awaited).toEqual([]);
      expect(wakes.background).toEqual([receipts[0]!.wakeDispatchIds as string[]]);
      // An exact replay answers from its receipt and again does not wait for the drain.
      await expect(control(store, wakes).execute({ command: { action: "process-start", fence }, verifiedRequest: request })).resolves.toEqual({ disposition: "started" });
      expect(store.all("executionInboxReceipt")).toHaveLength(1);
      expect(events(store)).toHaveLength(1);
      expect(store.all("executionDispatch")).toHaveLength(2);
      expect(wakes.awaited).toEqual([]);
      expect(wakes.background).toEqual([receipts[0]!.wakeDispatchIds as string[], receipts[0]!.wakeDispatchIds as string[]]);
    }
  }));

  test("an accepted report writes one event and answers without its delivery; a repeat and a replay write nothing more", bindServiceTestEnvironment(async () => {
    const store = world({ started: true }), wakes = wakeLog(true), accept = verified();
    downloading(store, 10);
    const command = { action: "progress", fence, phase: "downloading", progress: 50 };
    await expect(control(store, wakes).execute({ command, verifiedRequest: accept })).resolves.toEqual({ disposition: "progress_recorded" });
    expect(events(store)).toEqual([["ingest_downloading", 10], ["ingest_downloading", 40]]);
    expect(ordered(store.all("workflowEvent"), { seq: "asc" })[1]).toMatchObject({ seq: 2, dedupeKey: `ingest:${JOB}:${TOKEN}:downloading:40` });
    expect([store.all("executionInboxReceipt").length, dispatches(store, "workflow_event").length, dispatches(store, "maintenance").length]).toEqual([1, 1, 1]);
    // A report changes no usage, so it holds the Workspace usage lock shared.
    expect(store.usageLocks).toEqual(["shared"]);
    // The same percent as a new delivery: its receipt and nothing else.
    await expect(control(store, wakes).execute({ command, verifiedRequest: verified() })).resolves.toEqual({ disposition: "progress_recorded" });
    expect([store.all("executionInboxReceipt").length, store.all("executionDispatch").length, events(store).length]).toEqual([2, 2, 2]);
    // The first delivery again: its receipt answers with no domain work.
    await expect(control(store, wakes).execute({ command, verifiedRequest: accept })).resolves.toEqual({ disposition: "progress_recorded" });
    expect([store.all("executionInboxReceipt").length, store.all("executionDispatch").length, events(store).length]).toEqual([2, 2, 2]);
    expect(store.usageLocks).toEqual(["shared", "shared"]);
    expect(wakes.awaited).toEqual([]);
    expect(wakes.background.map(ids => ids.length)).toEqual([1, 1]);
  }));

  test("a phase change names the Project for viewers to re-read; a download percent names nothing", bindServiceTestEnvironment(async () => {
    const changes = (store: Store) => ordered(store.all("workflowEvent"), { seq: "asc" }).map(event => (event.payload as { changes?: unknown } | undefined)?.changes);
    const started = world();
    await control(started).execute({ command: { action: "process-start", fence }, verifiedRequest: verified() });
    expect(changes(started)).toEqual([[{ kind: "project" }]]);
    const reporting = world({ started: true });
    downloading(reporting, 10);
    await control(reporting).execute({ command: { action: "progress", fence, phase: "downloading", progress: 50 }, verifiedRequest: verified() });
    expect(changes(reporting)[1]).toBeUndefined();
  }));

  test("another phase or a report after the download ended writes only its receipt", bindServiceTestEnvironment(async () => {
    for (const [stage, progress, phase] of [["ingest_downloading", 10, "encoding"], ["ingest_normalizing", 75, "downloading"]] as const) {
      const store = world({ started: true });
      downloading(store, progress);
      store.insert("workflowEvent", { ...store.all("workflowEvent")[0]!, stage });
      await control(store).execute({ command: { action: "progress", fence, phase, progress: 50 }, verifiedRequest: verified() });
      expect([store.all("executionInboxReceipt").length, store.all("executionDispatch").length, events(store).length]).toEqual([1, 0, 1]);
    }
  }));

  test("a report from another owner is refused and records nothing", bindServiceTestEnvironment(async () => {
    const store = world({ started: true });
    downloading(store, 10);
    await expect(control(store).execute({ command: { action: "progress", fence: { ...fence, owner: uuid(99) }, phase: "downloading", progress: 50 }, verifiedRequest: verified() }))
      .rejects.toMatchObject({ code: "authority_lost" });
    expect([store.all("executionInboxReceipt").length, store.all("executionDispatch").length, events(store).length]).toEqual([0, 0, 1]);
  }));
});

describe("render progress through executor control", () => {
  const identity = (clipId: string) => renderGroupExportIdentity({ clipId, exportId: null, editorRevision: 3, resolution: "1080p", watermark: false });
  /** A run of one-clip groups. Each running group has its own live attempt. */
  function world(groups: Array<{ members: string[]; status?: string; chargedAttemptCount?: number }>) {
    const store = new Store();
    store.insert("executionEpoch", { id: 1, epoch: 1 });
    store.insert("project", { id: PROJECT, workspaceId: WORKSPACE, sourceRevision: 1, sourceStorageKey: "source", expiresAt: null, purgeStartedAt: null, workflowEventSeq: 0, workspace: { status: "active" } });
    store.insert("workflowRun", { id: RUN, projectId: PROJECT, stage: "clip_rendering", status: "waiting", progress: 0, renderWorkSetGeneration: GEN, renderWorkSetFrozenAt: NOW,
      deploymentEpoch: 1, requestedCount: groups.reduce((sum, group) => sum + group.members.length, 0) });
    const fences = groups.map((group, at) => {
      const id = uuid(0x100 + at), clipId = uuid(0x200 + at), token = uuid(0x300 + at), status = group.status ?? "running";
      store.insert("clip", { id: clipId, projectId: PROJECT, editorRevision: 3 });
      store.insert("renderGroup", { id, workflowRunId: RUN, workSetGeneration: GEN, clipId, exportIdentity: identity(clipId), status, attemptToken: status === "running" ? token : null,
        attemptProgress: null, leaseOwner: status === "running" ? OWNER : null, leaseExpiresAt: status === "running" ? LATER : null, operationDeadlineAt: null, deploymentEpoch: 1,
        generation: 1, chargedAttemptCount: group.chargedAttemptCount ?? 1, preparationId: null, nextAttemptAt: null, settledAt: status === "running" ? null : NOW,
        workflowRun: { projectId: PROJECT, project: { workspaceId: WORKSPACE, sourceRevision: 1 } }, preparation: null });
      group.members.forEach((memberStatus, index) => {
        const renderId = uuid(0x1000 + at * 16 + index);
        store.insert("renderGroupMember", { groupId: id, clipRenderId: renderId, invalidatedAt: null });
        store.insert("clipRender", { id: renderId, clipId, workflowRunId: RUN, resolution: "1080p", editorRevision: null, clip: { editorRevision: 3 }, exportVariantId: null,
          exportVariant: null, aspectRatio: "ratio_9_16", status: memberStatus, failureDisposition: memberStatus === "failed" ? "permanent" : null });
      });
      const reference = { dispatchId: uuid(0x400 + at), deploymentEpoch: 1, kind: "modal_execution", subject: { kind: "render_group", id }, generation: 1, inputHash: "b".repeat(64) } as ExecutionDispatchReference;
      store.insert("executionAttempt", { attemptToken: token, dispatchId: reference.dispatchId, deploymentEpoch: 1, generation: 1, inputHash: reference.inputHash,
        dispatch: { kind: reference.kind, subjectKind: "render_group", subjectId: id }, status: "running", revokedAt: null, owner: OWNER, leaseExpiresAt: LATER,
        operationDeadlineAt: LATER, processStartedAt: NOW, functionName: "render_group", failureCode: null });
      return { reference, attemptToken: token, owner: OWNER };
    });
    return { store, fences };
  }
  const report = (store: Store, fence: unknown, progress: number, request = verified(), wakes = wakeLog()) =>
    createExecutorControl({ database: store.database, subjectKind: "render_group", domain: new RenderGroupLifecycle({ prisma: store.database, maxAdmittedGroups: 1 }), deliverWakes: wakes.deliverWakes })
      .execute({ command: { action: "progress", fence, phase: "encoding", progress }, verifiedRequest: request });
  const published = (store: Store) => ordered(store.all("workflowEvent"), { seq: "asc" }).map(event => event.progress);
  const shares = (store: Store) => ordered(store.all("renderGroup"), { id: "asc" }).map(group => group.attemptProgress);

  test("two one-member groups reporting 50 at once publish 23, then 45, each once", bindServiceTestEnvironment(async () => {
    const { store, fences } = world([{ members: ["rendering"] }, { members: ["rendering"] }]);
    await Promise.all(fences.map(fence => report(store, fence, 50)));
    expect(published(store)).toEqual([23, 45]);
    expect(ordered(store.all("workflowEvent"), { seq: "asc" }).map(event => event.seq)).toEqual([1, 2]);
    expect([dispatches(store, "workflow_event").length, dispatches(store, "maintenance").length, store.all("executionInboxReceipt").length]).toEqual([2, 2, 2]);
    expect(shares(store)).toEqual([0.5, 0.5]);
  }));

  test("twenty groups each reporting 10% move the run to 9", bindServiceTestEnvironment(async () => {
    const { store, fences } = world(Array.from({ length: 20 }, () => ({ members: ["rendering"] })));
    for (const fence of fences) await report(store, fence, 10);
    expect(published(store).at(-1)).toBe(9);
    // Each report persisted its share, though most moved no whole percent and appended nothing.
    expect(shares(store).every(share => share === 0.1)).toBe(true);
    expect(published(store)).toEqual([...new Set(published(store))]);
    expect(published(store).length).toBeLessThan(20);
  }));

  test("a partial retry counts its settled variant once and the share of the one it renders", bindServiceTestEnvironment(async () => {
    const { store, fences } = world([{ members: ["completed", "rendering"], chargedAttemptCount: 2 }]);
    await report(store, fences[0], 50);
    expect(published(store)).toEqual([68]);
  }));

  test("a live final attempt at 10% is in flight, not failed", bindServiceTestEnvironment(async () => {
    const { store, fences } = world([{ members: ["rendering"], chargedAttemptCount: 3 }]);
    await report(store, fences[0], 10);
    expect(published(store)).toEqual([9]);
  }));

  test("a repeated or lower share writes nothing; a replay answers from its receipt", bindServiceTestEnvironment(async () => {
    const { store, fences } = world([{ members: ["rendering"] }]);
    const first = verified(), wakes = wakeLog(true);
    for (const [progress, request] of [[50, first], [50, verified()], [30, verified()], [50, first]] as const) {
      await expect(report(store, fences[0], progress, request, wakes)).resolves.toEqual({ disposition: "progress_recorded" });
    }
    expect(published(store)).toEqual([45]);
    expect(shares(store)).toEqual([0.5]);
    expect([store.all("executionInboxReceipt").length, dispatches(store, "workflow_event").length, dispatches(store, "maintenance").length]).toEqual([3, 1, 1]);
    expect(wakes.awaited).toEqual([]);
    expect(wakes.background.map(ids => ids.length)).toEqual([1, 1]);
    // Only the advancing report took the Project row.
    expect(store.sql.filter(sql => sql.startsWith(`SELECT "id" FROM "Project"`))).toHaveLength(1);
  }));

  test("a report from another owner is refused and records nothing", bindServiceTestEnvironment(async () => {
    const { store, fences } = world([{ members: ["rendering"] }]);
    await expect(report(store, { ...fences[0]!, owner: uuid(99) }, 50)).rejects.toMatchObject({ code: "authority_lost" });
    expect([store.all("executionInboxReceipt").length, store.all("workflowEvent").length, shares(store)[0]]).toEqual([0, 0, null]);
  }));

  test("an export's report moves its own percent, beside a clip the run also renders", bindServiceTestEnvironment(async () => {
    const { store, fences } = world([{ members: ["rendering"] }, { members: ["rendering"] }]);
    const exportId = uuid(0x900), group = ordered(store.all("renderGroup"), { id: "asc" })[0]!, clipId = group.clipId as string;
    store.insert("clipExport", { id: exportId, status: "rendering", progress: 5 });
    store.insert("renderGroup", { ...group, exportIdentity: renderGroupExportIdentity({ clipId, exportId, editorRevision: 3, resolution: "1080p", watermark: false }) });
    store.insert("clipRender", { ...store.all("clipRender").find(row => row.clipId === clipId)!, exportVariantId: uuid(0x901), exportVariant: { exportId, watermark: false } });
    await report(store, fences[0], 60);
    expect(store.all("clipExport")[0]!.progress).toBe(54);
    const [event] = store.all("workflowEvent");
    expect(event!.payload).toMatchObject({ progress: 27, changes: [{ kind: "export", id: exportId, clipId, status: "rendering" }] });
    // The export's row before the Project's, as every render outcome takes them.
    const locks = store.sql.filter(sql => sql.startsWith(`SELECT "id" FROM "ClipExport"`) || sql.startsWith(`SELECT "id" FROM "Project"`));
    expect(locks[0]).toContain('"ClipExport"');
    // The clip's own render names no export.
    await report(store, fences[1], 60);
    expect(store.all("clipExport")[0]!.progress).toBe(54);
    expect((ordered(store.all("workflowEvent"), { seq: "asc" }).at(-1)!.payload as { changes?: unknown }).changes).toBeUndefined();
  }));

  test("a sibling that settles after the other group's last report keeps that group's share in the parent wake", bindServiceTestEnvironment(async () => {
    const { store, fences } = world([{ members: ["rendering"] }, { members: ["rendering"] }]);
    await report(store, fences[1], 50);
    expect(published(store)).toEqual([23]);
    // The first group completes; the second sends nothing more.
    store.insert("clipRender", { ...store.all("clipRender")[0]!, status: "completed" });
    store.insert("renderGroup", { ...ordered(store.all("renderGroup"), { id: "asc" })[0]!, status: "completed", attemptToken: null, attemptProgress: null, settledAt: NOW });
    expect(await renderGroupParentProgress(store.database, RUN)).toEqual({ requested: 2, succeeded: 1, failed: 0, superseded: 0, progress: 68 });
    expect((await store.database.$transaction(tx => renderGroupParentSettlement(tx, RUN))).progress).toBe(68);
  }));
});

describe("render progress arithmetic", () => {
  const members = (...statuses: string[]) => statuses.map(status => ({ status: status as "rendering", failureDisposition: status === "failed" ? "permanent" as const : null }));
  test("an attempt's share covers the outputs it settled and those it still renders", () => {
    // Four assigned, two settled in this attempt, 75% encoded: three of four are done.
    const group = renderGroupProgress({ status: "running", attemptProgress: 0.75 }, members("completed", "completed", "rendering", "rendering"), 2);
    expect(group).toEqual({ requested: 4, settled: 2, inFlight: 1 });
    expect(renderRunProgress([group])).toBe(68);
    // A settled group counts whole; a queued retry counts only what it settled.
    expect(renderGroupProgress({ status: "partial", attemptProgress: null }, members("completed", "failed"), 0)).toEqual({ requested: 2, settled: 2, inFlight: 0 });
    expect(renderGroupProgress({ status: "queued", attemptProgress: 0.9 }, members("completed", "rendering"), 0)).toEqual({ requested: 2, settled: 1, inFlight: 0 });
    expect(renderRunProgress([{ requested: 1, settled: 1, inFlight: 0 }])).toBe(90);
  });
});
