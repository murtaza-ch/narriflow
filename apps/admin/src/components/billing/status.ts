const PROVIDER_STATUS: Record<string, string> = {
  active: "Active",
  trialing: "Trial",
  past_due: "Past due",
  unpaid: "Unpaid",
  paused: "Paused",
  incomplete: "Incomplete",
  incomplete_expired: "Expired",
  canceled: "Canceled",
};

/** A Stripe subscription status in words. */
export const providerStatusLabel = (status: string) => PROVIDER_STATUS[status] ?? status;
