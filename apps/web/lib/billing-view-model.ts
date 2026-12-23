import {
  hasFeature,
  PAID_ACCESS_ENDED_GRACE_DAYS,
  planDefinition,
  type WorkspaceBillingView,
} from "@narriflow/validators";
import { ASSET_LIBRARY_READ_ONLY, formatBillingChangeDate } from "./billing-plan-change";
import { formatDate, formatDateTime } from "./format";

export interface BillingStatusPresentation {
  headline: string;
  body: string;
  dateLabel: string | null;
  dateValue: string | null;
  primaryAction: "open_portal" | "retry" | "contact_support" | null;
  live: "polite" | "off";
  tone: "neutral" | "accent" | "warning" | "danger";
}

export function canStartBillingCheckout(input: {
  view: WorkspaceBillingView;
  canManageBilling: boolean;
  isConfigured: boolean;
}) {
  const { view } = input;
  return (
    input.canManageBilling &&
    input.isConfigured &&
    view.actions.includes("start_checkout")
  );
}

/**
 * Whether a newly read, provider-verified view changes what the rest of the app
 * shows: the plan and interval, workspace access, subscription status, or the
 * seats on the subscription. Only these refresh credits, entitlements and
 * member limits elsewhere; a view that merely finished settling does not.
 */
export function billingViewChangesEntitlements(
  previous: WorkspaceBillingView | undefined,
  next: WorkspaceBillingView,
): boolean {
  if (!previous) return false;
  return (
    previous.workspaceId !== next.workspaceId ||
    previous.plan !== next.plan ||
    previous.interval !== next.interval ||
    previous.status !== next.status ||
    previous.workspaceAccessStatus !== next.workspaceAccessStatus ||
    previous.synchronizedAdditionalSeats !== next.synchronizedAdditionalSeats
  );
}

/**
 * How an upgrade prompt should route this workspace. A first subscription
 * picks an interval for Checkout. Plan choices are available for a
 * paid, current, active subscription: a restricted or attention state also
 * opens the portal, but to repair billing, so those go to the billing page.
 */
export function upgradeBillingMode(
  view: Pick<WorkspaceBillingView, "actions" | "plan" | "health" | "workspaceAccessStatus">,
): "checkout" | "change_plan" | "billing" {
  if (view.actions.includes("start_checkout")) return "checkout";
  if (
    view.actions.includes("open_portal") &&
    view.plan !== "free" &&
    view.health === "current" &&
    view.workspaceAccessStatus === "active"
  ) {
    return "change_plan";
  }
  return "billing";
}

export function shouldFocusBillingStatus(
  previous: Pick<WorkspaceBillingView, "health" | "workspaceAccessStatus">,
  next: Pick<WorkspaceBillingView, "health" | "workspaceAccessStatus">,
) {
  return (
    ((previous.health === "activating" ||
      previous.health === "payment_action_required") &&
      next.health === "current") ||
    (previous.workspaceAccessStatus !== "restricted" &&
      next.workspaceAccessStatus === "restricted")
  );
}

export function shouldShowSeatSyncStatus(
  view: WorkspaceBillingView,
  actorRole: "owner" | "admin" | "editor" | "viewer",
) {
  return (
    actorRole === "owner" &&
    view.plan === "business" &&
    !view.complimentary &&
    (view.desiredAdditionalSeats !== view.synchronizedAdditionalSeats ||
      view.health === "retrying" ||
      view.health === "attention_required")
  );
}

/** The day Projects from a paid plan expire: 28 days after paid access ends. */
function projectsExpireAt(paidAccessEndsAt: string): string {
  const end = new Date(paidAccessEndsAt).getTime();
  return new Date(end + PAID_ACCESS_ENDED_GRACE_DAYS * 86_400_000).toISOString();
}

function projectsExpireOn(paidAccessEndsAt: string): string {
  return formatBillingChangeDate(projectsExpireAt(paidAccessEndsAt));
}

/**
 * What cancelling in the billing portal does, shown beside the portal button of a
 * healthy paid subscription that is not already ending. Null when there is no
 * period end to name.
 */
export function cancelConsequences(view: WorkspaceBillingView): string | null {
  if (
    view.plan === "free" ||
    view.status !== "active" ||
    view.health !== "current" ||
    view.cancelAtPeriodEnd ||
    !view.renewalOrEndAt
  ) {
    return null;
  }
  const endDate = `${formatBillingChangeDate(view.renewalOrEndAt)} UTC`;
  const deadline = `${projectsExpireOn(view.renewalOrEndAt)} UTC`;
  // The library's line comes before the Free plan's lost features, so it never reads as a promise that every clip exports.
  const kept = hasFeature(view.plan, "brand.customFonts")
    ? `Your brand kits and connected accounts are kept. ${ASSET_LIBRARY_READ_ONLY}`
    : "Your brand kits, Asset library files and connected accounts are kept.";
  return `Your ${planDefinition(view.plan).name} plan stays active until ${endDate}. After that your workspace moves to Free. Projects from this plan stay until ${deadline}, then expire. ${kept} The Free plan can't edit or apply brand kits, so they stay locked, and features it doesn't include stop working, until you subscribe again. Posts scheduled after ${endDate} won't be sent. Subscribe again before ${deadline} to keep these projects.`;
}

export function billingStatusPresentation(
  view: WorkspaceBillingView,
): BillingStatusPresentation {
  if (view.workspaceAccessStatus === "restricted") {
    return {
      headline: "Workspace access is restricted",
      // The only way a Workspace is restricted is a plan without team members that still has some.
      body: hasFeature(view.plan, "workspace.members")
        ? "Processing, publishing, API, MCP, and new paid members are paused. Viewing, downloads and billing repair remain available to the owner."
        : "This plan doesn't include team members. Remove them or upgrade to Business to keep working. You can still view and download everything.",
      dateLabel: view.graceDeadlineAt ? "Restriction began after" : null,
      dateValue: view.graceDeadlineAt ? formatDateTime(view.graceDeadlineAt) : null,
      primaryAction: view.actions.includes("open_portal") ? "open_portal" : null,
      live: "polite",
      tone: "danger",
    };
  }
  if (view.health === "attention_required") {
    return {
      headline: "Billing needs attention",
      body: "Your verified access remains in place. Review the billing portal or contact support if the account does not recover.",
      dateLabel: "Last verified",
      dateValue: view.lastSuccessfulSyncAt
        ? formatDateTime(view.lastSuccessfulSyncAt)
        : null,
      primaryAction: view.actions.includes("open_portal")
        ? "open_portal"
        : "contact_support",
      live: "polite",
      tone: "warning",
    };
  }
  if (view.health === "activating") {
    return {
      headline: "Activating your plan",
      body: "Narriflow is verifying payment with Stripe. You can leave this page safely; activation continues in the background.",
      dateLabel: null,
      dateValue: null,
      primaryAction: null,
      live: "polite",
      tone: "accent",
    };
  }
  if (view.health === "retrying") {
    return {
      headline: "Billing sync delayed",
      body: "Your current verified access is unchanged while Narriflow retries. Do not repeat payment.",
      dateLabel: "Last verified",
      dateValue: view.lastSuccessfulSyncAt
        ? formatDateTime(view.lastSuccessfulSyncAt)
        : null,
      primaryAction: view.actions.includes("retry") ? "retry" : null,
      live: "polite",
      tone: "warning",
    };
  }
  if (view.health === "payment_action_required") {
    return {
      headline: "Payment action required",
      body: view.graceDeadlineAt && view.plan === "free"
        ? `We couldn't charge your card, so your workspace moved to Free on ${formatBillingChangeDate(view.graceDeadlineAt)} UTC. Projects from your paid plan expire on ${projectsExpireOn(view.graceDeadlineAt)} UTC. Subscribe again before then to keep them.`
        : view.graceDeadlineAt
        ? `We couldn't charge your card. Update your payment method by ${formatBillingChangeDate(view.graceDeadlineAt)} UTC to keep your ${planDefinition(view.plan).name} plan. After that your workspace moves to Free and your projects expire on ${projectsExpireOn(view.graceDeadlineAt)} UTC.`
        : "Viewing, downloads and billing repair remain available during the recovery window. Update the payment method before the deadline to keep processing and publishing active.",
      ...(view.graceDeadlineAt && view.plan === "free"
        ? { dateLabel: "Projects expire", dateValue: formatDateTime(projectsExpireAt(view.graceDeadlineAt)) }
        : {
            dateLabel: "Recovery deadline",
            dateValue: view.graceDeadlineAt ? formatDateTime(view.graceDeadlineAt) : null,
          }),
      primaryAction: view.actions.includes("open_portal") ? "open_portal" : null,
      live: "polite",
      tone: "warning",
    };
  }
  // A free plan is set to end from the start: there is nothing to reverse.
  if (view.complimentary && view.renewalOrEndAt) {
    return {
      headline: `Free ${planDefinition(view.plan).name} plan from Narriflow`,
      body: `Your plan ends on ${formatBillingChangeDate(view.renewalOrEndAt)} UTC and does not renew. Nothing is charged. Projects from this plan stay until ${projectsExpireOn(view.renewalOrEndAt)} UTC.`,
      dateLabel: "Access ends",
      dateValue: formatDate(view.renewalOrEndAt),
      primaryAction: null,
      live: "off",
      tone: "neutral",
    };
  }
  if (view.cancelAtPeriodEnd) {
    return {
      headline: "Cancellation scheduled",
      body: view.renewalOrEndAt
        ? `Your plan ends on ${formatBillingChangeDate(view.renewalOrEndAt)} UTC. Projects from this plan stay until ${projectsExpireOn(view.renewalOrEndAt)} UTC. Open the billing portal to review or reverse the cancellation.`
        : "Paid access remains active through the current period. Open the billing portal to review or reverse the cancellation.",
      dateLabel: "Access ends",
      dateValue: view.renewalOrEndAt ? formatDate(view.renewalOrEndAt) : null,
      primaryAction: view.actions.includes("open_portal") ? "open_portal" : null,
      live: "off",
      tone: "warning",
    };
  }
  if (view.status === "payment_failed" || view.status === "payment_expired") {
    return {
      headline: "Checkout was not completed",
      body: "Your prior plan is unchanged. Start a new Checkout when you are ready.",
      dateLabel: null,
      dateValue: null,
      primaryAction: null,
      live: "polite",
      tone: "neutral",
    };
  }
  return {
    headline: view.status === "trial" ? "Trial is active" : "Billing is current",
    body:
      view.plan === "free"
        ? "This workspace is on the verified Free plan."
        : "The verified plan and workspace access are up to date.",
    dateLabel: view.renewalOrEndAt
      ? view.status === "trial"
        ? "Trial ends"
        : "Renews"
      : null,
    dateValue: view.renewalOrEndAt ? formatDate(view.renewalOrEndAt) : null,
    primaryAction:
      view.plan !== "free" && view.actions.includes("open_portal")
        ? "open_portal"
        : null,
    live: "off",
    tone: "neutral",
  };
}
