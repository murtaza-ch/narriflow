import {
  applyAdminCoupon,
  cancelAdminSubscriptionAtPeriodEnd,
  cancelAdminSubscriptionNow,
  reconcileAdminBilling,
  resumeAdminSubscription,
} from "@narriflow/api-client/admin/subscriptions";
import type { AdminCoupon } from "@narriflow/validators/admin/coupons";
import { useState } from "react";
import { formatUtc } from "../../lib/format";
import { useWrite } from "../../lib/use-write";
import { ActionDialog } from "../action-dialog";
import type { RecipientProps } from "../recipient";
import { CouponPicker } from "./coupon-picker";
import { type Opening, recipientOf, reportSync } from "./dialog-props";
import type { BillingTarget } from "./form";

const endDate = (target: BillingTarget) => (target.endsAt ? formatUtc(new Date(target.endsAt)) : "the period end");

export function ReconcileBilling({
  workspaceId,
  recipient,
  ...opening
}: Opening & { workspaceId: string; recipient?: RecipientProps }) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission="billing.reconcile"
      title="Reconcile billing"
      recipient={recipient}
      description="Reads the subscription from Stripe and updates the plan and seats from it."
      confirmLabel="Reconcile"
      successMessage="Billing checked"
      onSubmit={async ({ reason, idempotencyKey }) =>
        reportSync(await reconcileAdminBilling(write(idempotencyKey), workspaceId, { reason }))
      }
    />
  );
}

export function CancelAtPeriodEnd({ target, ...opening }: Opening & { target: BillingTarget }) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission="subscription.manage"
      title="Cancel at period end"
      recipient={recipientOf(target)}
      confirmLabel="Schedule cancellation"
      successMessage="Cancellation scheduled"
      changes={[{ label: "Subscription", before: "Renews", after: `Ends ${endDate(target)}` }]}
      consequences={[
        "The plan stays until then, and nothing more is charged.",
        "Any scheduled plan change is dropped.",
        "Afterwards the workspace moves to Free and the 28-day project retention starts.",
      ]}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (!target.subscriptionId) return;
        reportSync(
          await cancelAdminSubscriptionAtPeriodEnd(write(idempotencyKey), target.workspaceId, {
            subscriptionId: target.subscriptionId,
            reason,
          }),
        );
      }}
    />
  );
}

export function ResumeSubscription({ target, ...opening }: Opening & { target: BillingTarget }) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission="subscription.manage"
      title="Undo cancellation"
      recipient={recipientOf(target)}
      confirmLabel="Keep the subscription"
      successMessage="The subscription renews again"
      changes={[{ label: "Subscription", before: `Ends ${endDate(target)}`, after: "Renews" }]}
      consequences={["The saved card is charged at the next renewal."]}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (!target.subscriptionId) return;
        reportSync(
          await resumeAdminSubscription(write(idempotencyKey), target.workspaceId, {
            subscriptionId: target.subscriptionId,
            reason,
          }),
        );
      }}
    />
  );
}

export function CancelNow({ target, ...opening }: Opening & { target: BillingTarget }) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission="subscription.manage"
      title="Cancel now"
      recipient={recipientOf(target)}
      confirmLabel="Cancel subscription now"
      successMessage="Subscription canceled"
      destructive
      confirmText={target.workspaceName}
      consequences={[
        "The workspace moves to Free now, and team members lose access.",
        "The 28-day project retention of a downgrade starts.",
        "Nothing is refunded. Refund a payment separately.",
        "This cannot be undone.",
      ]}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (!target.subscriptionId) return;
        reportSync(
          await cancelAdminSubscriptionNow(write(idempotencyKey), target.workspaceId, {
            subscriptionId: target.subscriptionId,
            reason,
          }),
        );
      }}
    />
  );
}

export function ApplyCoupon({ target, ...opening }: Opening & { target: BillingTarget }) {
  const write = useWrite();
  const [coupon, setCoupon] = useState<AdminCoupon | null>(null);
  return (
    <ActionDialog
      {...opening}
      permission="subscription.manage"
      title="Apply a coupon"
      recipient={recipientOf(target)}
      description="Added beside the discounts it already has. It shows on the next invoice."
      confirmLabel="Apply coupon"
      successMessage="Coupon applied"
      ready={coupon !== null}
      onOpen={() => setCoupon(null)}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (!target.subscriptionId || !coupon) return;
        reportSync(
          await applyAdminCoupon(write(idempotencyKey), target.workspaceId, {
            subscriptionId: target.subscriptionId,
            couponId: coupon.id,
            reason,
          }),
        );
      }}
    >
      <CouponPicker value={coupon?.id ?? ""} onChange={setCoupon} />
    </ActionDialog>
  );
}
