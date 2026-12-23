import type { z } from "zod";
import { useMemo, useReducer } from "react";
import { firstPage, isListFiltered, type PagedList, type PagedListAction, pagedList } from "./list-search";
import type { ListState } from "./use-list-query";

/**
 * A list inside a page, held in component state so it takes nothing from the
 * URL. `ResourceList` takes it like `useListQuery`'s.
 *
 * A cursor means nothing under another record: give the component that calls
 * this a `key` of the parent's ID.
 */
export function usePagedList<Schema extends z.ZodObject>(
  schema: Schema,
  initial?: Record<string, unknown>,
): ListState<Schema> {
  const [state, dispatch] = useReducer(
    (current: PagedList<Schema>, action: PagedListAction) => pagedList(schema, current, action),
    undefined,
    () => firstPage(schema, initial),
  );

  const page = state.turned.at(-1);
  const search = useMemo(
    () => (page ? { ...state.list, cursor: page.cursor } : state.list),
    [state.list, page],
  );
  const query = useMemo(() => schema.parse(search) as z.output<Schema>, [schema, search]);

  return {
    query,
    search,
    filtered: isListFiltered(search),
    update: (patch) => dispatch({ type: "update", patch }),
    set: (next) => dispatch({ type: "set", next }),
    clearFilters: () => dispatch({ type: "clear" }),
    hasPreviousPage: page !== undefined,
    offset: page ? page.offset : 0,
    nextPage: (cursor, shown) => dispatch({ type: "next", cursor, shown }),
    previousPage: () => dispatch({ type: "previous" }),
  };
}
