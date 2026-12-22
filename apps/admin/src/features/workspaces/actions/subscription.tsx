import { Stack, Text } from "@chakra-ui/react";
import { adminWorkspaceBillingOptions } from "@narriflow/api-client/admin/subscriptions";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { type BillingTarget, isLive, subscriptionActions } from "../../../components/billing/form";
import { ChangeFreePlanEnd, ChangePlan, EndFreePlan, StartFreePlan } from "../../../components/billing/plan-actions";
import {
  ApplyCoupon,
  CancelAtPeriodEnd,
  CancelNow,
  ReconcileBilling,
  ResumeSubscription,
} from "../../../components/billing/subscription-actions";
import { ErrorState } from "../../../components/error-state";
import { Panel } from "../../../components/panel";
import { useAdminApi } from "../../../lib/use-admin-api";

const button = (label: string, danger = false) => (
  <Button size="sm" variant="outline" colorPalette={danger ? "danger" : undefined} justifyContent="flex-start">
    {label}
  </Button>
);

export function SubscriptionActions({ workspace }: { workspace: AdminWorkspaceDetail }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceBillingOptions(transport, scope, workspace.id));

  return (
    <Panel title="Subscription">
      {result.data ? (
        <Actions workspace={workspace} account={result.data.account} />
      ) : result.error ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : (
        <Bone h="24" w="full" aria-busy />
      )}
    </Panel>
  );
}

function Actions({
  workspace,
  account,
}: {
  workspace: AdminWorkspaceDetail;
  account: {
    subscriptionId: string | null;
    providerStatus: string | null;
    cancelAtPeriodEnd: boolean;
    complimentary: boolean;
    trialEndAt: string | null;
    currentPeriodEndAt: string | null;
  } | null;
}) {
  if (!account) {
    return (
      <Text fontSize="13px" color="fg.muted">
        This workspace has no billing account.
      </Text>
    );
  }
  const target: BillingTarget = {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    subscriptionId: account.subscriptionId,
    providerStatus: account.providerStatus,
    cancelAtPeriodEnd: account.cancelAtPeriodEnd,
    complimentary: account.complimentary,
    endsAt: account.trialEndAt && account.providerStatus === "trialing" ? account.trialEndAt : account.currentPeriodEndAt,
  };
  const actions = new Set(subscriptionActions(target));

  return (
    <Stack gap="2">
      {actions.has("change_plan") ? <ChangePlan target={target} trigger={button("Change plan")} /> : null}
      {actions.has("apply_coupon") ? <ApplyCoupon target={target} trigger={button("Apply coupon")} /> : null}
      {actions.has("cancel_at_period_end") ? (
        <CancelAtPeriodEnd target={target} trigger={button("Cancel at period end")} />
      ) : null}
      {actions.has("resume") ? <ResumeSubscription target={target} trigger={button("Undo cancellation")} /> : null}
      {actions.has("cancel_now") ? <CancelNow target={target} trigger={button("Cancel now", true)} /> : null}
      {actions.has("change_free_end") ? <ChangeFreePlanEnd target={target} trigger={button("Change end date")} /> : null}
      {actions.has("end_free") ? <EndFreePlan target={target} trigger={button("End free plan", true)} /> : null}
      {actions.has("start_free") ? (
        <StartFreePlan workspaceId={workspace.id} workspaceName={workspace.name} trigger={button("Start a free plan")} />
      ) : null}
      <ReconcileBilling workspaceId={workspace.id} trigger={button("Reconcile billing")} />
      {isLive(target) && !target.complimentary ? (
        <Stack gap="1">
          <Button size="sm" variant="outline" justifyContent="flex-start" disabled aria-describedby="free-plan-blocked">
            Start a free plan
          </Button>
          <Text id="free-plan-blocked" fontSize="12px" color="fg.muted">
            A free plan needs no live subscription. Give this workspace a coupon instead.
          </Text>
        </Stack>
      ) : null}
    </Stack>
  );
}
