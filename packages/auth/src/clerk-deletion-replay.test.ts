import { describe, expect, test } from "bun:test";
import { replayClerkDeletions, type ClerkDeletionReplayPorts } from "./clerk-deletion-replay";

function ports(users: string[], gone: Set<string>, marked: string[], failOn?: string): ClerkDeletionReplayPorts {
  return {
    listLiveUsers: async (after, take) => {
      const start = after ? users.indexOf(after) + 1 : 0;
      return users.slice(start, start + take).map((id) => ({ id, clerkId: `clerk_${id}` }));
    },
    clerkUserExists: async (clerkId) => {
      if (clerkId === failOn) throw new Error("Clerk user directory is unavailable");
      return !gone.has(clerkId);
    },
    markDeleted: async (clerkId) => {
      marked.push(clerkId);
    },
  };
}

describe("restore replay of Clerk deletions", () => {
  const users = ["a", "b", "c", "d", "e"];

  test("erases every live User that Clerk no longer has, across pages", async () => {
    const marked: string[] = [];
    const result = await replayClerkDeletions(ports(users, new Set(["clerk_b", "clerk_e"]), marked), { apply: true, pageSize: 2 });
    expect(result).toEqual({ checked: 5, missingFromClerk: ["clerk_b", "clerk_e"] });
    expect(marked).toEqual(["clerk_b", "clerk_e"]);
  });

  test("a dry run only lists them", async () => {
    const marked: string[] = [];
    const result = await replayClerkDeletions(ports(users, new Set(["clerk_c"]), marked), { apply: false, pageSize: 10 });
    expect(result.missingFromClerk).toEqual(["clerk_c"]);
    expect(marked).toEqual([]);
  });

  test("an unknown Clerk answer stops the replay instead of erasing", async () => {
    const marked: string[] = [];
    await expect(replayClerkDeletions(ports(users, new Set(["clerk_d"]), marked, "clerk_c"), { apply: true })).rejects.toThrow("unavailable");
    expect(marked).toEqual([]);
  });
});
