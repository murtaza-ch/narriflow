import { describe, expect, test } from "bun:test";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import { WorkspaceBillingError } from "../workspace-billing.service";
import {
  ADMIN_ACTION_ABANDONED_AFTER_MS,
  type AdminActionRequest,
  type AdminActionStore,
  type AdminAuditRecord,
  createAdminActions,
} from "./admin-action";

type Row = AdminAuditRecord & { key: string; targetId: string; changes?: unknown };
/** Domain rows written inside a transaction; kept only if it commits. */
type Tx = { writes: string[]; rows: Map<string, Row> };

function build() {
  let rows = new Map<string, Row>();
  const writes: string[] = [];
  const failing = { finish: 0 };
  let clock = Date.parse("2026-12-22T00:00:00.000Z");
  const store: AdminActionStore<Tx> = {
    async start(row) {
      const key = `${row.staffUserId}:${row.idempotencyKey}`;
      const held = [...rows.values()].find((candidate) => candidate.key === key);
      if (held) return { created: false, record: { ...held } };
      const record: Row = {
        id: `audit-${rows.size + 1}`,
        key,
        targetId: row.targetId,
        inputHash: row.inputHash,
        status: "started",
        startedAt: row.startedAt,
        result: null,
        errorCode: null,
      };
      rows.set(record.id, record);
      return { created: true, record: { ...record } };
    },
    async claim(id, previous, next) {
      const row = rows.get(id);
      if ((row?.status !== "started" && row?.status !== "failed") || row.startedAt.getTime() !== previous.getTime()) {
        return false;
      }
      Object.assign(row, { status: "started", startedAt: next, errorCode: null });
      return true;
    },
    async finish(id, claimedAt, finish, tx) {
      if (failing.finish > 0) {
        failing.finish -= 1;
        throw new Error("audit store down");
      }
      const row = (tx?.rows ?? rows).get(id);
      if (row?.status !== "started" || row.startedAt.getTime() !== claimedAt.getTime()) return false;
      Object.assign(row, finish);
      return true;
    },
    async transaction(run) {
      const tx: Tx = { writes: [], rows: structuredClone(rows) };
      const value = await run(tx);
      writes.push(...tx.writes);
      rows = tx.rows;
      return value;
    },
  };
  return {
    actions: createAdminActions(store, () => new Date(clock)),
    writes,
    failing,
    row: (id = "audit-1") => rows.get(id),
    rows: () => rows.size,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

function request(overrides: Partial<AdminActionRequest> = {}): AdminActionRequest {
  return {
    staff: { userId: "staff-1", email: "staff@example.com", role: "admin" },
    action: "workspace.grant_credits",
    target: { type: "workspace", id: "ws-1", workspaceId: "ws-1" },
    input: { credits: 100 },
    reason: "Support ticket 4411",
    idempotencyKey: "key-1",
    requestId: "request-1",
    ...overrides,
  };
}

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return error instanceof ExpectedDomainFailureError ? error.code : (error as Error).message;
  }
};

describe("database actions", () => {
  test("commits the domain rows and the audit result together, then replays without running again", async () => {
    const { actions, writes, row } = build();
    const recorded: boolean[] = [];
    let runs = 0;
    const run = () =>
      actions.database(request({ onRecorded: ({ replayed }) => recorded.push(replayed) }), async (tx, auditEventId) => {
        runs += 1;
        tx.writes.push(auditEventId);
        return { result: { credits: 100 }, changes: { before: 0, after: 100 }, targetId: "grant-1" };
      });
    expect(await run()).toEqual({ credits: 100 });
    expect(await run()).toEqual({ credits: 100 });
    expect(runs).toBe(1);
    expect(writes).toEqual(["audit-1"]);
    expect(recorded).toEqual([false, true]);
    expect(row()).toMatchObject({ status: "succeeded", targetId: "grant-1", changes: { before: 0, after: 100 } });
  });

  test("the same key with other input, target or action is refused", async () => {
    const { actions } = build();
    const run = (overrides: Partial<AdminActionRequest>) =>
      code(actions.database(request(overrides), async () => ({ result: {} })));
    expect(await run({})).toBe("resolved");
    expect(await run({ input: { credits: 200 } })).toBe("idempotency_key_reused");
    expect(await run({ target: { type: "workspace", id: "ws-2" } })).toBe("idempotency_key_reused");
    expect(await run({ action: "workspace.suspend" })).toBe("idempotency_key_reused");
    expect(await run({ target: { type: "workspace", id: "ws-1", workspaceId: "ws-2" } })).toBe("idempotency_key_reused");
    expect(await run({ reason: "Another reason" })).toBe("idempotency_key_reused");
    expect(await run({ staff: { userId: "staff-2", email: "b@example.com", role: "admin" } })).toBe("resolved");
  });

  test("a once-only value is answered the first time and never stored", async () => {
    const { actions, row } = build();
    const run = () =>
      actions.database(request(), async () => ({ result: { sessionId: "s-1" }, once: { token: "secret-token" } }));
    expect(await run()).toEqual({ sessionId: "s-1", token: "secret-token" });
    expect(await run()).toEqual({ sessionId: "s-1" });
    expect(JSON.stringify(row())).not.toContain("secret-token");
  });

  test("an expected failure finishes as refused and replays as the same refusal", async () => {
    const { actions, writes, row } = build();
    let runs = 0;
    const run = () =>
      actions.database(request(), async (tx) => {
        runs += 1;
        tx.writes.push("partial");
        throw new ExpectedDomainFailureError({ code: "plan_limit", kind: "conflict", message: "Not on this plan." });
      });
    expect(await code(run())).toBe("plan_limit");
    expect(await code(run())).toBe("plan_limit");
    expect(runs).toBe(1);
    expect(writes).toEqual([]);
    expect(row()).toMatchObject({ status: "refused", errorCode: "plan_limit" });
  });

  test("an unexpected failure rolls back, finishes as failed and the same key runs it again", async () => {
    const { actions, writes, row, advance } = build();
    let down = true;
    const run = () =>
      actions.database(request(), async (tx) => {
        tx.writes.push("grant");
        if (down) throw new Error("boom");
        return { result: {} };
      });
    expect(await code(run())).toBe("boom");
    expect(writes).toEqual([]);
    expect(row()).toMatchObject({ status: "failed" });
    down = false;
    advance(1);
    expect(await code(run())).toBe("resolved");
    expect(writes).toEqual(["grant"]);
    expect(row()).toMatchObject({ status: "succeeded", errorCode: null });
  });

  test("an audit row that cannot be finished rolls the change back", async () => {
    const { actions, writes, failing, row } = build();
    failing.finish = 2;
    const outcome = await code(
      actions.database(request(), async (tx) => {
        tx.writes.push("grant");
        return { result: {} };
      }),
    );
    expect(outcome).toBe("audit store down");
    expect(writes).toEqual([]);
    expect(row()).toMatchObject({ status: "started" });
  });
});

describe("provider actions", () => {
  test("a young unfinished action is in progress; an abandoned one runs again under the same ID", async () => {
    const { actions, failing, row, rows, advance } = build();
    const seen: string[] = [];
    const run = () =>
      actions.provider(request(), async (auditEventId) => {
        seen.push(auditEventId);
        return { result: { refunded: true } };
      });
    failing.finish = 1;
    expect(await code(run())).toBe("audit store down");
    expect(row()).toMatchObject({ status: "started" });

    advance(ADMIN_ACTION_ABANDONED_AFTER_MS - 1);
    expect(await code(run())).toBe("action_in_progress");

    advance(1);
    expect(await run()).toEqual({ refunded: true });
    expect(seen).toEqual(["audit-1", "audit-1"]);
    expect(rows()).toBe(1);
    expect(row()).toMatchObject({ status: "succeeded" });
  });

  test("a lost provider answer is recovered at once under the same ID, by one caller", async () => {
    const { actions, row, rows, advance } = build();
    const made = new Set<string>();
    let calls = 0;
    let lost = true;
    const run = () =>
      actions.provider(request(), async (auditEventId) => {
        calls += 1;
        made.add(auditEventId);
        if (lost) throw new Error("socket hang up");
        return { result: { refunded: made.size } };
      });
    expect(await code(run())).toBe("socket hang up");
    expect(row()).toMatchObject({ status: "failed" });

    lost = false;
    advance(1);
    const [first, second] = await Promise.all([code(run()), code(run())]);
    expect([first, second].sort()).toEqual(["action_in_progress", "resolved"]);
    expect(calls).toBe(2);
    expect(await run()).toEqual({ refunded: 1 });
    expect(rows()).toBe(1);
  });

  test("an action that could not start is told so, and is not answered that way for good", async () => {
    const { actions, row } = build();
    let busy = true;
    const run = () =>
      actions.provider(request(), async (auditEventId) => {
        if (busy) throw new WorkspaceBillingError("plan_change_busy");
        return { result: { auditEventId } };
      });
    expect(await code(run())).toBe("plan_change_busy");
    expect(row()).toMatchObject({ status: "failed", errorCode: "plan_change_busy" });

    busy = false;
    expect(await run()).toEqual({ auditEventId: "audit-1" });
    expect(row()).toMatchObject({ status: "succeeded" });
  });

  test("a request whose claim was taken over does not report success", async () => {
    const { actions, advance } = build();
    let takeover: Promise<unknown> | undefined;
    const slow = actions.provider(request(), async () => {
      advance(ADMIN_ACTION_ABANDONED_AFTER_MS);
      takeover = actions.provider(request(), async () => ({ result: { by: "retry" } }));
      await takeover;
      return { result: { by: "first" } };
    });
    expect(await code(slow)).toBe("action_in_progress");
    expect(await takeover).toEqual({ by: "retry" });
  });
});
