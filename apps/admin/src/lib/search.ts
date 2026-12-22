/**
 * Flat, readable query strings: `?tier=pro,business&q=acme`. The router's
 * default JSON encoding is replaced, so what the URL holds is exactly what the
 * API receives.
 */
import {
  adminSearchParams,
  type AdminListSearch,
  parseAdminListSearch,
} from "@narriflow/validators/admin/list";
import type { z } from "zod";

export function parseSearch(searchString: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(searchString));
}

export function stringifySearch(search: Record<string, unknown>): string {
  const query = new URLSearchParams(adminSearchParams(search))
    .toString()
    // Both are legal in a query string and much easier to read unescaped.
    .replaceAll("%2C", ",")
    .replaceAll("%3A", ":");
  return query ? `?${query}` : "";
}

/** `validateSearch` for a list route: `validateSearch: listSearch(schema)`. */
export function listSearch<Schema extends z.ZodObject>(schema: Schema) {
  return (search: Record<string, unknown>): AdminListSearch<Schema> =>
    parseAdminListSearch(schema, search);
}
