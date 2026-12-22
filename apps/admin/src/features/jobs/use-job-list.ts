import { adminJobHistoryOptions } from "@narriflow/api-client/admin/jobs";
import { adminJobListQueries, type AdminJobKind } from "@narriflow/validators/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { isListFiltered, patchList } from "../../lib/list-search";
import { useAdminApi } from "../../lib/use-admin-api";
import { type ListState, useListQuery } from "../../lib/use-list-query";
import { defaultStatus, SHOW_ALL } from "./default-view";
import { KINDS } from "./kinds";

/**
 * The list of the Jobs page: the URL's filters, or the failed jobs while the
 * URL names none and this kind has some.
 */
export function useJobList(kind: AdminJobKind): { list: ListState; waiting: boolean } {
  const { transport, scope } = useAdminApi();
  const url = useListQuery(adminJobListQueries[kind]);
  const raw = useLocation().search as Record<string, unknown>;
  const navigate = useNavigate();
  // The chart's own default read: the same 7 days the list shows.
  const week = useQuery(adminJobHistoryOptions(transport, scope, kind, "7d"));
  const failures = week.data?.buckets.reduce((sum, bucket) => sum + bucket.failed, 0) ?? 0;
  const search = url.search as Record<string, unknown>;
  const status = defaultStatus(raw, url.filtered, failures, KINDS[kind].failed);
  const shown = status ? { ...search, status: [...status] } : search;
  // Into the URL as soon as it is known, so a page turned or a link shared keeps the filter it was made with.
  const defaulted = status !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per arrival at the default view.
  useEffect(() => {
    if (status) url.update({ status: [...status] }, { replace: true });
  }, [defaulted]);
  const waiting = week.isPending && !url.filtered && raw[SHOW_ALL.key] !== SHOW_ALL.value;

  /** Nothing left to filter by: the URL says so, or it would open on Failed again. */
  function write(next: Record<string, unknown>, apply: () => void) {
    if (isListFiltered(next)) return apply();
    const listKeys = Object.keys(adminJobListQueries[kind].shape);
    const others = Object.entries(raw).filter(([key]) => !listKeys.includes(key));
    const kept = Object.fromEntries(Object.entries(next).filter(([key, value]) => key !== "cursor" && value !== undefined));
    void navigate({
      to: ".",
      search: { ...Object.fromEntries(others), ...kept, [SHOW_ALL.key]: SHOW_ALL.value } as never,
      resetScroll: false,
    });
  }

  const list: ListState = {
    ...url,
    search: shown as ListState["search"],
    query: status ? { ...url.query, status: [...status] } : url.query,
    filtered: url.filtered || status !== null,
    set: (next) => write(next, () => url.set(next)),
    update: (patch, options) => {
      // A search looks through every status, not only the view it was typed in.
      const base = "q" in patch ? search : shown;
      const next = patchList(base as ListState["search"], patch);
      // `set` drops the cursor and takes the default view's status into the URL.
      write(next, () => (options?.replace ? url.update(patch, options) : url.set(next)));
    },
    clearFilters: () => {
      const { sort, limit } = search as { sort?: string; limit?: number };
      write({ sort, limit }, url.clearFilters);
    },
  };
  return { list, waiting };
}
