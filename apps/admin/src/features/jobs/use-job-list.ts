import { adminJobHistoryOptions } from "@narriflow/api-client/admin/jobs";
import { type AdminJobKind, adminJobListQueries } from "@narriflow/validators/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";
import { useAdminApi } from "../../lib/use-admin-api";
import { type ListState, useListQuery } from "../../lib/use-list-query";
import { defaultStatus, SHOW_ALL, searchEveryStatus, showAllBeside } from "./default-view";
import { KINDS } from "./kinds";

/**
 * The list of the Jobs page: the URL's filters, or the failed jobs while the
 * URL names none and this kind has some.
 */
export function useJobList(kind: AdminJobKind): { list: ListState; waiting: boolean } {
  const { transport, scope } = useAdminApi();
  const url = useListQuery(adminJobListQueries[kind], showAllBeside);
  const raw = useLocation().search as Record<string, unknown>;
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

  const list: ListState = {
    ...url,
    search: shown as ListState["search"],
    query: status ? { ...url.query, status: [...status] } : url.query,
    filtered: url.filtered || status !== null,
    // The default view's status goes into the URL with the change.
    update: (patch, options) => url.update(searchEveryStatus(shown, patch, KINDS[kind].failed), options),
  };
  return { list, waiting };
}
