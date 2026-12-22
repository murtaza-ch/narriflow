import { Badge, Stack, Text } from "@chakra-ui/react";
import { Bone } from "@narriflow/ui/components/page-loading";
import { STAFF_ROLE_LABELS } from "@narriflow/validators/admin/permissions";
import type { AdminUserDetail } from "@narriflow/validators/admin/users";
import type { ReactNode } from "react";
import { CopyableId } from "../../components/copyable-id";
import { DetailLayout } from "../../components/detail-layout";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { ToneBadge } from "../../components/tone-badge";
import { UserStatusBadge } from "../../components/user-status";
import { SuspensionActions } from "./actions/suspension";
import { useUser } from "./use-user";

const TABS = [
  ["Overview", "/users/$id"],
  ["Notes", "/users/$id/notes"],
  ["Activity", "/users/$id/activity"],
] as const;

const PROVIDERS: Record<AdminUserDetail["providers"][number], string> = {
  google: "Google",
  apple: "Apple",
  microsoft: "Microsoft",
  email_password: "Email and password",
};

/** Header, side column and tabs of one user. `children` is the tab. */
export function UserDetail({ id, tags, children }: { id: string; tags?: ReactNode; children: ReactNode }) {
  const result = useUser(id);
  const user = result.data;

  if (!user) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <Stack gap="3" aria-busy>
        <Bone h="8" w="64" />
        <Bone h="40" w="full" />
      </Stack>
    );
  }

  return (
    <DetailLayout
      title={user.name ?? user.email ?? "User"}
      badges={
        <>
          <UserStatusBadge status={user.status} />
          {user.staffRole ? <Badge variant="outline">{STAFF_ROLE_LABELS[user.staffRole]}</Badge> : null}
        </>
      }
      meta={
        <>
          <CopyableId value={user.id} label="user ID" />
          <Text>{user.email ?? "No email"}</Text>
        </>
      }
      tabs={TABS.map(([label, to]) => ({ label, link: { to, params: { id } } }))}
      aside={
        <>
          <Panel title="Identity">
            <PropertyList>
              <Property label="Clerk ID">
                <CopyableId value={user.clerkId} label="Clerk ID" />
              </Property>
              <Property label="Email">
                {user.email ? (
                  <Stack gap="1" align="flex-start">
                    <Text>{user.email}</Text>
                    <ToneBadge tone={user.emailVerifiedAt ? "success" : "warning"}>
                      {user.emailVerifiedAt ? "Verified" : "Not verified"}
                    </ToneBadge>
                  </Stack>
                ) : null}
              </Property>
              <Property label="Sign-in">
                {user.providers.length > 0 ? user.providers.map((provider) => PROVIDERS[provider]).join(", ") : null}
              </Property>
              <Property label="Last sign-in">
                <RelativeTime value={user.lastSignInAt} />
              </Property>
              <Property label="Created">
                <RelativeTime value={user.createdAt} />
              </Property>
              {user.suspendedAt ? (
                <Property label="Suspended">
                  <RelativeTime value={user.suspendedAt} />
                  {user.suspensionReason ? <Text color="fg.muted">{user.suspensionReason}</Text> : null}
                </Property>
              ) : null}
              {user.deletedAt ? (
                <Property label="Deleted">
                  <RelativeTime value={user.deletedAt} />
                </Property>
              ) : null}
            </PropertyList>
          </Panel>
          {tags}
          <SuspensionActions userId={id} />
        </>
      }
    >
      {children}
    </DetailLayout>
  );
}
