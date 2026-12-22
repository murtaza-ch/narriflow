import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const prisma = join(import.meta.dir, "../prisma");
/** What a Render Group is. A new column joins this list, or the migration that adds it lets it change. */
const IDENTITY = ["id", "workflowRunId", "workSetGeneration", "clipId", "exportIdentity", "createdAt"];

test("the identity trigger lets every other Render Group column change", () => {
  const model = /^model RenderGroup \{([\s\S]*?)^\}/m.exec(readFileSync(join(prisma, "schema.prisma"), "utf8"))![1]!;
  const columns = [...model.matchAll(/^ {2}(\w+)\s+(?:String|Int|BigInt|Float|Boolean|DateTime|Json|\w+Status|\w+Disposition)\??(?:\s|$)/gm)].map(match => match[1]!);
  const latest = readdirSync(join(prisma, "migrations")).filter(name => !name.endsWith(".toml")).sort()
    .map(name => readFileSync(join(prisma, "migrations", name, "migration.sql"), "utf8"))
    .findLast(sql => sql.includes("FUNCTION render_group_identity_immutable()"))!;
  const allowed = [...latest.matchAll(/to_jsonb\((?:NEW|OLD)\) - ARRAY\[([^\]]*)\]/g)].map(match => [...match[1]!.matchAll(/'(\w+)'/g)].map(name => name[1]!).sort());
  const expected = columns.filter(column => !IDENTITY.includes(column)).sort();
  expect(expected).toContain("status");
  expect(allowed).toEqual([expected, expected]);
});
