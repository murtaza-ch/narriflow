import { describe, expect, test } from "bun:test";
import { ApiScope, type WorkspaceScope } from "@narriflow/api-client";
import { createCancelUpload } from "./cancel-upload";

const W1: WorkspaceScope = { userId: "u1", workspaceId: "w1" };

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

const base64Url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const tokenFor = (sub: string) => `${base64Url({ alg: "RS256" })}.${base64Url({ sub })}.signature`;

function harness() {
  const scope = new ApiScope();
  scope.setUser("u1");
  scope.selectWorkspace("w1");
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const current: Array<{ workspaceId: string; uploadId: string }> = [];
  let token: Promise<string | null> = Promise.resolve(tokenFor("u1"));
  const cancel = createCancelUpload({
    scope,
    baseUrl: "https://api.narriflow.example",
    cancelCurrent: async (bound, uploadId) => {
      current.push({ workspaceId: bound.workspaceId, uploadId });
    },
    getToken: () => token,
    fetch: async (input, init) => {
      sent.push({ url: String(input), init: init ?? {} });
      return new Response(null, { status: 204 });
    },
  });
  return {
    scope,
    sent,
    current,
    cancel,
    setToken(next: Promise<string | null>) {
      token = next;
    },
  };
}

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("createCancelUpload", () => {
  test("a cancel for the current scope goes through the bound transport", async () => {
    const h = harness();
    h.cancel(W1, "up-1", { keepalive: false });
    await settle();
    expect(h.current).toEqual([{ workspaceId: "w1", uploadId: "up-1" }]);
    expect(h.sent).toEqual([]);
  });

  test("the same user on another Workspace still cancels on the task's old Workspace", async () => {
    const h = harness();
    h.scope.selectWorkspace("w2");
    h.cancel(W1, "up 1", { keepalive: false });
    await settle();
    expect(h.current).toEqual([]);
    expect(h.sent).toHaveLength(1);
    const { url, init } = h.sent[0]!;
    expect(url).toBe("https://api.narriflow.example/api/asset-library/uploads/up%201");
    expect(init).toMatchObject({ method: "DELETE", credentials: "omit", keepalive: false });
    expect(init.headers).toEqual({ Authorization: `Bearer ${tokenFor("u1")}`, "X-Workspace-Id": "w1" });
  });

  test("pagehide sends with keepalive", async () => {
    const h = harness();
    h.cancel(W1, "up-1", { keepalive: true });
    await settle();
    expect(h.current).toEqual([]);
    expect(h.sent.map(({ init }) => init.keepalive)).toEqual([true]);
  });

  test("an account change while the token is on its way sends nothing (old Workspace)", async () => {
    const h = harness();
    const token = pending<string | null>();
    h.setToken(token.promise);
    h.scope.selectWorkspace("w2");
    h.cancel(W1, "up-1", { keepalive: false });
    h.scope.setUser("u2");
    h.scope.selectWorkspace("w1");
    token.resolve(tokenFor("u2"));
    await settle();
    expect(h.sent).toEqual([]);
  });

  test("an account change while the token is on its way sends nothing (pagehide)", async () => {
    const h = harness();
    const token = pending<string | null>();
    h.setToken(token.promise);
    h.cancel(W1, "up-1", { keepalive: true });
    h.scope.setUser("u2");
    token.resolve(tokenFor("u2"));
    await settle();
    expect(h.sent).toEqual([]);
  });

  test("a token issued to another user is refused even before the scope catches up", async () => {
    const h = harness();
    h.setToken(Promise.resolve(tokenFor("u2")));
    h.scope.selectWorkspace("w2");
    h.cancel(W1, "up-1", { keepalive: false });
    await settle();
    expect(h.sent).toEqual([]);
  });

  test("no token, no request", async () => {
    const h = harness();
    h.setToken(Promise.resolve(null));
    h.cancel(W1, "up-1", { keepalive: true });
    await settle();
    expect(h.sent).toEqual([]);
  });
});
