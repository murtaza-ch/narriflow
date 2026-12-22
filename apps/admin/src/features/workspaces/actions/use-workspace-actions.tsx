import { adminWorkspaceBillingOptions } from "@narriflow/api-client/admin/subscriptions";
import type { AdminStartedSupportSession } from "@narriflow/validators/admin/support-sessions";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { MenuAction, MenuActionGroup } from "../../../components/actions-menu";
import { type BillingTarget, isLive, subscriptionActions } from "../../../components/billing/form";
import { ChangeFreePlanEnd, ChangePlan, EndFreePlan, StartFreePlan } from "../../../components/billing/plan-actions";
import {
  ApplyCoupon,
  CancelAtPeriodEnd,
  CancelNow,
  ReconcileBilling,
  ResumeSubscription,
} from "../../../components/billing/subscription-actions";
import { SetLimitOverrideAction } from "../../../components/credits/override-actions";
import { useMenuDialogs } from "../../../components/menu-dialogs";
import { tierName } from "../../../components/workspace-status";
import { useAdminApi } from "../../../lib/use-admin-api";
import { recipientOf } from "./recipient";
import { LiveSupportSessions, StartedSession, SupportSessionDialog, useLiveSupportSessions } from "./support-session";
import { SuspensionDialog } from "./suspension";

type Choice =
  | "override"
  | "support"
  | "change_plan"
  | "apply_coupon"
  | "change_free_end"
  | "start_free"
  | "reconcile"
  | "cancel_at_period_end"
  | "resume"
  | "cancel_now"
  | "end_free"
  | "suspend"
  | "unsuspend";

/** Everything in a Workspace header's "Actions" menu, with the dialogs it opens. */
export function useWorkspaceActions(workspace: AdminWorkspaceDetail) {
  const { transport, scope } = useAdminApi();
  const billing = useQuery(adminWorkspaceBillingOptions(transport, scope, workspace.id));
  const sessions = useLiveSupportSessions(workspace.id);
  const { choose, dialogs } = useMenuDialogs<Choice>((choice) => choice);
  const [showSessions, setShowSessions] = useState(false);
  // The answer to a new session holds its token. It lives here until the dialog closes.
  const [started, setStarted] = useState<AdminStartedSupportSession | null>(null);

  const account = billing.data?.account;
  const target: BillingTarget | null = account
    ? {
        workspaceId: workspace.id,
        workspaceName: workspace.name,
        subscriptionId: account.subscriptionId,
        providerStatus: account.providerStatus,
        cancelAtPeriodEnd: account.cancelAtPeriodEnd,
        complimentary: account.complimentary,
        ownerEmail: workspace.owner.email,
        plan: tierName(workspace.tier),
        endsAt: account.trialEndAt && account.providerStatus === "trialing" ? account.trialEndAt : account.currentPeriodEndAt,
      }
    : null;
  const allowed = new Set(target ? subscriptionActions(target) : []);

  const action = (key: Choice, label: string, more: Partial<MenuAction>): MenuAction => ({
    key,
    label,
    onSelect: () => choose(key),
    ...more,
  });
  const offered = (when: boolean, entry: MenuAction) => (when ? [entry] : []);

  const subscription: MenuAction[] = target
    ? [
        ...offered(allowed.has("change_plan"), action("change_plan", "Change plan", { permission: "subscription.manage" })),
        ...offered(allowed.has("apply_coupon"), action("apply_coupon", "Apply coupon", { permission: "subscription.manage" })),
        ...offered(allowed.has("change_free_end"), action("change_free_end", "Change end date", { permission: "plan.comp" })),
        ...offered(allowed.has("start_free"), action("start_free", "Start a free plan", { permission: "plan.comp" })),
        ...offered(
          isLive(target) && !target.complimentary,
          action("start_free", "Start a free plan", {
            blocked: "A free plan needs no live subscription. Give this workspace a coupon instead.",
          }),
        ),
        action("reconcile", "Reconcile billing", { permission: "billing.reconcile" }),
        ...offered(
          allowed.has("cancel_at_period_end"),
          action("cancel_at_period_end", "Cancel at period end", { permission: "subscription.manage" }),
        ),
        ...offered(allowed.has("resume"), action("resume", "Undo cancellation", { permission: "subscription.manage" })),
      ]
    : billing.data
      ? [{ key: "no_account", label: "No billing account", blocked: "This workspace has no billing account." }]
      : billing.error
        ? [{ key: "billing_retry", label: "Retry loading billing", onSelect: () => void billing.refetch() }]
        : [{ key: "billing_loading", label: "Subscription actions", blocked: "Loading billing…" }];

  const live = sessions.data?.items.length ?? 0;
  const closed = workspace.status === "closed";
  const suspended = workspace.suspendedAt !== null;
  const pending = workspace.status === "pending_payment";

  const groups: MenuActionGroup[] = [
    {
      label: "Credits and limits",
      actions: offered(!closed, action("override", "Add limit override", { permission: "limits.override" })),
    },
    {
      label: "Support",
      actions: [
        action("support", "Log in as a user (view only)", {
          permission: "support_session.start",
          blocked: closed || suspended ? `This Workspace is ${closed ? "closed" : "suspended"}.` : undefined,
        }),
        ...offered(live > 0 || Boolean(sessions.error), {
          key: "sessions",
          label: sessions.error ? "Support sessions" : `Live support sessions (${live})`,
          onSelect: () => setShowSessions(true),
        }),
      ],
    },
    { label: "Subscription", actions: subscription },
    {
      label: "Access",
      actions: offered(!closed && suspended, action("unsuspend", "Unsuspend workspace", { permission: "workspace.suspend" })),
    },
    {
      label: "Danger",
      danger: true,
      actions: [
        ...offered(allowed.has("cancel_now"), action("cancel_now", "Cancel subscription now", { permission: "subscription.manage" })),
        ...offered(allowed.has("end_free"), action("end_free", "End free plan", { permission: "plan.comp" })),
        ...offered(
          !closed && !suspended,
          action("suspend", "Suspend workspace", {
            permission: "workspace.suspend",
            blocked: pending ? "A Workspace waiting for payment cannot do anything yet." : undefined,
          }),
        ),
      ],
    },
  ];

  return {
    groups,
    dialogs: (
      <>
        {dialogs.map(({ key, choice, opening }) => {
          if (choice === "override") {
            return (
              <SetLimitOverrideAction
                key={key}
                workspaceId={workspace.id}
                tier={workspace.tier}
                recipient={recipientOf(workspace)}
                {...opening}
              />
            );
          }
          if (choice === "support") {
            return <SupportSessionDialog key={key} workspace={workspace} onStarted={setStarted} {...opening} />;
          }
          if (choice === "suspend" || choice === "unsuspend") {
            return <SuspensionDialog key={key} workspace={workspace} suspended={choice === "unsuspend"} {...opening} />;
          }
          if (choice === "reconcile") return <ReconcileBilling key={key} workspaceId={workspace.id} recipient={recipientOf(workspace)} {...opening} />;
          if (choice === "start_free") {
            return <StartFreePlan key={key} workspaceId={workspace.id} recipient={recipientOf(workspace)} {...opening} />;
          }
          if (!target) return null;
          const Dialog = {
            change_plan: ChangePlan,
            apply_coupon: ApplyCoupon,
            change_free_end: ChangeFreePlanEnd,
            cancel_at_period_end: CancelAtPeriodEnd,
            resume: ResumeSubscription,
            cancel_now: CancelNow,
            end_free: EndFreePlan,
          }[choice];
          return <Dialog key={key} target={target} {...opening} />;
        })}
        <LiveSupportSessions workspaceId={workspace.id} open={showSessions} onClose={() => setShowSessions(false)} />
        <StartedSession session={started} onClose={() => setStarted(null)} />
      </>
    ),
  };
}
