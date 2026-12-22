import { Link as ChakraLink, Stack, Table, Text } from "@chakra-ui/react";
import { Link } from "@tanstack/react-router";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { SimpleTable } from "../../components/simple-table";
import { ToneBadge } from "../../components/tone-badge";
import { StatusBadge, tierName } from "../../components/workspace-status";
import { SessionsPanel } from "./sessions";
import { useUser } from "./use-user";

export function UserOverview({ id }: { id: string }) {
  const { data: user } = useUser(id);
  // The layout shows the loading and error states of this same query.
  if (!user) return null;

  return (
    <Stack gap="4">
      <Panel title="Workspaces">
        <SimpleTable
          label="Workspaces"
          columns={["Workspace", "Type", "Plan", "Status", "Role", "Joined"]}
          empty="Not a member of any Workspace."
        >
          {user.workspaces.map((workspace) => (
            <Table.Row key={workspace.id}>
              <Table.Cell>
                <ChakraLink asChild fontWeight="500">
                  <Link to="/workspaces/$id" params={{ id: workspace.id }}>
                    {workspace.name}
                  </Link>
                </ChakraLink>
              </Table.Cell>
              <Table.Cell>{workspace.isPersonal ? "Personal" : "Team"}</Table.Cell>
              <Table.Cell>{tierName(workspace.tier)}</Table.Cell>
              <Table.Cell>
                <StatusBadge status={workspace.status} />
              </Table.Cell>
              <Table.Cell textTransform="capitalize">{workspace.role}</Table.Cell>
              <Table.Cell>
                <RelativeTime value={workspace.joinedAt} />
              </Table.Cell>
            </Table.Row>
          ))}
        </SimpleTable>
      </Panel>
      <SessionsPanel id={id} />
      <Panel title="API keys" description="The secret is never shown.">
        <SimpleTable label="API keys" columns={["Name", "Key", "Scopes", "Last used", "Created", "State"]} empty="No API keys.">
          {user.apiKeys.map((key) => (
            <Table.Row key={key.id}>
              <Table.Cell>{key.name}</Table.Cell>
              <Table.Cell fontFamily="mono" whiteSpace="nowrap">
                {key.prefix}••••
              </Table.Cell>
              <Table.Cell>
                <Text maxW="48" truncate title={key.scopes.join(", ")}>
                  {key.scopes.join(", ") || "—"}
                </Text>
              </Table.Cell>
              <Table.Cell>
                <RelativeTime value={key.lastUsedAt} />
              </Table.Cell>
              <Table.Cell>
                <RelativeTime value={key.createdAt} />
              </Table.Cell>
              <Table.Cell>
                <ToneBadge tone={key.revokedAt ? "neutral" : "success"}>{key.revokedAt ? "Revoked" : "Active"}</ToneBadge>
              </Table.Cell>
            </Table.Row>
          ))}
        </SimpleTable>
      </Panel>
    </Stack>
  );
}
