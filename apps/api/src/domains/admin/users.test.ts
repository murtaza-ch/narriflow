import { describe, expect, test } from "bun:test";
import { type ClerkSessionsClient, clerkSessionDirectory } from "./clerk-sessions";

/** A Clerk that holds live session IDs. `stuck` refuse to be revoked; `gone` ended on their own. */
function clerk(ids: string[], options: { stuck?: string[]; gone?: string[] } = {}) {
  const live = new Set(ids);
  const revoked: string[] = [];
  const client = {
    sessions: {
      async getSessionList({ status, limit, offset }: { status: string; limit: number; offset: number }) {
        const data = status === "active" ? [...live].slice(offset, offset + limit).map((id) => ({ id })) : [];
        return { data, totalCount: live.size };
      },
      async revokeSession(id: string) {
        if (options.stuck?.includes(id)) throw new Error("Clerk refused");
        live.delete(id);
        if (options.gone?.includes(id)) throw new Error("Session already ended");
        revoked.push(id);
      },
    },
    users: {},
  } as unknown as ClerkSessionsClient;
  return { directory: clerkSessionDirectory(() => client), live, revoked };
}

const ids = (count: number) => Array.from({ length: count }, (_, index) => `sess_${index}`);

describe("sign out everywhere", () => {
  test("ends every session across pages", async () => {
    const { directory, live, revoked } = clerk(ids(230));
    expect(await directory.revokeAll("user_1")).toBe(230);
    expect(revoked).toHaveLength(230);
    expect(live.size).toBe(0);
  });

  test("a session that ended on its own is not a failure", async () => {
    const { directory, live } = clerk(ids(3), { gone: ["sess_1"] });
    expect(await directory.revokeAll("user_1")).toBe(3);
    expect(live.size).toBe(0);
  });

  test("a session that stays live fails the action after the others are ended", async () => {
    const { directory, live } = clerk(ids(3), { stuck: ["sess_0"] });
    await expect(directory.revokeAll("user_1")).rejects.toThrow("Clerk refused");
    expect([...live]).toEqual(["sess_0"]);
  });
});
