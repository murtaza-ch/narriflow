/** The rules of the billing actions, kept apart from their markup. */

export interface BillingTarget {
  workspaceId: string;
  workspaceName: string;
  subscriptionId: string | null;
  providerStatus: string | null;
  cancelAtPeriodEnd: boolean;
  complimentary: boolean;
  /** When the current period, or the free plan, ends. */
  endsAt: string | null;
  /** Shown under the workspace's name in a dialog that changes it. */
  ownerEmail?: string | null;
  /** The plan's name, shown beside it. */
  plan?: string;
}

export type SubscriptionAction =
  | "change_plan"
  | "apply_coupon"
  | "cancel_at_period_end"
  | "resume"
  | "cancel_now"
  | "change_free_end"
  | "end_free"
  | "start_free";

const ENDED = new Set(["canceled", "incomplete_expired"]);

/** Whether a subscription can still bill or grant a plan. */
export function isLive(target: Pick<BillingTarget, "subscriptionId" | "providerStatus">): boolean {
  return target.subscriptionId !== null && target.providerStatus !== null && !ENDED.has(target.providerStatus);
}

/** What the server would accept for this subscription; it checks every one itself. */
export function subscriptionActions(target: BillingTarget): SubscriptionAction[] {
  if (!isLive(target)) return ["start_free"];
  if (target.complimentary) return ["change_free_end", "end_free"];
  return [
    ...(target.providerStatus === "active" && !target.cancelAtPeriodEnd ? (["change_plan"] as const) : []),
    "apply_coupon",
    target.cancelAtPeriodEnd ? "resume" : "cancel_at_period_end",
    "cancel_now",
  ];
}

/** Dollars as typed, to cents. Null unless it is a positive amount with at most two decimals. */
export function parseDollars(value: string): number | null {
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents > 0 ? cents : null;
}

export const centsToInput = (cents: number) => (cents / 100).toFixed(2);

const DAY_MS = 86_400_000;

/** The days a free plan may end on, as `date` input bounds in UTC. */
export function freePlanDateBounds(now: Date = new Date()): { min: string; max: string } {
  const day = (offset: number) => new Date(now.getTime() + offset * DAY_MS).toISOString().slice(0, 10);
  return { min: day(1), max: day(729) };
}

export const isDateWithin = (value: string, { min, max }: { min: string; max: string }) =>
  value >= min && value <= max;
