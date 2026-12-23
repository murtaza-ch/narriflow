import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { QueryClient } from "@tanstack/query-core";
import type { ApiTransport, BoundTransport } from "../core";
import { ADMIN_WRITE_DEADLINE_MS, type AdminWrite, adminWrite } from "./write";

function context() {
  const invalidated: unknown[] = [];
  const write: AdminWrite = {
    transport: { identity: () => ({}) as BoundTransport } as unknown as ApiTransport,
    // A refresh that never finishes: nothing may wait for it.
    queryClient: {
      invalidateQueries: ({ queryKey }: { queryKey: unknown[] }) => {
        invalidated.push(queryKey[2]);
        return new Promise<void>(() => {});
      },
    } as unknown as QueryClient,
    scope: { userId: "user_1" },
    idempotencyKey: "key_1",
  };
  return { write, invalidated };
}

const timeout = spyOn(AbortSignal, "timeout");
afterEach(() => timeout.mockClear());

describe("an admin write", () => {
  test("sends its key with a deadline, and answers without waiting for the refresh", async () => {
    const { write, invalidated } = context();
    let sent: { headers: Record<string, string>; init: { signal: AbortSignal } } | undefined;
    const result = await adminWrite(write, ["users"], async (_client, request) => {
      sent = request;
      return { json: async () => "ok" };
    });
    expect(result).toBe("ok");
    expect(sent?.headers).toEqual({ "Idempotency-Key": "key_1" });
    expect(timeout).toHaveBeenCalledWith(ADMIN_WRITE_DEADLINE_MS);
    expect(sent?.init.signal).toBe(timeout.mock.results[0]?.value as AbortSignal);
    expect(invalidated).toEqual(["audit", "staff", "users"]);
  });

  test("refreshes after a failure too, since the change may have landed", async () => {
    const { write, invalidated } = context();
    const lost = new DOMException("signal timed out", "TimeoutError");
    await expect(adminWrite(write, ["jobs"], () => Promise.reject(lost))).rejects.toBe(lost);
    expect(invalidated).toEqual(["audit", "staff", "jobs"]);
  });
});
