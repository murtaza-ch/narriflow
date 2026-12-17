import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";

/** Text guards for SQL no suite runs: the PostgreSQL gates are disabled, so the statements are read. */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const migrations = new URL("../../db/prisma/migrations/", import.meta.url);
const migrationDir = "20261205000000_clip_preparation_window_binding";

describe("admission query (a)", () => {
  const source = read("./clip-preparation.ts");
  const start = source.indexOf("completed: async () =>"), query = source.slice(start, source.indexOf("exact:", start));

  test("both JSON filters sit before the LIMIT, so rejected history cannot hide the usable row", () => {
    const limit = query.indexOf("LIMIT 2");
    expect(limit).toBeGreaterThan(0);
    expect(query.indexOf(`#>> '{preview,storageKey}'`)).toBeGreaterThan(0);
    expect(query.indexOf(`#>> '{preview,storageKey}'`)).toBeLessThan(limit);
    expect(query.indexOf(`'{layout,reason}'`)).toBeGreaterThan(0);
    expect(query.indexOf(`'{layout,reason}'`)).toBeLessThan(limit);
    expect(query).toContain("IS DISTINCT FROM 'analysis_unavailable'");
    expect(query).not.toContain("failed");
  });

  test("the exact-key read and the bounded covering read filter in-flight rows only", () => {
    expect(source).toContain(`const inFlight = { status: { in: ["queued", "running"] } }`);
    expect(source).toMatch(/exact: bindingHash => tx\.clipPreparation\.findFirst\(\{ where: \{ \.\.\.scope, bindingHash, \.\.\.inFlight \} \}\)/);
    expect(source).toMatch(/take: 8/);
  });
});

describe("lock modes", () => {
  const source = read("./clip-preparation.ts");
  const body = (from: string, to: string) => { const start = source.indexOf(from), end = source.indexOf(to, start); expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start); return source.slice(start, end); };
  const order = (text: string, parts: string[]) => { const at = parts.map(part => text.indexOf(part)); expect(at).not.toContain(-1); expect(at).toEqual([...at].sort((a, b) => a - b)); };
  const admission = body("private async inputForGroupIdentity(", "const rows = await tx.$queryRaw<InputSnapshotRead[]>");
  const command = body("private async lockPreparation(", "private async liveInput(");

  test("group admission shares the Workspace, Project and run, and holds only its Clip's lock and its own rows exclusive", () => {
    order(admission, ['lockWorkspaceUsage(tx, run.project.workspaceId, "shared")', `pg_advisory_xact_lock_shared(hashtextextended(\${run.projectId}, 0))`, "lockClipPreparations(tx, initial.clipId)",
      `FROM "Project" WHERE id = \${run.projectId}::uuid FOR KEY SHARE`, `FROM "WorkflowRun" WHERE id = \${initial.workflowRunId}::uuid FOR SHARE`, "FOR UPDATE OF g", "FOR UPDATE OF c"]);
    expect(admission).not.toContain("pg_advisory_xact_lock(");
  });

  test("a preparation command takes the same Clip lock at the same place, before its row", () => {
    order(command, ['preparation."clipId"', 'lockWorkspaceUsage(tx, initial.workspaceId, "shared")', `pg_advisory_xact_lock_shared(hashtextextended(\${initial.projectId}, 0))`,
      "lockClipPreparations(tx, initial.clipId)", "FOR KEY SHARE", "FOR UPDATE OF preparation"]);
    expect(command).not.toContain("pg_advisory_xact_lock(");
  });

  test("the Clip lock is exclusive and named by the Clip alone", () => {
    expect(body("async function lockClipPreparations(", "/** Owns immutable")).toContain("pg_advisory_xact_lock(hashtextextended($" + "{`clip_preparation:$" + "{clipId}`}, 0))");
    expect(source.match(/lockClipPreparations\(tx, initial\.clipId\)/g)).toHaveLength(2);
  });
});

describe("restore candidate SQL", () => {
  const source = read("./execution-preparation-restore.ts");
  const candidates = source.slice(source.indexOf("const candidates=await"), source.indexOf("const target=candidates[0]"));

  test("filters by engine, joins the clip, carries the same JSON filters, and neither reads an editor revision nor restores a failed row", () => {
    expect(candidates).toContain(`job."engineHash"=\${service.engineHash}`);
    expect(candidates).toContain(`JOIN "Clip" c ON c.id=job."clipId"`);
    expect(candidates).toContain(`#>> '{preview,storageKey}'=c."previewStorageKey"`);
    expect(candidates).toContain(`'{layout,reason}'`);
    expect(candidates).not.toContain("editorRevision");
    expect(candidates).not.toContain("'failed'");
  });

  test("the group pick no longer reads the export identity", () => {
    expect(source).not.toContain("exportIdentity");
    expect(source).not.toContain("editorRevision");
  });
});

describe("the migration", () => {
  const sql = read(`../../db/prisma/migrations/${migrationDir}/migration.sql`);
  const code = sql.split("\n").filter(line => !line.trimStart().startsWith("--")).join("\n");

  test("is one transaction and adds, then rewrites the trigger function, then drops", () => {
    expect(code.trimStart().startsWith("BEGIN;")).toBe(true);
    expect(code.trimEnd().endsWith("COMMIT;")).toBe(true);
    const add = code.indexOf("ADD COLUMN"), replace = code.indexOf("CREATE OR REPLACE FUNCTION"), drop = code.indexOf("DROP COLUMN");
    expect(add).toBeGreaterThan(0);
    expect(add).toBeLessThan(replace);
    expect(replace).toBeLessThan(drop);
  });

  test("the function's frozen-column list is exactly the design's, with the window and colour in and the editor revision out", () => {
    const row = /ROW\(NEW\.([^)]*)\) IS DISTINCT FROM/.exec(code)![1]!.split(",NEW.").map(column => column.replaceAll('"', "").replace(/^NEW\./, ""));
    expect(row).toEqual(["projectId", "clipId", "sourceRevision", "windowStartMs", "windowEndMs", "audiogramColor", "bindingHash", "engineHash", "inputHash", "inputStorageKey",
      "inputEtag", "inputByteLength", "inputChecksumSha256", "deploymentEpoch", "operationDeadlineAt", "createdAt"]);
    expect(code.match(/ROW\(OLD\./)).not.toBeNull();
    expect(code).not.toMatch(/ROW\([^)]*editorRevision/);
  });

  test("the check accepts [0,0] and keeps the colour pattern; one in-flight row per key replaces the full unique", () => {
    expect(code).toContain(`"windowStartMs" >= 0 AND "windowEndMs" >= "windowStartMs"`);
    expect(code).toContain(`CREATE UNIQUE INDEX "ClipPreparation_in_flight_key" ON "ClipPreparation"("clipId","bindingHash","deploymentEpoch")`);
    expect(code).toContain("WHERE status IN ('queued','running')");
    expect(code).toContain(`DROP CONSTRAINT "ClipPreparation_clipId_bindingHash_deploymentEpoch_key"`);
  });

  test("no UPDATE or DELETE touches ClipPreparation, and no stored input column is dropped (the unapplied-history variant never created one)", () => {
    expect(code).not.toMatch(/\bUPDATE\b/i);
    expect(code).not.toMatch(/\bDELETE\b/i);
    expect(code).not.toContain('DROP COLUMN "input"');
  });

  test("the unapplied migration it replaces is gone and the new one exists", () => {
    expect(existsSync(new URL("20261204150000_clip_preparation_input", migrations))).toBe(false);
    expect(readdirSync(migrations)).toContain(migrationDir);
  });
});
