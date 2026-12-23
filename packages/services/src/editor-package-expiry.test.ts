import { afterEach, expect, spyOn, test } from "bun:test";
import { EDITOR_PACKAGE_DRAIN_MS } from "@narriflow/validators";
import { Prisma } from "@prisma/client";
import { expireEditorPackagesPage } from "./editor-package-expiry";
import * as recoveryLocks from "./execution-recovery-locks";

const cutoff = new Date("2026-12-23T03:00:00.000Z");
const due = new Date(cutoff.getTime() - EDITOR_PACKAGE_DRAIN_MS);
type Row = { id: string; packageExpiresAt: Date; workspaceId: string; projectId: string };
const row = (n: number, packageExpiresAt: Date): Row => ({ id: `00000000-0000-4000-8000-00000000000${n}`, packageExpiresAt, workspaceId: "workspace", projectId: "project" });

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

/** Package rows behind the page's two statements, each doing what its condition says. */
function database(rows: Row[]) {
  const steps: string[] = [];
  spies.push(spyOn(recoveryLocks, "lockExecutionRecoveryParents").mockImplementation(async (_tx, parents) => { steps.push(`lock ${parents.length}`); }));
  const queries: string[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = Prisma.sql(strings, ...values);
      queries.push(query.sql);
      const [before, ...rest] = query.values as unknown[], limit = rest.at(-1) as number, [at, id] = rest.length > 1 ? rest as [Date, string] : [];
      return rows.filter((item) => item.packageExpiresAt <= (before as Date) && (!at || item.packageExpiresAt > at || (+item.packageExpiresAt === +at && item.id > id!)))
        .sort((a, b) => +a.packageExpiresAt - +b.packageExpiresAt || a.id.localeCompare(b.id)).slice(0, limit)
        .map((item) => ({ id: item.id, at: item.packageExpiresAt, workspaceId: item.workspaceId, projectId: item.projectId }));
    },
    clipExport: { deleteMany: async ({ where }: { where: { id: { in: string[] }; kind: string; packageExpiresAt: { lte: Date } } }) => {
      expect(where.kind).toBe("editor_package");
      const kept = rows.filter((item) => !(where.id.in.includes(item.id) && item.packageExpiresAt <= where.packageExpiresAt.lte));
      steps.push(`delete ${rows.length - kept.length}`);
      rows.splice(0, rows.length, ...kept);
    } },
  } as unknown as Prisma.TransactionClient;
  return { tx, steps, queries };
}
const page = (after: { at: Date; id: string } | null = null, limit = 100) => ({ deploymentEpoch: 1, cutoff, after, limit });

test("deletes packages whose drain has passed, after locking their Projects, and keeps the rest", async () => {
  const rows = [row(1, new Date(due.getTime() - 1)), row(2, due), row(3, new Date(due.getTime() + 1))];
  const { tx, steps, queries } = database(rows);
  expect(await expireEditorPackagesPage(tx, page())).toEqual({ processed: 2, next: null, dispatchIds: [] });
  expect(rows.map((item) => item.id)).toEqual([row(3, due).id]);
  expect(steps).toEqual(["lock 2", "delete 2"]);
  expect(queries[0]).toContain(`e."kind" = 'editor_package'`);
});

test("running it again changes nothing and locks nothing", async () => {
  const { tx, steps } = database([row(1, due)]);
  await expireEditorPackagesPage(tx, page());
  steps.length = 0;
  expect(await expireEditorPackagesPage(tx, page())).toEqual({ processed: 0, next: null, dispatchIds: [] });
  expect(steps).toEqual([]);
});

test("a full page hands on its last position, and the next one finishes the list", async () => {
  const rows = [row(1, due), row(2, due), row(3, due)];
  const { tx } = database(rows);
  const first = await expireEditorPackagesPage(tx, page(null, 2));
  expect(first).toEqual({ processed: 2, next: { at: due, id: row(2, due).id }, dispatchIds: [] });
  expect(await expireEditorPackagesPage(tx, page(first.next, 2))).toMatchObject({ processed: 1, next: null });
  expect(rows).toEqual([]);
});
