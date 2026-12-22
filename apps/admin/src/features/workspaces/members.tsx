import { Link as ChakraLink, Stack, Table, Text } from "@chakra-ui/react";
import { adminWorkspaceMembersOptions } from "@narriflow/api-client/admin/workspaces";
import type { AdminWorkspaceMembers } from "@narriflow/validators/admin/workspaces";
import { Bone } from "@narriflow/ui/components/page-loading";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { type Tone, ToneBadge } from "../../components/tone-badge";
import { useAdminApi } from "../../lib/use-admin-api";

const USER_STATUS: Record<AdminWorkspaceMembers["members"][number]["userStatus"], Tone> = {
  active: "success",
  suspended: "danger",
  deleted: "neutral",
};

const INVITE_STATUS: Record<AdminWorkspaceMembers["invites"][number]["status"], Tone> = {
  pending: "info",
  accepted: "success",
  revoked: "neutral",
  expired: "neutral",
};

export function WorkspaceMembers({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceMembersOptions(transport, scope, id));

  if (!result.data) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <Bone h="40" w="full" />
    );
  }

  const { members, invites } = result.data;
  return (
    <Stack gap="4">
      <Panel title="Members">
        <SimpleTable label="Members" columns={["User", "Role", "Account", "Joined", "Last sign-in"]} empty="No members.">
          {members.map((member) => (
            <Table.Row key={member.userId}>
              <Table.Cell>
                <ChakraLink asChild fontWeight="500">
                  <Link to="/users/$id" params={{ id: member.userId }}>
                    {member.name ?? member.email ?? member.userId}
                  </Link>
                </ChakraLink>
                {member.name ? <Text color="fg.muted">{member.email}</Text> : null}
              </Table.Cell>
              <Table.Cell textTransform="capitalize">{member.role}</Table.Cell>
              <Table.Cell>
                <ToneBadge tone={USER_STATUS[member.userStatus]}>{member.userStatus}</ToneBadge>
              </Table.Cell>
              <Table.Cell>
                <RelativeTime value={member.joinedAt} />
              </Table.Cell>
              <Table.Cell>
                <RelativeTime value={member.lastSignInAt} />
              </Table.Cell>
            </Table.Row>
          ))}
        </SimpleTable>
      </Panel>
      <Panel title="Invites">
        <SimpleTable label="Invites" columns={["Email", "Role", "Status", "Sent", "Expires"]} empty="No invites.">
          {invites.map((invite) => (
            <Table.Row key={invite.id}>
              <Table.Cell>{invite.email}</Table.Cell>
              <Table.Cell textTransform="capitalize">{invite.role}</Table.Cell>
              <Table.Cell>
                <ToneBadge tone={INVITE_STATUS[invite.status]}>{invite.status}</ToneBadge>
              </Table.Cell>
              <Table.Cell>
                <RelativeTime value={invite.createdAt} />
              </Table.Cell>
              <Table.Cell>
                <RelativeTime value={invite.expiresAt} />
              </Table.Cell>
            </Table.Row>
          ))}
        </SimpleTable>
      </Panel>
    </Stack>
  );
}

function SimpleTable({
  label,
  columns,
  empty,
  children,
}: {
  label: string;
  columns: string[];
  empty: string;
  children: ReactNode[];
}) {
  if (children.length === 0) {
    return (
      <Text fontSize="13px" color="fg.muted">
        {empty}
      </Text>
    );
  }
  return (
    <Table.ScrollArea tabIndex={0} role="region" aria-label={label}>
      <Table.Root size="sm" fontSize="13px">
        <Table.Header>
          <Table.Row>
            {columns.map((column) => (
              <Table.ColumnHeader key={column} whiteSpace="nowrap">
                {column}
              </Table.ColumnHeader>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>{children}</Table.Body>
      </Table.Root>
    </Table.ScrollArea>
  );
}
