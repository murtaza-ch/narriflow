import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// PostgreSQL gates are disabled, so this pins the backfill's text: a link or
// Drive import still open as a draft gets the record a fresh Commit writes
// (first version, the Project's language, no Finishing), so Resume reaches it.
const sql = readFileSync(
  join(import.meta.dir, "../prisma/migrations/20261128130000_content_pack_configure_draft/migration.sql"),
  "utf8",
);
const backfill = sql.slice(sql.indexOf('UPDATE "ContentPack"'));

test("open link and Drive drafts get a first-version Configure record", () => {
  expect(backfill).toContain("'version', 1,");
  expect(backfill).toContain(`'languageCode', p."languageCode",`);
  expect(backfill).toContain("'finishing', 'null'::jsonb");
});

test("only open drafts of link imports without a record are backfilled", () => {
  expect(backfill).toContain('p."id" = cp."projectId"');
  expect(backfill).toContain('AND cp."draft"');
  expect(backfill).toContain('AND cp."configureDraft" IS NULL');
  expect(backfill).toContain(`AND p."sourceType" IN ('youtube', 'link')`);
});
