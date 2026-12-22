import type { AdminPage } from "@narriflow/validators/admin/list";
import { API_PLATFORM_ERROR_CODES } from "@narriflow/validators/api/errors";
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
  /** `field:asc` or `field:desc`, as the list schema parsed it. */
  sort: string;
  cursor?: string;
  limit: number;
  type: "date" | "string" | "number";
  /** Rows without a value come last in both directions. */
  nullable?: boolean;
  /** `clause(column)` names the database column when it is not the sort field. */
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  if (typeof id !== "string" || !UUID.test(id)) throw invalidCursor();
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
 */
export async function keysetPage<Row>(options: KeysetOptions<Row>): Promise<AdminPage<Row>> {
  const separator = options.sort.lastIndexOf(":");
  const field = options.sort.slice(0, separator);
  const direction = options.sort.slice(separator + 1) === "asc" ? "asc" : "desc";
  const after = direction === "asc" ? "gt" : "lt";
  const position = options.cursor ? decodeCursor(options.cursor, options) : null;

  const rows = await options.rows((column = field) => {
    let where: KeysetClause["where"] = {};
    if (position && position.value === null) {
      where = { [column]: null, id: { [after]: position.id } };
    } else if (position) {
      where = {
        OR: [
          { [column]: { [after]: position.value } },
          { [column]: position.value, id: { [after]: position.id } },
          ...(options.nullable ? [{ [column]: null }] : []),
        ],
      };
    }
    return {
      where,
      orderBy: [{ [column]: options.nullable ? { sort: direction, nulls: "last" } : direction }, { id: direction }],
      take: options.limit + 1,
    };
  });

  const items = rows.slice(0, options.limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > options.limit && last ? encodeCursor(options.sort, options.position(last)) : null,
  };
}
