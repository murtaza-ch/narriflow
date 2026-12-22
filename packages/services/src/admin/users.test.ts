import { describe, expect, test } from "bun:test";
import { adminUsersListQuery } from "@narriflow/validators/admin/users";
import { userFilters, userSearch, userStaffRole, userStatus } from "./users";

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
    userFilters(adminUsersListQuery.parse(search), { allowlist: new Set(["user_founder"]), taggedIds, now: NOW });
  const staff = {
    deletedAt: null,
    suspendedAt: null,
    OR: [{ clerkId: { in: ["user_founder"] } }, { staffMember: { is: { disabledAt: null } } }],
  };

  test("staff covers the allowlist and live staff rows, and `false` is everyone else", () => {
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
