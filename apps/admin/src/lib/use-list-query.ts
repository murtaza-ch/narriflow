import {
  type AdminListSearch,
  parseAdminListSearch,
} from "@narriflow/validators/admin/list";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import type { z } from "zod";
import { clearedList, isListFiltered, mergeListSearch, offsetAfter, patchList } from "./list-search";

export interface ListState<Schema extends z.ZodObject = z.ZodObject> {
  /** What to send to the API: the URL state with defaults applied. */
  query: z.output<Schema>;
  /** What is in the URL, defaults left out. */
  search: AdminListSearch<Schema>;
  /** Whether a search or filter narrows the list (sort and paging do not). */
  filtered: boolean;
  /** Merges into the URL; `undefined` removes a key. Back to the first page. */
  update(patch: Record<string, unknown>, options?: { replace?: boolean }): void;
  /** Replaces the search, filters and sort at once, as a saved view does. */
  set(next: Record<string, unknown>): void;
  /** Drops the search and filters, keeping the sort. */
  clearFilters(): void;
  hasPreviousPage: boolean;
  /** Rows before this page. Unknown when the page was opened from a link. */
  offset: number | undefined;
  /** `shown` is the number of rows on this page, so the next one can count on. */
  nextPage(nextCursor: string, shown?: number): void;
  /** Browser history. A page opened from a link goes to the first page. */
  previousPage(): void;
}

/** Marks a history entry whose previous entry is the page before this one. */
type PagedState = { fromPreviousPage?: boolean; offset?: number };

/**
 * A list page's state, held in the URL. `beside` gives the page's own keys to
 * write next to each new list; `undefined` removes one.
 */
export function useListQuery<Schema extends z.ZodObject>(
  schema: Schema,
  beside?: (list: Record<string, unknown>) => Record<string, unknown>,
): ListState<Schema> {
  const navigate = useNavigate();
  const router = useRouter();
  const location = useLocation();
  const raw = location.search as Record<string, unknown>;
  const state = location.state as PagedState;
  const fromPreviousPage = state.fromPreviousPage === true;

  const search = useMemo(() => parseAdminListSearch(schema, raw), [schema, raw]);
  const query = useMemo(() => schema.parse(search) as z.output<Schema>, [schema, search]);

  function write(list: Record<string, unknown>, options: { replace?: boolean; turnedPage?: boolean; offset?: number } = {}) {
    void navigate({
      to: ".",
      search: mergeListSearch(schema, { ...raw, ...beside?.(list) }, list) as never,
      state: (previous) =>
        ({ ...previous, fromPreviousPage: options.turnedPage ?? false, offset: options.offset }) as typeof previous,
      replace: options.replace,
      resetScroll: false,
    });
  }

  const hasPreviousPage = (search as { cursor?: string }).cursor !== undefined;
  const offset = hasPreviousPage ? state.offset : 0;

  return {
    query,
    search,
    filtered: isListFiltered(search),
    update: (patch, options) => write(patchList<Schema>(search, patch), options),
    set: (next) => write({ limit: (search as { limit?: number }).limit, ...next }),
    clearFilters: () => write(clearedList(search as Record<string, unknown>)),
    hasPreviousPage,
    offset,
    nextPage: (nextCursor, shown) =>
      write(
        { ...search, cursor: nextCursor },
        { turnedPage: true, offset: offsetAfter(offset, shown) },
      ),
    previousPage: () => {
      if (fromPreviousPage) router.history.back();
      else write({ ...search, cursor: undefined });
    },
  };
}
