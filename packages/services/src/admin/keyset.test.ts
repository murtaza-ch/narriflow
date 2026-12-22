import { describe, expect, test } from "bun:test";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import { encodeCursor, type KeysetClause, keysetPage } from "./keyset";

type Row = { id: string; at: Date | null };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const day = (n: number) => new Date(Date.UTC(2026, 0, n));

/** Ties on 2 January and two rows with no value. */
const ROWS: Row[] = [
  { id: uuid(1), at: day(2) },
  { id: uuid(2), at: day(1) },
  { id: uuid(3), at: day(2) },
  { id: uuid(4), at: null },
  { id: uuid(5), at: day(3) },
  { id: uuid(6), at: day(2) },
  { id: uuid(7), at: null },
];

const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : (value as string));

/** Just enough of Prisma's filter and ordering to run a keyset clause. */
function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Record<string, unknown>[]).some((branch) => matches(row, branch));
    const value = row[key as keyof Row];
    if (condition === null) return value === null;
    if (condition instanceof Date || typeof condition !== "object") return comparable(value) === comparable(condition);
    if (value === null) return false;
    const [operator, bound] = Object.entries(condition as Record<string, unknown>)[0] as [string, unknown];
    if (operator === "not") return value !== bound;
    if (operator.endsWith("e") && comparable(value) === comparable(bound)) return true;
    return operator.startsWith("gt") ? comparable(value) > comparable(bound) : comparable(value) < comparable(bound);
  });
}

function find(rows: Row[], clause: KeysetClause): Row[] {
  return rows
    .filter((row) => matches(row, clause.where))
    .sort((a, b) => {
      for (const order of clause.orderBy) {
        const [key, direction] = Object.entries(order)[0] as [keyof Row, string];
        const [left, right] = [a[key], b[key]];
        if (comparable(left) === comparable(right)) continue;
        return (comparable(left) < comparable(right) ? -1 : 1) * (direction === "asc" ? 1 : -1);
      }
      return 0;
    })
    .slice(0, clause.take);
}

const page = (sort: string, cursor?: string, limit = 2) =>
  keysetPage<Row>({
    sort,
    cursor,
    limit,
    type: "date",
    nullable: true,
    rows: async (clause) => find(ROWS, clause()),
    position: (row) => ({ value: row.at, id: row.id }),
  });

async function walk(sort: string, limit: number) {
  const seen: number[] = [];
  let cursor: string | undefined;
  do {
    const result = await page(sort, cursor, limit);
    seen.push(...result.items.map((row) => Number(row.id.slice(-12))));
    cursor = result.nextCursor ?? undefined;
  } while (cursor);
  return seen;
}

describe("keysetPage", () => {
  test.each([1, 2, 3, 7, 10])("pages of %i cover ties and missing values once, newest first", async (limit) => {
    expect(await walk("at:desc", limit)).toEqual([5, 6, 3, 1, 2, 7, 4]);
  });

  test.each([1, 2, 3, 7])("pages of %i ascending keep missing values last", async (limit) => {
    expect(await walk("at:asc", limit)).toEqual([2, 1, 3, 6, 5, 4, 7]);
  });

  test("a cursor bounds the sort column on its own, so an index can start there", async () => {
    const clauses: KeysetClause[] = [];
    await keysetPage<Row>({
      sort: "at:desc",
      cursor: encodeCursor("at:desc", { value: day(2), id: uuid(3) }),
      limit: 2,
      type: "date",
      rows: async (clause) => {
        clauses.push(clause());
        return [];
      },
      position: (row) => ({ value: row.at, id: row.id }),
    });
    expect(clauses.map((clause) => clause.where.at)).toEqual([{ lte: day(2) }]);
  });

  test("the last full page has no next cursor", async () => {
    expect((await page("at:desc", undefined, ROWS.length)).nextCursor).toBeNull();
  });

  test("refuses a cursor from another sort, another type or nowhere", async () => {
    const { nextCursor } = await page("at:desc");
    const refused = [
      nextCursor as string,
      encodeCursor("at:asc", { value: "not a date", id: uuid(1) }),
      encodeCursor("at:asc", { value: 3, id: uuid(1) }),
      encodeCursor("at:asc", { value: day(1), id: "1 OR 1=1" }),
      "not-a-cursor",
    ];
    for (const cursor of refused) {
      const error = await page("at:asc", cursor).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(ExpectedDomainFailureError);
      expect((error as ExpectedDomainFailureError).code).toBe("invalid_cursor");
    }
  });
});
