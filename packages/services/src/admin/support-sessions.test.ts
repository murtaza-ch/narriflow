import { describe, expect, test } from "bun:test";
import { supportSessionIdOf } from "@narriflow/validators/admin/support-sessions";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import { type AdminActionRequest, type AdminActionStore, type AdminAuditRecord, createAdminActions } from "./admin-action";
import type { AdminActions } from "./admin-action-runtime";
import { hashSupportToken, startSupportSession } from "./support-sessions";

const WORKSPACE = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-22T12:00:00Z");
const active = { deletedAt: null, suspendedAt: null };

interface World {
  status?: string;
  members?: Record<string, { deletedAt: Date | null; suspendedAt: Date | null }>;
}

function build({ status = "active", members = { owner: active } }: World = {}) {
  const created: Record<string, unknown>[] = [];
  const stored: unknown[] = [];
  const tx = {
    workspace: { findUnique: async () => ({ status, ownerUserId: "owner" }) },
    workspaceMember: {
      findUnique: async ({ where }: { where: { workspaceId_userId: { userId: string } } }) => {
        const user = members[where.workspaceId_userId.userId];
        return user ? { user } : null;
      },
    },
    supportSession: { create: async ({ data }: { data: Record<string, unknown> }) => created.push(data) },
  };
  let record: AdminAuditRecord | null = null;
  const store: AdminActionStore<typeof tx> = {
    async start(row) {
      if (record) return { created: false, record };
      record = { ...row, id: "audit-1", status: "started", result: null, errorCode: null };
      return { created: true, record };
    },
    claim: async () => false,
    async finish(_id, _claimedAt, finish) {
      stored.push(finish);
      if (record) record = { ...record, ...finish } as AdminAuditRecord;
      return true;
    },
    transaction: (run) => run(tx),
  };
  const actions = createAdminActions(store) as unknown as AdminActions;
  return { actions, created, stored };
}

const request: AdminActionRequest = {
  staff: { userId: "staff", email: "staff@example.com", role: "support" },
  action: "support_session.start",
  target: { type: "support_session" },
  input: { workspaceId: WORKSPACE },
  reason: "Checking a reported problem",
  idempotencyKey: "key",
  requestId: "request",
};
const command = { workspaceId: WORKSPACE, reason: "Checking a reported problem" };

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return error instanceof ExpectedDomainFailureError ? error.code : (error as Error).message;
  }
};

describe("starting a support session", () => {
  test("views the owner for 30 minutes and stores only the token's hash", async () => {
    const { actions, created, stored } = build();
    const started = await startSupportSession(actions, request, command, NOW);
    expect(started.targetUserId).toBe("owner");
    expect(started.expiresAt).toBe("2026-12-22T12:30:00.000Z");
    expect(supportSessionIdOf(started.token!)).toBe(started.id);
    expect(created).toMatchObject([
      { id: started.id, tokenHash: hashSupportToken(started.token!), staffUserId: "staff", targetUserId: "owner" },
    ]);
    expect(JSON.stringify([created, stored])).not.toContain(started.token!);
  });

  test("a replay names the session and never gives the token again", async () => {
    const { actions, created } = build();
    const first = await startSupportSession(actions, request, command, NOW);
    const replay = await startSupportSession(actions, request, command, NOW);
    expect(replay.id).toBe(first.id);
    expect(replay.token).toBeUndefined();
    expect(created).toHaveLength(1);
  });

  const refusals: [string, World, string | undefined, string][] = [
    ["a suspended Workspace", { status: "suspended" }, undefined, "workspace_unavailable"],
    ["a closed Workspace", { status: "closed" }, undefined, "workspace_unavailable"],
    ["someone who is not a member", {}, "stranger", "support_target_not_member"],
    ["a suspended account", { members: { owner: { ...active, suspendedAt: NOW } } }, undefined, "support_target_unavailable"],
    ["a deleted account", { members: { owner: { ...active, deletedAt: NOW } } }, undefined, "support_target_unavailable"],
  ];

  test.each(refusals)("refuses %s", async (_name, world, userId, expected) => {
    const { actions, created } = build(world);
    expect(await code(startSupportSession(actions, request, { ...command, userId }, NOW))).toBe(expected);
    expect(created).toEqual([]);
  });
});
