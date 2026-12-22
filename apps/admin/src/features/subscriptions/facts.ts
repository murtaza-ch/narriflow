/** What one subscription's recorded facts amount to, for the list and the billing tab. */
import { providerStatusLabel } from "../../components/billing/status";
import type { Tone } from "../../components/tone-badge";

export interface SubscriptionFacts {
  providerStatus: string | null;
  health: string;
  cancelAtPeriodEnd: boolean;
  complimentary: boolean;
}

export interface SubscriptionState {
  /** `neutral` is an ordinary state and reads as quiet text. */
  tone: Tone;
  label: string;
}

const ENDED = new Set(["canceled", "incomplete_expired"]);

/**
 * One status from the provider's and Narriflow's: the worst fact first, so a row
 * never says both "Active" and that something is wrong. Null with no subscription.
 */
export function subscriptionState(facts: SubscriptionFacts): SubscriptionState | null {
  const { providerStatus, health, cancelAtPeriodEnd, complimentary } = facts;
  if (health === "attention_required") return { tone: "danger", label: "Needs attention" };
  if (providerStatus === "unpaid") return { tone: "danger", label: "Unpaid" };
  if (health === "payment_action_required") return { tone: "warning", label: "Payment action required" };
  if (providerStatus === "past_due") return { tone: "warning", label: "Past due" };
  if (health === "retrying") return { tone: "warning", label: "Retrying" };
  if (providerStatus === "incomplete") return { tone: "warning", label: "Incomplete" };
  if (cancelAtPeriodEnd && providerStatus && !ENDED.has(providerStatus)) return { tone: "warning", label: "Cancels" };
  if (health === "activating") return { tone: "info", label: "Activating" };
  if (!providerStatus) return null;
  if (complimentary) return { tone: "neutral", label: "Free plan" };
  return { tone: "neutral", label: providerStatusLabel(providerStatus) };
}

/**
 * The period's end has passed and Stripe has not been read since, so the record
 * cannot say whether it renewed. It does not mean a payment failed.
 */
export function renewalNeedsCheck(
  facts: { providerStatus: string | null; endsAt: string | null; lastVerifiedAt: string | null },
  now: Date = new Date(),
): boolean {
  const { providerStatus, endsAt, lastVerifiedAt } = facts;
  if (!providerStatus || ENDED.has(providerStatus) || !endsAt) return false;
  const end = Date.parse(endsAt);
  return end < now.getTime() && (lastVerifiedAt === null || Date.parse(lastVerifiedAt) < end);
}

/** A free plan and a trial end on the trial's date, anything else on the period's. */
export const periodEndOf = (facts: {
  providerStatus: string | null;
  trialEndAt: string | null;
  currentPeriodEndAt: string | null;
}) => (facts.providerStatus === "trialing" ? (facts.trialEndAt ?? facts.currentPeriodEndAt) : facts.currentPeriodEndAt);

/**
 * What happens at the period's end, in one sentence. `day` is that date, already
 * written. Null with no subscription.
 */
export function renewalText(
  facts: { providerStatus: string | null; cancelAtPeriodEnd: boolean; complimentary: boolean; endsAt: string | null },
  day: string | null,
  now: Date = new Date(),
): string | null {
  const { providerStatus, cancelAtPeriodEnd, complimentary, endsAt } = facts;
  if (!providerStatus) return null;
  if (ENDED.has(providerStatus)) return day ? `Ended ${day}` : "Ended";
  if (complimentary) return day ? `Free plan until ${day}, then ends` : "Free plan, does not renew";
  if (cancelAtPeriodEnd) return day ? `Cancels ${day}` : "Cancels at period end";
  if (!day || !endsAt) return "Renews";
  if (Date.parse(endsAt) < now.getTime()) return `Period ended ${day}`;
  return providerStatus === "trialing" ? `Trial ends ${day}` : `Renews ${day}`;
}
