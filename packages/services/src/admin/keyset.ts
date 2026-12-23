import { type AdminPage, type AdminSort, parseAdminSort } from "@narriflow/validators/admin/list";
import { API_PLATFORM_ERROR_CODES } from "@narriflow/validators/api/errors";
import { isUuid } from "@narriflow/validators/identifiers";
import { ExpectedDomainFailureError } from "../expected-domain-failure";

export type KeysetValue = Date | string | number | null;

export interface KeysetPosition {
  value: KeysetValue;
  id: string;
}

/** Prisma arguments for the rows after the cursor, ordered by the sort column then ID. */
export interface KeysetClause {
  /** Empty on the first page. Combine with the list's filters under `AND`. */
  where: Record<string, unknown>;
  orderBy: Array<Record<string, unknown>>;
  take: number;
}

interface KeysetOptions<Row> {
  sort: AdminSort;
  cursor?: string;
  limit: number;
  type: "date" | "string" | "number";
  /** Rows without a value come last in both directions. */
  nullable?: boolean;
  /**
   * Reads one range; a nullable sort may ask twice. `clause(column)` names the
   * database column when it is not the sort field.
   */
  rows(clause: (column?: string) => KeysetClause): Promise<Row[]>;
  position(row: Row): KeysetPosition;
}

function invalidCursor() {
  return new ExpectedDomainFailureError({
    code: API_PLATFORM_ERROR_CODES.invalidCursor,
    kind: "invalid",
    message: "This page link is no longer valid. Go back to the first page.",
  });
}

export function encodeCursor(sort: string, { value, id }: KeysetPosition): string {
  return Buffer.from(JSON.stringify([sort, value, id])).toString("base64url");
}

/** A cursor belongs to one sort: another sort's position means nothing in this order. */
function decodeCursor(
  cursor: string,
  { sort, type, nullable }: Pick<KeysetOptions<never>, "sort" | "type" | "nullable">,
): KeysetPosition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  if (!Array.isArray(parsed) || parsed.length !== 3 || parsed[0] !== sort) throw invalidCursor();
  const [, value, id] = parsed as [string, unknown, unknown];
  if (!isUuid(id)) throw invalidCursor();
  if (value === null) {
    if (!nullable) throw invalidCursor();
    return { value: null, id };
  }
  if (type === "number") {
    if (typeof value !== "number") throw invalidCursor();
    return { value, id };
  }
  if (typeof value !== "string") throw invalidCursor();
  if (type === "string") return { value, id };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw invalidCursor();
  return { value: date, id };
}

/**
 * One page of an admin list, ordered by (sort column, ID) so equal values are
 * neither skipped nor repeated. No total count is read.
 *
 * Every read is one range of the (column, ID) index, so page 400 costs what
 * page 1 does. That is why a cursor also bounds the column on its own: an
 * index cannot start from the `OR`. It is also why rows without a value, which
 * come last, are a second read and not `NULLS LAST`.
 */
export async function keysetPage<Row>(options: KeysetOptions<Row>): Promise<AdminPage<Row>> {
  const { field, direction } = parseAdminSort(options.sort);
  const after = direction === "asc" ? "gt" : "lt";
  const position = options.cursor ? decodeCursor(options.cursor, options) : null;
  const wanted = options.limit + 1;

  const valued = (column: string): KeysetClause["where"] => {
    if (!position) return options.nullable ? { [column]: { not: null } } : {};
    return {
      [column]: { [`${after}e`]: position.value },
      OR: [{ [column]: { [after]: position.value } }, { id: { [after]: position.id } }],
    };
  };
  const rows =
    position?.value === null
      ? []
      : await options.rows((column = field) => ({
          where: valued(column),
          orderBy: [{ [column]: direction }, { id: direction }],
          take: wanted,
        }));
  if (options.nullable && rows.length < wanted) {
    const rest = await options.rows((column = field) => ({
      where: { [column]: null, ...(position?.value === null ? { id: { [after]: position.id } } : {}) },
      orderBy: [{ id: direction }],
      take: wanted - rows.length,
    }));
    rows.push(...rest);
  }

  const items = rows.slice(0, options.limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > options.limit && last ? encodeCursor(options.sort, options.position(last)) : null,
  };
}

/** One page of a timeline read from several tables, each in the order they share: time, then ID. */
export function mergeActivity<Row extends { at: Date; id: string }>(
  rows: Row[],
  direction: "asc" | "desc",
  take: number,
): Row[] {
  const sign = direction === "asc" ? 1 : -1;
  return rows
    .sort((a, b) => sign * (a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))
    .slice(0, take);
}
