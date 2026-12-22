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
