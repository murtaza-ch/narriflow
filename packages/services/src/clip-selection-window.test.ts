import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as executionClock from "./execution-clock";
import * as executionDispatch from "./execution-dispatch";
import * as executionObjectCleanup from "./execution-object-cleanup";
import { DATABASE_CLIENT_WAIT_MS } from "@narriflow/db/client";
import { CLIP_SELECTION_ROLE_BUDGET, CLIP_SELECTION_STORAGE_REQUEST_MS, clipSelectionMembership, clipSelectionPhase, clipSelectionWindowResultKey, createClipSelectionLifecycle, editorProposerIndex, isEditorSlot, lockClipSelectionParent,
  lockClipSelectionWindow, passOf, planWindowOf, providerBudget, retriesAfter, selectionParentDueAt, startBudget } from "./clip-selection-window";

const row = (windowIndex: number, windowCount: number, status = "completed") => ({ windowIndex, windowCount, status, selectionHash: "a".repeat(64),
  inputStorageKey: "input", inputEtag: '"e"', inputChecksumSha256: "b".repeat(64), inputByteLength: 10n });
const proposers = (count: number, status = "completed") => Array.from({ length: count }, (_, index) => row(index, count, status));
const phase = (rows: ReturnType<typeof row>[]) => clipSelectionPhase(clipSelectionMembership(rows));

describe("membership", () => {
  test("the editor over proposer slot s holds slot windowCount + s", () => {
    expect(isEditorSlot(row(2, 3))).toBe(false);
    for (const slot of [3, 4, 5]) expect(isEditorSlot(row(slot, 3))).toBe(true);
    expect([3, 4, 5].map(slot => editorProposerIndex(row(slot, 3)))).toEqual([0, 1, 2]);
  });

  test("proposer slots are pass-major: pass p over plan window i holds p × W + i", () => {
    // Three plan windows, five passes: 15 proposer slots.
    expect(Array.from({ length: 15 }, (_, slot) => [passOf(slot, 3), planWindowOf(slot, 3)])).toEqual([0, 1, 2, 3, 4].flatMap(pass => [0, 1, 2].map(window => [pass, window])));
    expect(editorProposerIndex(row(15 + 7, 15))).toBe(7);
  });

  test("accepts caption-only's one row and 5, 15 or 30 proposers with no editors, or with up to one editor per proposer, in any read order", () => {
    for (const count of [1, 5, 15, 30]) {
      const windows = proposers(count), editors = Array.from({ length: count }, (_, index) => row(count + index, count, "queued"));
      expect(clipSelectionMembership(windows)).toEqual({ proposers: windows, editors: [] });
      const read = [...[...editors].reverse(), ...[...windows].reverse()];
      expect(clipSelectionMembership(read)).toEqual({ proposers: windows, editors });
      expect(read[0]).toBe(editors.at(-1)!);
      // A window that returned no candidate has no editor, so slots can be missing.
      const sparse = editors.filter((_, index) => index % 2 === 0);
      expect(clipSelectionMembership([...sparse, ...windows])).toEqual({ proposers: windows, editors: sparse });
    }
  });

  test("rejects an incomplete or mixed set", () => {
    const sets = {
      empty: [],
      short: proposers(3).slice(0, 2),
      gap: [row(0, 3), row(2, 3), row(4, 3)],
      "duplicate slot": [row(0, 3), row(1, 3), row(1, 3)],
      "two editors in one slot": [...proposers(2), row(2, 2), row(2, 2)],
      "editor past the last slot": [...proposers(2), row(4, 2, "queued")],
      "seven editors for six proposers": [...proposers(6), ...Array.from({ length: 6 }, (_, index) => row(6 + index, 6)), row(12, 6)],
      "editor beside a running proposer": [row(0, 2), row(1, 2, "running"), row(2, 2, "queued")],
      "editor beside a queued proposer it does not read": [row(0, 2), row(1, 2, "queued"), row(2, 2, "queued")],
      "editor over a failed proposer": [row(0, 2), row(1, 2, "failed"), row(3, 2, "queued")],
      "editor over a cancelled proposer": [row(0, 2), row(1, 2, "cancelled"), row(3, 2, "queued")],
      "editor with no proposers": [row(0, 0, "queued")],
      "31 proposers": proposers(31),
    };
    for (const [name, rows] of Object.entries(sets)) expect(() => clipSelectionMembership(rows), name).toThrow("Selection membership is incomplete");
    // A failed proposer may sit beside editors, never under one.
    expect(clipSelectionMembership([row(0, 2), row(1, 2, "failed"), row(2, 2, "queued")]).editors).toHaveLength(1);
  });

  test("rejects a row from another capsule, proposer or editor", () => {
    const others = [{ selectionHash: "c".repeat(64) }, { windowCount: 3 }, { inputStorageKey: "other" }, { inputEtag: '"f"' }, { inputChecksumSha256: "c".repeat(64) }, { inputByteLength: 11n }];
    for (const other of others) {
      expect(() => clipSelectionMembership([row(0, 2), { ...row(1, 2), ...other }]), JSON.stringify(Object.keys(other))).toThrow("incomplete");
      expect(() => clipSelectionMembership([...proposers(2), { ...row(2, 2), ...other }]), JSON.stringify(Object.keys(other))).toThrow("incomplete");
      expect(() => clipSelectionMembership([...proposers(2), row(2, 2), { ...row(3, 2), ...other }]), JSON.stringify(Object.keys(other))).toThrow("incomplete");
    }
  });
});

describe("phase", () => {
  test("follows the rows from proposing to edited", () => {
    expect(phase([row(0, 2), row(1, 2, "queued")])).toBe("proposing");
    expect(phase([row(0, 2, "running"), row(1, 2)])).toBe("proposing");
    expect(phase(proposers(2))).toBe("needs_editor");
    expect(phase([...proposers(2), row(2, 2, "queued")])).toBe("editing");
    expect(phase([...proposers(2), row(2, 2, "running")])).toBe("editing");
    expect(phase([...proposers(2), row(2, 2)])).toBe("edited");
  });

  test("is editing while any of 1 to 6 editors is unfinished, and edited when every one completed", () => {
    for (let count = 1; count <= 6; count++) {
      const editors = (statuses: string[]) => statuses.map((status, index) => row(count + index, count, status));
      const done = Array<string>(count).fill("completed");
      expect(phase([...proposers(count), ...editors(done)])).toBe("edited");
      for (const status of ["queued", "running"]) for (let index = 0; index < count; index++) {
        expect(phase([...proposers(count), ...editors(done.map((value, at) => at === index ? status : value))])).toBe("editing");
      }
    }
    // Only windows 0 and 2 had candidates.
    expect(phase([...proposers(3), row(3, 3), row(5, 3)])).toBe("edited");
    expect(phase([...proposers(3), row(3, 3), row(5, 3, "running")])).toBe("editing");
  });

  test("a cancelled proposer or a cancelled editor fails the run whatever else is running", () => {
    for (const other of ["queued", "running", "completed", "failed"]) expect(phase([row(0, 2, other), row(1, 2, "cancelled")])).toBe("failed");
    expect(phase([...proposers(2), row(2, 2, "cancelled")])).toBe("failed");
    expect(phase([...proposers(2), row(2, 2), row(3, 2, "cancelled")])).toBe("failed");
    expect(phase([...proposers(2), row(2, 2, "running"), row(3, 2, "cancelled")])).toBe("failed");
    expect(phase([...proposers(2), row(2, 2, "failed"), row(3, 2, "cancelled")])).toBe("failed");
  });

  test("a failed proposer loses only its own row: the run waits for the others, and fails only when none completed", () => {
    for (const other of ["queued", "running"]) expect(phase([row(0, 5, other), row(1, 5, "failed"), row(2, 5), row(3, 5), row(4, 5)])).toBe("proposing");
    // One failed proposer of five: the others go to their editors.
    expect(phase([row(0, 5), row(1, 5, "failed"), row(2, 5), row(3, 5), row(4, 5)])).toBe("needs_editor");
    expect(phase([row(0, 5), row(1, 5, "failed"), row(2, 5), row(3, 5), row(4, 5), row(5, 5, "queued")])).toBe("editing");
    expect(phase([row(0, 5), row(1, 5, "failed"), row(2, 5), row(3, 5), row(4, 5), row(5, 5)])).toBe("edited");
    expect(phase(proposers(5, "failed"))).toBe("failed");
  });

  test("a failed editor loses only its window: the run waits for the others and is edited when one completed", () => {
    for (const other of ["queued", "running"]) expect(phase([...proposers(2), row(2, 2, "failed"), row(3, 2, other)])).toBe("editing");
    expect(phase([...proposers(2), row(2, 2, "failed"), row(3, 2)])).toBe("edited");
    expect(phase([...proposers(3), row(3, 3), row(4, 3, "failed"), row(5, 3, "failed")])).toBe("edited");
  });

  test("the run fails when every editor failed", () => {
    expect(phase([...proposers(1), row(1, 1, "failed")])).toBe("failed");
    expect(phase([...proposers(3), row(3, 3, "failed"), row(5, 3, "failed")])).toBe("failed");
  });
});

const now = new Date("2026-01-01T00:00:00Z");
const after = (ms: number) => new Date(now.getTime() + ms);

describe("the editor budget", () => {
  const { editor } = CLIP_SELECTION_ROLE_BUDGET;

  test("a 240 s lease holds a 150 s call, the settlement reserve and a slow start reply", () => {
    expect(editor).toMatchObject({ leaseMs: 240_000, providerMs: 150_000, settlementReserveMs: 60_000, minProviderMs: 60_000, minRemainingAtStartMs: 130_000, maxAttempts: 2 });
    // Ten seconds of slack, so an attempt that just passes `start` still has its smallest useful call.
    expect(editor.leaseMs).toBeGreaterThanOrEqual(editor.providerMs + editor.settlementReserveMs + 10_000);
    expect(editor.minRemainingAtStartMs).toBe(editor.minProviderMs + editor.settlementReserveMs + 10_000);
  });

  test("each role's settlement reserve covers a Database Slot wait and every storage request of the result write", () => {
    for (const role of [CLIP_SELECTION_ROLE_BUDGET.proposer, editor]) {
      expect(role.settlementReserveMs).toBeGreaterThanOrEqual(DATABASE_CLIENT_WAIT_MS.request + 3 * CLIP_SELECTION_STORAGE_REQUEST_MS + 5_000);
      expect(role.leaseMs).toBeGreaterThanOrEqual(role.providerMs + role.settlementReserveMs + 10_000);
      // A start that cannot leave the smallest call its reserve is refused before it counts an attempt.
      expect(role.minRemainingAtStartMs).toBe(role.minProviderMs + role.settlementReserveMs + 10_000);
    }
  });

  test("the deadline bounds queue plus execution from creation, and still covers a capacity wait and a lease per attempt", () => {
    const { proposer } = CLIP_SELECTION_ROLE_BUDGET;
    expect(proposer.operationMs).toBe(3_600_000);
    expect(editor.operationMs).toBe(1_800_000);
    expect(proposer.operationMs).toBeGreaterThanOrEqual(proposer.maxAttempts * 2 * proposer.leaseMs);
    expect(editor.operationMs).toBeGreaterThanOrEqual(editor.maxAttempts * 2 * editor.leaseMs);
  });
});

describe("startBudget", () => {
  const minRemainingMs = CLIP_SELECTION_ROLE_BUDGET.editor.minRemainingAtStartMs;

  test("refuses one millisecond short of the minimum and starts at it", () => {
    const times = { now, leaseExpiresAt: after(129_999), operationDeadlineAt: after(960_000) };
    expect(startBudget({ ...times, minRemainingMs })).toEqual({ kind: "insufficient_time", ...times });
    expect(startBudget({ ...times, leaseExpiresAt: after(130_000), minRemainingMs })).toEqual({ kind: "start" });
  });

  test("measures the nearer of lease and deadline", () => {
    expect(startBudget({ now, leaseExpiresAt: after(240_000), operationDeadlineAt: after(129_999), minRemainingMs }).kind).toBe("insufficient_time");
    expect(startBudget({ now, leaseExpiresAt: after(240_000), operationDeadlineAt: after(130_000), minRemainingMs }).kind).toBe("start");
  });
});

describe("providerBudget", () => {
  const budget = (leaseMs: number, options: { deadlineMs?: number; elapsedMs?: number; role?: "proposer" | "editor" } = {}) =>
    providerBudget({ startedNow: now, leaseExpiresAt: after(leaseMs), operationDeadlineAt: after(options.deadlineMs ?? 960_000), elapsedMs: options.elapsedMs ?? 0, role: options.role ?? "editor" });

  test("keeps the editor's settlement reserve and caps its call", () => {
    expect(budget(240_000)).toEqual({ kind: "send", abortMs: 150_000 });
    expect(budget(200_000)).toEqual({ kind: "send", abortMs: 140_000 });
    expect(budget(240_000, { deadlineMs: 180_000 })).toEqual({ kind: "send", abortMs: 120_000 });
  });

  test("subtracts the elapsed time one for one", () => {
    expect(budget(240_000, { elapsedMs: 30_000 })).toEqual({ kind: "send", abortMs: 150_000 });
    expect(budget(240_000, { elapsedMs: 40_000 })).toEqual({ kind: "send", abortMs: 140_000 });
    expect(budget(240_000, { elapsedMs: 120_000 })).toEqual({ kind: "send", abortMs: 60_000 });
    expect(budget(240_000, { elapsedMs: 120_001 })).toEqual({ kind: "too_late", limit: "lease" });
  });

  test("sends nothing under the smallest useful budget and names the nearer limit", () => {
    expect(budget(120_000)).toEqual({ kind: "send", abortMs: 60_000 });
    expect(budget(119_999)).toEqual({ kind: "too_late", limit: "lease" });
    expect(budget(240_000, { deadlineMs: 119_999 })).toEqual({ kind: "too_late", limit: "deadline" });
    // admit caps a lease at the deadline, so a tie is the deadline binding.
    expect(budget(119_999, { deadlineMs: 119_999 })).toEqual({ kind: "too_late", limit: "deadline" });
  });

  test("gives the proposer a 40 s settlement reserve and a 150 s cap inside its 200 s lease", () => {
    expect(CLIP_SELECTION_ROLE_BUDGET.proposer).toMatchObject({ leaseMs: 200_000, providerMs: 150_000, settlementReserveMs: 40_000, minRemainingAtStartMs: 50_001 });
    expect(budget(200_000, { role: "proposer" })).toEqual({ kind: "send", abortMs: 150_000 });
    expect(budget(120_000, { role: "proposer" })).toEqual({ kind: "send", abortMs: 80_000 });
    expect(budget(100_000, { role: "proposer", elapsedMs: 20_000 })).toEqual({ kind: "send", abortMs: 40_000 });
    expect(budget(40_001, { role: "proposer" })).toEqual({ kind: "send", abortMs: 1 });
    expect(budget(40_000, { role: "proposer" })).toEqual({ kind: "too_late", limit: "lease" });
  });
});

describe("the attempt rule", () => {
  const now = new Date("2026-12-11T00:00:00Z"), operationDeadlineAt = new Date(now.getTime() + 960_000);
  const dueTimes = [now, new Date(now.getTime() + 30_000), new Date(operationDeadlineAt.getTime() - 1)];
  const decide = (attemptCount: number, maxAttempts: number, retryAt: Date | null, status = "running") =>
    retriesAfter({ status, attemptCount, maxAttempts, retryAt, operationDeadlineAt });
  const { editor, proposer } = CLIP_SELECTION_ROLE_BUDGET;

  test("an editor gets a second paid attempt, never a third", () => {
    expect(editor.maxAttempts).toBe(2);
    for (const retryAt of dueTimes) {
      expect(decide(0, editor.maxAttempts, retryAt)).toBe(true);
      expect(decide(1, editor.maxAttempts, retryAt)).toBe(true);
      expect(decide(2, editor.maxAttempts, retryAt)).toBe(false);
    }
  });

  test("a proposer queues again until its third attempt", () => {
    for (const retryAt of dueTimes) {
      expect(decide(2, proposer.maxAttempts, retryAt)).toBe(true);
      expect(decide(3, proposer.maxAttempts, retryAt)).toBe(false);
    }
  });

  test("no due time, a due time at the deadline and a row that is not running end the row", () => {
    expect(decide(0, 3, null)).toBe(false);
    expect(decide(0, 3, operationDeadlineAt)).toBe(false);
    expect(decide(0, 3, now, "queued")).toBe(false);
  });
});

/* The settlement commands over a fake transaction: the rows, the database clock and the one lock that
 * can wait are controlled. Locking and fencing against real rows is the PostgreSQL suite's job. */

const id = (tail: number) => `00000000-0000-4000-8000-${String(tail).padStart(12, "0")}`;
const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of restores.splice(0)) spy.mockRestore(); });

async function settlement(overrides: Record<string, unknown>, role: "editor" | "proposer" = "editor", transcriptOverrides: Record<string, unknown> = {},
  capacityState: { usage: { requests: number; tokens: number; dueAt: Date | null }; head?: { id: string; operationDeadlineAt: Date } } = { usage: { requests: 0, tokens: 0, dueAt: null } }) {
  const transcript = { id: id(3), status: "completed", selectionContentHash: "e".repeat(64), selectionGeneration: 1, workflowAttemptId: id(4), sourceAudioId: null, sourceRevision: 1, sourceAudio: null,
    ...transcriptOverrides };
  const reference = { dispatchId: id(1), deploymentEpoch: 1, kind: "operation_driver" as const, subject: { kind: "clip_selection_window" as const, id: id(2) }, generation: 1, inputHash: "a".repeat(64) };
  const row: Record<string, unknown> = { id: id(2), projectId: id(5), workflowRunId: id(6), workflowGeneration: 1, deploymentEpoch: 1, generation: 1, inputHash: reference.inputHash,
    windowCount: 1, windowIndex: role === "editor" ? 1 : 0, status: "running", attemptToken: id(7), executorOwner: id(8), attemptCount: 1, maxAttempts: CLIP_SELECTION_ROLE_BUDGET[role].maxAttempts,
    leaseExpiresAt: after(380_000), operationDeadlineAt: after(600_000), retryAt: null, errorCode: null, completedAt: null, resultStorageKey: null, estimatedTokens: 10,
    transcriptId: transcript.id, transcriptGeneration: 1, transcriptAttemptId: transcript.workflowAttemptId, transcriptContentHash: "e".repeat(64),
    sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null, ...overrides };
  const clock = { now, afterCleanupLock: now };
  const attemptWrites: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [], rowWrites: Array<Record<string, unknown>> = [], wakes: Array<string | null | undefined> = [];
  const tx = {
    $queryRaw: async (query: TemplateStringsArray | { sql: string }) => {
      const sql = Array.isArray(query) ? query.join("?") : (query as { sql: string }).sql;
      if (sql.includes('FROM "ExecutionEpoch"')) return [{ epoch: 1 }];
      if (sql.includes("COUNT(*)")) return [capacityState.usage];
      return sql.includes("ORDER BY (SELECT MAX(turn") && capacityState.head ? [capacityState.head] : [];
    },
    clipSelectionWindow: {
      findUnique: async () => ({ ...row, workflowRun: { project: { workspaceId: id(9) } } }),
      findUniqueOrThrow: async () => ({ ...row }),
      update: async ({ data }: { data: Record<string, unknown> }) => { rowWrites.push(data); return { ...row, ...data }; },
    },
    workflowRun: { findUniqueOrThrow: async () => ({ stage: "moment_detection", status: "waiting", deploymentEpoch: 1, generation: 1, attemptId: null, leaseOwner: null, leaseExpiresAt: null }) },
    project: { findFirst: async () => ({ sourceRevision: 1 }) },
    // Selection proves the content through the generated hash column. Loading the words here would be the
    // per-admission copy that ran a shared Worker isolate out of memory.
    transcript: { findUnique: async () => transcript, findUniqueOrThrow: async () => { throw new Error("selection loaded the full transcript"); } },
    executionAttempt: { updateMany: async (write: (typeof attemptWrites)[number]) => { attemptWrites.push(write); return { count: 1 }; } },
    executionDispatch: { findFirstOrThrow: async () => ({ inputHash: "b".repeat(64) }) },
  };
  const appended = async (_tx: unknown, input: { wakeKind?: string | null }) => { wakes.push(input.wakeKind); return { reference: { ...reference, dispatchId: id(20 + wakes.length) } }; };
  restores.push(
    spyOn(executionClock, "databaseNow").mockImplementation(async () => clock.now),
    spyOn(executionDispatch, "readExecutionDispatch").mockImplementation((async () => ({ reference })) as never),
    spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation(appended as never),
    spyOn(executionDispatch, "appendStableExecutionDispatch").mockImplementation(appended as never),
    spyOn(executionObjectCleanup, "lockPlannedExecutionObject").mockImplementation(async () => { clock.now = clock.afterCleanupLock; return id(30); }),
  );
  const service = createClipSelectionLifecycle({ database: () => ({ $transaction: async (body: (client: unknown) => unknown) => body(tx) }) as never, maxInFlightRequests: 1, maxEstimatedTokens: 100 });
  return { service, reference, clock, attemptWrites, rowWrites, wakes };
}

describe("transcript content check", () => {
  test("a replaced transcript with unchanged lineage supersedes the window from its hash column alone", async () => {
    const { service, reference, rowWrites } = await settlement({ status: "queued", attemptToken: null, executorOwner: null, leaseExpiresAt: null, attemptCount: 0 }, "proposer", { selectionContentHash: "f".repeat(64) });
    const result = await service.admit(reference, { owner: id(8) });
    expect(result.kind).toBe("superseded");
    expect(rowWrites).toEqual([{ status: "cancelled", errorCode: "selection_source_superseded", leaseExpiresAt: null, completedAt: now }]);
  });
});

describe("failure code past the operation deadline", () => {
  // `admit` caps a lease at the deadline, so an editor admitted late loses both at once.
  const expired = { leaseExpiresAt: after(-1), operationDeadlineAt: after(-1) };
  const queued = { status: "queued", attemptToken: null, executorOwner: null, leaseExpiresAt: null };
  const cases = [
    { name: "an editor whose last paid call's lease ended", role: "editor", row: { ...expired, attemptCount: 2 }, code: "executor_lease_expired", kind: "superseded" },
    { name: "an editor charged for every attempt, restored as queued", role: "editor", row: { ...queued, attemptCount: 2, operationDeadlineAt: after(-1) }, code: "selection_attempts_exhausted", kind: "failed" },
    { name: "an editor with an attempt left", role: "editor", row: { ...expired, attemptCount: 1 }, code: "operation_deadline_exceeded", kind: "failed" },
    { name: "an uncharged running editor", role: "editor", row: { ...expired, attemptCount: 0 }, code: "operation_deadline_exceeded", kind: "failed" },
    { name: "an uncharged queued editor", role: "editor", row: { ...queued, attemptCount: 0, operationDeadlineAt: after(-1) }, code: "operation_deadline_exceeded", kind: "failed" },
    { name: "a proposer with its last lease ended", role: "proposer", row: { ...expired, attemptCount: 3 }, code: "operation_deadline_exceeded", kind: "failed" },
    { name: "an exhausted queued proposer", role: "proposer", row: { ...queued, attemptCount: 3, operationDeadlineAt: after(-1) }, code: "operation_deadline_exceeded", kind: "failed" },
  ] as const;

  for (const command of ["admit", "expire"] as const) test(`${command} keeps what ended an editor's last paid call`, async () => {
    for (const value of cases) {
      const { service, reference, rowWrites } = await settlement(value.row, value.role);
      const result = await (command === "admit" ? service.admit(reference, { owner: id(8) }) : service.expire(reference));
      expect(result.kind, value.name).toBe(value.kind);
      expect(rowWrites, value.name).toEqual([{ status: "failed", leaseExpiresAt: null, errorCode: value.code, completedAt: now }]);
      for (const spy of restores.splice(0)) spy.mockRestore();
    }
  });

  test("before the deadline a dead first attempt queues the second at once, a dead second fails, and a live one is left alone", async () => {
    for (const command of ["admit", "expire"] as const) {
      const first = await settlement({ leaseExpiresAt: after(-1) });
      expect((await (command === "admit" ? first.service.admit(first.reference, { owner: id(8) }) : first.service.expire(first.reference))).kind).toBe("superseded");
      expect(first.rowWrites).toEqual([{ status: "queued", generation: { increment: 1 }, attemptToken: null, executorOwner: null, leaseExpiresAt: null, retryAt: now, errorCode: "executor_lease_expired" }]);
      for (const spy of restores.splice(0)) spy.mockRestore();
      const second = await settlement({ leaseExpiresAt: after(-1), attemptCount: 2 });
      expect((await second.service.expire(second.reference)).kind).toBe("superseded");
      expect(second.rowWrites).toEqual([{ status: "failed", leaseExpiresAt: null, errorCode: "executor_lease_expired", completedAt: now }]);
      for (const spy of restores.splice(0)) spy.mockRestore();
    }
    const live = await settlement({});
    expect(await live.service.expire(live.reference)).toMatchObject({ kind: "wait", dueAt: after(380_000) });
    expect(live.rowWrites).toEqual([]);
  });
});

describe("completion fences after the cleanup lock", () => {
  async function completion(waitedUntil: Date, overrides: Record<string, unknown> = {}) {
    const value = await settlement(overrides);
    value.clock.afterCleanupLock = waitedUntil;
    const attempt = { reference: value.reference, token: id(7), owner: id(8) }, sha256 = "e".repeat(64);
    const result = await value.service.complete(attempt, { storageKey: clipSelectionWindowResultKey(attempt, sha256, id(10)), etag: '"r"', sha256, byteLength: 10, tokensUsed: 1, providerRequestId: "req" });
    return { ...value, result };
  }

  test("a lease or deadline that ends during the wait adopts nothing", async () => {
    for (const overrides of [{}, { leaseExpiresAt: after(600_000), operationDeadlineAt: after(380_000) }]) {
      const { result, attemptWrites, rowWrites, wakes } = await completion(after(380_000), overrides);
      expect(result.kind).toBe("superseded");
      expect(attemptWrites).toEqual([]);
      expect(rowWrites).toEqual([]);
      expect(wakes).toContain("selection_lease");
      for (const spy of restores.splice(0)) spy.mockRestore();
    }
  });

  test("a wait that ends inside the lease commits at the time sampled after it", async () => {
    const commitAt = after(379_999);
    const { result, attemptWrites, rowWrites } = await completion(commitAt);
    expect(result.kind).toBe("completed");
    expect(attemptWrites).toMatchObject([{ where: { leaseExpiresAt: { gt: commitAt }, operationDeadlineAt: { gt: commitAt } }, data: { status: "completed", finishedAt: commitAt } }]);
    expect(rowWrites).toMatchObject([{ status: "completed", completedAt: commitAt }]);
  });
});

describe("lock modes", () => {
  function recordingTx(subject: Record<string, unknown>) {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const stop = new Error("stop after the locks");
    const tx = {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join("?");
        statements.push({ sql, values });
        return sql.includes('"ExecutionEpoch"') ? [{ epoch: 1 }] : [];
      },
      clipSelectionWindow: { findUnique: async () => subject, findUniqueOrThrow: async () => { throw stop; } },
      workflowRun: { findUnique: async () => subject, findUniqueOrThrow: async () => { throw stop; } },
    };
    return { tx: tx as never, statements, stop };
  }
  const advisory = (statements: Array<{ sql: string; values: unknown[] }>) => statements.filter(({ sql }) => sql.includes("pg_advisory_xact_lock"))
    .map(({ sql, values }) => `${sql.includes("_shared") ? "shared" : "exclusive"} ${String(values[0]).startsWith("processing_usage:") ? "usage" : "project"}`);

  test("a window command takes the Workspace usage lock shared, then the Project lock exclusive", async () => {
    const reference = { dispatchId: id(1), deploymentEpoch: 1, kind: "operation_driver" as const, subject: { kind: "clip_selection_window" as const, id: id(2) }, generation: 1, inputHash: "a".repeat(64) };
    restores.push(spyOn(executionDispatch, "readExecutionDispatch").mockImplementation((async () => ({ reference })) as never));
    const { tx, statements, stop } = recordingTx({ id: id(2), projectId: id(5), workflowRunId: id(6), workflowRun: { project: { workspaceId: id(9) } } });
    await expect(lockClipSelectionWindow(tx, reference)).rejects.toBe(stop);
    expect(advisory(statements)).toEqual(["shared usage", "exclusive project"]);
  });

  test("a parent pass keeps the Workspace usage lock exclusive", async () => {
    const reference = { dispatchId: id(1), deploymentEpoch: 1, kind: "operation_driver" as const, subject: { kind: "workflow_run" as const, id: id(6) }, generation: 1, inputHash: "a".repeat(64) };
    restores.push(spyOn(executionDispatch, "readExecutionDispatch").mockImplementation((async () => ({ reference })) as never));
    const { tx, statements, stop } = recordingTx({ id: id(6), projectId: id(5), project: { workspaceId: id(9) } });
    await expect(lockClipSelectionParent(tx, reference)).rejects.toBe(stop);
    expect(advisory(statements)).toEqual(["exclusive usage", "exclusive project"]);
  });
});

describe("capacity wait clocks (kept in Stage 1a)", () => {
  test("a head editor waiting on a full account re-checks at the earliest running lease, not a slower timer", async () => {
    // Sol v5 B2: 200 s left, the account full, the earliest lease 35 s away. Re-checking then leaves 165 s,
    // above the editor's 130 s minimum at start; a re-check capped at the deadline would lose the row.
    const queued = { status: "queued", attemptToken: null, executorOwner: null, leaseExpiresAt: null, attemptCount: 0, operationDeadlineAt: after(200_000) };
    const { service, reference, rowWrites } = await settlement(queued, "editor", {}, { usage: { requests: 1, tokens: 10, dueAt: after(35_000) }, head: { id: id(2), operationDeadlineAt: after(200_000) } });
    expect(await service.admit(reference, { owner: id(8) })).toEqual({ kind: "wait", dueAt: after(35_000), dispatchIds: [] });
    expect(rowWrites).toEqual([{ errorCode: "selection_capacity_wait", retryAt: after(35_000) }]);
    expect(after(200_000).getTime() - after(35_000).getTime()).toBeGreaterThanOrEqual(CLIP_SELECTION_ROLE_BUDGET.editor.minRemainingAtStartMs);
  });

  test("the re-check never passes the row's deadline", async () => {
    const queued = { status: "queued", attemptToken: null, executorOwner: null, leaseExpiresAt: null, attemptCount: 0, operationDeadlineAt: after(20_000) };
    const { service, reference } = await settlement(queued, "editor", {}, { usage: { requests: 1, tokens: 10, dueAt: after(35_000) }, head: { id: id(2), operationDeadlineAt: after(20_000) } });
    expect(await service.admit(reference, { owner: id(8) })).toMatchObject({ kind: "wait", dueAt: after(20_000) });
  });

  test("the parent wakes at a capacity wait's retry time, so it re-offers a pending child registration with the next free slot", () => {
    const queued = { status: "queued", leaseExpiresAt: null, retryAt: after(35_000), operationDeadlineAt: after(3_600_000) };
    const running = { status: "running", leaseExpiresAt: after(90_000), retryAt: null, operationDeadlineAt: after(3_600_000) };
    expect(selectionParentDueAt([running, queued], now)).toEqual(after(35_000));
    // A retry time already passed falls back to the deadline; a running row contributes its lease.
    expect(selectionParentDueAt([{ ...queued, retryAt: now }, running], now)).toEqual(after(90_000));
    expect(selectionParentDueAt([{ ...queued, retryAt: null }], now)).toEqual(after(3_600_000));
    expect(selectionParentDueAt([{ ...running, status: "completed" }], now)).toBeNull();
  });
});
