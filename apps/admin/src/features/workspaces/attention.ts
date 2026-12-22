import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import type { AttentionItem } from "../../components/attention-list";
import { billingReason, HEALTH } from "../../components/workspace-status";
import { formatNumber, formatUtc } from "../../lib/format";

const counted = (count: number, noun: string) => `${formatNumber(count)} ${noun}${count === 1 ? "" : "s"}`;

/** What about a Workspace needs a person, and where each is dealt with. */
export function attentionItems(workspace: AdminWorkspaceDetail): AttentionItem[] {
  const { id, billing, attention, suspendedAt, suspensionReason } = workspace;
  const items: AttentionItem[] = [];
  // Search values as the list reads them from the address.
  const jobs = (search: Record<string, string>) => ({ to: "/workspaces/$id/jobs" as const, params: { id }, search: search as never });

  if (suspendedAt) {
    items.push({
      id: "suspended",
      severity: "critical",
      summary: `Suspended ${formatUtc(new Date(suspendedAt))}${suspensionReason ? `: ${suspensionReason}` : ""}`,
      since: suspendedAt,
    });
  }
  const unwell = billing && billing.health !== "current" && billing.health !== "activating";
  if (billing && (billing.attentionReason || unwell)) {
    const health = billing.health as keyof typeof HEALTH;
    items.push({
      id: "billing",
      severity: billing.health === "payment_action_required" || billing.health === "attention_required" ? "critical" : "warning",
      summary: billing.attentionReason ? billingReason(billing.attentionReason) : `Billing: ${HEALTH[health]?.label ?? health}`,
      destination: { label: "Billing", link: { to: "/workspaces/$id/billing", params: { id } } },
    });
  }
  if (attention.failedImports > 0) {
    items.push({
      id: "imports",
      severity: "warning",
      summary: `${counted(attention.failedImports, "import")} failed`,
      destination: { label: "Failed imports", link: jobs({ view: "imports", status: "failed", updated: "365d" }) },
    });
  }
  if (attention.failedRuns > 0) {
    items.push({
      id: "runs",
      severity: "warning",
      summary: `${counted(attention.failedRuns, "workflow run")} failed in the last 30 days`,
      destination: { label: "Failed runs", link: jobs({ view: "runs", status: "failed", updated: "30d" }) },
    });
  }
  if (attention.openSourceRefunds > 0) {
    const one = attention.openSourceRefunds === 1;
    items.push({
      id: "refunds",
      severity: "warning",
      summary: `${counted(attention.openSourceRefunds, "source refund")} ${one ? "is" : "are"} open`,
      destination: { label: "Imports to refund", link: jobs({ view: "imports", needsRefund: "true", updated: "365d" }) },
    });
  }
  return items;
}
