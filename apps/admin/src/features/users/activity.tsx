import { Box, Flex, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { adminUserActivityOptions } from "@narriflow/api-client/admin/users";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import {
  ADMIN_USER_ACTIVITY_KINDS,
  type AdminUserActivityEntry,
  adminUserActivityQuery,
} from "@narriflow/validators/admin/users";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { Timeline, type TimelineEntry } from "../../components/timeline";
import { formatNumber, formatUtc } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";

const KIND_LABELS: Record<AdminUserActivityEntry["kind"], string> = {
  audit: "Staff actions",
  support_session: "Support sessions",
  usage: "Credit use",
  event: "Product events",
};

const OUTCOME = {
  succeeded: { tone: "success", text: null },
  refused: { tone: "warning", text: "Refused" },
  failed: { tone: "danger", text: "Failed" },
  started: { tone: "warning", text: "Outcome unknown" },
} as const;

function workspaceLink(id: string) {
  return (
    <ChakraLink asChild>
      <Link to="/workspaces/$id" params={{ id }}>
        Workspace
      </Link>
    </ChakraLink>
  );
}

function toTimeline(entry: AdminUserActivityEntry): TimelineEntry {
  const base = { id: entry.id, at: entry.at };
  if (entry.kind === "audit") {
    const outcome = OUTCOME[entry.status];
    return {
      ...base,
      title: entry.action,
      tone: outcome.tone,
      children: [outcome.text, entry.staffEmail, entry.reason].filter(Boolean).join(" · "),
    };
  }
  if (entry.kind === "support_session") {
    const end = entry.endedAt ?? entry.expiresAt;
    return {
      ...base,
      title: "Support session",
      tone: "info",
      children: (
        <Stack gap="0.5">
          <Text>
            {[entry.staffEmail, entry.reason].filter(Boolean).join(" · ")}
          </Text>
          <Flex gap="2" wrap="wrap">
            {workspaceLink(entry.workspaceId)}
            <Text>
              {entry.endedAt ? "Ended" : new Date(end) > new Date() ? "Live until" : "Expired"} {formatUtc(new Date(end))}
            </Text>
          </Flex>
        </Stack>
      ),
    };
  }
  if (entry.kind === "usage") {
    return {
      ...base,
      title: `${formatNumber(entry.credits)} credits, ${entry.state}`,
      children: (
        <Flex gap="2" wrap="wrap">
          <Box>Project {entry.projectId.slice(0, 8)}</Box>
          <Box>{entry.intakeKind}</Box>
          {workspaceLink(entry.workspaceId)}
        </Flex>
      ),
    };
  }
  return { ...base, title: entry.type.replaceAll("_", " "), children: workspaceLink(entry.workspaceId) };
}

/** Staff actions on the account and what the person did, newest first. */
export function UserActivity({ id }: { id: string }) {
  const list = useListQuery(adminUserActivityQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminUserActivityOptions(transport, scope, id, list.query));
  const nextCursor = result.data?.nextCursor;

  return (
    <Panel title="Activity">
      <Stack gap="4">
        <Box overflowX="auto">
          <SegmentedControl
            aria-label="Filter activity"
            value={list.search.kind?.[0] ?? "all"}
            items={[
              { value: "all", label: "All" },
              ...ADMIN_USER_ACTIVITY_KINDS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] })),
            ]}
            onValueChange={(value) => list.update({ kind: value === "all" ? undefined : [value] })}
          />
        </Box>
        {result.error && !result.data ? (
          <ErrorState error={result.error} onRetry={() => void result.refetch()} />
        ) : !result.data ? (
          <Bone h="40" w="full" />
        ) : (
          <Timeline
            entries={result.data.items.map(toTimeline)}
            empty={list.filtered || list.hasPreviousPage ? "Nothing of this kind." : "Nothing has happened yet."}
          />
        )}
        {list.hasPreviousPage || nextCursor ? (
          <Flex gap="2" justify="flex-end">
            <Button size="xs" variant="outline" disabled={!list.hasPreviousPage} onClick={() => list.previousPage()}>
              Newer
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!nextCursor}
              onClick={() => nextCursor && list.nextPage(nextCursor)}
            >
              Older
            </Button>
          </Flex>
        ) : null}
      </Stack>
    </Panel>
  );
}
