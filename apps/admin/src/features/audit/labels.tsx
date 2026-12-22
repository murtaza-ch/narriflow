import { Link as ChakraLink, Text } from "@chakra-ui/react";
import type { AdminAuditListRow, AdminTargetType } from "@narriflow/validators/admin/audit";
import { Link, type LinkProps } from "@tanstack/react-router";
import { type Tone, ToneBadge } from "../../components/tone-badge";
import { recordLink } from "../../lib/open-record";
import { outcomeOf, type Outcome } from "./outcome";

const OUTCOMES: Record<Outcome, { label: string; tone: Tone }> = {
  succeeded: { label: "Succeeded", tone: "success" },
  refused: { label: "Refused", tone: "warning" },
  failed: { label: "Failed", tone: "danger" },
  running: { label: "In progress", tone: "info" },
  unknown: { label: "Outcome unknown", tone: "warning" },
};

export function OutcomeBadge({ event }: { event: Pick<AdminAuditListRow, "status" | "startedAt"> }) {
  const { label, tone } = OUTCOMES[outcomeOf(event, Date.now())];
  return <ToneBadge tone={tone}>{label}</ToneBadge>;
}

export const TARGET_LABELS: Record<AdminTargetType, string> = {
  workspace: "Workspace",
  user: "User",
  subscription: "Subscription",
  payment: "Payment",
  coupon: "Coupon",
  job: "Job",
  announcement: "Announcement",
  feature_flag: "Flag",
  staff: "Staff member",
  support_session: "Support session",
};

const UUID = /^[0-9a-f-]{36}$/i;

/** The target's type and ID, linked to the page that shows it when there is one. */
export function Target({ event }: { event: Pick<AdminAuditListRow, "targetType" | "targetId" | "workspaceId"> }) {
  const { targetType, targetId, workspaceId } = event;
  // A creation that failed has no ID yet.
  const known = targetId !== "new";
  const label = known ? (UUID.test(targetId) ? targetId.slice(0, 8) : targetId) : "not created";

  const page = known ? targetPage(targetType, targetId, workspaceId) : null;

  return (
    <Text as="span" whiteSpace="nowrap">
      {TARGET_LABELS[targetType]}{" "}
      {page ? (
        <ChakraLink asChild fontFamily="mono" fontSize="12px" title={targetId}>
          <Link {...page}>{label}</Link>
        </ChakraLink>
      ) : (
        <Text as="span" fontFamily="mono" fontSize="12px" color="fg.muted" title={targetId}>
          {label}
        </Text>
      )}
    </Text>
  );
}

function targetPage(type: AdminTargetType, id: string, workspaceId: string | null): LinkProps | null {
  if (type === "announcement") return recordLink("/announcements", id);
  if (type === "feature_flag") return recordLink("/flags", id);
  if (type === "coupon") return { to: "/coupons" };
  if (UUID.test(id) && (type === "user" || type === "staff")) return { to: "/users/$id", params: { id } };
  if (UUID.test(id) && type === "workspace") return { to: "/workspaces/$id", params: { id } };
  // Payments, jobs and the like are shown on their Workspace.
  return workspaceId ? { to: "/workspaces/$id", params: { id: workspaceId } } : null;
}
