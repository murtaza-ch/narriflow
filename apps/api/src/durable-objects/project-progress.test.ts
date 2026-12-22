import { Database } from "bun:sqlite";
import { afterEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { createProgressTicketCodec } from "@narriflow/services/progress-ticket";
import type { ProgressTicketPayload } from "@narriflow/validators/api/progress";

mock.module("cloudflare:workers", () => ({
  DurableObject: class { constructor(readonly ctx: unknown, readonly env: unknown) {} },
  WorkflowEntrypoint: class { constructor(_context: unknown, readonly env: unknown) {} },
  WorkerEntrypoint: class {},
}));

/** The server end of a hibernating socket: its attachment survives only as a serialized copy. */
class ServerSocket {
  readyState = 1;
  frames: Array<{ type: string; event?: { seq: number; projectId?: string; changes?: unknown[] }; control?: { error: string }; cursor?: number }> = [];
  closed: { code: number; reason: string } | null = null;
  private stored: unknown = null;
  serializeAttachment(value: unknown) { this.stored = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.stored); }
  send(text: string) { if (this.readyState !== 1) throw new Error("Socket is closed"); this.frames.push(JSON.parse(text)); }
  close(code: number, reason: string) { if (this.readyState === 3) throw new Error("Socket is closed"); this.readyState = 3; this.closed = { code, reason }; }
  get events() { return this.frames.filter((frame) => frame.type === "event").map((frame) => frame.event!.seq); }
  get patches() { return this.frames.filter((frame) => frame.type === "patch").map((frame) => `${frame.event!.projectId === PROJECT ? "a" : "b"}${frame.event!.seq}`); }
}
Object.assign(globalThis, {
  WebSocketPair: class { 0 = new ServerSocket(); 1 = new ServerSocket(); },
  WebSocketRequestResponsePair: class { constructor(readonly request: string, readonly response: string) {} },
});
const { ProjectProgress } = await import("./project-progress");

const API_ORIGIN = "https://api.narriflow.test";
const ORIGIN = "https://web.narriflow.test";
const PROJECT = "50000000-0000-4000-8000-000000000001";
const WORKSPACE = "workspace-a";
const ACTOR = "actor-a";
const T0 = Date.parse("2026-12-21T12:00:00.000Z");
const key = crypto.getRandomValues(new Uint8Array(32));
const codec = createProgressTicketCodec({ activeKeyId: "gate", keys: { gate: key } });
const env = { API_ORIGIN, PROGRESS_CONNECT_KEY_ID: "gate", PROGRESS_CONNECT_KEYS_JSON: JSON.stringify({ gate: Buffer.from(key).toString("base64url") }) };
type Scope = Pick<ProgressTicketPayload, "actorUserId" | "workspaceId" | "projectId" | "origin" | "audience">;
const scope: Scope = { actorUserId: ACTOR, workspaceId: WORKSPACE, projectId: PROJECT, origin: ORIGIN, audience: `${API_ORIGIN}/api/progress` };
const ticket = (authorizedAt: number, over: Partial<Scope> = {}) => codec.issue({ ...scope, ...over }, authorizedAt);
const event = (seq: number) => ({ event: "workflow.stage.updated" as const, projectId: PROJECT, workflowRunId: "60000000-0000-4000-8000-000000000001", seq, stage: "clip_rendering" as const, status: "running" as const, progress: 10, errorCode: null, emittedAt: "2026-12-21T12:00:00.000Z" });

/** A DurableObjectState over in-memory SQLite, with the alarm recorded instead of armed. */
function harness(name: string = PROJECT) {
  const db = new Database(":memory:");
  const accepted: Array<{ socket: ServerSocket; tags: string[] }> = [];
  let alarm: number | null = null;
  const ctx = {
    id: { name },
    storage: {
      sql: { exec: (query: string, ...bindings: unknown[]) => { const rows = db.query(query).all(...(bindings as never[])); return { toArray: () => rows }; } },
      transactionSync: <T>(fn: () => T): T => db.transaction(fn)(),
      getAlarm: async () => alarm,
      setAlarm: async (at: number) => { alarm = at; },
      deleteAlarm: async () => { alarm = null; },
    },
    acceptWebSocket: (socket: ServerSocket, tags: string[]) => { accepted.push({ socket, tags }); },
    getWebSockets: (tag?: string) => accepted.filter((entry) => !tag || entry.tags.includes(tag)).map((entry) => entry.socket),
    setWebSocketAutoResponse: () => {},
  };
  const progress = new ProjectProgress(ctx as never, env);
  async function connect(signed: string, sinceSeq = 0) {
    const response = await progress.fetch(new Request(`${API_ORIGIN}/api/progress/${PROJECT}?ticket=${encodeURIComponent(signed)}&sinceSeq=${sinceSeq}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    expect(response.status).toBe(101);
    const socket = accepted.at(-1)!.socket;
    await progress.replay(response.headers.get("X-Progress-Connection")!, { highWater: sinceSeq, events: [], reset: false });
    expect(socket.frames.at(-1)).toMatchObject({ type: "connected", cursor: sinceSeq });
    return socket;
  }
  const publish = (seq: number) => progress.publish({ projectId: PROJECT, workspaceId: WORKSPACE }, event(seq));
  const renew = async (socket: ServerSocket, signed: string) => progress.webSocketMessage(socket as never, JSON.stringify({ type: "ticket", ticket: signed }));
  /** Workspace channel: upgrade, then the Worker's `open`, which starts the snapshot read. */
  async function connectWorkspace(signed: string) {
    const response = await progress.fetch(new Request(`${API_ORIGIN}/api/progress/workspace?ticket=${encodeURIComponent(signed)}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    expect(response.status).toBe(101);
    const socket = accepted.at(-1)!.socket;
    await progress.open(response.headers.get("X-Progress-Connection")!);
    return socket;
  }
  const patch = (seq: number, project = PROJECT, over: Record<string, unknown> = {}) => progress.publish({ projectId: null, workspaceId: WORKSPACE }, { ...event(seq), projectId: project, ...over } as never);
  return { progress, connect, connectWorkspace, publish, patch, renew, alarm: () => alarm, sockets: () => accepted.map((entry) => entry.socket) };
}
const at = (offsetMs: number) => setSystemTime(new Date(T0 + offsetMs));
afterEach(() => { setSystemTime(); });

describe("ProjectProgress in-band renewal", () => {
  test("no data frame after 60 s without a fresh ticket; a fresh in-band ticket flushes held events in order", async () => {
    at(0);
    const h = harness();
    const socket = await h.connect(await ticket(T0));
    at(1_000); await h.publish(1);
    expect(socket.events).toEqual([1]);
    // An idle socket stays open past its bound and arms nothing.
    at(59_999); expect(h.alarm()).toBeNull();
    at(10 * 60_000);
    expect(socket.readyState).toBe(1); expect(h.alarm()).toBeNull(); expect(socket.frames.map((frame) => frame.type)).toEqual(["connected", "event"]);
    await h.publish(2); await h.publish(3);
    expect(socket.frames.map((frame) => frame.type)).toEqual(["connected", "event", "renew"]);
    expect(h.alarm()).toBe(T0 + 10 * 60_000 + 10_000);
    at(10 * 60_000 + 2_000);
    await h.renew(socket, await ticket(T0 + 10 * 60_000 + 1_000));
    await h.publish(3); await h.publish(4);
    expect(socket.events).toEqual([1, 2, 3, 4]);
    expect(socket.frames.filter((frame) => frame.type === "renew")).toHaveLength(1);
    expect(socket.readyState).toBe(1); expect(h.alarm()).toBeNull();
    // The renewed authorization has its own 60-second bound.
    at(10 * 60_000 + 61_000); await h.publish(5);
    expect(socket.events).toEqual([1, 2, 3, 4]); expect(socket.frames.at(-1)).toEqual({ type: "renew" });
  });

  test("a replayed nonce, wrong project, wrong origin, wrong actor or expired ticket is refused and closes the socket", async () => {
    const cases: Array<[string, (renewalAt: number) => Promise<string>]> = [
      ["wrong project", (now) => ticket(now, { projectId: "50000000-0000-4000-8000-000000000002" })],
      ["wrong origin", (now) => ticket(now, { origin: "https://evil.test" })],
      ["wrong actor", (now) => ticket(now, { actorUserId: "actor-b" })],
      ["wrong workspace", (now) => ticket(now, { workspaceId: "workspace-b" })],
      ["wrong audience", (now) => ticket(now, { audience: "https://wrong.test/api/progress" })],
      ["expired", (now) => ticket(now - 31_000)],
      ["malformed", async () => "progress1.gate.forged.signature"],
    ];
    for (const [name, make] of cases) {
      at(0);
      const h = harness();
      const socket = await h.connect(await ticket(T0));
      at(60_000); await h.publish(1);
      await h.renew(socket, await make(T0 + 60_000));
      expect({ name, closed: socket.closed?.code, events: socket.events }).toEqual({ name, closed: 1008, events: [] });
    }
    at(0);
    const h = harness();
    const first = await h.connect(await ticket(T0));
    const second = await h.connect(await ticket(T0));
    at(60_000); await h.publish(1);
    const shared = await ticket(T0 + 60_000);
    await h.renew(first, shared);
    await h.renew(second, shared);
    expect(first.events).toEqual([1]); expect(first.readyState).toBe(1);
    expect(second.events).toEqual([]); expect(second.closed?.code).toBe(1008);
  });

  test("a ticket nobody asked for is refused", async () => {
    at(0);
    const h = harness();
    const socket = await h.connect(await ticket(T0));
    await h.renew(socket, await ticket(T0));
    expect(socket.closed?.code).toBe(1008);
  });

  test("a renewal that does not answer within 10 s closes the socket for a replaying reconnect", async () => {
    at(0);
    const h = harness();
    const socket = await h.connect(await ticket(T0));
    at(60_000); await h.publish(1);
    expect(h.alarm()).toBe(T0 + 70_000);
    at(69_999); await h.progress.alarm();
    expect(socket.readyState).toBe(1);
    at(70_000); await h.progress.alarm();
    expect(socket.closed?.code).toBe(1012); expect(socket.events).toEqual([]);
    expect(h.alarm()).toBeNull();
    // A late ticket cannot reopen the flow.
    await h.renew(socket, await ticket(T0 + 65_000));
    expect(socket.events).toEqual([]);
  });

  test("held events beyond the flush bound close the socket for a replaying reconnect", async () => {
    at(0);
    const h = harness();
    const socket = await h.connect(await ticket(T0));
    at(60_000);
    for (let seq = 1; seq <= 256; seq += 1) await h.publish(seq);
    expect(socket.readyState).toBe(1);
    await h.publish(257);
    expect(socket.frames.map((frame) => frame.type)).toEqual(["connected", "renew", "resync"]);
    expect(socket.closed?.code).toBe(1012);
    // A socket already closing is skipped, so later events still reach everyone else.
    const healthy = await h.connect(await ticket(T0 + 60_000), 257);
    await h.publish(258); await h.publish(259);
    expect(socket.frames.map((frame) => frame.type)).toEqual(["connected", "renew", "resync"]);
    expect(healthy.events).toEqual([258, 259]);
  });

  test("a renewal past its deadline closes on the next event even when the alarm is late", async () => {
    at(0);
    const h = harness();
    const socket = await h.connect(await ticket(T0));
    at(60_000); await h.publish(1);
    at(70_001); await h.publish(2);
    expect(socket.closed?.code).toBe(1012); expect(socket.events).toEqual([]);
  });

  test("a socket whose replay never arrives is closed by a deadline alarm, armed only while it waits", async () => {
    at(0);
    const h = harness();
    const response = await h.progress.fetch(new Request(`${API_ORIGIN}/api/progress/${PROJECT}?ticket=${encodeURIComponent(await ticket(T0))}&sinceSeq=0`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    expect(response.status).toBe(101);
    expect(h.alarm()).toBe(T0 + 30_000);
    const orphan = h.sockets().at(-1)!;
    at(29_999); await h.progress.alarm(); expect(orphan.readyState).toBe(1);
    at(30_000); await h.progress.alarm();
    expect(orphan.closed?.code).toBe(1012); expect(h.alarm()).toBeNull();
    // The closed orphan no longer holds one of the actor's 20 slots.
    for (let index = 0; index < 19; index += 1) await h.connect(await ticket(T0 + 30_000));
    // A replay that does arrive disarms the deadline.
    const live = await h.connect(await ticket(T0 + 30_000));
    expect(live.readyState).toBe(1); expect(h.alarm()).toBeNull();
  });

  for (const [channel, projectId] of [["Project", PROJECT], ["Workspace", null]] as const) {
    test(`${channel} channel: one person's 20th socket opens, the 21st gets 429, and a closed one frees its slot`, async () => {
      at(0);
      const h = harness(projectId ?? `workspace:${WORKSPACE}`);
      const signed = (actorUserId = ACTOR) => ticket(T0, { actorUserId, projectId });
      const open = async () => (projectId ? h.connect(await signed()) : h.connectWorkspace(await signed()));
      const upgrade = async (actorUserId: string) =>
        h.progress.fetch(new Request(`${API_ORIGIN}/api/progress/${projectId ?? "workspace"}?ticket=${encodeURIComponent(await signed(actorUserId))}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
      const first = await open();
      for (let index = 1; index < 20; index += 1) await open();
      const refused = await upgrade(ACTOR);
      expect(refused.status).toBe(429); expect(refused.headers.get("Retry-After")).toBe("5");
      expect((await upgrade("actor-b")).status).toBe(101);
      first.close(1000, "Tab closed");
      expect((await open()).readyState).toBe(1);
      expect((await upgrade(ACTOR)).status).toBe(429);
    });
  }

  test("revocation still closes a socket at once, even while its renewal is pending", async () => {
    at(0);
    const h = harness();
    const socket = await h.connect(await ticket(T0));
    at(60_000); await h.publish(1);
    expect(socket.frames.at(-1)).toEqual({ type: "renew" });
    await h.progress.revoke({ projectId: PROJECT, workspaceId: WORKSPACE, actorUserId: ACTOR, authorizedBefore: T0 + 60_000, error: "workspace_membership_required" });
    expect(socket.frames.at(-1)).toEqual({ type: "revoked", control: { error: "workspace_membership_required" } });
    expect(socket.closed?.code).toBe(1008); expect(socket.events).toEqual([]);
  });
});

describe("ProjectProgress as the Workspace channel", () => {
  const OTHER = "50000000-0000-4000-8000-000000000002";
  const workspaceTicket = (authorizedAt: number, over: Partial<Scope> = {}) => ticket(authorizedAt, { projectId: null, ...over });
  const workspace = () => harness(`workspace:${WORKSPACE}`);

  test("opens with a snapshot frame, then sends each event as a patch with no log or cursor", async () => {
    at(0);
    const h = workspace();
    const socket = await h.connectWorkspace(await workspaceTicket(T0));
    expect(socket.frames).toEqual([{ type: "snapshot" }]);
    await h.patch(5); await h.patch(2, OTHER); await h.patch(4);
    // Seq is the Project's own: the channel forwards in arrival order, and the browser ignores an older one.
    expect(socket.patches).toEqual(["a5", "b2", "a4"]);
    expect(h.alarm()).toBeNull();
  });

  test("a patch before the socket is open is covered by its snapshot, not sent", async () => {
    at(0);
    const h = workspace();
    const response = await h.progress.fetch(new Request(`${API_ORIGIN}/api/progress/workspace?ticket=${encodeURIComponent(await workspaceTicket(T0))}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    const socket = h.sockets().at(-1)!;
    await h.patch(1);
    expect(socket.frames).toEqual([]);
    await h.progress.open(response.headers.get("X-Progress-Connection")!);
    expect(socket.frames).toEqual([{ type: "snapshot" }]);
  });

  test("past its authorization it holds only each Project's latest patch, renews once and flushes them on a fresh ticket", async () => {
    at(0);
    const h = workspace();
    const socket = await h.connectWorkspace(await workspaceTicket(T0));
    at(60_000);
    await h.patch(1); await h.patch(3); await h.patch(2); await h.patch(7, OTHER);
    expect(socket.frames.map((frame) => frame.type)).toEqual(["snapshot", "renew"]);
    expect(h.alarm()).toBe(T0 + 70_000);
    at(61_000);
    await h.renew(socket, await workspaceTicket(T0 + 60_500));
    expect(socket.patches).toEqual(["a3", "b7"]);
    expect(socket.readyState).toBe(1); expect(h.alarm()).toBeNull();
    await h.patch(4);
    expect(socket.patches).toEqual(["a3", "b7", "a4"]);
  });

  test("a notice reaches live sockets like a patch, is skipped before the snapshot, and is held behind a renewal after the patches", async () => {
    at(0);
    const h = workspace();
    const notice = { kind: "publishing" as const, id: OTHER };
    const opening = await h.progress.fetch(new Request(`${API_ORIGIN}/api/progress/workspace?ticket=${encodeURIComponent(await workspaceTicket(T0))}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    const pending = h.sockets().at(-1)!;
    const socket = await h.connectWorkspace(await workspaceTicket(T0, { actorUserId: "actor-b" }));
    await h.progress.notify(WORKSPACE, [notice]);
    expect(socket.frames).toEqual([{ type: "snapshot" }, { type: "notice", ...notice }]);
    // Still opening: the snapshot it reads next re-reads every job.
    expect(pending.frames).toEqual([]);
    await h.progress.open(opening.headers.get("X-Progress-Connection")!);
    expect(pending.frames).toEqual([{ type: "snapshot" }]);
    at(60_000);
    await h.progress.notify(WORKSPACE, [notice, { kind: "clip", id: PROJECT }]);
    await h.patch(3);
    await h.progress.notify(WORKSPACE, [notice]);
    expect(socket.frames.slice(2).map((frame) => frame.type)).toEqual(["renew"]);
    at(61_000);
    await h.renew(socket, await workspaceTicket(T0 + 60_500, { actorUserId: "actor-b" }));
    expect(socket.frames.slice(3)).toEqual([{ type: "patch", event: event(3) }, { type: "notice", ...notice }, { type: "notice", kind: "clip", id: PROJECT }]);
    await expect(h.progress.notify(WORKSPACE, [{ kind: "nonsense", id: OTHER } as never])).rejects.toThrow();
    await expect(harness().progress.notify(WORKSPACE, [notice])).rejects.toThrow("Progress workspace scope mismatch");
  });

  test("patches lost with an evicted instance, or too many held, close the socket for a fresh snapshot", async () => {
    at(0);
    const h = workspace();
    const socket = await h.connectWorkspace(await workspaceTicket(T0));
    at(60_000); await h.patch(1);
    // Hibernation drops memory; the attachment remembers that patches were held.
    (h.progress as unknown as { held: Map<string, unknown> }).held.clear();
    await h.renew(socket, await workspaceTicket(T0 + 60_000));
    expect(socket.closed?.code).toBe(1012); expect(socket.patches).toEqual([]);

    const crowded = await h.connectWorkspace(await workspaceTicket(T0 + 60_000));
    at(121_000);
    for (let index = 0; index < 257; index += 1) await h.progress.publish({ projectId: null, workspaceId: WORKSPACE }, { ...event(1), projectId: `50000000-0000-4000-8000-${String(index).padStart(12, "0")}` });
    expect(crowded.closed?.code).toBe(1012);
  });

  test("a failed send closes the socket; later patches still reach the others", async () => {
    at(0);
    const h = workspace();
    const broken = await h.connectWorkspace(await workspaceTicket(T0));
    const healthy = await h.connectWorkspace(await workspaceTicket(T0));
    broken.send = () => { throw new Error("send failed"); };
    await h.patch(1);
    expect(broken.closed?.code).toBe(1012);
    await h.patch(2);
    expect(healthy.patches).toEqual(["a1", "a2"]);
  });

  test("membership revocation closes it at once; a Project ticket, path or name does not open it", async () => {
    at(0);
    const h = workspace();
    const socket = await h.connectWorkspace(await workspaceTicket(T0));
    await h.progress.revoke({ projectId: null, workspaceId: WORKSPACE, actorUserId: ACTOR, authorizedBefore: T0 + 1, error: "workspace_membership_required" });
    expect(socket.frames.at(-1)).toEqual({ type: "revoked", control: { error: "workspace_membership_required" } });
    expect(socket.closed?.code).toBe(1008);
    // A revoked authorization cannot reconnect.
    const again = await h.progress.fetch(new Request(`${API_ORIGIN}/api/progress/workspace?ticket=${encodeURIComponent(await workspaceTicket(T0))}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    expect(again.status).toBe(403);
    // A Project ticket on the Workspace path, and a Workspace ticket on a Project's channel, are refused.
    const projectTicket = await h.progress.fetch(new Request(`${API_ORIGIN}/api/progress/workspace?ticket=${encodeURIComponent(await ticket(T0 + 2))}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    expect(projectTicket.status).toBe(403);
    const project = harness();
    const crossed = await project.progress.fetch(new Request(`${API_ORIGIN}/api/progress/workspace?ticket=${encodeURIComponent(await workspaceTicket(T0 + 2))}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    expect(crossed.status).toBe(403);
    // Another Workspace's ticket cannot bind this channel.
    const foreign = await workspace().progress.fetch(new Request(`${API_ORIGIN}/api/progress/workspace?ticket=${encodeURIComponent(await workspaceTicket(T0 + 2, { workspaceId: "workspace-b" }))}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    expect(foreign.status).toBe(403);
  });

  test("a renewal must be a Workspace ticket", async () => {
    at(0);
    const h = workspace();
    const socket = await h.connectWorkspace(await workspaceTicket(T0));
    at(60_000); await h.patch(1);
    await h.renew(socket, await ticket(T0 + 60_000));
    expect(socket.closed?.code).toBe(1008); expect(socket.patches).toEqual([]);
  });
  test("a held patch keeps what the patches it replaced named", async () => {
    at(0);
    const h = workspace();
    const socket = await h.connectWorkspace(await workspaceTicket(T0));
    at(60_000);
    const render = { kind: "render", id: "90000000-0000-4000-8000-000000000001", clipId: "90000000-0000-4000-8000-000000000002", aspectRatio: "9:16", status: "completed" };
    const exported = { kind: "export", id: "90000000-0000-4000-8000-000000000003", clipId: "90000000-0000-4000-8000-000000000002", status: "completed" };
    // Same stage and status: the newer patch carries the older one's items.
    await h.patch(20, PROJECT, { changes: [render] }); await h.patch(21, PROJECT);
    // A terminal outcome replaced by a later percent: the Project marker survives it.
    await h.patch(30, OTHER, { status: "completed", progress: 100, changes: [exported] }); await h.patch(31, OTHER, { stage: "stt", progress: 5 });
    await h.renew(socket, await workspaceTicket(T0 + 60_000));
    const flushed = socket.frames.filter((frame) => frame.type === "patch").map((frame) => frame.event!);
    expect(flushed.map((patch) => [patch.seq, patch.changes])).toEqual([[21, [render]], [31, [{ kind: "project" }]]]);
  });

  test("a refused renewal or a failed flush leaves no held patches and no alarm", async () => {
    at(0);
    const h = workspace();
    const held = () => (h.progress as unknown as { held: Map<string, unknown> }).held.size;
    const refused = await h.connectWorkspace(await workspaceTicket(T0));
    at(60_000); await h.patch(1);
    expect(held()).toBe(1); expect(h.alarm()).not.toBeNull();
    await h.renew(refused, "progress1.gate.forged.signature");
    expect(refused.closed?.code).toBe(1008); expect(held()).toBe(0); expect(h.alarm()).toBeNull();

    const failing = await h.connectWorkspace(await workspaceTicket(T0 + 60_000));
    at(121_000); await h.patch(2);
    expect(h.alarm()).not.toBeNull();
    failing.send = () => { throw new Error("send failed"); };
    await h.renew(failing, await workspaceTicket(T0 + 121_000));
    expect(failing.closed?.code).toBe(1012); expect(held()).toBe(0); expect(h.alarm()).toBeNull();
  });

  test("resync asks every live socket to re-read its snapshot", async () => {
    at(0);
    const h = workspace();
    const live = await h.connectWorkspace(await workspaceTicket(T0));
    await h.progress.fetch(new Request(`${API_ORIGIN}/api/progress/workspace?ticket=${encodeURIComponent(await workspaceTicket(T0))}`, { headers: { Upgrade: "websocket", Origin: ORIGIN } }));
    const opening = h.sockets().at(-1)!;
    await h.progress.resync(WORKSPACE);
    expect(live.frames).toEqual([{ type: "snapshot" }, { type: "snapshot" }]);
    expect(opening.frames).toEqual([]);
    await expect(h.progress.resync("workspace-b")).rejects.toThrow();
  });

  test("resync closes a socket past its authorization or mid-renewal instead of sending it a snapshot", async () => {
    at(0);
    const h = workspace();
    const expired = await h.connectWorkspace(await workspaceTicket(T0));
    at(61_000);
    const renewing = await h.connectWorkspace(await workspaceTicket(T0 + 61_000));
    // Past its bound and idle: a snapshot would be a data frame without authorization.
    await h.progress.resync(WORKSPACE);
    expect(expired.frames).toEqual([{ type: "snapshot" }]); expect(expired.closed?.code).toBe(1012);
    expect(renewing.frames).toEqual([{ type: "snapshot" }, { type: "snapshot" }]);
    // Mid-renewal: its patches wait for the answer, and so must a snapshot.
    at(121_500); await h.patch(1);
    expect(renewing.frames.at(-1)).toEqual({ type: "renew" }); expect(h.alarm()).not.toBeNull();
    const live = await h.connectWorkspace(await workspaceTicket(T0 + 121_500));
    await h.progress.resync(WORKSPACE);
    expect(renewing.frames.at(-1)).toEqual({ type: "renew" }); expect(renewing.closed?.code).toBe(1012);
    expect(live.frames).toEqual([{ type: "snapshot" }, { type: "snapshot" }]);
    expect(h.alarm()).toBeNull();
  });

  test("every close in a renewal, a patch or a revocation drops the socket's alarm", async () => {
    at(0);
    const h = workspace();
    // A renewal that answers after its deadline.
    const late = await h.connectWorkspace(await workspaceTicket(T0));
    at(60_000); await h.patch(1);
    expect(h.alarm()).toBe(T0 + 70_000);
    at(70_001); await h.renew(late, await workspaceTicket(T0 + 70_000));
    expect(late.closed?.code).toBe(1012); expect(h.alarm()).toBeNull();
    // A revocation that closes a renewing socket.
    const revoked = await h.connectWorkspace(await workspaceTicket(T0 + 70_000));
    at(131_000); await h.patch(2);
    expect(h.alarm()).not.toBeNull();
    await h.progress.revoke({ projectId: null, workspaceId: WORKSPACE, actorUserId: ACTOR, authorizedBefore: T0 + 131_500, error: "workspace_membership_required" });
    expect(revoked.closed?.code).toBe(1008); expect(h.alarm()).toBeNull();
    // A patch that finds a renewal past its deadline.
    const stale = await h.connectWorkspace(await workspaceTicket(T0 + 132_000));
    at(193_000); await h.patch(3);
    expect(h.alarm()).toBe(T0 + 203_000);
    at(203_001); await h.patch(4);
    expect(stale.closed?.code).toBe(1012); expect(h.alarm()).toBeNull();
  });

  test("a held patch dedupes repeated items, folds more than 32 into the Project marker, and keeps the newer event when an older one arrives late", async () => {
    at(0);
    const h = workspace();
    const socket = await h.connectWorkspace(await workspaceTicket(T0));
    at(60_000);
    const exported = (index: number) => ({ kind: "export", id: `90000000-0000-4000-8000-${String(index).padStart(12, "0")}`, clipId: "90000000-0000-4000-8000-100000000000", status: "completed" });
    await h.patch(10, PROJECT, { changes: [exported(1), exported(2)] }); await h.patch(11, PROJECT, { changes: [exported(2), exported(3)] });
    await h.patch(20, OTHER, { changes: Array.from({ length: 20 }, (_, index) => exported(100 + index)) }); await h.patch(21, OTHER, { changes: Array.from({ length: 20 }, (_, index) => exported(200 + index)) });
    const THIRD = "50000000-0000-4000-8000-000000000003";
    await h.patch(31, THIRD, { progress: 60, changes: [exported(3)] }); await h.patch(30, THIRD, { progress: 40, changes: [exported(4)] });
    await h.renew(socket, await workspaceTicket(T0 + 60_000));
    const flushed = socket.frames.filter((frame) => frame.type === "patch").map((frame) => frame.event! as { seq: number; changes?: unknown[]; progress?: number });
    expect(flushed.map((patch) => [patch.seq, patch.changes])).toEqual([[11, [exported(1), exported(2), exported(3)]], [21, [{ kind: "project" }]], [31, [exported(4), exported(3)]]]);
    expect(flushed.at(-1)!.progress).toBe(60);
  });
});
