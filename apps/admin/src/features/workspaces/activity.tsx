import { Flex, Text } from "@chakra-ui/react";
import { adminWorkspaceActivityOptions } from "@narriflow/api-client/admin/workspaces";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { type AdminWorkspaceActivityEntry, adminWorkspaceActivityQuery } from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { Timeline, type TimelineEntry } from "../../components/timeline";
import { useListQuery } from "../../lib/use-list-query";
import { StatusBadge, tierName } from "../../components/workspace-status";
import { useAdminApi } from "../../lib/use-admin-api";

const OUTCOME = {
  succeeded: { tone: "success", text: null },
  refused: { tone: "warning", text: "Refused" },
  failed: { tone: "danger", text: "Failed" },
  started: { tone: "warning", text: "Outcome unknown" },
} as const;

function toTimeline(entry: AdminWorkspaceActivityEntry): TimelineEntry {
  if (entry.kind === "audit") {
    const outcome = OUTCOME[entry.status];
    return {
      id: entry.id,
      at: entry.at,
      title: entry.action,
      tone: outcome.tone,
      children: [outcome.text, entry.staffEmail, entry.reason].filter(Boolean).join(" · "),
    };
  }
  return {
    id: entry.id,
    at: entry.at,
    title: `Billing: ${tierName(entry.previousTier)} → ${tierName(entry.nextTier)}`,
    tone: entry.nextStatus === "active" ? "info" : "warning",
    children: (
      <Flex gap="2" align="center" wrap="wrap">
        <Text>{entry.reason}</Text>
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
      <Bone h="40" w="full" />
    );
  }

  const { items, nextCursor } = result.data;
  return (
    <Panel title="Activity" description="Staff actions and billing changes.">
      <Timeline entries={items.map(toTimeline)} />
      {list.hasPreviousPage || nextCursor ? (
        <Flex gap="2" justify="flex-end">
          <Button size="xs" variant="outline" disabled={!list.hasPreviousPage} onClick={() => list.previousPage()}>
            Newer
          </Button>
          <Button size="xs" variant="outline" disabled={!nextCursor} onClick={() => nextCursor && list.nextPage(nextCursor)}>
            Older
          </Button>
        </Flex>
      ) : null}
    </Panel>
  );
}
