import { expect, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import { expireCleanupObligationPage } from "./execution-ledger-retention";

test("a completed cleanup row stays while another obligation for its key is open", async () => {
  const statements: string[] = [];
  const tx = {
    $queryRaw: async (query: Prisma.Sql) => { statements.push(query.strings.join("?")); return []; },
    $executeRaw: async () => 0,
  };
  await expireCleanupObligationPage(tx as never, { deploymentEpoch: 1, cutoff: new Date("2026-12-21T00:00:00.000Z"), after: null, limit: 32 });
  const sql = statements[0]!.replace(/\s+/g, " ");
  expect(sql).toContain('FROM "MediaCleanupObligation" WHERE');
  expect(sql).toContain('NOT EXISTS (SELECT 1 FROM "ExecutionArtifact" artifact WHERE artifact."storageKey" = "MediaCleanupObligation"."objectKey")');
  expect(sql).toContain('NOT EXISTS (SELECT 1 FROM "MediaCleanupObligation" pending WHERE pending."objectKey" = "MediaCleanupObligation"."objectKey" AND pending."completedAt" IS NULL)');
});
