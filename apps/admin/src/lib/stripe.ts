import type { AdminEnv } from "./env";

/** A record in the Stripe dashboard, in test mode everywhere but production. */
export function stripeUrl(appEnv: AdminEnv["appEnv"], kind: "customers" | "subscriptions", id: string): string {
  return `https://dashboard.stripe.com${appEnv === "production" ? "" : "/test"}/${kind}/${id}`;
}
