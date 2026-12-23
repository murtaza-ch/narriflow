import { adminSearchParams } from "@narriflow/validators/admin/list";
import { z } from "zod";

export const savedViewsSchema = z.array(
  z.object({ name: z.string(), search: z.record(z.string(), z.string()) }),
);

export type SavedView = z.infer<typeof savedViewsSchema>[number];

/**
 * A view remembers filters and sort, never the page it was saved on or its size.
 * The options of one filter are sorted, so the order they were picked in never matters.
 */
export function viewSearch(search: Record<string, unknown>): Record<string, string> {
  const { cursor: _cursor, limit: _limit, ...rest } = search;
  return adminSearchParams(
    Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, Array.isArray(value) ? [...value].sort() : value])),
  );
}

/** Saving under an existing name replaces that view. */
export function saveView(
  views: readonly SavedView[],
  name: string,
  search: Record<string, unknown>,
): SavedView[] {
  const view = { name: name.trim(), search: viewSearch(search) };
  return [...views.filter((existing) => existing.name !== view.name), view];
}

export function removeView(views: readonly SavedView[], name: string): SavedView[] {
  return views.filter((view) => view.name !== name);
}

export function matchesView(
  search: Record<string, unknown>,
  view: Record<string, unknown>,
): boolean {
  const current = viewSearch(search);
  const wanted = viewSearch(view);
  const keys = new Set([...Object.keys(current), ...Object.keys(wanted)]);
  return [...keys].every((key) => current[key] === wanted[key]);
}
