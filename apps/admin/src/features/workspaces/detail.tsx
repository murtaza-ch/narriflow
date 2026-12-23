import { Link as ChakraLink, Text } from "@chakra-ui/react";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ActionsMenu } from "../../components/actions-menu";
import { AttentionList } from "../../components/attention-list";
import { CopyableId } from "../../components/copyable-id";
import { DetailLayout, DetailLoading } from "../../components/detail-layout";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { StatusBadge, tierName } from "../../components/workspace-status";
import { GrantCredits } from "./actions/credits";
import { useWorkspaceActions } from "./actions/use-workspace-actions";
import { attentionItems } from "./attention";
import { useWorkspace } from "./use-workspace";

const TABS = [
  ["Overview", "/workspaces/$id"],
  ["Billing", "/workspaces/$id/billing"],
  ["Credits", "/workspaces/$id/credits"],
  ["Members", "/workspaces/$id/members"],
  ["Projects and jobs", "/workspaces/$id/jobs"],
  ["Activity", "/workspaces/$id/activity"],
  ["Notes", "/workspaces/$id/notes"],
] as const;

/** Header, what is wrong, and tabs of one Workspace. `children` is the tab. */
export function WorkspaceDetail({ id, children }: { id: string; children: ReactNode }) {
  const result = useWorkspace(id);

  if (!result.data) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <DetailLoading />
    );
  }
  return (
    <WorkspaceRecord key={id} workspace={result.data}>
      {children}
    </WorkspaceRecord>
  );
}

function WorkspaceRecord({ workspace, children }: { workspace: AdminWorkspaceDetail; children: ReactNode }) {
  const { groups, dialogs } = useWorkspaceActions(workspace);
  const { billing, owner, id } = workspace;
  const attention = attentionItems(workspace);

  return (
    <>
      <DetailLayout
        title={workspace.name}
        badges={workspace.status === "active" ? undefined : <StatusBadge status={workspace.status} />}
        meta={
          <>
            <Text>{[tierName(workspace.tier), workspace.tier === "free" ? null : billing?.interval].filter(Boolean).join(" · ")}</Text>
            <ChakraLink asChild color="fg.muted" textDecoration="underline" textDecorationColor="border.emphasized" _hover={{ color: "fg" }}>
              <Link to="/users/$id" params={{ id: owner.id }}>
                {owner.name ?? owner.email ?? "Owner"}
              </Link>
            </ChakraLink>
            <CopyableId value={id} label="Workspace ID" />
            <Renewal workspace={workspace} />
          </>
        }
        actions={
          <>
            <GrantCredits workspace={workspace} />
            <ActionsMenu groups={groups} />
          </>
        }
        attention={
          attention.length > 0 ? (
            <Panel label="Needs attention" flush>
              <AttentionList items={attention} />
            </Panel>
          ) : null
        }
        tabs={TABS.map(([label, to]) => ({ label, link: { to, params: { id } } }))}
      >
        {children}
      </DetailLayout>
      {dialogs}
    </>
  );
}

/** The next date that matters: the subscription's, or else when credits renew. */
function Renewal({ workspace: { billing, credits, closedAt } }: { workspace: AdminWorkspaceDetail }) {
  if (closedAt) {
    return (
      <Text>
        Closed <RelativeTime value={closedAt} />
      </Text>
    );
  }
  const end = billing?.providerStatus && billing.providerStatus !== "canceled" ? billing.currentPeriodEndAt : null;
  if (!billing || !end) {
    return (
      <Text>
        Credits renew <RelativeTime value={credits.renewsAt} />
      </Text>
    );
  }
  const word =
    new Date(end) < new Date()
      ? "Period ended"
      : billing.providerStatus === "trialing"
        ? "Trial ends"
        : billing.cancelAtPeriodEnd
          ? "Ends"
          : "Renews";
  return (
    <Text>
      {word} <RelativeTime value={end} />
    </Text>
  );
}
