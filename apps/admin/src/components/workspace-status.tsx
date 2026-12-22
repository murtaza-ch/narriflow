import { PLAN_CATALOG, type PricingTier } from "@narriflow/validators";
import type { ADMIN_BILLING_HEALTH, ADMIN_WORKSPACE_STATUSES } from "@narriflow/validators/admin/workspaces";
import { type Tone, ToneBadge } from "./tone-badge";

type Status = (typeof ADMIN_WORKSPACE_STATUSES)[number];
type Health = (typeof ADMIN_BILLING_HEALTH)[number];

export const STATUS: Record<Status, { tone: Tone; label: string }> = {
  active: { tone: "success", label: "Active" },
  pending_payment: { tone: "warning", label: "Pending payment" },
  restricted: { tone: "warning", label: "Restricted" },
  suspended: { tone: "danger", label: "Suspended" },
  closed: { tone: "neutral", label: "Closed" },
};

export const HEALTH: Record<Health, { tone: Tone; label: string }> = {
  current: { tone: "success", label: "Current" },
  activating: { tone: "info", label: "Activating" },
  payment_action_required: { tone: "warning", label: "Payment action required" },
  retrying: { tone: "warning", label: "Retrying" },
  attention_required: { tone: "danger", label: "Needs attention" },
};

export const tierName = (tier: string) => PLAN_CATALOG[tier as PricingTier]?.name ?? tier;

export function StatusBadge({ status }: { status: string }) {
  const known = STATUS[status as Status];
  return <ToneBadge tone={known?.tone}>{known?.label ?? status}</ToneBadge>;
}

export function HealthBadge({ health }: { health: string | null }) {
  if (!health) return <span>—</span>;
  const known = HEALTH[health as Health];
  return <ToneBadge tone={known?.tone}>{known?.label ?? health}</ToneBadge>;
}

export interface HealthSummary {
  tone: Tone;
  label: string;
}

/** A Workspace's state in one phrase: the worst fact first, "Good" when there is none. */
export function workspaceHealth({
  status,
  billingHealth,
  providerStatus,
  cancelAtPeriodEnd,
}: {
  status: Status;
  billingHealth?: string | null;
  providerStatus?: string | null;
  cancelAtPeriodEnd?: boolean;
}): HealthSummary {
  if (status === "suspended" || status === "closed") return STATUS[status];
  if (providerStatus === "past_due" || providerStatus === "unpaid" || billingHealth === "payment_action_required") {
    return { tone: "danger", label: "Payment failed" };
  }
  if (billingHealth === "attention_required") return { tone: "danger", label: "Billing issue" };
  if (billingHealth === "retrying") return { tone: "warning", label: "Billing check retrying" };
  if (status !== "active") return STATUS[status];
  if (cancelAtPeriodEnd) return { tone: "warning", label: "Cancels" };
  if (billingHealth === "activating") return { tone: "info", label: "Activating" };
  return { tone: "success", label: "Good" };
}

/** The billing service's reason codes in words. A sentence it wrote itself stays. */
const BILLING_REASONS: Readonly<Record<string, string>> = {
  provider_current_state_verified: "Confirmed with Stripe",
  retryable_provider: "Stripe could not be read; it is being retried",
  multiple_entitlement_subscriptions: "Stripe holds more than one live subscription",
  multiple_provider_customers: "Stripe holds more than one customer for this workspace",
  provider_customer_deleted: "The Stripe customer was deleted",
  customer_mismatch: "The Stripe customer does not belong to this workspace",
  workspace_mismatch: "The Stripe records belong to another workspace",
  unmapped_price: "The Stripe price is not in the plan catalog",
  checkout_retrieval_unavailable: "The checkout could not be read from Stripe",
  checkout_session_conflict: "The checkout does not match the subscription",
  missing_paid_subscription: "A paid checkout has no subscription",
  unsupported_provider_state: "Stripe returned a state Narriflow does not handle",
  unsupported_subscription_status: "Stripe returned a status Narriflow does not handle",
  seat_item_identity_missing: "The seat item on the subscription is missing",
};

export function billingReason(reason: string): string {
  if (Object.hasOwn(BILLING_REASONS, reason)) return BILLING_REASONS[reason]!;
  if (reason.includes(" ")) return reason;
  const words = reason.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
