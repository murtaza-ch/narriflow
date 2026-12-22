import { describe, expect, mock, test } from "bun:test";
import { ApiError } from "./error";
import { createApiRuntime } from "./runtime";
import { SUPPORT_SESSION_END_PATH, SUPPORT_SESSION_HEADER, supportSessionCredential } from "./support-session";
import { errorResponse, fakeFetch, jsonResponse, USER, WORKSPACE_A } from "./test-helpers";

const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const TOKEN = `${SESSION_ID}.${"a".repeat(43)}`;
/** A token of the staff member's own Clerk session, whose subject is not the support scope. */
const JWT = `h.${btoa(JSON.stringify({ sub: USER }))}.s`;

function setup(...handlers: Parameters<typeof fakeFetch>) {
  const { fetch, calls } = fakeFetch(...handlers);
  const ended = mock((_: ApiError) => {});
  const refused = mock((_: ApiError) => {});
  const stored = new Map<string, string>();
  const runtime = createApiRuntime({
    baseUrl: "https://api.example.test",
    getToken: async () => JWT,
    fetch,
    hintStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => void stored.set(key, value),
      removeItem: (key) => void stored.delete(key),
    },
    supportSession: supportSessionCredential(TOKEN),
    onSupportSessionEnded: ended,
    onViewOnlyRefused: refused,
  });
  runtime.setIdentity(USER);
  runtime.selectWorkspace(WORKSPACE_A);
  const bound = () => {
    const { userId, workspaceId } = runtime.scope.snapshot();
    return runtime.transport.scoped({ userId: userId!, workspaceId });
  };
  return { runtime, bound, calls, ended, refused, stored };
}

describe("support session client", () => {
  test("is its own cache scope, stores no Workspace hint and names the session on reads", async () => {
    const { runtime, bound, calls, stored } = setup(() => jsonResponse({}));
    expect(runtime.viewOnly).toBe(true);
    expect(runtime.scope.snapshot().userId).toBe(`support:${SESSION_ID}`);
    await bound().json("/api/projects");
    expect(calls[0]?.headers.get(SUPPORT_SESSION_HEADER)).toBe(TOKEN);
    expect(stored.size).toBe(0);
  });

  test("sends no write, and says so", async () => {
    const { bound, calls, refused } = setup(() => jsonResponse({}));
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      await expect(bound().json("/api/projects", { method })).rejects.toMatchObject({ code: "support_session_view_only" });
      await expect(bound().fetch("/api/projects", { method })).rejects.toMatchObject({ status: 403 });
    }
    expect(calls).toEqual([]);
    expect(refused).toHaveBeenCalledTimes(8);
  });

  test("sends the one write that ends the session", async () => {
    const { bound, calls } = setup(() => jsonResponse({ ended: true }));
    await bound().json(SUPPORT_SESSION_END_PATH, { method: "POST" });
    expect(calls).toHaveLength(1);
  });

  test("reports a session the API has ended", async () => {
    const { bound, ended } = setup(() => errorResponse(403, "support_session_ended"));
    await expect(bound().json("/api/projects")).rejects.toBeInstanceOf(ApiError);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  test("a runtime without a session sends no support header", async () => {
    const { fetch, calls } = fakeFetch(() => jsonResponse({}));
    const runtime = createApiRuntime({ baseUrl: "https://api.example.test", getToken: async () => JWT, fetch });
    runtime.setIdentity(USER);
    await runtime.transport.identity({ userId: USER }).json("/api/session/bootstrap", { headers: { [SUPPORT_SESSION_HEADER]: TOKEN } });
    expect(calls[0]?.headers.has(SUPPORT_SESSION_HEADER)).toBe(false);
  });

  test("only a well-shaped token is a session", () => {
    expect(supportSessionCredential(TOKEN)).toEqual({ sessionId: SESSION_ID, token: TOKEN });
    for (const token of [null, "", "nonsense", SESSION_ID, `${SESSION_ID}.short`]) {
      expect(supportSessionCredential(token)).toBeNull();
    }
  });
});
