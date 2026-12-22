import {
  type AdminListSearch,
  parseAdminListSearch,
} from "@narriflow/validators/admin/list";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import type { z } from "zod";
import { isListFiltered, mergeListSearch, patchList } from "./list-search";

export interface ListState<Schema extends z.ZodObject = z.ZodObject> {
  /** What to send to the API: the URL state with defaults applied. */
  query: z.output<Schema>;
  /** What is in the URL, defaults left out. */
  search: AdminListSearch<Schema>;
  /** Whether a search or filter narrows the list (sort and paging do not). */
  filtered: boolean;
  /** Merges into the URL; `undefined` removes a key. Back to the first page. */
  update(patch: Record<string, unknown>, options?: { replace?: boolean }): void;
  /** Replaces every list key at once, as a saved view does. */
  set(next: Record<string, unknown>): void;
  /** Drops the search and filters, keeping the sort. */
  clearFilters(): void;
  hasPreviousPage: boolean;
  nextPage(nextCursor: string): void;
  /** Browser history. A page opened from a link goes to the first page. */
  previousPage(): void;
}

/** Marks a history entry whose previous entry is the page before this one. */
type PagedState = { fromPreviousPage?: boolean };

/** A list page's state, held in the URL. */
export function useListQuery<Schema extends z.ZodObject>(schema: Schema): ListState<Schema> {
  const navigate = useNavigate();
  const router = useRouter();
  const location = useLocation();
  const raw = location.search as Record<string, unknown>;
  const fromPreviousPage = (location.state as PagedState).fromPreviousPage === true;

  const search = useMemo(() => parseAdminListSearch(schema, raw), [schema, raw]);
  const query = useMemo(() => schema.parse(search) as z.output<Schema>, [schema, search]);

  function write(list: Record<string, unknown>, options: { replace?: boolean; turnedPage?: boolean } = {}) {
    void navigate({
      to: ".",
      search: mergeListSearch(schema, raw, list) as never,
      state: (previous) =>
        ({ ...previous, fromPreviousPage: options.turnedPage ?? false }) as typeof previous,
      replace: options.replace,
      resetScroll: false,
    });
  }

  const hasPreviousPage = (search as { cursor?: string }).cursor !== undefined;

  return {
    query,
    search,
    filtered: isListFiltered(search),
    update: (patch, options) => write(patchList<Schema>(search, patch), options),
    set: (next) => write(next),
    clearFilters: () => {
      const { sort, limit } = search as { sort?: string; limit?: number };
      write({ sort, limit });
    },
    hasPreviousPage,
    nextPage: (nextCursor) => write({ ...search, cursor: nextCursor }, { turnedPage: true }),
    previousPage: () => {
      if (fromPreviousPage) router.history.back();
      else write({ ...search, cursor: undefined });
    },
  };
}
