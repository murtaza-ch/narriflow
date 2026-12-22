import { expect, test } from "bun:test";
import { createDatabaseTestContext } from "@narriflow/db/testing";
import type { PrismaClient } from "@prisma/client";
import { markUserDeletedByClerkId } from "./identity";

const database = createDatabaseTestContext();

test(
  "a Clerk deletion locks the person before the Workspaces they own, as suspension does",
  database.bind(async () => {
    const locks: string[] = [];
    const none = async () => ({ count: 0 });
    const tx = {
      $executeRaw: async () => 0,
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join("?");
        if (sql.includes("FOR ")) locks.push(sql.includes('FROM "User"') ? "user" : "workspace");
        return [];
      },
      clerkDeletedIdentity: { upsert: none },
      user: { findUnique: async () => ({ id: "user-1", deletedAt: null }), updateMany: none },
      authIdentity: { deleteMany: none },
      apiKey: { updateMany: none },
      standingGrant: { findMany: async () => [] },
      workspaceMember: { findMany: async () => [] },
    };
    database.client = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) } as unknown as PrismaClient;

    await markUserDeletedByClerkId("clerk_1");

    expect(locks[0]).toBe("user");
    expect(locks).toContain("workspace");
  }),
);
