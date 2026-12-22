import { describe, expect, test } from "bun:test";
import { adminStaffListQuery } from "@narriflow/validators/admin/staff";
import type { Prisma } from "@prisma/client";
import { addStaffMember, type StaffListAccount, staffRows, updateStaffMember } from "./staff";

const now = new Date("2026-12-22T12:00:00.000Z");
const NOBODY: ReadonlySet<string> = new Set();

function account(id: string, role: "owner" | "admin" | null, extra: Partial<StaffListAccount> = {}): StaffListAccount {
  return {
    id,
    clerkId: `clerk_${id}`,
    primaryEmail: `${id}@example.com`,
    firstName: null,
    lastName: null,
    imageUrl: null,
    lastSignInAt: null,
    deletedAt: null,
    suspendedAt: null,
    staffMember: role ? { role, disabledAt: null, createdAt: now } : null,
    ...extra,
  };
}

/** A transaction over a handful of accounts that records what it writes. */
function build(...accounts: StaffListAccount[]) {
  const writes: unknown[] = [];
  const tx = {
    $queryRaw: async () => [],
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => accounts.find((row) => row.id === where.id) ?? null,
      findFirst: async ({ where }: { where: { primaryEmail: { equals: string } } }) =>
        accounts.find((row) => row.primaryEmail === where.primaryEmail.equals) ?? null,
    },
    staffMember: {
      create: async (args: unknown) => void writes.push(args),
      update: async (args: unknown) => void writes.push(args),
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, writes };
}

const boss = account("boss", "owner");

describe("changing staff", () => {
  test("nobody changes their own access", async () => {
    const { tx, writes } = build(boss);
    await expect(updateStaffMember(tx, "boss", { role: "viewer" }, "boss", NOBODY)).rejects.toMatchObject({
      code: "staff_self_change",
    });
    await expect(updateStaffMember(tx, "boss", { disabled: true }, "boss", NOBODY)).rejects.toMatchObject({
      code: "staff_self_change",
    });
    expect(writes).toEqual([]);
  });

  // Two Owners removing each other run one after the other; the second is no longer an Owner.
  test.each([
    ["demoted", account("gone", "admin")],
    ["disabled", account("gone", "owner", { staffMember: { role: "owner", disabledAt: now, createdAt: now } })],
    ["suspended", account("gone", "owner", { suspendedAt: now })],
  ])("an author who was %s meanwhile changes nothing", async (_name, author) => {
    const { tx, writes } = build(boss, author);
    await expect(updateStaffMember(tx, "boss", { disabled: true }, "gone", NOBODY)).rejects.toMatchObject({
      code: "owner_required",
    });
    expect(writes).toEqual([]);
  });

  test("an allowlisted Owner cannot be changed, and may change others without a record", async () => {
    const founder = account("founder", null);
    const allowlist = new Set(["clerk_founder"]);
    await expect(
      updateStaffMember(build(boss, founder).tx, "founder", { disabled: true }, "boss", allowlist),
    ).rejects.toMatchObject({ code: "staff_allowlisted" });
    const { tx, writes } = build(boss, founder);
    const outcome = await updateStaffMember(tx, "boss", { role: "admin" }, "founder", allowlist, now);
    expect(outcome.changes).toEqual({ before: { role: "owner" }, after: { role: "admin" } });
    expect(writes).toEqual([{ where: { userId: "boss" }, data: { role: "admin" } }]);
  });

  test("disabling stamps the time; repeating it is refused", async () => {
    const member = account("sam", "admin");
    const { tx, writes } = build(boss, member);
    await updateStaffMember(tx, "sam", { disabled: true }, "boss", NOBODY, now);
    expect(writes).toEqual([{ where: { userId: "sam" }, data: { disabledAt: now } }]);
    await expect(updateStaffMember(tx, "sam", { disabled: false }, "boss", NOBODY)).rejects.toMatchObject({
      code: "staff_unchanged",
    });
  });

  test.each([
    ["nobody@example.com", "account_not_found"],
    ["sam@example.com", "already_staff"],
    ["out@example.com", "account_suspended"],
    ["founder@example.com", "staff_allowlisted"],
  ])("adding %s is refused with %s", async (email, code) => {
    const { tx, writes } = build(
      boss,
      account("sam", "admin"),
      account("out", null, { suspendedAt: now }),
      account("founder", null),
    );
    await expect(
      addStaffMember(tx, { email, role: "viewer" }, "boss", new Set(["clerk_founder"])),
    ).rejects.toMatchObject({ code });
    expect(writes).toEqual([]);
  });

  test("adds an existing account", async () => {
    const { tx, writes } = build(boss, account("new", null));
    const outcome = await addStaffMember(tx, { email: "new@example.com", role: "support" }, "boss", NOBODY);
    expect(outcome.targetId).toBe("new");
    expect(writes).toEqual([{ data: { userId: "new", role: "support", addedByUserId: "boss" } }]);
  });
});

describe("staffRows", () => {
  const list = (accounts: StaffListAccount[], search: Record<string, string> = {}) =>
    staffRows(accounts, new Map(), new Set(["clerk_founder"]), adminStaffListQuery.parse(search));

  test("shows the role in effect, as admission resolves it", () => {
    const disabledRecord = { role: "viewer" as const, disabledAt: now, createdAt: now };
    const rows = list([
      account("founder", null, { staffMember: disabledRecord }),
      account("out", "admin", { suspendedAt: now }),
      account("off", null, { staffMember: disabledRecord }),
      account("deleted", "admin", { deletedAt: now }),
      account("stranger", null),
    ]);
    expect(rows.map((row) => [row.userId, row.role, row.status, row.allowlisted])).toEqual([
      ["founder", "owner", "active", true],
      ["out", "admin", "suspended", false],
      ["off", "viewer", "disabled", false],
    ]);
  });

  test("sorts by rank and keeps rows without a value last", () => {
    const rows = list(
      [account("a", "admin"), account("b", "owner", { lastSignInAt: now }), account("founder", null)],
      { sort: "lastSignInAt:asc" },
    );
    expect(rows.map((row) => row.userId)[0]).toBe("b");
    expect(list([account("a", "admin"), account("b", "owner")]).map((row) => row.userId)).toEqual(["b", "a"]);
  });
});
