import {
  claimWebhookDelivery,
  ClerkIdentityDeletedError,
  markUserDeletedByClerkId,
  recordWebhookDeliveryLog,
  syncClerkUserPayload,
  verifyClerkWebhook,
  type ClerkUserDirectory,
} from "@narriflow/auth";
import { mailerConfig, relayClerkEmail, subscribeToUpdates } from "@narriflow/email";
import { readServiceEnvironment } from "@narriflow/services/runtime-environment";
import type { ClerkWebhookDependencies } from "./webhook";

export interface ClerkWebhookRuntimeOptions {
  webhookSecret: string;
  /** Backend API client; confirms deletions when a first login collides with an old account's email. */
  clerkClient: ClerkUserDirectory;
}

export function createClerkWebhookDependencies(
  options: ClerkWebhookRuntimeOptions,
): ClerkWebhookDependencies {
  if (!options.webhookSecret) {
    throw new Error("CLERK_WEBHOOK_SECRET must be configured to receive Clerk webhooks");
  }

  return {
    webhookSecret: options.webhookSecret,
    verify: verifyClerkWebhook,
    claimDelivery: claimWebhookDelivery,
    recordDeliveryLog: recordWebhookDeliveryLog,
    syncUser: async (payload, created) => {
      try {
        await syncClerkUserPayload(payload, options.clerkClient);
        const address = created && updatesAddress(payload);
        if (address) {
          const env = readServiceEnvironment();
          if (!env.RESEND_UPDATES_SEGMENT_ID || !env.RESEND_API_KEY) throw new Error("updates_not_configured");
          await subscribeToUpdates(address, env.RESEND_API_KEY, env.RESEND_UPDATES_SEGMENT_ID);
        }
      } catch (error) {
        // A create/update that arrives after the identity's deletion is stale;
        // acknowledge it so Clerk stops redelivering.
        if (!(error instanceof ClerkIdentityDeletedError)) throw error;
        console.warn(
          JSON.stringify({ level: "warn", message: "clerk_stale_user_event_ignored", clerkId: error.clerkId }),
        );
      }
    },
    markUserDeleted: markUserDeletedByClerkId,
    // Purpose-bound and stable per Svix message: Resend returns the first result
    // for a repeated key, so a retry after a failed log write sends nothing new.
    relayEmail: (payload, deliveryId) =>
      relayClerkEmail(payload, { ...mailerConfig(readServiceEnvironment()), idempotencyKey: `clerk-email/${deliveryId}` }),
  };
}

export function updatesAddress(payload: Record<string, unknown>): string | undefined {
  const metadata = payload.unsafe_metadata;
  if (!metadata || typeof metadata !== "object" || !("productUpdates" in metadata) || metadata.productUpdates !== true) return;
  if (typeof payload.primary_email_address_id !== "string" || !Array.isArray(payload.email_addresses)) return;
  const primary = payload.email_addresses.find((entry) => entry?.id === payload.primary_email_address_id);
  if (primary?.verification?.status === "verified" && typeof primary.email_address === "string") return primary.email_address;
}
