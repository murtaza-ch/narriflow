import { Box, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { adminAuditListOptions } from "@narriflow/api-client/admin/audit";
import { adminFlagListOptions } from "@narriflow/api-client/admin/flags";
import { Bone } from "@narriflow/ui/components/page-loading";
import { adminAuditListQuery } from "@narriflow/validators/admin/audit";
import { type AdminFlagRow, adminFlagsListQuery } from "@narriflow/validators/admin/flags";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer } from "../../components/detail-drawer";
import { ErrorState } from "../../components/error-state";
import { Property, PropertyList } from "../../components/property-list";
import { Timeline } from "../../components/timeline";
import { auditTimeline } from "../../lib/audit-outcome";
import { useAdminApi } from "../../lib/use-admin-api";
import { useStaffNames } from "../../lib/use-staff-names";
import { tierName } from "../../components/workspace-status";
import { ConfigureFlag, ResetFlag } from "./actions";
import { FlagState } from "./labels";

/** How a change in the flag's history reads. The route passes the audit words in. */
type ActionWords = (action: string) => string;

export function FlagDrawer({
  flagKey,
  actionWords,
  onClose,
}: {
  flagKey: string | undefined;
  actionWords: ActionWords;
  onClose(): void;
}) {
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
        <Flag flag={flag} actionWords={actionWords} />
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

/** Each block is a child of the drawer body, which draws the hairlines between them. */
function Flag({ flag, actionWords }: { flag: AdminFlagRow; actionWords: ActionWords }) {
  const { byEmail } = useStaffNames();
  return (
    <>
      <Stack gap="3">
        {flag.description ? (
          <Text fontSize="13px" lineHeight="20px">
            {flag.description}
          </Text>
        ) : null}
        <FlagState flag={flag} names={byEmail} />
        <Text fontSize="12px" lineHeight="16px" color="fg.muted">
          Flags never grant plan features.
        </Text>
      </Stack>
      <PropertyList>
        <Property label="Key">
          <CopyableId value={flag.key} label="flag key" />
        </Property>
        <Property label="Code default">{flag.declared ? (flag.defaultEnabled ? "On" : "Off") : "Not declared"}</Property>
        {flag.workspaces.length > 0 ? (
          <Property label="Workspaces">
            {flag.workspaces.map((workspace) => (
              <Box key={workspace.id}>
                <ChakraLink asChild>
                  <Link to="/workspaces/$id" params={{ id: workspace.id }}>
                    {workspace.name}
                  </Link>
                </ChakraLink>{" "}
                <Text as="span" color="fg.muted">
                  {tierName(workspace.tier)}
                </Text>
              </Box>
            ))}
          </Property>
        ) : null}
      </PropertyList>
      <RecentChanges flagKey={flag.key} actionWords={actionWords} />
    </>
  );
}

function RecentChanges({ flagKey, actionWords }: { flagKey: string; actionWords: ActionWords }) {
  const { transport, scope } = useAdminApi();
  const { byUserId } = useStaffNames();
  const result = useQuery(
    adminAuditListOptions(
      transport,
      scope,
      adminAuditListQuery.parse({ q: flagKey, targetType: "feature_flag", limit: 5 }),
    ),
  );
  return (
    <Stack gap="2">
      <Text as="h3" fontSize="14px" lineHeight="20px" fontWeight="600">
        Recent changes
      </Text>
      {result.data ? (
        <Timeline
          entries={result.data.items.map((event) => ({
            id: event.id,
            at: event.startedAt,
            title: actionWords(event.action),
            ...auditTimeline({ ...event, staffEmail: byUserId.get(event.staffUserId) ?? event.staffEmail }),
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
