import { Badge, Clipboard, Flex, Text } from "@chakra-ui/react";
import { IconButton } from "@narriflow/ui/components/button";
import { STAFF_ROLE_LABELS } from "@narriflow/validators/admin/permissions";
import type { AdminUserDetail } from "@narriflow/validators/admin/users";
import type { ReactNode } from "react";
import { ActionsMenu } from "../../components/actions-menu";
import { AttentionList } from "../../components/attention-list";
import { DetailLayout, DetailLoading } from "../../components/detail-layout";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { UserStatusBadge } from "../../components/user-status";
import { useUserActions } from "./actions/use-user-actions";
import { useUser } from "./use-user";

const TABS = [
  ["Overview", "/users/$id"],
  ["Notes", "/users/$id/notes"],
  ["Activity", "/users/$id/activity"],
] as const;

/** Header and tabs of one user. `children` is the tab. */
export function UserDetail({ id, children }: { id: string; children: ReactNode }) {
  const result = useUser(id);

  if (!result.data) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <DetailLoading />
    );
  }
  return (
    <UserRecord key={id} user={result.data}>
      {children}
    </UserRecord>
  );
}

function UserRecord({ user, children }: { user: AdminUserDetail; children: ReactNode }) {
  const { groups, attention, dialogs } = useUserActions(user);

  return (
    <>
      <DetailLayout
        title={user.name ?? user.email ?? "User"}
        imageUrl={user.imageUrl}
        badges={
          user.status !== "active" || user.staffRole ? (
            <>
              {user.status === "active" ? null : <UserStatusBadge status={user.status} />}
              {user.staffRole ? <Badge variant="outline">{STAFF_ROLE_LABELS[user.staffRole]}</Badge> : null}
            </>
          ) : undefined
        }
        meta={
          <>
            {user.email ? <Email value={user.email} /> : <Text>No email</Text>}
            <Text>
              {user.lastSignInAt ? (
                <>
                  Last sign-in <RelativeTime value={user.lastSignInAt} />
                </>
              ) : (
                "Never signed in"
              )}
            </Text>
            <Text>
              Joined <RelativeTime value={user.createdAt} />
            </Text>
          </>
        }
        actions={<ActionsMenu groups={groups} />}
        attention={
          attention.length > 0 ? (
            <Panel label="Needs attention" flush>
              <AttentionList items={attention} />
            </Panel>
          ) : null
        }
        tabs={TABS.map(([label, to]) => ({ label, link: { to, params: { id: user.id } } }))}
      >
        {children}
      </DetailLayout>
      {dialogs}
    </>
  );
}

function Email({ value }: { value: string }) {
  return (
    <Flex as="span" align="center" gap="0.5" minW="0">
      <Text as="span" overflowWrap="anywhere" minW="0">
        {value}
      </Text>
      <Clipboard.Root value={value} flexShrink={0}>
        <Clipboard.Trigger asChild>
          <IconButton size="xs" variant="ghost" boxSize="6" minW="6" minH="6" aria-label="Copy email">
            <Clipboard.Indicator />
          </IconButton>
        </Clipboard.Trigger>
      </Clipboard.Root>
    </Flex>
  );
}
