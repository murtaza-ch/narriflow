import { describe, expect, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import { type AdminActionRequest, type AdminActionStore, createAdminActions } from "./admin-action";
import type { AdminActions } from "./admin-action-runtime";
import { createAdminSuspensions } from "./suspensions";

interface Workspace {
  id: string;
  ownerUserId: string;
  status: string;
  suspendedAt: Date | null;
  suspensionReason: string | null;
  pricingTier: string;
  members: Array<{ id: string }>;
}

interface User {
  id: string;
  clerkId: string;
  deletedAt: Date | null;
  suspendedAt: Date | null;
  suspensionReason: string | null;
  staffMember: { disabledAt: Date | null } | null;
}

const workspace = (id: string, ownerUserId: string, over: Partial<Workspace> = {}): Workspace => ({
  id,
  ownerUserId,
  status: "active",
  suspendedAt: null,
  suspensionReason: null,
  pricingTier: "business",
  members: [{ id: "member" }],
  ...over,
});

const user = (id: string, over: Partial<User> = {}): User => ({
  id,
  clerkId: `clerk-${id}`,
  deletedAt: null,
  suspendedAt: null,
  suspensionReason: null,
  staffMember: null,
  ...over,
});

function build(data: { users?: User[]; workspaces?: Workspace[] } = {}) {
  const users = new Map((data.users ?? [user("owner")]).map((row) => [row.id, row]));
  const workspaces = new Map((data.workspaces ?? [workspace("w1", "owner")]).map((row) => [row.id, row]));
  const bans: string[] = [];
  const revoked: string[] = [];
  const clerk = { down: false };
  /** The SQL of every raw query, in order. */
  const queries: string[] = [];
  /** What happens elsewhere while a call is in flight. */
  const meanwhile: { ban?: () => void; unban?: () => void; userUpdate?: () => void } = {};
  const once = (name: keyof typeof meanwhile) => {
    const run = meanwhile[name];
    delete meanwhile[name];
    run?.();
  };
  const withOwner = (row: Workspace) => ({ ...row, owner: users.get(row.ownerUserId)! });
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => {
      queries.push(sql.join("?"));
      return [{ epoch: 1, admissionOpen: true }];
    },
    workspace: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = workspaces.get(where.id);
        return row ? withOwner(row) : null;
      },
      findMany: async ({ where }: { where: { ownerUserId: string; status: { in: string[] } } }) =>
        [...workspaces.values()].filter(
          (row) => row.ownerUserId === where.ownerUserId && !row.suspendedAt && where.status.in.includes(row.status),
        ),
      update: async ({ where, data }: { where: { id: string }; data: Partial<Workspace> }) =>
        Object.assign(workspaces.get(where.id)!, data),
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => users.get(where.id) ?? null,
      update: async ({ where, data }: { where: { id: string }; data: Partial<User> }) => {
        Object.assign(users.get(where.id)!, data);
        once("userUpdate");
        return users.get(where.id)!;
      },
    },
    workspaceMember: { findMany: async () => [{ workspaceId: "w1" }] },
  };
  const finished: Array<{ status: string; changes?: unknown }> = [];
  let rows = 0;
  const store: AdminActionStore<typeof tx> = {
    async start(row) {
      rows += 1;
      return { created: true, record: { ...row, id: `audit-${rows}`, status: "started", result: null, errorCode: null } };
    },
    claim: async () => false,
    async finish(_id, _claimedAt, finish) {
      finished.push(finish);
      return true;
    },
    transaction: (run) => run(tx),
  };
  const suspensions = createAdminSuspensions({
    actions: createAdminActions(store) as unknown as AdminActions,
    allowlist: new Set(["clerk-allowlisted"]),
    database: () => ({ ...tx, $transaction: (run: (client: typeof tx) => unknown) => run(tx) }) as unknown as PrismaClient,
    revoke: (async (_tx: unknown, scope: { workspaceId: string; error: string }) => {
      revoked.push(`${scope.workspaceId}:${scope.error}`);
    }) as never,
    signIn: {
      async ban(id) {
        if (clerk.down) throw new Error("clerk down");
        bans.push(`ban:${id}`);
        once("ban");
      },
      async unban(id) {
        if (clerk.down) throw new Error("clerk down");
        bans.push(`unban:${id}`);
        once("unban");
      },
    },
  });
  return { suspensions, users, workspaces, bans, revoked, clerk, finished, queries, meanwhile };
}

const request: AdminActionRequest = {
  staff: { userId: "staff", email: "staff@example.com", role: "admin" },
  action: "workspace.suspend",
  target: { type: "workspace", id: "w1" },
  input: {},
  idempotencyKey: "key",
  requestId: "request",
};
const reason = { reason: "Abuse report confirmed." };
const withWorkspaces = { ...reason, includeOwnedWorkspaces: true };

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    return error instanceof ExpectedDomainFailureError ? error.code : (error as Error).message;
  }
};

describe("suspending a Workspace", () => {
  test("suspends an active or restricted Workspace and closes its sockets", async () => {
    for (const status of ["active", "restricted"]) {
      const world = build({ workspaces: [workspace("w1", "owner", { status })] });
      await world.suspensions.suspendWorkspace("w1", reason, request);
      expect(world.workspaces.get("w1")).toMatchObject({ status: "suspended", suspensionReason: reason.reason });
      expect(world.revoked).toEqual(["w1:workspace_restricted"]);
    }
  });

  test("refuses a pending, closed or already suspended Workspace", async () => {
    for (const over of [{ status: "pending_payment" }, { status: "closed" }, { status: "suspended", suspendedAt: new Date() }]) {
      const world = build({ workspaces: [workspace("w1", "owner", over)] });
      expect(await code(world.suspensions.suspendWorkspace("w1", reason, request))).not.toBe("resolved");
      expect(world.workspaces.get("w1")!.status).toBe(over.status);
    }
  });

  test("refuses a Workspace owned by staff, unless that staff role was removed", async () => {
    const owners: Array<[User, string]> = [
      [user("owner", { staffMember: { disabledAt: null } }), "workspace_staff_owned"],
      [user("owner", { clerkId: "clerk-allowlisted" }), "workspace_staff_owned"],
      [user("owner", { staffMember: { disabledAt: new Date() } }), "resolved"],
    ];
    for (const [owner, outcome] of owners) {
      const world = build({ users: [owner] });
      expect(await code(world.suspensions.suspendWorkspace("w1", reason, request))).toBe(outcome);
    }
  });

  test("unsuspending projects from the plan and members of that moment", async () => {
    const cases = [
      { pricingTier: "business", members: [{ id: "m" }], status: "active" },
      { pricingTier: "pro", members: [{ id: "m" }], status: "restricted" },
      { pricingTier: "free", members: [], status: "active" },
    ];
    for (const { status, ...now } of cases) {
      // Suspended on Business with a team; billing then changed the plan underneath.
      const world = build({ workspaces: [workspace("w1", "owner")] });
      await world.suspensions.suspendWorkspace("w1", reason, request);
      Object.assign(world.workspaces.get("w1")!, now);
      await world.suspensions.unsuspendWorkspace("w1", reason, request);
      expect(world.workspaces.get("w1")).toMatchObject({ status, suspendedAt: null, suspensionReason: null });
    }
  });
});

describe("suspending a user", () => {
  test("blocks them, suspends the Workspaces they own and bans them", async () => {
    const world = build({
      workspaces: [
        workspace("w1", "owner"),
        workspace("w2", "owner", { status: "restricted" }),
        workspace("w3", "owner", { status: "pending_payment" }),
        workspace("w4", "someone-else"),
      ],
    });
    const result = await world.suspensions.suspendUser("owner", withWorkspaces, request);

    expect(result).toEqual({ userId: "owner", signInBlocked: true, workspacesSuspended: 2 });
    expect(world.users.get("owner")!.suspendedAt).toBeInstanceOf(Date);
    expect([...world.workspaces.values()].map((row) => row.status)).toEqual([
      "suspended",
      "suspended",
      "pending_payment",
      "active",
    ]);
    expect(world.bans).toEqual(["ban:clerk-owner"]);
    expect(world.revoked).toContain("w1:workspace_membership_required");
  });

  test("locks the person, then usage, then Workspaces, as work admitted for them does", async () => {
    const world = build();
    await world.suspensions.suspendUser("owner", withWorkspaces, request);
    const at = (part: string) => world.queries.findIndex((sql) => sql.includes(part));
    expect(at('FROM "User"')).toBeGreaterThan(-1);
    expect(at("pg_advisory_xact_lock")).toBeGreaterThan(at('FROM "User"'));
    expect(at('FROM "Workspace"')).toBeGreaterThan(at("pg_advisory_xact_lock"));
  });

  test("lifts its own ban again when an unsuspend lands while Clerk is banning", async () => {
    const world = build();
    world.meanwhile.ban = () => Object.assign(world.users.get("owner")!, { suspendedAt: null });
    const result = await world.suspensions.suspendUser("owner", withWorkspaces, request);
    expect(world.bans).toEqual(["ban:clerk-owner", "unban:clerk-owner"]);
    expect(result.signInBlocked).toBe(false);
  });

  test("bans again when a suspension lands while an unsuspend is finishing", async () => {
    const world = build({ users: [user("owner", { suspendedAt: new Date() })] });
    world.meanwhile.userUpdate = () => Object.assign(world.users.get("owner")!, { suspendedAt: new Date() });
    await world.suspensions.unsuspendUser("owner", reason, request);
    expect(world.bans).toEqual(["unban:clerk-owner", "ban:clerk-owner"]);
  });

  test("leaves their Workspaces alone when not asked", async () => {
    const world = build();
    await world.suspensions.suspendUser("owner", { ...reason, includeOwnedWorkspaces: false }, request);
    expect(world.workspaces.get("w1")!.status).toBe("active");
  });

  test("refuses yourself, staff and a deleted user before anything changes", async () => {
    const targets: Array<[User, string]> = [
      [user("staff", { staffMember: { disabledAt: null } }), "cannot_suspend_yourself"],
      [user("other", { staffMember: { disabledAt: null } }), "user_is_staff"],
      [user("other", { clerkId: "clerk-allowlisted" }), "user_is_staff"],
      [user("other", { deletedAt: new Date() }), "user_deleted"],
    ];
    for (const [target, outcome] of targets) {
      const world = build({ users: [target] });
      expect(await code(world.suspensions.suspendUser(target.id, withWorkspaces, request))).toBe(outcome);
      expect(world.users.get(target.id)!.suspendedAt).toBeNull();
      expect(world.bans).toEqual([]);
    }
  });

  test("stays blocked when Clerk fails, and running it again retries the ban only", async () => {
    const world = build();
    world.clerk.down = true;
    const first = await world.suspensions.suspendUser("owner", withWorkspaces, request);
    expect(first.signInBlocked).toBe(false);
    const suspendedAt = world.users.get("owner")!.suspendedAt;
    expect(suspendedAt).toBeInstanceOf(Date);
    expect(world.finished.at(-1)).toMatchObject({ status: "succeeded", changes: { signInBan: "not confirmed" } });

    world.clerk.down = false;
    const again = await world.suspensions.suspendUser("owner", { ...withWorkspaces, reason: "A second reason." }, request);
    expect(again).toEqual({ userId: "owner", signInBlocked: true, workspacesSuspended: 0 });
    expect(world.users.get("owner")).toMatchObject({ suspendedAt, suspensionReason: reason.reason });
  });

  test("unsuspending changes nothing until Clerk has lifted the ban", async () => {
    const world = build({ users: [user("owner", { suspendedAt: new Date() })] });
    world.clerk.down = true;
    expect(await code(world.suspensions.unsuspendUser("owner", reason, request))).toBe("sign_in_unban_failed");
    await expect(world.suspensions.unsuspendUser("owner", reason, request)).rejects.toMatchObject({ rerunnable: true });
    expect(world.users.get("owner")!.suspendedAt).toBeInstanceOf(Date);

    world.clerk.down = false;
    await world.suspensions.unsuspendUser("owner", reason, request);
    expect(world.users.get("owner")!.suspendedAt).toBeNull();
    expect(world.bans).toEqual(["unban:clerk-owner"]);
  });
});
