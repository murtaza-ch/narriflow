import { Field, Flex, Stack, Table, Text, VisuallyHidden } from "@chakra-ui/react";
import {
  adminSupportSessionsOptions,
  endAdminSupportSession,
  startSupportSession,
} from "@narriflow/api-client/admin/support-sessions";
import { adminWorkspaceMembersOptions } from "@narriflow/api-client/admin/workspaces";
import { Button } from "@narriflow/ui/components/button";
import { CloseButton, Dialog, Portal } from "@narriflow/ui/components/dialog";
import { Input } from "@narriflow/ui/components/input";
import { Bone } from "@narriflow/ui/components/page-loading";
import { Radio, RadioGroup } from "@narriflow/ui/components/radio";
import {
  type AdminStartedSupportSession,
  adminSupportSessionsListQuery,
  SUPPORT_SESSION_MINUTES,
  SUPPORT_SESSION_PAGE,
} from "@narriflow/validators/admin/support-sessions";
import {
  type AdminWorkspaceDetail,
  type AdminWorkspaceMember,
  adminWorkspaceMembersQuery,
} from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActionDialog } from "../../../components/action-dialog";
import type { Opening } from "../../../components/billing/dialog-props";
import { ErrorState } from "../../../components/error-state";
import { RelativeTime } from "../../../components/relative-time";
import { SimpleTable } from "../../../components/simple-table";
import { useApp } from "../../../lib/app-context";
import { answersEarlierText } from "../../../lib/search-providers";
import { useAdminApi } from "../../../lib/use-admin-api";
import { useDebounced } from "../../../lib/use-debounced";
import { useWrite } from "../../../lib/use-write";
import { recipientOf } from "./recipient";

/** "Log in as a user": start a view-only session. The answer holds the token. */
export function SupportSessionDialog({
  workspace,
  onStarted,
  ...opening
}: Opening & { workspace: AdminWorkspaceDetail; onStarted(session: AdminStartedSupportSession): void }) {
  const write = useWrite();
  const [member, setMember] = useState(() => ownerOf(workspace));

  return (
    <ActionDialog
      {...opening}
      permission="support_session.start"
      recipient={recipientOf(workspace)}
      title="Log in as a user"
      description={`See ${workspace.name} as one of its members for ${SUPPORT_SESSION_MINUTES} minutes.`}
      consequences={["View only. Nothing can be changed or downloaded.", "Saved in the audit log."]}
      confirmLabel="Start session"
      successMessage="Support session started"
      onOpen={() => setMember(ownerOf(workspace))}
      onSubmit={async ({ reason, idempotencyKey }) => {
        onStarted(
          await startSupportSession(write(idempotencyKey), {
            workspaceId: workspace.id,
            userId: member.userId,
            reason,
          }),
        );
      }}
    >
      <MemberField workspaceId={workspace.id} value={member} onChange={setMember} />
    </ActionDialog>
  );
}

type Candidate = Pick<AdminWorkspaceMember, "userId" | "email" | "name" | "role" | "userStatus">;

const FIRST_PAGE = adminWorkspaceMembersQuery.parse({});

/** The owner as the record knows them, until the member list says more. */
function ownerOf({ owner }: AdminWorkspaceDetail): Candidate {
  return { userId: owner.id, email: owner.email, name: owner.name, role: "owner", userStatus: "active" };
}

/** Which member to view as. The owner is chosen first. */
function MemberField({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string;
  value: Candidate;
  onChange(member: Candidate): void;
}) {
  const { transport, scope } = useAdminApi();
  const [text, setText] = useState("");
  const q = useDebounced(text.trim(), 200);
  const first = useQuery(adminWorkspaceMembersOptions(transport, scope, workspaceId, FIRST_PAGE));
  const search = useQuery(
    adminWorkspaceMembersOptions(transport, scope, workspaceId, adminWorkspaceMembersQuery.parse({ q })),
  );

  const matches = search.data?.items ?? [];
  const found = matches.some((member) => member.userId === value.userId);
  // The chosen person stays in sight whatever the search finds.
  const rows: Candidate[] = found
    ? matches
    : [first.data?.items.find((member) => member.userId === value.userId) ?? value, ...matches];
  const current = !answersEarlierText(text, q, search.isPlaceholderData) && search.data !== undefined;

  return (
    <Stack gap="2">
      <Field.Root>
        <Field.Label>Member</Field.Label>
        <Input
          type="search"
          value={text}
          maxLength={200}
          placeholder="Search by name or email"
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // Enter picks a match; it must not start the session.
            event.preventDefault();
            const match = current ? matches.find((member) => member.userStatus === "active") : undefined;
            if (match) onChange(match);
          }}
        />
      </Field.Root>
      {search.error ? (
        <ErrorState error={search.error} onRetry={() => void search.refetch()} />
      ) : search.data === undefined ? (
        <Bone h="24" w="full" />
      ) : (
        <RadioGroup
          aria-label="Member to view as"
          value={value.userId}
          onValueChange={(userId) => {
            const member = rows.find((row) => row.userId === userId);
            if (member) onChange(member);
          }}
          maxH="44"
          overflowY="auto"
          borderWidth="1px"
          borderColor="border.subtle"
          borderRadius="l2"
          px="3"
          py="1"
        >
          {rows.map((member) => (
            <Radio
              key={member.userId}
              value={member.userId}
              disabled={member.userStatus !== "active"}
              w="full"
              py="1.5"
              alignItems="flex-start"
            >
              <Stack as="span" gap="0" minW="0">
                <Text as="span" fontSize="13px" fontWeight="500" overflowWrap="anywhere">
                  {member.email ?? member.name ?? member.userId}
                </Text>
                <Text as="span" fontSize="12px" color="fg.muted">
                  {[
                    member.email ? member.name : null,
                    member.role.charAt(0).toUpperCase() + member.role.slice(1),
                    member.userStatus === "active" ? null : `Account ${member.userStatus}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
              </Stack>
            </Radio>
          ))}
        </RadioGroup>
      )}
      {current && q && matches.length === 0 ? (
        <Text fontSize="12px" color="fg.muted">
          No members match “{q}”.
        </Text>
      ) : search.data?.nextCursor ? (
        <Text fontSize="12px" color="fg.muted">
          Showing the first {matches.length}. Search to find others.
        </Text>
      ) : null}
      <VisuallyHidden role="status">{current ? `${matches.length} members found` : ""}</VisuallyHidden>
    </Stack>
  );
}

export function StartedSession({ session, onClose }: { session: AdminStartedSupportSession | null; onClose(): void }) {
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
              <Dialog.Title fontSize="16px" lineHeight="22px" fontWeight="600">
                Support session ready
              </Dialog.Title>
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

/** The live sessions of this Workspace, for the menu that offers to show them. */
export function useLiveSupportSessions(workspaceId: string) {
  const { transport, scope } = useAdminApi();
  return useQuery(
    adminSupportSessionsOptions(transport, scope, adminSupportSessionsListQuery.parse({ workspaceId })),
  );
}

export function LiveSupportSessions({
  workspaceId,
  open,
  onClose,
}: {
  workspaceId: string;
  open: boolean;
  onClose(): void;
}) {
  const write = useWrite();
  const result = useLiveSupportSessions(workspaceId);
  const rows = result.data?.items ?? [];

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(details) => {
        if (!details.open) onClose();
      }}
      placement="center"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW="3xl">
            <Dialog.Header>
              <Dialog.Title fontSize="16px" lineHeight="22px" fontWeight="600">
                Live support sessions
              </Dialog.Title>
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
  );
}
