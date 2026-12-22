/**
 * The state of a list, as pure functions: what the URL holds for a list page,
 * and what component state holds for a list inside a page. Keys that are not
 * the list schema's are left alone.
 */
import {
  type AdminListSearch,
  parseAdminListSearch,
} from "@narriflow/validators/admin/list";
import type { z } from "zod";

type Search = Record<string, unknown>;

export function mergeListSearch<Schema extends z.ZodObject>(
  schema: Schema,
  raw: Search,
  list: Search,
): Search {
  const others = Object.entries(raw).filter(([key]) => !(key in schema.shape));
  return { ...Object.fromEntries(others), ...parseAdminListSearch(schema, list) };
}

/** A new filter, search, sort or page size starts again at the first page. */
export function patchList<Schema extends z.ZodObject>(search: AdminListSearch<Schema>, patch: Search): Search {
  return { ...(search as Search), ...patch, cursor: undefined };
}

/** Without the search and filters. The order and the page size stay. */
export function clearedList(search: Search): Search {
  return { sort: search.sort, limit: search.limit };
}

const NOT_FILTERS = new Set(["cursor", "limit", "sort"]);

export function isListFiltered(search: Search): boolean {
  return Object.entries(search).some(([key, value]) => value !== undefined && !NOT_FILTERS.has(key));
}

/** Rows before the next page, when both are known. */
export function offsetAfter(offset: number | undefined, shown: number | undefined): number | undefined {
  return offset === undefined || shown === undefined ? undefined : offset + shown;
}

/** A list held in component state: its search, and the pages turned to get here. */
export interface PagedList<Schema extends z.ZodObject = z.ZodObject> {
  /** Without the cursor. */
  list: AdminListSearch<Schema>;
  /** Oldest first. Empty on the first page. */
  turned: ReadonlyArray<{ cursor: string; offset: number | undefined }>;
}

export type PagedListAction =
  | { type: "update"; patch: Search }
  | { type: "set"; next: Search }
  | { type: "clear" }
  | { type: "next"; cursor: string; shown?: number }
  | { type: "previous" };

export function firstPage<Schema extends z.ZodObject>(schema: Schema, list: Search = {}): PagedList<Schema> {
  return { list: parseAdminListSearch(schema, { ...list, cursor: undefined }), turned: [] };
}

export function pagedList<Schema extends z.ZodObject>(
  schema: Schema,
  state: PagedList<Schema>,
  action: PagedListAction,
): PagedList<Schema> {
  switch (action.type) {
    case "update":
      return firstPage(schema, patchList<Schema>(state.list, action.patch));
    case "set":
      return firstPage(schema, { limit: (state.list as Search).limit, ...action.next });
    case "clear":
      return firstPage(schema, clearedList(state.list as Search));
    case "next": {
      const offset = state.turned.length === 0 ? 0 : state.turned.at(-1)?.offset;
      return { ...state, turned: [...state.turned, { cursor: action.cursor, offset: offsetAfter(offset, action.shown) }] };
    }
    case "previous":
      return { ...state, turned: state.turned.slice(0, -1) };
  }
}
