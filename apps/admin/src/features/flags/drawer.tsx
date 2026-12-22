import { Stack, Text } from "@chakra-ui/react";
import { adminAuditListOptions } from "@narriflow/api-client/admin/audit";
import { adminFlagListOptions } from "@narriflow/api-client/admin/flags";
import { Bone } from "@narriflow/ui/components/page-loading";
import { adminAuditListQuery } from "@narriflow/validators/admin/audit";
import { adminFlagsListQuery } from "@narriflow/validators/admin/flags";
import { useQuery } from "@tanstack/react-query";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer } from "../../components/detail-drawer";
import { ErrorState } from "../../components/error-state";
import { Property, PropertyList } from "../../components/property-list";
import { Timeline } from "../../components/timeline";
import { useAdminApi } from "../../lib/use-admin-api";
import { ConfigureFlag, ResetFlag } from "./actions";
import { targetingText } from "./form";
import { ModeBadge } from "./labels";

export function FlagDrawer({ flagKey, onClose }: { flagKey: string | undefined; onClose(): void }) {
  const { transport, scope } = useAdminApi();
  // The whole catalog, so a linked flag opens whatever the list is filtered to.
  const result = useQuery({
    ...adminFlagListOptions(transport, scope, adminFlagsListQuery.parse({})),
    enabled: flagKey !== undefined,
  });
  const flag = result.data?.items.find((entry) => entry.key === flagKey);

  return (
    <DetailDrawer
      open={flagKey !== undefined}
      title={flag?.name ?? flagKey ?? "Flag"}
      onClose={onClose}
      footer={
        flag ? (
          <>
            {flag.declared ? <ConfigureFlag flag={flag} /> : null}
            {flag.mode !== "default" ? <ResetFlag flag={flag} /> : null}
          </>
        ) : null
      }
    >
      {flag ? (
        <Stack gap="4">
          {flag.description ? <Text fontSize="13px">{flag.description}</Text> : null}
          <PropertyList>
            <Property label="Key">
              <CopyableId value={flag.key} label="flag key" />
            </Property>
            <Property label="State">
              <ModeBadge flag={flag} />
            </Property>
            <Property label="On for">{targetingText(flag)}</Property>
            <Property label="Workspaces">
              {flag.workspaces.length > 0 ? flag.workspaces.map((workspace) => workspace.name).join(", ") : null}
            </Property>
            <Property label="Code default">{flag.declared ? (flag.defaultEnabled ? "On" : "Off") : null}</Property>
          </PropertyList>
          <Text fontSize="12px" color="fg.muted">
            Flags never grant plan features.
          </Text>
          <RecentChanges flagKey={flag.key} />
        </Stack>
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : result.isSuccess ? (
        <Text fontSize="13px" color="fg.muted">
          No flag has this key.
        </Text>
      ) : (
        <Bone h="40" w="full" />
      )}
    </DetailDrawer>
  );
}

const OUTCOME = {
  succeeded: "success",
  refused: "warning",
  failed: "danger",
  started: "warning",
} as const;

function RecentChanges({ flagKey }: { flagKey: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(
    adminAuditListOptions(
      transport,
      scope,
      adminAuditListQuery.parse({ q: flagKey, targetType: "feature_flag", limit: 5 }),
    ),
  );
  return (
    <Stack gap="2">
      <Text as="h3" fontSize="13px" fontWeight="600">
        Recent changes
      </Text>
      {result.data ? (
        <Timeline
          entries={result.data.items.map((event) => ({
            id: event.id,
            at: event.startedAt,
            title: event.action,
            tone: OUTCOME[event.status],
            children: [event.staffEmail, event.reason].filter(Boolean).join(" · "),
          }))}
        />
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <Bone h="12" w="full" />
      )}
    </Stack>
  );
}
