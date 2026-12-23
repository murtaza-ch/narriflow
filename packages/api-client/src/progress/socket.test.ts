import { describe, expect, jest, spyOn, test } from "bun:test";
import { ApiScope } from "../core/scope";
import { createApiTransport } from "../core/transport";
import { ApiError } from "../core/error";
import { MAX_STREAM_RETRY_AFTER_SECONDS, PROGRESS_HEARTBEAT_MS, PROGRESS_TICKET_TIMEOUT_MS, runProgressSocket } from "./socket";

const projectId = "50000000-0000-4000-8000-000000000001";
const event = (seq: number) => ({ type: "event", event: { event: "workflow.stage.updated", projectId, workflowRunId: "60000000-0000-4000-8000-000000000001", seq, stage: "clip_rendering", status: "running", progress: 10, errorCode: null, emittedAt: "2026-10-31T00:00:00.000Z" } });
class Socket extends EventTarget {
  readyState = 1;
  sent: string[] = [];
  constructor(frames: unknown[], keepOpen = false) {
    super();
    queueMicrotask(() => { for (const frame of frames) this.dispatchEvent(new MessageEvent("message", { data: typeof frame === "string" ? frame : JSON.stringify(frame) })); if (!keepOpen) this.close(); });
  }
  send(value: string) { this.sent.push(value); if (value === "ping") queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: "pong" }))); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.dispatchEvent(new Event("close")); }
}
function harness(scripts: unknown[][], response?: () => Response | Promise<Response>, keepOpen = false) {
  const scope = new ApiScope(); scope.setUser("user"); scope.selectWorkspace("workspace");
  const tokens: string[] = [];
  const urls: string[] = [];
  const sockets: Socket[] = [];
  let minted = 0;
  const bound = createApiTransport({ baseUrl: "https://api.example.test", scope, getToken: async () => `bearer-${tokens.length + 1}`, fetch: async (_url, init) => {
    tokens.push(new Headers(init?.headers).get("Authorization") ?? "");
    minted += 1;
    return (await response?.()) ?? Response.json({ ticket: `ticket-${minted}`, ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 });
  } }).scoped({ userId: "user", workspaceId: "workspace" });
  return { scope, bound, tokens, urls, sockets, createSocket: (url: string) => { urls.push(url); const socket = new Socket(scripts.shift() ?? [], keepOpen || scripts.length === 0); sockets.push(socket); return socket as unknown as WebSocket; } };
}
const noSleep = async () => {};
const settle = async () => { for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setImmediate(resolve)); };
/** Advance fake time in one-second steps, letting the socket's promises settle between them. */
async function minutes(count: number, eachFiveSeconds?: () => void) {
  await settle();
  for (let second = 1; second <= count * 60; second += 1) {
    jest.advanceTimersByTime(1_000);
    if (eachFiveSeconds && second % 5 === 0) eachFiveSeconds();
    await settle();
  }
}
/** A fake server that keeps ProjectProgress's rule: no event on an authorization past its bound; hold, ask once, flush on a fresh ticket. */
function liveServer() {
  const scope = new ApiScope(); scope.setUser("user"); scope.selectWorkspace("workspace");
  const expiries = new Map<string, number>();
  const posts: number[] = [];
  let socket: Socket | null = null; let sockets = 0; let expiresAt = 0; let renewing = false; let cursor = 0; let seq = 0;
  const bound = createApiTransport({ baseUrl: "https://api.example.test", scope, getToken: async () => "bearer", fetch: async () => {
    posts.push(Date.now()); const ticket = `ticket-${posts.length}`; expiries.set(ticket, Date.now() + 60_000);
    return Response.json({ ticket, ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 });
  } }).scoped({ userId: "user", workspaceId: "workspace" });
  const deliver = (value: unknown) => socket!.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) }));
  const flush = () => { while (cursor < seq) { cursor += 1; deliver(event(cursor)); } };
  return {
    bound, posts, get sockets() { return sockets; },
    createSocket(url: string) {
      sockets += 1; expiresAt = expiries.get(new URL(url).searchParams.get("ticket")!)!;
      socket = new Socket([{ type: "connected", projectId, cursor: 0 }], true);
      const send = socket.send.bind(socket);
      socket.send = (value: string) => {
        send(value); if (value === "ping") return;
        const renewal = JSON.parse(value) as { type: string; ticket: string };
        if (!renewing || renewal.type !== "ticket" || !expiries.has(renewal.ticket)) { socket!.close(); return; }
        expiresAt = expiries.get(renewal.ticket)!; expiries.delete(renewal.ticket); renewing = false; flush();
      };
      return socket as unknown as WebSocket;
    },
    emit() {
      seq += 1;
      if (renewing) return;
      if (Date.now() >= expiresAt) { renewing = true; deliver({ type: "renew" }); return; }
      flush();
    },
  };
}

describe("progress socket transport", () => {
  test("fresh Bearer tickets reconnect from applied cursor without putting the Bearer in a socket URL", async () => {
    const h = harness([[event(1), "{invalid", event(9)], [event(2)]]);
    const abort = new AbortController(); const applied: number[] = [];
    const end = await runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, sleep: noSleep,
      onEvent: (message) => { if (message.kind === "event") { applied.push(message.event.seq); if (message.event.seq === 2) abort.abort(); } },
    });
    expect(end).toEqual({ reason: "aborted" }); expect(applied).toEqual([1, 2]); expect(h.tokens).toEqual(["Bearer bearer-1", "Bearer bearer-2"]);
    expect(h.urls.map((url) => new URL(url).searchParams.get("sinceSeq"))).toEqual(["0", "1"]);
    expect(h.urls[0]).toStartWith("wss://api.example.test/api/progress/"); expect(h.urls.join(" ")).not.toContain("bearer-");
  });
  test("an identity or Workspace change closes the socket even after ticket JSON tracking ends", async () => {
    const h = harness([[]]); const abort = new AbortController();
    const running = runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, onEvent: () => {} });
    while (h.sockets.length === 0) await Bun.sleep(1);
    h.scope.selectWorkspace("other");
    expect(await running).toMatchObject({ reason: "fatal", error: { code: "scope_changed" } }); expect(h.sockets[0]?.readyState).toBe(3);
  });
  test("a gap never advances the applied cursor and a retention reset refreshes the snapshot", async () => {
    const h = harness([[event(3)], [{ type: "reset", cursor: 99 }, event(100)]]); const abort = new AbortController(); const seen: string[] = [];
    await runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, sleep: noSleep,
      onEvent: (message) => { seen.push(message.kind); if (message.kind === "event") abort.abort(); },
    });
    expect(h.urls.map((url) => new URL(url).searchParams.get("sinceSeq"))).toEqual(["0", "0"]); expect(seen).toEqual(["reset", "event"]);
  });
  test("membership revocation ends the connection", async () => {
    const h = harness([[{ type: "revoked", control: { error: "workspace_membership_required" } }]]);
    const end = await runProgressSocket({ transport: h.bound, projectId, signal: new AbortController().signal, createSocket: h.createSocket, sleep: noSleep, onEvent: () => {} });
    expect(end).toMatchObject({ reason: "fatal", error: { code: "workspace_membership_required" } }); expect(h.tokens).toHaveLength(1); expect(h.sockets.every((socket) => socket.readyState === 3)).toBe(true);
  });
  test("ticket refusal and Retry-After stay authoritative", async () => {
    const h = harness([], () => Response.json({ error: "rate_limited", message: "Wait", requestId: "gate", retryAfterSeconds: 5 }, { status: 429, headers: { "Retry-After": "5" } }));
    const abort = new AbortController(); const waits: number[] = [];
    await runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, onEvent: () => {}, sleep: async (ms) => { waits.push(ms); abort.abort(); } });
    expect(waits).toEqual([5_000]);
    const denied = harness([], () => Response.json({ error: "project_inaccessible", message: "Unavailable", requestId: "gate" }, { status: 403 }));
    expect(await runProgressSocket({ transport: denied.bound, projectId, signal: new AbortController().signal, onEvent: () => {} })).toMatchObject({ reason: "fatal", error: { status: 403 } });
  });
  test("a Retry-After past 5 minutes is clamped and retried; 401 and 403 stay fatal", async () => {
    const h = harness([], () => Response.json({ error: "rate_limited", message: "Wait", requestId: "gate", retryAfterSeconds: 900 }, { status: 429, headers: { "Retry-After": "900" } }));
    const abort = new AbortController(); const waits: number[] = []; const states: string[] = [];
    const end = await runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, onEvent: () => {}, onStatus: (status) => states.push(status.state), sleep: async (ms) => { waits.push(ms); abort.abort(); } });
    expect(waits).toEqual([MAX_STREAM_RETRY_AFTER_SECONDS * 1_000]);
    expect(states).toContain("reconnecting");
    expect(end.reason).toBe("aborted");
    for (const status of [401, 403]) {
      const refused = harness([], () => Response.json({ error: "unauthorized", message: "No", requestId: "gate" }, { status }));
      expect(await runProgressSocket({ transport: refused.bound, projectId, signal: new AbortController().signal, onEvent: () => {} })).toMatchObject({ reason: "fatal", error: { status } });
    }
  });
  test("a ticket that never answers fails after 10 s and counts as a failed connection", async () => {
    jest.useFakeTimers();
    try {
      const h = harness([], () => new Promise<Response>(() => {}));
      const abort = new AbortController(); const states: string[] = [];
      const ended = runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, onEvent: () => {}, onStatus: (status) => { states.push(status.state); if (status.state === "reconnecting") abort.abort(); }, sleep: noSleep });
      await settle();
      jest.advanceTimersByTime(PROGRESS_TICKET_TIMEOUT_MS - 1);
      await settle();
      expect(states).toEqual(["connecting"]);
      jest.advanceTimersByTime(1);
      await settle();
      expect(states).toEqual(["connecting", "reconnecting", "closed"]);
      expect(await ended).toMatchObject({ reason: "aborted" });
    } finally { jest.useRealTimers(); }
  });
  test("an oversized frame reconnects without advancing its cursor", async () => {
    const h = harness([["x".repeat(65_537)], [event(1)]]); const abort = new AbortController(); let applied = 0;
    await runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, sleep: noSleep, onEvent: () => { applied += 1; abort.abort(); } });
    expect(applied).toBe(1); expect(h.urls).toHaveLength(2);
  });
  test("a full 256-frame queue resumes after its last applied event", async () => {
    const h = harness([Array.from({ length: 257 }, (_, index) => event(index + 1)), [event(257)]]); const abort = new AbortController(); const applied: number[] = [];
    await runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, sleep: noSleep, onEvent: (message) => { if (message.kind === "event") { applied.push(message.event.seq); if (message.event.seq === 257) abort.abort(); } } });
    expect(applied).toHaveLength(257); expect(h.urls.map((url) => new URL(url).searchParams.get("sinceSeq"))).toEqual(["0", "256"]);
  });
  test("an idle socket makes no request and no reconnect in 10 simulated minutes", async () => {
    jest.useFakeTimers();
    try {
      const h = harness([[{ type: "connected", projectId, cursor: 0 }]], undefined, true);
      const abort = new AbortController(); const statuses: string[] = [];
      const running = runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, onEvent: () => {}, onStatus: (status) => statuses.push(status.state) });
      await minutes(10);
      expect(h.tokens).toHaveLength(1); expect(h.urls).toHaveLength(1); expect(h.sockets[0]?.readyState).toBe(1);
      expect(h.sockets[0]?.sent.every((value) => value === "ping")).toBe(true);
      abort.abort(); await running;
      expect(statuses).toEqual(["connecting", "open", "closed"]);
    } finally { jest.useRealTimers(); }
  });
  test("a connection that stops answering is replaced within two heartbeats, from the applied cursor", async () => {
    jest.useFakeTimers();
    try {
      const h = harness([[event(1)], [event(2)]], undefined, true);
      const abort = new AbortController(); const applied: number[] = [];
      const running = runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, sleep: noSleep, onEvent: (message) => { if (message.kind === "event") applied.push(message.event.seq); } });
      await settle();
      // The network stalls: no close, no error, and no pong ever again.
      h.sockets[0]!.send = () => {};
      jest.advanceTimersByTime(PROGRESS_HEARTBEAT_MS); await settle();
      expect(h.urls).toHaveLength(1);
      jest.advanceTimersByTime(PROGRESS_HEARTBEAT_MS); await settle();
      expect(h.urls.map((url) => new URL(url).searchParams.get("sinceSeq"))).toEqual(["0", "1"]);
      expect(applied).toEqual([1, 2]);
      abort.abort(); await running;
    } finally { jest.useRealTimers(); }
  });
  test("a hidden tab whose timer fires once a minute keeps its healthy connection", async () => {
    jest.useFakeTimers();
    try {
      const h = harness([[{ type: "connected", projectId, cursor: 0 }]], undefined, true);
      const abort = new AbortController();
      const running = runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, onEvent: () => {} });
      await settle();
      for (let minute = 0; minute < 10; minute += 1) {
        jest.setSystemTime(Date.now() + 60_000 - PROGRESS_HEARTBEAT_MS);
        jest.advanceTimersByTime(PROGRESS_HEARTBEAT_MS); await settle();
      }
      expect(h.sockets[0]!.sent).toHaveLength(10);
      expect(h.urls).toHaveLength(1);
      abort.abort(); await running;
    } finally { jest.useRealTimers(); }
  });
  test("an active socket renews in band: at most one ticket POST a minute and no reconnect", async () => {
    jest.useFakeTimers();
    try {
      const server = liveServer();
      // Abort listeners attached and not removed: a long-lived socket must not accumulate one per renewal.
      let abortListeners = 0;
      const add = spyOn(AbortSignal.prototype, "addEventListener").mockImplementation(function (this: AbortSignal, type, listener, options) { if (type === "abort") abortListeners += 1; return EventTarget.prototype.addEventListener.call(this, type, listener, options); });
      const remove = spyOn(AbortSignal.prototype, "removeEventListener").mockImplementation(function (this: AbortSignal, type, listener, options) { if (type === "abort") abortListeners -= 1; return EventTarget.prototype.removeEventListener.call(this, type, listener, options); });
      const abort = new AbortController(); const statuses: string[] = []; const applied: number[] = [];
      const running = runProgressSocket({ transport: server.bound, projectId, signal: abort.signal, createSocket: server.createSocket, onStatus: (status) => statuses.push(status.state),
        onEvent: (message) => { if (message.kind === "event") applied.push(message.event.seq); } });
      await minutes(10, () => server.emit());
      // One connect ticket, then one renewal per expired minute.
      expect(server.posts.length).toBeGreaterThan(5); expect(server.posts.length).toBeLessThanOrEqual(11);
      for (let index = 1; index < server.posts.length; index += 1) expect(server.posts[index]! - server.posts[index - 1]!).toBeGreaterThanOrEqual(60_000);
      expect(server.sockets).toBe(1);
      await settle();
      expect(applied).toEqual(Array.from({ length: 120 }, (_, index) => index + 1));
      expect(abortListeners).toBeLessThanOrEqual(4);
      add.mockRestore(); remove.mockRestore();
      abort.abort(); await running;
      expect(statuses).toEqual(["connecting", "open", "closed"]);
    } finally { jest.useRealTimers(); }
  });
  test("a failed renewal closes the socket and reconnects with replay from the applied cursor", async () => {
    let minted = 0;
    const h = harness([[{ type: "connected", projectId, cursor: 0 }, event(1), { type: "renew" }], [{ type: "connected", projectId, cursor: 1 }]], () => {
      minted += 1;
      return minted === 2 ? Response.json({ error: "unavailable", message: "Down", requestId: "r" }, { status: 503 }) : Response.json({ ticket: `ticket-${minted}`, ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 });
    }, true);
    const abort = new AbortController(); const statuses: string[] = [];
    await runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, sleep: noSleep, onEvent: () => {},
      onStatus: (status) => { statuses.push(status.state); if (status.state === "open" && h.urls.length === 2) abort.abort(); },
    });
    expect(h.sockets[0]?.readyState).toBe(3); expect(h.sockets[0]?.sent.filter((value) => value !== "ping")).toEqual([]);
    expect(h.urls.map((url) => new URL(url).searchParams.get("sinceSeq"))).toEqual(["0", "1"]);
    expect(statuses).toEqual(["connecting", "open", "reconnecting", "connecting", "open", "closed"]);
    let deniedMinted = 0;
    const denied = harness([[{ type: "connected", projectId, cursor: 0 }, { type: "renew" }]], () => ++deniedMinted === 1 ? Response.json({ ticket: "t", ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 }) : Response.json({ error: "workspace_membership_required", message: "Gone", requestId: "r" }, { status: 403 }), true);
    expect(await runProgressSocket({ transport: denied.bound, projectId, signal: new AbortController().signal, createSocket: denied.createSocket, onEvent: () => {} })).toMatchObject({ reason: "fatal", error: { status: 403 } });
  });
  test("a renewal that stalls gives up after 10 s and reconnects with replay, even if the server never closes", async () => {
    jest.useFakeTimers();
    try {
      let minted = 0;
      const h = harness([[{ type: "connected", projectId, cursor: 0 }, event(1), { type: "renew" }], [{ type: "connected", projectId, cursor: 1 }]], () => {
        minted += 1;
        return minted === 2 ? new Promise<Response>(() => {}) : Response.json({ ticket: `ticket-${minted}`, ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 });
      }, true);
      const abort = new AbortController(); const statuses: string[] = [];
      const running = runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, sleep: noSleep, onEvent: () => {}, onStatus: (status) => statuses.push(status.state) });
      await settle();
      jest.advanceTimersByTime(9_999); await settle();
      expect(h.urls).toHaveLength(1); expect(h.sockets[0]?.readyState).toBe(1);
      jest.advanceTimersByTime(1); await settle();
      expect(h.sockets[0]?.readyState).toBe(3);
      expect(h.urls.map((url) => new URL(url).searchParams.get("sinceSeq"))).toEqual(["0", "1"]);
      abort.abort(); await running;
      expect(statuses).toEqual(["connecting", "open", "reconnecting", "connecting", "open", "closed"]);
    } finally { jest.useRealTimers(); }
  });
  test("a server close during a stalled renewal reconnects at once", async () => {
    let minted = 0;
    const h = harness([[{ type: "connected", projectId, cursor: 0 }, { type: "renew" }], [{ type: "connected", projectId, cursor: 0 }]], () => {
      minted += 1;
      return minted === 2 ? new Promise<Response>(() => {}) : Response.json({ ticket: `ticket-${minted}`, ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 });
    }, true);
    const abort = new AbortController();
    const running = runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, sleep: noSleep, onEvent: () => {},
      onStatus: (status) => { if (status.state === "open" && h.urls.length === 2) abort.abort(); } });
    while (minted < 2) await Bun.sleep(1);
    h.sockets[0]!.close();
    await running;
    expect(h.urls).toHaveLength(2);
  });
  test("a revocation that arrives during a renewal ends the stream, whatever the renewal does", async () => {
    let minted = 0; let fail = () => {};
    const h = harness([[{ type: "connected", projectId, cursor: 0 }, { type: "renew" }, { type: "revoked", control: { error: "workspace_membership_required" } }]], () => {
      minted += 1;
      return minted === 2 ? new Promise<Response>((resolve) => { fail = () => resolve(Response.json({ error: "unavailable", message: "Down", requestId: "r" }, { status: 503 })); }) : Response.json({ ticket: `ticket-${minted}`, ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 });
    }, true);
    const running = runProgressSocket({ transport: h.bound, projectId, signal: new AbortController().signal, createSocket: h.createSocket, sleep: noSleep, onEvent: () => {} });
    while (minted < 2) await Bun.sleep(1);
    await Bun.sleep(5);
    fail();
    expect(await running).toMatchObject({ reason: "fatal", error: { code: "workspace_membership_required" } });
    expect(h.urls).toHaveLength(1);
  });
  test("a renew frame read after its socket closed starts no renewal", async () => {
    const h = harness([[{ type: "connected", projectId, cursor: 0 }, event(1), { type: "renew" }], [{ type: "connected", projectId, cursor: 1 }]]);
    const abort = new AbortController();
    // The consumer is still applying event 1 when renew and the close arrive.
    await runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, sleep: noSleep,
      onEvent: async () => { await Bun.sleep(5); },
      onStatus: (status) => { if (status.state === "open" && h.urls.length === 2) abort.abort(); } });
    expect(h.tokens).toHaveLength(2);
  });
  test("an abandoned renewal whose token lookup later finds no session signs nobody out", async () => {
    const scope = new ApiScope(); scope.setUser("user"); scope.selectWorkspace("workspace");
    const lookup = Promise.withResolvers<string | null>(); let lookups = 0; const failures: string[] = [];
    const bound = createApiTransport({ baseUrl: "https://api.example.test", scope, onAuthenticationFailed: (failure) => failures.push(failure.code),
      getToken: async () => (++lookups === 2 ? lookup.promise : "bearer"),
      fetch: async () => Response.json({ ticket: "t", ticketExpiresAt: Date.now() + 30_000, subscriptionExpiresAt: Date.now() + 60_000 }) }).scoped({ userId: "user", workspaceId: "workspace" });
    const sockets: Socket[] = []; const abort = new AbortController(); let opened = 0;
    const scripts = [[{ type: "connected", projectId, cursor: 0 }, { type: "renew" }], [{ type: "connected", projectId, cursor: 0 }]];
    const running = runProgressSocket({ transport: bound, projectId, signal: abort.signal, sleep: noSleep, onEvent: () => {},
      createSocket: () => { const socket = new Socket(scripts.shift() ?? [], true); sockets.push(socket); return socket as unknown as WebSocket; },
      onStatus: (status) => { if (status.state === "open") opened += 1; } });
    while (lookups < 2) await Bun.sleep(1);
    sockets[0]!.close();
    while (opened < 2) await Bun.sleep(1);
    lookup.resolve(null);
    await Bun.sleep(5);
    abort.abort(); await running;
    expect(failures).toEqual([]);
  });
  test("a connection that opened starts the next backoff over", async () => {
    const connected = { type: "connected", projectId, cursor: 0 };
    const h = harness([[connected], [connected], [connected], [connected]]);
    const abort = new AbortController(); const reconnecting: Array<[number, number]> = [];
    await runProgressSocket({ transport: h.bound, projectId, signal: abort.signal, createSocket: h.createSocket, random: () => 1, sleep: async () => {},
      onEvent: () => {},
      onStatus: (status) => { if (status.state === "reconnecting") { reconnecting.push([status.attempt, status.retryInMs]); if (reconnecting.length === 3) abort.abort(); } },
    });
    // Each drop follows a good connection, so it is always the first retry.
    expect(reconnecting).toEqual([[1, 1_000], [1, 1_000], [1, 1_000]]);
  });
  test("a consumer failure rejects instead of silently losing its event", async () => {
    const h = harness([[event(1)]]); const failure = new ApiError({ code: "consumer", message: "consumer", status: 0 });
    await expect(runProgressSocket({ transport: h.bound, projectId, signal: new AbortController().signal, createSocket: h.createSocket, onEvent: () => { throw failure; } })).rejects.toBe(failure);
    expect(h.urls).toHaveLength(1); expect(h.sockets[0]?.readyState).toBe(3);
  });
});
