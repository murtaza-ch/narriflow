import type { HomeData } from "@narriflow/api-client/projects";
import { planLimits } from "@narriflow/validators";
import { formatBillingChangeDate } from "@/lib/billing-plan-change";

/** Set when a paid plan ended and its Projects still stay. */
export type RetentionPlanEnded = NonNullable<HomeData["retentionPlanEnded"]>;

const FREE_DAYS = (planLimits("free").projectRetentionHours ?? 0) / 24;
const FREE_DAYS_LABEL = `${FREE_DAYS} day${FREE_DAYS === 1 ? "" : "s"}`;

/**
 * The banner's words. A Workspace whose paid plan ended says which plan, when it
 * ended and when its Projects expire; any other Free Workspace gets the Free text.
 */
export function retentionBannerCopy(planEnded: RetentionPlanEnded | null | undefined): {
  title: string;
  body: string;
} {
  if (planEnded) {
    return {
      title: `Your ${planEnded.plan} plan ended on ${formatBillingChangeDate(planEnded.endedAt)} UTC`,
      body: `Projects from that plan stay until ${formatBillingChangeDate(planEnded.deadline)} UTC. New projects expire after ${FREE_DAYS_LABEL}. Upgrade before a project expires to keep it.`,
    };
  }
  return {
    title: `Projects on the Free plan are kept for ${FREE_DAYS_LABEL}`,
    body: "Each project shows when it expires. Upgrade before then to keep it. An expired project can't be opened or recovered.",
  };
}
