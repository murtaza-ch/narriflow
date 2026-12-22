import { adminJobListOptions } from "@narriflow/api-client/admin/jobs";
import { adminJobListQueries, type AdminJobKind } from "@narriflow/validators/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { type LinkProps, useLocation } from "@tanstack/react-router";
import { useMemo } from "react";
import { FilterBar } from "../../components/filters/filter-bar";
import { ResourceTable } from "../../components/table/resource-table";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { jobColumns } from "./columns";
import type { RefundSlot } from "./job-actions";
import { JobDrawer } from "./job-drawer";
import { jobFilterDefinitions, KINDS } from "./kinds";

/**
 * One kind's filters, table and drawer. `workspaceId` narrows it to one
 * Workspace. Give it `key={kind}`: a kind never shows another kind's rows.
 */
export function JobTable({
  kind,
  workspaceId,
  refund,
}: {
  kind: AdminJobKind;
  workspaceId?: string;
  refund?: RefundSlot;
}) {
  const list = useListQuery(adminJobListQueries[kind]);
  const { transport, scope } = useAdminApi();
  const query = { ...list.query, ...(workspaceId ? { workspaceId } : {}) };
  const result = useQuery(adminJobListOptions(transport, scope, kind, query));
  const inspect = (useLocation().search as { inspect?: string }).inspect;
  const columns = useMemo(
    () => jobColumns(kind, { workspace: !workspaceId, refund }),
    [kind, workspaceId, refund],
  );
  const label = KINDS[kind].label;
  const windowed = !query.updated && !query.stuck && !("needsRefund" in query && query.needsRefund);

  return (
    <>
      <FilterBar
        id={`jobs-${kind}`}
        list={list}
        searchPlaceholder="Search by job, project or Workspace ID, or error code"
        filters={jobFilterDefinitions(kind)}
        views={KINDS[kind].views}
      />
      <ResourceTable
        id={`jobs-${kind}`}
        label={label}
        columns={columns}
        list={list}
        result={result}
        getRowId={(job) => job.id}
        rowLink={(job) => inspectLink(job.id)}
        empty={{
          title: windowed ? `No ${label.toLowerCase()} in the last 7 days` : `No ${label.toLowerCase()} yet`,
          description: windowed ? "Pick a date under Updated to look further back." : undefined,
        }}
      />
      {inspect ? <JobDrawer kind={kind} id={inspect} refund={refund} /> : null}
    </>
  );
}

/** The open job is in the URL, so it can be linked to. */
function inspectLink(id: string): LinkProps {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({ ...previous, inspect: id }),
    state: true,
    resetScroll: false,
  } as unknown as LinkProps;
}
