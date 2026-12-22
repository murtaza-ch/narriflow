import { Box, Stack } from "@chakra-ui/react";
import { adminUserActivityOptions } from "@narriflow/api-client/admin/users";
import { Bone } from "@narriflow/ui/components/page-loading";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Select } from "@narriflow/ui/components/select";
import {
  ADMIN_USER_ACTIVITY_KINDS,
  type AdminUserActivityEntry,
  adminUserActivityQuery,
} from "@narriflow/validators/admin/users";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "../../components/error-state";
import { PagedHistory } from "../../components/paged-history";
import { Panel } from "../../components/panel";
import { Timeline } from "../../components/timeline";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { type ActionWords, userActivityEntry } from "./activity-entry";

const KIND_LABELS: Record<AdminUserActivityEntry["kind"], string> = {
  audit: "Staff actions",
  support_session: "Support sessions",
  usage: "Credit use",
  event: "Product events",
};

const ITEMS = [
  { value: "all", label: "All" },
  ...ADMIN_USER_ACTIVITY_KINDS.map((kind) => ({ value: kind, label: KIND_LABELS[kind] })),
];

/** Staff actions on the account and what the person did, newest first. */
export function UserActivity({ id, actionWords }: { id: string; actionWords: ActionWords }) {
  const list = useListQuery(adminUserActivityQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminUserActivityOptions(transport, scope, id, list.query));
  const kind = list.search.kind?.[0] ?? "all";
  const choose = (value: string) => list.update({ kind: value === "all" ? undefined : [value] });

  return (
    <Panel title="Activity">
      <Stack gap="3">
        <Box display={{ base: "none", md: "block" }}>
          <SegmentedControl aria-label="Filter activity" value={kind} items={ITEMS} onValueChange={choose} />
        </Box>
        <Box display={{ base: "block", md: "none" }}>
          <Select ariaLabel="Filter activity" value={kind} items={ITEMS} onValueChange={choose} />
        </Box>
        <PagedHistory list={list} nextCursor={result.data?.nextCursor} stale={result.isPlaceholderData}>
          {result.error && !result.data ? (
            <ErrorState error={result.error} onRetry={() => void result.refetch()} />
          ) : !result.data ? (
            <Bone h="40" w="full" />
          ) : (
            <Timeline
              entries={result.data.items.map((entry) => userActivityEntry(entry, actionWords))}
              empty={list.filtered || list.hasPreviousPage ? "No recorded activity of this kind." : "No recorded activity."}
            />
          )}
        </PagedHistory>
      </Stack>
    </Panel>
  );
}
