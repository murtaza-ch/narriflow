import { describe, expect, test } from "bun:test";
import {
  adminUserActivityQuery,
  adminUserApiKeysQuery,
  adminUsersListQuery,
  adminUserWorkspacesQuery,
} from "@narriflow/validators/admin/users";
import { createAdminUsers, userFilters, userSearch, userStaffRole, userStatus, userWorkspaceFilters } from "./users";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const NOW = new Date("2026-12-22T10:00:00.000Z");

describe("user search", () => {
  test("reads an ID, a Clerk ID, an address and a name apart", () => {
    expect(userSearch(ID)).toEqual({ id: ID });
    expect(userSearch("user_2abc")).toEqual({ clerkId: "user_2abc" });
    expect(userSearch("sam@")).toEqual({ primaryEmail: { contains: "sam@", mode: "insensitive" } });
    const word = (value: string) => ({
      OR: ["firstName", "lastName", "primaryEmail"].map((column) => ({
        [column]: { contains: value, mode: "insensitive" },
      })),
    });
    expect(userSearch("sam  lee")).toEqual({ AND: [word("sam"), word("lee")] });
  });
});

describe("user filters", () => {
  const filters = (search: Record<string, string>, taggedIds: string[] = []) =>
    userFilters(adminUsersListQuery.parse(search), { staffIds: [ID], taggedIds, now: NOW });
  const staff = { id: { in: [ID] }, deletedAt: null, suspendedAt: null };

  test("staff is a live account with a staff role, and `false` is everyone else", () => {
    expect(filters({ staff: "true" })).toEqual([staff]);
    expect(filters({ staff: "false" })).toEqual([{ NOT: staff }]);
  });

  test("a suspended status leaves out deleted accounts", () => {
    expect(filters({ status: "suspended" })).toEqual([{ OR: [{ deletedAt: null, suspendedAt: { not: null } }] }]);
  });

  test("a tag nobody carries matches nobody", () => {
    expect(filters({ tag: "VIP" })).toEqual([{ id: { in: [] } }]);
  });
});

describe("staff role shown for a user", () => {
  const user = { clerkId: "user_1", deletedAt: null, suspendedAt: null, staffMember: null };
  const member = { role: "support" as const, disabledAt: null };

  test("matches what staff admission would give", () => {
    const allowlist = new Set(["user_founder"]);
    expect(userStaffRole(user, allowlist)).toBeNull();
    expect(userStaffRole({ ...user, staffMember: member }, allowlist)).toBe("support");
    expect(userStaffRole({ ...user, staffMember: { ...member, disabledAt: NOW } }, allowlist)).toBeNull();
    expect(userStaffRole({ ...user, clerkId: "user_founder" }, allowlist)).toBe("owner");
    expect(userStaffRole({ ...user, staffMember: member, suspendedAt: NOW }, allowlist)).toBeNull();
    expect(userStaffRole({ ...user, clerkId: "user_founder", deletedAt: NOW }, allowlist)).toBeNull();
  });

  test("a deleted account reads as deleted even when also suspended", () => {
    expect(userStatus({ deletedAt: NOW, suspendedAt: NOW })).toBe("deleted");
  });
});

describe("a user's lists", () => {
  const users = (db: object) =>
    createAdminUsers({
      allowlist: new Set(),
      sessions: {} as never,
      actions: {} as never,
      database: () => db as never,
    });

  test("Workspaces are narrowed by name, role and status on the membership's Workspace", () => {
    const query = adminUserWorkspacesQuery.parse({ q: "lantern", role: "owner", status: "active,restricted" });
    expect(userWorkspaceFilters(ID, query)).toEqual([
      { userId: ID },
      { workspace: { name: { contains: "lantern", mode: "insensitive" } } },
      { role: { in: ["owner"] } },
      { workspace: { status: { in: ["active", "restricted"] } } },
    ]);
  });

  test("API keys come a page at a time, and a missing user has none to show", async () => {
    const key = (id: string, revokedAt: Date | null) => ({ id, name: "Zapier", prefix: "nf", scopes: [], lastUsedAt: null, revokedAt, createdAt: NOW });
    const reads: unknown[] = [];
    let found: object | null = { id: ID };
    const service = users({
      user: { findUnique: async () => found },
      apiKey: {
        findMany: async (args: unknown) => {
          reads.push(args);
          return [key(ID, NOW), key(ID.replace("0f", "1f"), NOW)];
        },
      },
    });
    const query = adminUserApiKeysQuery.parse({ active: "false", limit: "1" });

    const page = await service.apiKeys(ID, query);
    expect(page?.items).toEqual([{ ...key(ID, null), revokedAt: NOW.toISOString(), createdAt: NOW.toISOString() }]);
    expect(page?.nextCursor).toEqual(expect.any(String));
    expect(reads).toMatchObject([
      { where: { AND: [{ userId: ID }, { revokedAt: { not: null } }, {}] }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 2 },
    ]);
    found = null;
    expect(await service.apiKeys(ID, query)).toBeNull();
  });

  test("activity names each Workspace from one read of the page's", async () => {
    const reads: unknown[] = [];
    const service = users({
      user: { findUnique: async () => ({ id: ID }) },
      programAnalyticsEvent: {
        findMany: async () => [
          { id: ID, createdAt: NOW, workspaceId: "w1", type: "clip.exported" },
          { id: ID.replace("0f", "1f"), createdAt: NOW, workspaceId: "gone", type: "clip.exported" },
          { id: ID.replace("0f", "2f"), createdAt: NOW, workspaceId: "w1", type: "clip.exported" },
        ],
      },
      workspace: {
        findMany: async (args: unknown) => {
          reads.push(args);
          return [{ id: "w1", name: "Lantern" }];
        },
      },
    });

    const page = await service.activity(ID, adminUserActivityQuery.parse({ kind: "event" }));
    expect(page?.items.map((entry) => ("workspaceName" in entry ? entry.workspaceName : undefined)).sort()).toEqual(["Lantern", "Lantern", null]);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({ where: { id: { in: expect.arrayContaining(["w1", "gone"]) } } });
  });
});
