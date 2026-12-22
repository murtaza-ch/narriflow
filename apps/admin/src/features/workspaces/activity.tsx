import { Flex, Text } from "@chakra-ui/react";
import { adminWorkspaceActivityOptions } from "@narriflow/api-client/admin/workspaces";
import { Bone } from "@narriflow/ui/components/page-loading";
import { type AdminWorkspaceActivityEntry, adminWorkspaceActivityQuery } from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { AuditLink } from "../../components/audit-link";
import { ErrorState } from "../../components/error-state";
import { PagedHistory } from "../../components/paged-history";
import { Panel } from "../../components/panel";
import { Timeline, type TimelineEntry } from "../../components/timeline";
import { auditTimeline } from "../../lib/action-words";
import { useListQuery } from "../../lib/use-list-query";
import { billingReason, StatusBadge, tierName } from "../../components/workspace-status";
import { useAdminApi } from "../../lib/use-admin-api";

function toTimeline(entry: AdminWorkspaceActivityEntry): TimelineEntry {
  if (entry.kind === "audit") {
    const { title, ...event } = auditTimeline({ ...entry, startedAt: entry.at });
    return { id: entry.id, at: entry.at, title: <AuditLink id={entry.id}>{title}</AuditLink>, ...event };
  }
  const changed = entry.previousTier !== entry.nextTier;
  const reason = billingReason(entry.reason);
  return {
    id: entry.id,
    at: entry.at,
    title: changed ? `Plan changed from ${tierName(entry.previousTier)} to ${tierName(entry.nextTier)}` : reason,
    tone: entry.nextStatus === "active" ? "info" : "warning",
    children: (
      <Flex gap="2" align="center" wrap="wrap">
        <Text>{changed ? reason : "Billing"}</Text>
        {entry.previousStatus === entry.nextStatus ? null : <StatusBadge status={entry.nextStatus} />}
      </Flex>
    ),
  };
}

/** Staff actions and billing changes, newest first. */
export function WorkspaceActivity({ id }: { id: string }) {
  const list = useListQuery(adminWorkspaceActivityQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceActivityOptions(transport, scope, id, list.query));

  if (!result.data) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <Bone h="40" w="full" borderRadius="12px" />
    );
  }

  const { items, nextCursor } = result.data;
  return (
    <Panel title="Activity" description="Staff actions and billing changes.">
      <PagedHistory list={list} nextCursor={nextCursor} stale={result.isPlaceholderData}>
        <Timeline entries={items.map((entry) => toTimeline(entry))} />
      </PagedHistory>
    </Panel>
  );
}
