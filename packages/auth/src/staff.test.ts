import { describe, expect, test } from "bun:test";
import type { VerifiedClerkIdentity } from "./clerk";
import { parseStaffAllowlist, resolveStaffActor, type StaffAccount } from "./staff";

const identity = (clerkUserId: string, act = false) =>
  ({ clerkUserId, sessionId: "s", azp: null, act, fva: null }) as unknown as VerifiedClerkIdentity;

const account = (patch: Partial<StaffAccount> = {}): StaffAccount => ({
  id: "user-1",
  primaryEmail: "staff@example.com",
  firstName: "Ada",
  lastName: null,
  imageUrl: null,
  deletedAt: null,
  suspendedAt: null,
  staffMember: { role: "support", disabledAt: null },
  ...patch,
});

function resolve(options: {
  clerkUserId?: string;
  act?: boolean;
  allowlist?: string;
  row: StaffAccount | null;
  provisioned?: StaffAccount;
}) {
  let row = options.row;
  const provisions: string[] = [];
  const result = resolveStaffActor(identity(options.clerkUserId ?? "clerk-1", options.act), {
    allowlist: parseStaffAllowlist(options.allowlist),
    directory: { readAccount: async () => row },
    provision: async (id) => {
      provisions.push(id);
      row = options.provisioned ?? null;
    },
  });
  return { result, provisions };
}

describe("staff resolution", () => {
  test("a staff row gives its role", async () => {
    expect(await resolve({ row: account() }).result).toEqual({
      kind: "platform_staff",
      userId: "user-1",
      clerkUserId: "clerk-1",
      email: "staff@example.com",
      name: "Ada",
      imageUrl: null,
      role: "support",
    });
  });

  test.each([
    ["no row", account({ staffMember: null })],
    ["a disabled row", account({ staffMember: { role: "owner", disabledAt: new Date() } })],
    ["a suspended user", account({ suspendedAt: new Date() })],
    ["a deleted user", account({ deletedAt: new Date() })],
    ["an unknown user", null],
  ])("%s is not staff", async (_name, row) => {
    const run = resolve({ row });
    expect(await run.result).toBeNull();
    expect(run.provisions).toEqual([]);
  });

  test("an allowlisted id is Owner whatever its row says", async () => {
    const disabled = account({ staffMember: { role: "viewer", disabledAt: new Date() } });
    expect(await resolve({ allowlist: " clerk-1 , clerk-2 ", row: disabled }).result).toMatchObject({ role: "owner" });
    expect(await resolve({ allowlist: "clerk-2", row: disabled }).result).toBeNull();
    expect(await resolve({ allowlist: "clerk-1", row: account({ suspendedAt: new Date() }) }).result).toBeNull();
  });

  test("an allowlisted person with no account yet is provisioned once", async () => {
    const run = resolve({ allowlist: "clerk-1", row: null, provisioned: account({ staffMember: null }) });
    expect(await run.result).toMatchObject({ userId: "user-1", role: "owner" });
    expect(run.provisions).toEqual(["clerk-1"]);
  });

  test("an actor session is never staff, not even for an allowlisted id", async () => {
    expect(await resolve({ act: true, allowlist: "clerk-1", row: account() }).result).toBeNull();
  });
});
