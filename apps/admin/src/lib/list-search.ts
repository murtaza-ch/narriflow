/**
 * The URL side of a list, as pure functions. Keys that are not the list
 * schema's are left alone.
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

/** A new filter, search or sort starts again at the first page. */
export function patchList<Schema extends z.ZodObject>(search: AdminListSearch<Schema>, patch: Search): Search {
  return { ...(search as Search), ...patch, cursor: undefined };
}

const NOT_FILTERS = new Set(["cursor", "limit", "sort"]);

export function isListFiltered(search: Search): boolean {
  return Object.keys(search).some((key) => !NOT_FILTERS.has(key));
}
