import { describe, expect, mock, spyOn, test } from "bun:test";

class ClerkIdentityDeletedError extends Error {
  constructor(readonly clerkId: string) {
    super("deleted");
  }
}
let syncOutcome: unknown;
const steps: string[] = [];
const subscriptions: string[] = [];
const relayCalls: Array<{ payload: unknown; options: unknown }> = [];

mock.module("@narriflow/auth", () => ({
  claimWebhookDelivery: async () => "claimed",
  ClerkIdentityDeletedError,
  // The identity's own transaction, reduced to the hook it gives its caller.
  markUserDeletedByClerkId: async (_clerkId: string, revokeAccess?: (tx: unknown, access: { userId: string; workspaceIds: string[] }) => Promise<void>) => {
    await revokeAccess?.("deletion-tx", { userId: "user-1", workspaceIds: ["workspace-1", "workspace-2"] });
    steps.push("commit");
  },
  recordWebhookDeliveryLog: async () => undefined,
  syncClerkUserPayload: async () => {
    if (syncOutcome) throw syncOutcome;
  },
  verifyClerkWebhook: () => ({ type: "x", data: {} }),
}));
mock.module("@narriflow/email", () => ({
  subscribeToUpdates: async (email: string) => subscriptions.push(email),
  mailerConfig: (environment: Record<string, string | undefined>) => ({ apiKey: environment.RESEND_API_KEY }),
  relayClerkEmail: async (payload: unknown, options: unknown) => {
    relayCalls.push({ payload, options });
    return { sent: true };
  },
}));

const { createDatabaseScope, withDatabaseScope } = await import("@narriflow/db/client");
const progressOutbox = await import("@narriflow/services/progress-outbox");
const { withServiceEnvironment } = await import("@narriflow/services/runtime-environment");
const { createClerkWebhookDependencies, updatesAddress } = await import("./runtime");
const deps = createClerkWebhookDependencies({ webhookSecret: "whsec", clerkClient: {} as never });

describe("Clerk webhook runtime wiring", () => {
  test("deleting an account revokes its live progress in every Workspace, recorded with the deletion and delivered after it", async () => {
    const append = spyOn(progressOutbox, "appendProgressRevocation").mockImplementation((async (tx: unknown, scope: { workspaceId: string }) => {
      steps.push(`append:${scope.workspaceId}`);
      expect(tx).toBe("deletion-tx");
      expect(scope).toEqual({ workspaceId: scope.workspaceId, actorUserId: "user-1", error: "workspace_membership_required" });
      return scope.workspaceId;
    }) as never);
    const deliver = spyOn(progressOutbox, "deliverProgressAfterCommit").mockImplementation((async (_database: unknown, records: unknown[]) => {
      steps.push(`deliver:${records.join(",")}`);
    }) as never);
    try {
      const database = createDatabaseScope({ createClient: () => ({ client: {} as never, dispose: async () => {} }) });
      await withDatabaseScope(database, () => deps.markUserDeleted("user_gone"));
      expect(steps).toEqual(["append:workspace-1", "append:workspace-2", "commit", "deliver:workspace-1,workspace-2"]);
    } finally {
      append.mockRestore();
      deliver.mockRestore();
    }
  });

  test("the Resend idempotency key is purpose-bound and stable per Svix message", async () => {
    await withServiceEnvironment({ RESEND_API_KEY: "re_worker" }, async () => {
      await deps.relayEmail({ subject: "Code" }, "msg_abc");
      await deps.relayEmail({ subject: "Code" }, "msg_abc");
    });
    // The provider key comes from the Worker's settings, never process.env.
    expect(relayCalls.map((call) => call.options)).toEqual([
      { apiKey: "re_worker", idempotencyKey: "clerk-email/msg_abc" },
      { apiKey: "re_worker", idempotencyKey: "clerk-email/msg_abc" },
    ]);
  });

  test("a stale create/update for a deleted identity is acknowledged; other failures still fail", async () => {
    const warn = mock(() => undefined);
    const original = console.warn;
    console.warn = warn;
    try {
      syncOutcome = new ClerkIdentityDeletedError("user_gone");
      await expect(deps.syncUser({ id: "user_gone" }, false)).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      syncOutcome = new Error("db down");
      await expect(deps.syncUser({ id: "user_1" }, false)).rejects.toThrow("db down");
    } finally {
      console.warn = original;
      syncOutcome = null;
    }
  });
});

test("only a verified primary address with explicit consent qualifies for updates", () => {
  const user = { primary_email_address_id: "a", email_addresses: [{ id: "a", email_address: "a@example.test", verification: { status: "verified" } }] };
  expect(updatesAddress(user)).toBeUndefined();
  const optedIn = { ...user, unsafe_metadata: { productUpdates: true } };
  expect(updatesAddress(optedIn)).toBe("a@example.test");
  expect(updatesAddress({ ...optedIn, primary_email_address_id: "b" })).toBeUndefined();
  expect(updatesAddress({ ...optedIn, email_addresses: [{ id: "a", email_address: "a@example.test" }] })).toBeUndefined();
});

test("signup sync sends the opted-in address to Resend only on creation", async () => {
  const user = { id: "u", unsafe_metadata: { productUpdates: true }, primary_email_address_id: "a", email_addresses: [{ id: "a", email_address: "a@example.test", verification: { status: "verified" } }] };
  await withServiceEnvironment({ RESEND_API_KEY: "re_test", RESEND_UPDATES_SEGMENT_ID: "segment" }, async () => {
    await deps.syncUser(user, true);
    await deps.syncUser(user, false);
  });
  expect(subscriptions).toEqual(["a@example.test"]);
});
