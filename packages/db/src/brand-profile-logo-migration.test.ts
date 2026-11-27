import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// PostgreSQL gates are disabled, so this pins the owner rule's text: the
// migration copies the last live column holding each logo key, and a personal
// profile's looks normally carry the personal Workspace's id.
const sql = readFileSync(
  join(import.meta.dir, "../prisma/migrations/20261128120000_brand_profile_logo/migration.sql"),
  "utf8",
);

test("a personal profile takes the logo of a look in its personal Workspace", () => {
  const personalBranch = sql.slice(sql.indexOf('p."workspaceId" IS NULL AND ('));
  expect(personalBranch).toContain('w."id" = t."workspaceId" AND w."personalOwnerUserId" = p."userId"');
  expect(personalBranch).toContain('(t."workspaceId" IS NULL AND t."userId" = p."userId")');
});

test("a Workspace profile only takes the logo of a look in its own Workspace", () => {
  expect(sql).toContain('(p."workspaceId" IS NOT NULL AND t."workspaceId" = p."workspaceId")');
  expect(sql).toContain('octet_length(t."logoStorageKey") <= 1024');
});
