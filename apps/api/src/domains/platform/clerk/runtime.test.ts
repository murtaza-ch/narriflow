import { describe, expect, mock, test } from "bun:test";

class ClerkIdentityDeletedError extends Error {
  constructor(readonly clerkId: string) {
    super("deleted");
  }
}
let syncOutcome: unknown;
const subscriptions: string[] = [];
const relayCalls: Array<{ payload: unknown; options: unknown }> = [];

mock.module("@narriflow/auth", () => ({
  claimWebhookDelivery: async () => "claimed",
  ClerkIdentityDeletedError,
  markUserDeletedByClerkId: async () => undefined,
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

const { withServiceEnvironment } = await import("@narriflow/services/runtime-environment");
const { createClerkWebhookDependencies, updatesAddress } = await import("./runtime");
const deps = createClerkWebhookDependencies({ webhookSecret: "whsec", clerkClient: {} as never });

describe("Clerk webhook runtime wiring", () => {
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
