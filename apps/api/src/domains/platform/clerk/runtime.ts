import {
  claimWebhookDelivery,
  ClerkIdentityDeletedError,
  markUserDeletedByClerkId,
  recordWebhookDeliveryLog,
  syncClerkUserPayload,
  verifyClerkWebhook,
  type ClerkUserDirectory,
} from "@narriflow/auth";
import { getPrismaClient } from "@narriflow/db/client";
import { mailerConfig, relayClerkEmail, subscribeToUpdates } from "@narriflow/email";
import type { ExecutionDispatchRecord } from "@narriflow/services/execution-dispatch";
import { appendProgressRevocation, deliverProgressAfterCommit } from "@narriflow/services/progress-outbox";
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
    // Ends the person's open live-progress sockets the way removing a member does.
    markUserDeleted: async (clerkId) => {
      const revocations: ExecutionDispatchRecord[] = [];
      await markUserDeletedByClerkId(clerkId, async (tx, { userId, workspaceIds }) => {
        for (const workspaceId of workspaceIds) {
          revocations.push(await appendProgressRevocation(tx, { workspaceId, actorUserId: userId, error: "workspace_membership_required" }));
        }
      });
      const prisma = getPrismaClient();
      if (prisma) await deliverProgressAfterCommit(prisma, revocations);
    },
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
