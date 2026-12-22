import { Stack, Table, Text } from "@chakra-ui/react";
import { adminUserSessionsOptions, revokeAdminUserSessions } from "@narriflow/api-client/admin/users";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActionDialog } from "../../components/action-dialog";
import { CopyableId } from "../../components/copyable-id";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { SimpleTable } from "../../components/simple-table";
import { ToneBadge } from "../../components/tone-badge";
import { useAdminApi } from "../../lib/use-admin-api";

/** Read live from Clerk, so it loads and fails apart from the rest of the page. */
export function SessionsPanel({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const queryClient = useQueryClient();
  const result = useQuery(adminUserSessionsOptions(transport, scope, id));
  const data = result.data;

  return (
    <Panel
      title="Sessions"
      description="Where this account is signed in now."
      actions={
        <ActionDialog
          permission="sessions.revoke"
          trigger={
            <Button size="xs" variant="outline">
              Sign out everywhere
            </Button>
          }
          title="Sign out everywhere"
          confirmLabel="Sign out everywhere"
          successMessage="Signed out everywhere"
          consequences={[
            "Every live session of this account ends.",
            "They can sign in again unless the account is suspended.",
          ]}
          onSubmit={({ reason, idempotencyKey }) =>
            revokeAdminUserSessions(transport, queryClient, scope, id, { reason, idempotencyKey })
          }
        />
      }
    >
      {result.error && !data ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : !data ? (
        <Bone h="16" w="full" />
      ) : !data.available ? (
        <Stack gap="2" align="flex-start">
          <Text role="status" fontSize="13px" color="warning.fg">
            Clerk did not answer, so sessions cannot be shown.
          </Text>
          <Button size="xs" variant="outline" loading={result.isFetching} onClick={() => void result.refetch()}>
            Retry
          </Button>
        </Stack>
      ) : (
        <Stack gap="3">
          {data.banned ? <ToneBadge tone="danger">Sign-in is banned in Clerk</ToneBadge> : null}
          <SimpleTable
            label="Sessions"
            columns={["Session", "Device", "Location", "Last active", "Expires"]}
            empty="No live sessions."
          >
            {data.sessions.map((session) => (
              <Table.Row key={session.id}>
                <Table.Cell>
                  <CopyableId value={session.id} label="session ID" />
                </Table.Cell>
                <Table.Cell>{[session.browser, session.device].filter(Boolean).join(" · ") || "—"}</Table.Cell>
                <Table.Cell>{[session.location, session.ipAddress].filter(Boolean).join(" · ") || "—"}</Table.Cell>
                <Table.Cell>
                  <RelativeTime value={session.lastActiveAt} />
                </Table.Cell>
                <Table.Cell>
                  <RelativeTime value={session.expiresAt} />
                </Table.Cell>
              </Table.Row>
            ))}
          </SimpleTable>
        </Stack>
      )}
    </Panel>
  );
}
