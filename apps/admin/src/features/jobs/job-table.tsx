import { Flex, Text, useBreakpointValue } from "@chakra-ui/react";
import { adminJobListOptions } from "@narriflow/api-client/admin/jobs";
import { Button } from "@narriflow/ui/components/button";
import type { AdminJobKind, AdminJobsListQuery } from "@narriflow/validators/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, useCallback, useMemo } from "react";
import { ResourceList } from "../../components/table/resource-list";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { useOpenRecord } from "../../lib/open-record";
import { useAdminApi } from "../../lib/use-admin-api";
import type { ListState } from "../../lib/use-list-query";
import { jobColumns } from "./columns";
import { choiceKey, type JobChoice, JobChoiceDialog, type RefundSlot } from "./job-actions";
import { JobDrawer } from "./job-drawer";
import { jobFilterDefinitions, KINDS } from "./kinds";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the server reads only the last 7 days for this query. */
const windowed = (query: AdminJobsListQuery) =>
  !query.updated && !query.stuck && !query.needsRefund && !(query.q && UUID.test(query.q));

/**
 * One kind's filters, table and drawer. `workspaceId` narrows it to one
 * Workspace. Give it `key={kind}`: a kind never shows another kind's rows.
 */
export function JobTable({
  kind,
  list,
  waiting = false,
  workspaceId,
  refund,
}: {
  kind: AdminJobKind;
  list: ListState;
  /** Which view to open on is not known yet. */
  waiting?: boolean;
  workspaceId?: string;
  refund?: RefundSlot;
}) {
  const { transport, scope } = useAdminApi();
  const navigate = useNavigate();
  const listQuery = list.query as unknown as AdminJobsListQuery;
  const query = { ...listQuery, ...(workspaceId ? { workspaceId } : {}) };
  const result = useQuery({ ...adminJobListOptions(transport, scope, kind, query), enabled: !waiting });
  const record = useOpenRecord(".");
  const { choose, dialogs } = useMenuDialogs<JobChoice>(choiceKey);
  const openWorkspace = useCallback(
    (id: string) => void navigate({ to: "/workspaces/$id", params: { id } }),
    [navigate],
  );
  const compact = useBreakpointValue({ base: false, md: true, xl: false }) ?? false;
  const columns = useMemo(
    () =>
      jobColumns(kind, {
        workspace: !workspaceId,
        refund,
        choose,
        openWorkspace: workspaceId ? undefined : openWorkspace,
        compact,
      }),
    [kind, workspaceId, refund, choose, openWorkspace, compact],
  );
  const { label, noun, failed } = KINDS[kind];
  const nouns = `${noun}s`;

  const lookBack = (
    <Button size="xs" variant="outline" onClick={() => list.update({ updated: "30d" })}>
      Show the last 30 days
    </Button>
  );
  const onFailedView = listQuery.status?.join() === failed.join() && !listQuery.type;
  const unmatched = listQuery.q
    ? undefined
    : listQuery.stuck && !listQuery.status && !listQuery.type && !listQuery.updated
      ? { title: `No ${nouns} are stuck` }
      : windowed(listQuery)
        ? {
            title: `No ${onFailedView ? "failed " : ""}${nouns}${onFailedView ? "" : " match"} in the last 7 days`,
            action: lookBack,
          }
        : undefined;

  return (
    <>
      <ResourceList
        id={`jobs-${kind}`}
        label={label}
        noun={nouns}
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="ID or error code"
        searchHint="Search by job, project or Workspace ID, or error code"
        filters={jobFilterDefinitions(kind)}
        views={KINDS[kind].views}
        getRowId={(job) => job.id}
        rowLink={(job) => record.link(job.id)}
        chips={
          windowed(listQuery) ? (
            <Flex align="center" gap="1" wrap="wrap">
              <Text fontSize="12px" color="fg.muted">
                Updated in the last 7 days
              </Text>
              <Button size="xs" variant="ghost" color="accent.fg" onClick={() => list.update({ updated: "30d" })}>
                Show 30 days
              </Button>
            </Flex>
          ) : undefined
        }
        empty={
          windowed(listQuery)
            ? { title: `No ${nouns} in the last 7 days`, action: lookBack }
            : { title: `No ${nouns} yet` }
        }
        unmatched={unmatched}
      />
      {dialogs.map(({ key, choice, opening }) => (
        <Fragment key={key}>
          <JobChoiceDialog choice={choice} refund={refund} opening={opening} />
        </Fragment>
      ))}
      {record.openId ? <JobDrawer kind={kind} id={record.openId} refund={refund} choose={choose} onClose={record.close} /> : null}
    </>
  );
}
