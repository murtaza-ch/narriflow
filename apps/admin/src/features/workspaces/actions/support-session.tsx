import { Field, Flex, Stack, Table, Text } from "@chakra-ui/react";
import {
  adminSupportSessionsOptions,
  endAdminSupportSession,
  startSupportSession,
} from "@narriflow/api-client/admin/support-sessions";
import { adminWorkspaceMembersOptions } from "@narriflow/api-client/admin/workspaces";
import { Button } from "@narriflow/ui/components/button";
import { CloseButton, Dialog, Portal } from "@narriflow/ui/components/dialog";
import { Bone } from "@narriflow/ui/components/page-loading";
import { Select } from "@narriflow/ui/components/select";
import {
  type AdminStartedSupportSession,
  adminSupportSessionsListQuery,
  SUPPORT_SESSION_MINUTES,
  SUPPORT_SESSION_PAGE,
} from "@narriflow/validators/admin/support-sessions";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActionDialog } from "../../../components/action-dialog";
import { ErrorState } from "../../../components/error-state";
import { RelativeTime } from "../../../components/relative-time";
import { SimpleTable } from "../../../components/simple-table";
import { useApp } from "../../../lib/app-context";
import { useAdminApi } from "../../../lib/use-admin-api";
import { useWrite } from "../../../lib/use-write";

/** "Log in as a user": start a view-only session and see the live ones. */
export function SupportSessionActions({ workspace }: { workspace: AdminWorkspaceDetail }) {
  const write = useWrite();
  const [userId, setUserId] = useState(workspace.owner.id);
  // The answer holds the token. It lives here until the dialog closes.
  const [started, setStarted] = useState<AdminStartedSupportSession | null>(null);
  const unavailable = workspace.status === "closed" || workspace.status === "suspended";

  return (
    <>
      <LiveSupportSessions workspaceId={workspace.id} />
      <ActionDialog
        permission="support_session.start"
        trigger={
          <Button
            size="sm"
            variant="outline"
            disabled={unavailable}
            title={unavailable ? `This Workspace is ${workspace.status}.` : undefined}
          >
            Log in as a user
          </Button>
        }
        title="Log in as a user"
        description={`See ${workspace.name} as one of its members for ${SUPPORT_SESSION_MINUTES} minutes.`}
        consequences={["View only. Nothing can be changed or downloaded.", "Saved in the audit log."]}
        confirmLabel="Start session"
        successMessage="Support session started"
        onOpen={() => setUserId(workspace.owner.id)}
        onSubmit={async ({ reason, idempotencyKey }) => {
          setStarted(
            await startSupportSession(write(idempotencyKey), {
              workspaceId: workspace.id,
              userId,
              reason,
            }),
          );
        }}
      >
        <MemberField workspaceId={workspace.id} value={userId} onChange={setUserId} />
      </ActionDialog>
      <StartedSession session={started} onClose={() => setStarted(null)} />
    </>
  );
}

/** Which member to view as. The owner is chosen first. */
function MemberField({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string;
  value: string;
  onChange(userId: string): void;
}) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceMembersOptions(transport, scope, workspaceId));

  if (!result.data) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <Bone h="9" w="full" />
    );
  }

  const items = result.data.members.map((member) => ({
    value: member.userId,
    label: `${member.email ?? member.name ?? member.userId} (${member.role})`,
    disabled: member.userStatus !== "active",
    description: member.userStatus === "active" ? undefined : `Account ${member.userStatus}`,
  }));
  return (
    <Field.Root>
      <Select label="Member" items={items} value={value} onValueChange={onChange} />
    </Field.Root>
  );
}

function StartedSession({ session, onClose }: { session: AdminStartedSupportSession | null; onClose(): void }) {
  const { env } = useApp();
  return (
    <Dialog.Root
      open={session !== null}
      onOpenChange={(details) => {
        if (!details.open) onClose();
      }}
      placement="center"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW="md">
            <Dialog.Header>
              <Dialog.Title>Support session ready</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              {session ? (
                <Stack gap="2" fontSize="13px">
                  <Text>
                    {session.token
                      ? "Open it in a browser where you are signed in to Narriflow with this staff account. The link is shown only now."
                      : "This session already exists and its link cannot be shown again. End it and start another."}
                  </Text>
                  <Text color="fg.muted">
                    Ends <RelativeTime value={session.expiresAt} />
                  </Text>
                </Stack>
              ) : null}
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="outline" onClick={onClose}>
                Close
              </Button>
              {session?.token ? (
                <Button asChild>
                  <a
                    href={new URL(`${SUPPORT_SESSION_PAGE}#${session.token}`, env.webUrl).href}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open
                  </a>
                </Button>
              ) : null}
            </Dialog.Footer>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

/** A button only when this Workspace has live sessions, or they could not be read. */
function LiveSupportSessions({ workspaceId }: { workspaceId: string }) {
  const { transport, scope } = useAdminApi();
  const write = useWrite();
  const [open, setOpen] = useState(false);
  const result = useQuery(
    adminSupportSessionsOptions(transport, scope, adminSupportSessionsListQuery.parse({ workspaceId })),
  );
  const rows = result.data?.items ?? [];
  if (!open && rows.length === 0 && !result.error) return null;

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {result.error ? "Support sessions" : `Live support sessions (${rows.length})`}
      </Button>
      <Dialog.Root
        open={open}
        onOpenChange={(details) => setOpen(details.open)}
        placement="center"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content maxW="3xl">
              <Dialog.Header>
                <Dialog.Title>Live support sessions</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body overflowY="auto">
                {result.error ? (
                  <ErrorState error={result.error} onRetry={() => void result.refetch()} />
                ) : (
                  <SimpleTable
                    label="Live support sessions"
                    columns={["Viewing as", "Staff", "Reason", "Ends", ""]}
                    empty="No live support sessions."
                  >
                    {rows.map((row) => (
                      <Table.Row key={row.id}>
                        <Table.Cell>{row.targetEmail ?? row.targetUserId}</Table.Cell>
                        <Table.Cell>{row.staffEmail ?? row.staffUserId}</Table.Cell>
                        <Table.Cell>
                          <Text lineClamp={2}>{row.reason}</Text>
                        </Table.Cell>
                        <Table.Cell>
                          <RelativeTime value={row.expiresAt} />
                        </Table.Cell>
                        <Table.Cell>
                          <Flex justify="flex-end">
                            <ActionDialog
                              permission="support_session.start"
                              trigger={
                                <Button size="xs" variant="outline">
                                  End
                                </Button>
                              }
                              title="End support session"
                              description={`${row.staffEmail ?? "The staff member"} loses access at once.`}
                              confirmLabel="End session"
                              successMessage="Support session ended"
                              destructive
                              onSubmit={({ reason, idempotencyKey }) =>
                                endAdminSupportSession(write(idempotencyKey), row.id, { reason })
                              }
                            />
                          </Flex>
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </SimpleTable>
                )}
              </Dialog.Body>
              <Dialog.CloseTrigger asChild>
                <CloseButton size="sm" />
              </Dialog.CloseTrigger>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </>
  );
}
