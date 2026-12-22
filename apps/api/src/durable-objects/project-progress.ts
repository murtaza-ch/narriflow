import { DurableObject } from "cloudflare:workers";
import { createProgressTicketCodec, loadProgressTicketKeys } from "@narriflow/services/progress-ticket";
import type { ProgressReplay, ProgressRevocation } from "@narriflow/services/progress-feed";
import { boundedProgressChanges, PROGRESS_CONNECT_TICKET_MS, PROGRESS_FRAME_MAX_BYTES, progressChannelName, progressSocketFrameSchema, progressSocketPath, progressSocketRenewalSchema, workflowStageUpdatedEventSchema, type ProgressScope, type ProgressSocketFrame, type ProgressTicketPayload, type WorkflowStageUpdatedEvent, type WorkspaceNotice, workspaceNoticeSchema } from "@narriflow/validators/api/progress";

interface ProgressBindings { [name: string]: string | undefined; API_ORIGIN?: string; PROGRESS_CONNECT_KEY_ID?: string; PROGRESS_CONNECT_KEYS_JSON?: string }
type Scope = ProgressScope;
/**
 * `deadline` is set only while the socket waits on something: its replay or
 * open (`replaying`), or the answer to a `renew` frame, with its events held.
 * `holding` (Workspace channel) says patches wait in memory for that answer.
 */
interface Attachment extends Scope { actorUserId: string; origin: string; nonce: string; authorizedAt: number; expiresAt: number; cursor: number; replaying: boolean; deadline: number | null; holding: boolean }

const MAX_SOCKETS = 1_000;
/** Open sockets one person may hold on one channel. Every tab open in a Workspace shares its one channel, so this bounds tabs, not Projects. */
const MAX_ACTOR_SOCKETS = 20;
const MAX_CACHED_EVENTS = 1_000;
const MAX_FLUSH_FRAMES = 256;
const RENEWAL_TIMEOUT_MS = 10_000;
/** Projects whose latest patch, and notices, one Workspace socket may hold while it renews. */
const MAX_HELD_PATCHES = 256;
/** What a renewing Workspace socket holds: a Project's latest patch, or one notice. */
type HeldFrame = { type: "patch"; event: WorkflowStageUpdatedEvent } | ({ type: "notice" } & WorkspaceNotice);

const terminal = (event: WorkflowStageUpdatedEvent) => event.status === "completed" || event.status === "partial" || event.status === "failed";
/**
 * One held patch standing for two: the newer event, carrying every item either
 * named. A replaced terminal outcome, stage or status adds the Project marker,
 * since the newer patch alone no longer shows that the card moved.
 */
function mergedPatch(held: WorkflowStageUpdatedEvent, next: WorkflowStageUpdatedEvent): WorkflowStageUpdatedEvent {
  const [older, newer] = held.seq <= next.seq ? [held, next] : [next, held];
  const items = [...(older.changes ?? []), ...(newer.changes ?? [])];
  if (terminal(older) || older.stage !== newer.stage || older.status !== newer.status) items.push({ kind: "project" });
  const unique = [...new Map(items.map((item) => [JSON.stringify(item), item])).values()];
  const { changes: _replaced, ...rest } = newer;
  const changes = boundedProgressChanges(unique);
  return changes ? { ...rest, changes } : rest;
}

/**
 * A hibernating delivery cache. PostgreSQL remains the authoritative event log.
 * No data frame reaches a socket whose authorization is past its 60-second
 * bound: the event waits in the log while the socket renews in band. An idle
 * socket costs nothing, however old its authorization.
 *
 * One class serves two channels. A Project's (named by its ID) keeps an
 * ordered, replayable log. A Workspace's (`workspace:<id>`) keeps no log: it
 * forwards each event as a latest-state card patch keyed by the Project's seq.
 * Its browser reads a fresh snapshot when the socket opens, and any failed
 * send closes the socket so the browser reopens and reads another.
 */
export class ProjectProgress extends DurableObject<ProgressBindings> {
  /** Workspace channel: what each renewing socket holds, by nonce: the latest patch per Project and each distinct notice. Lost on eviction, which `holding` detects. */
  private readonly held = new Map<string, Map<string, HeldFrame>>();

  constructor(ctx: DurableObjectState, env: ProgressBindings) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS scope (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), project_id TEXT NOT NULL, workspace_id TEXT NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, payload TEXT NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS revocations (actor TEXT PRIMARY KEY, cutoff INTEGER NOT NULL, expires_at INTEGER NOT NULL, error TEXT NOT NULL)");
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  private bind(scope: Scope): boolean {
    // A Workspace channel stores an empty Project.
    const project = scope.projectId ?? "";
    const current = this.ctx.storage.sql.exec<{ project_id: string; workspace_id: string }>("SELECT project_id, workspace_id FROM scope WHERE singleton = 1").toArray()[0];
    if (current) return current.project_id === project && current.workspace_id === scope.workspaceId;
    if (this.ctx.id.name && this.ctx.id.name !== progressChannelName(scope)) return false;
    this.ctx.storage.sql.exec("INSERT INTO scope VALUES (1, ?, ?)", project, scope.workspaceId);
    return true;
  }

  private attachment(socket: WebSocket): Attachment { return socket.deserializeAttachment() as Attachment; }
  private send(socket: WebSocket, frame: ProgressSocketFrame): boolean {
    try {
      const text = JSON.stringify(progressSocketFrameSchema.parse(frame));
      if (new TextEncoder().encode(text).byteLength > PROGRESS_FRAME_MAX_BYTES) throw new Error("Frame exceeds limit");
      socket.send(text);
      return true;
    } catch { this.forget(socket); try { socket.close(1012, "Reconnect progress"); } catch { /* Already closed. */ } return false; }
  }
  private forget(socket: WebSocket) { try { this.held.delete(this.attachment(socket).nonce); } catch { /* No attachment. */ } }
  private close(socket: WebSocket, error: string) {
    this.forget(socket);
    this.send(socket, { type: "revoked", control: { error } });
    try { socket.close(1008, "Progress authorization ended"); } catch (error) { console.warn(JSON.stringify({ level: "warn", message: "progress_close_failed", error: String(error) })); }
  }
  private revoked(scope: Pick<ProgressTicketPayload, "actorUserId" | "authorizedAt">): string | null {
    const rows = this.ctx.storage.sql.exec<{ cutoff: number; error: string }>("SELECT cutoff, error FROM revocations WHERE actor IN ('*', ?) AND expires_at > ? ORDER BY cutoff DESC", scope.actorUserId, Date.now()).toArray();
    return rows.find((row) => scope.authorizedAt <= row.cutoff)?.error ?? null;
  }
  /** Single use: a nonce is spent until its subscription bound, after which its ticket cannot verify anyway. */
  private consume(ticket: Pick<ProgressTicketPayload, "nonce" | "subscriptionExpiresAt">): boolean {
    return this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM nonces WHERE expires_at <= ?", Date.now());
      if (this.ctx.storage.sql.exec("SELECT 1 FROM nonces WHERE nonce = ?", ticket.nonce).toArray().length) return false;
      this.ctx.storage.sql.exec("INSERT INTO nonces VALUES (?, ?)", ticket.nonce, ticket.subscriptionExpiresAt);
      return true;
    });
  }
  private verify(ticket: string, origin: string): Promise<ProgressTicketPayload> {
    return createProgressTicketCodec(loadProgressTicketKeys(this.env)).verify(ticket, { origin, audience: new URL("/api/progress", this.env.API_ORIGIN).href, nowMs: Date.now() });
  }
  /** The only alarm is a pending replay or renewal; idle sockets schedule nothing. */
  private async schedule() {
    const deadlines = this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN).flatMap((socket) => this.attachment(socket).deadline ?? []);
    if (deadlines.length) {
      const target = Math.max(Date.now() + 1, Math.min(...deadlines));
      if ((await this.ctx.storage.getAlarm()) !== target) await this.ctx.storage.setAlarm(target);
    } else if ((await this.ctx.storage.getAlarm()) !== null) await this.ctx.storage.deleteAlarm();
  }
  /** The browser reconnects with a fresh ticket and SQL replay from its applied cursor. */
  private reconnect(socket: WebSocket, reason: string) {
    this.forget(socket);
    try { socket.close(1012, reason); } catch { /* Already closed. */ }
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.method !== "GET" || request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    if (!origin) return new Response(null, { status: 403 });
    let ticket: ProgressTicketPayload;
    try { ticket = await this.verify(url.searchParams.get("ticket") ?? "", origin); } catch { return new Response(null, { status: 401 }); }
    if (url.pathname !== progressSocketPath(ticket.projectId) || !this.bind(ticket)) return new Response(null, { status: 403 });
    const revoked = this.revoked(ticket);
    if (revoked) return Response.json({ error: revoked }, { status: 403 });
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return new Response(null, { status: 503, headers: { "Retry-After": "5" } });
    // Sockets this DO already closed deliver nothing, so only open ones hold an actor's slot.
    if (this.ctx.getWebSockets(`actor:${ticket.actorUserId}`).filter((socket) => socket.readyState === WebSocket.OPEN).length >= MAX_ACTOR_SOCKETS) return new Response(null, { status: 429, headers: { "Retry-After": "5" } });
    const cursor = ticket.projectId === null ? 0 : Number(url.searchParams.get("sinceSeq") ?? 0);
    if (!Number.isSafeInteger(cursor) || cursor < 0) return new Response(null, { status: 400 });
    if (!this.consume(ticket)) return new Response(null, { status: 409 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const socket = pair[1];
    this.ctx.acceptWebSocket(socket, [`actor:${ticket.actorUserId}`, `nonce:${ticket.nonce}`]);
    // The Worker's replay (or Workspace open) must land within the connect ticket's lifetime, or the socket closes.
    socket.serializeAttachment({ projectId: ticket.projectId, workspaceId: ticket.workspaceId, actorUserId: ticket.actorUserId, origin, nonce: ticket.nonce, authorizedAt: ticket.authorizedAt, expiresAt: ticket.subscriptionExpiresAt, cursor, replaying: true, deadline: Date.now() + PROGRESS_CONNECT_TICKET_MS, holding: false } satisfies Attachment);
    await this.schedule();
    return new Response(null, { status: 101, webSocket: client, headers: { "X-Progress-Connection": ticket.nonce } });
  }

  /** Worker subscribes first, then supplies one bounded SQL replay. */
  async replay(nonce: string, replay: ProgressReplay): Promise<void> {
    const socket = this.ctx.getWebSockets(`nonce:${nonce}`)[0];
    if (!socket) return;
    const state = this.attachment(socket);
    // A replay that outlived its authorization sends no data; the browser starts over.
    if (!state.replaying || state.projectId === null || socket.readyState !== WebSocket.OPEN) return;
    if (Date.now() >= state.expiresAt || (state.deadline !== null && Date.now() >= state.deadline)) { this.reconnect(socket, "Renew progress authorization"); return; }
    const revoked = this.revoked(state);
    if (revoked) { this.close(socket, revoked); return; }
    if (!Number.isSafeInteger(replay.highWater) || replay.highWater < 0 || replay.events.length > 500) throw new Error("Invalid progress replay");
    let tail = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM events WHERE seq > ? ORDER BY seq LIMIT ?", replay.highWater, MAX_CACHED_EVENTS + 1).toArray().map((row) => workflowStageUpdatedEventSchema.parse(JSON.parse(row.payload)));
    let cursor = state.cursor;
    if (replay.reset || replay.events.length + tail.length > MAX_FLUSH_FRAMES) {
      cursor = replay.highWater;
      if (replay.events.length + tail.length > MAX_FLUSH_FRAMES) { cursor = Math.max(cursor, tail.at(-1)?.seq ?? 0); tail = []; }
      if (!this.send(socket, { type: "reset", cursor })) return;
    } else {
      for (const event of replay.events) {
        if (event.projectId !== state.projectId || event.seq !== cursor + 1) { this.resyncSocket(socket); return; }
        if (!this.send(socket, { type: "event", event })) return;
        cursor = event.seq;
      }
      if (cursor !== replay.highWater) { this.resyncSocket(socket); return; }
    }
    for (const event of tail) {
      if (event.seq !== cursor + 1) { this.resyncSocket(socket); return; }
      if (!this.send(socket, { type: "event", event })) return;
      cursor = event.seq;
    }
    state.cursor = cursor;
    state.replaying = false;
    state.deadline = null;
    socket.serializeAttachment(state);
    this.send(socket, { type: "connected", projectId: state.projectId, cursor });
    await this.schedule();
  }
  /** Workspace channel: live from here on. Patches published before this are in the snapshot the browser now reads. */
  async open(nonce: string): Promise<void> {
    const socket = this.ctx.getWebSockets(`nonce:${nonce}`)[0];
    if (!socket) return;
    const state = this.attachment(socket);
    if (!state.replaying || state.projectId !== null || socket.readyState !== WebSocket.OPEN) return;
    if (Date.now() >= state.expiresAt || (state.deadline !== null && Date.now() >= state.deadline)) { this.reconnect(socket, "Renew progress authorization"); return; }
    const revoked = this.revoked(state);
    if (revoked) { this.close(socket, revoked); return; }
    state.replaying = false;
    state.deadline = null;
    socket.serializeAttachment(state);
    this.send(socket, { type: "snapshot" });
    await this.schedule();
  }
  async abortReplay(nonce: string): Promise<void> { const socket = this.ctx.getWebSockets(`nonce:${nonce}`)[0]; if (socket) this.resyncSocket(socket); }
  private resyncSocket(socket: WebSocket) {
    this.send(socket, { type: "resync" });
    this.reconnect(socket, "Replay progress gap");
  }

  async publish(scope: Scope, input: WorkflowStageUpdatedEvent): Promise<void> {
    const event = workflowStageUpdatedEventSchema.parse(input);
    if ((scope.projectId !== null && event.projectId !== scope.projectId) || !this.bind(scope)) throw new Error("Progress project scope mismatch");
    if (scope.projectId === null) { await this.patch(event); return; }
    const payload = JSON.stringify(event);
    if (new TextEncoder().encode(payload).byteLength > PROGRESS_FRAME_MAX_BYTES - 128) throw new Error("Progress event exceeds frame limit");
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("INSERT INTO events VALUES (?, ?) ON CONFLICT(seq) DO NOTHING", event.seq, payload);
      this.ctx.storage.sql.exec("DELETE FROM events WHERE seq NOT IN (SELECT seq FROM events ORDER BY seq DESC LIMIT ?)", MAX_CACHED_EVENTS);
    });
    // Any close or new renewal changes the deadlines the alarm must follow.
    let reschedule = false;
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      const state = this.attachment(socket);
      // The alarm can fire late: every event enforces a passed deadline itself.
      if (state.deadline !== null && Date.now() >= state.deadline) { this.reconnect(socket, "Progress deadline passed"); reschedule = true; continue; }
      if (state.replaying || event.seq <= state.cursor) continue;
      // Held in the log until the renewal answers; past the flush bound the browser replays instead.
      if (state.deadline !== null) { if (event.seq - state.cursor > MAX_FLUSH_FRAMES) { this.resyncSocket(socket); reschedule = true; } continue; }
      if (Date.now() >= state.expiresAt) {
        reschedule = true;
        if (this.send(socket, { type: "renew" })) { state.deadline = Date.now() + RENEWAL_TIMEOUT_MS; socket.serializeAttachment(state); }
        continue;
      }
      if (event.seq !== state.cursor + 1) { this.resyncSocket(socket); continue; }
      if (this.send(socket, { type: "event", event })) { state.cursor = event.seq; socket.serializeAttachment(state); }
    }
    if (reschedule) await this.schedule();
  }

  /**
   * Workspace channel: the event goes out as a card patch with no log. A
   * socket past its authorization holds the Project's latest patch in memory
   * and renews; a failed send closes the socket, and its browser reopens and
   * reads a fresh snapshot.
   */
  private async patch(event: WorkflowStageUpdatedEvent) {
    await this.toWorkspace([{ key: event.projectId, frame: { type: "patch", event } }]);
  }

  /**
   * Workspace channel: jobs outside the Project log changed. Notices travel
   * like patches: no log, held while a socket renews, skipped by a socket
   * still opening (the snapshot its browser reads next re-reads every job).
   */
  async notify(workspaceId: string, notices: readonly WorkspaceNotice[]): Promise<void> {
    if (!this.bind({ projectId: null, workspaceId })) throw new Error("Progress workspace scope mismatch");
    const frames = notices.slice(0, MAX_HELD_PATCHES).map((notice) => workspaceNoticeSchema.parse(notice));
    await this.toWorkspace(frames.map((notice) => ({ key: `notice:${notice.kind}:${notice.id}`, frame: { type: "notice", ...notice } })));
  }

  private async toWorkspace(frames: ReadonlyArray<{ key: string; frame: HeldFrame }>) {
    // Any close or new renewal changes the deadlines the alarm must follow.
    let reschedule = false;
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      const state = this.attachment(socket);
      if (state.deadline !== null && Date.now() >= state.deadline) { this.reconnect(socket, "Progress deadline passed"); reschedule = true; continue; }
      // Not live yet: the snapshot its browser reads after `snapshot` covers these frames.
      if (state.replaying) continue;
      if (state.deadline === null && Date.now() < state.expiresAt) {
        for (const { frame } of frames) if (!this.send(socket, frame)) { reschedule = true; break; }
        continue;
      }
      reschedule = true;
      if (state.deadline === null) {
        if (!this.send(socket, { type: "renew" })) continue;
        state.deadline = Date.now() + RENEWAL_TIMEOUT_MS;
      }
      let held = this.held.get(state.nonce);
      // Frames held before an eviction are gone: the browser must read a fresh snapshot.
      if (!held && state.holding) { this.reconnect(socket, "Progress patches lost"); continue; }
      if (!held) { held = new Map(); this.held.set(state.nonce, held); }
      for (const { key, frame } of frames) {
        const prior = held.get(key);
        held.set(key, prior?.type === "patch" && frame.type === "patch" ? { type: "patch", event: mergedPatch(prior.event, frame.event) } : frame);
      }
      if (held.size > MAX_HELD_PATCHES) { this.reconnect(socket, "Progress held too many patches"); continue; }
      state.holding = true;
      socket.serializeAttachment(state);
    }
    if (reschedule) await this.schedule();
  }

  /**
   * The renewal ticket passes every connect check except the upgrade itself,
   * then the held events flush in order. Every exit is followed by `schedule`.
   */
  private async renew(socket: WebSocket, message: string | ArrayBuffer) {
    const refuse = () => { this.forget(socket); try { socket.close(1008, "Progress renewal refused"); } catch { /* Already closed. */ } };
    let ticket: ProgressTicketPayload;
    try {
      const pending = this.attachment(socket);
      if (pending.replaying || pending.deadline === null) throw new Error("No renewal was requested");
      const renewal = progressSocketRenewalSchema.parse(JSON.parse(typeof message === "string" ? message : ""));
      ticket = await this.verify(renewal.ticket, this.attachment(socket).origin);
    } catch { refuse(); return; }
    const state = this.attachment(socket);
    if (socket.readyState !== WebSocket.OPEN || state.replaying || state.deadline === null) return;
    if (Date.now() >= state.deadline) { this.reconnect(socket, "Progress renewal timed out"); return; }
    if (ticket.projectId !== state.projectId || ticket.workspaceId !== state.workspaceId || ticket.actorUserId !== state.actorUserId) { refuse(); return; }
    const revoked = this.revoked(ticket);
    if (revoked) { this.close(socket, revoked); return; }
    if (!this.consume(ticket)) { refuse(); return; }
    state.authorizedAt = ticket.authorizedAt;
    state.expiresAt = ticket.subscriptionExpiresAt;
    state.deadline = null;
    if (state.projectId === null) {
      const held = this.held.get(state.nonce);
      this.held.delete(state.nonce);
      if (state.holding && !held) { this.reconnect(socket, "Progress patches lost"); return; }
      state.holding = false;
      socket.serializeAttachment(state);
      // Patches in seq order, then notices. A failed send closes the socket; the schedule that follows drops its deadline.
      const frames = [...(held?.values() ?? [])];
      const patches = frames.flatMap((frame) => frame.type === "patch" ? [frame] : []).sort((left, right) => left.event.seq - right.event.seq);
      for (const frame of [...patches, ...frames.filter((frame) => frame.type === "notice")]) if (!this.send(socket, frame)) break;
      return;
    }
    const held = this.ctx.storage.sql.exec<{ payload: string }>("SELECT payload FROM events WHERE seq > ? ORDER BY seq LIMIT ?", state.cursor, MAX_FLUSH_FRAMES + 1).toArray().map((row) => workflowStageUpdatedEventSchema.parse(JSON.parse(row.payload)));
    if (held.length > MAX_FLUSH_FRAMES) { this.resyncSocket(socket); return; }
    for (const event of held) {
      if (event.seq !== state.cursor + 1) { this.resyncSocket(socket); return; }
      if (!this.send(socket, { type: "event", event })) return;
      state.cursor = event.seq;
    }
    socket.serializeAttachment(state);
  }

  async revoke(input: ProgressRevocation): Promise<void> {
    if (!Number.isSafeInteger(input.authorizedBefore) || !this.bind(input)) throw new Error("Invalid progress revocation scope");
    const actor = input.actorUserId ?? "*";
    this.ctx.storage.sql.exec("DELETE FROM revocations WHERE expires_at <= ?", Date.now());
    this.ctx.storage.sql.exec("INSERT INTO revocations VALUES (?, ?, ?, ?) ON CONFLICT(actor) DO UPDATE SET cutoff = MAX(cutoff, excluded.cutoff), expires_at = MAX(expires_at, excluded.expires_at), error = excluded.error", actor, input.authorizedBefore, input.authorizedBefore + 65_000, input.error);
    // An extreme burst of membership changes can only broaden the revocation.
    if ((this.ctx.storage.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM revocations").toArray()[0]?.count ?? 0) > 4_096) {
      const cutoff = this.ctx.storage.sql.exec<{ cutoff: number }>("SELECT MAX(cutoff) AS cutoff FROM revocations").toArray()[0]!.cutoff;
      this.ctx.storage.sql.exec("DELETE FROM revocations");
      this.ctx.storage.sql.exec("INSERT INTO revocations VALUES ('*', ?, ?, ?)", cutoff, cutoff + 65_000, input.error);
    }
    let closed = false;
    for (const socket of this.ctx.getWebSockets(input.actorUserId ? `actor:${input.actorUserId}` : undefined)) {
      if (this.attachment(socket).authorizedAt <= input.authorizedBefore) { this.close(socket, input.error); closed = true; }
    }
    if (closed) await this.schedule();
  }

  /**
   * Workspace channel: a patch was not delivered, so every live socket re-reads
   * its snapshot. Sockets still opening read one anyway. A socket past its
   * authorization, or waiting on a renewal, may not receive a data frame: it
   * reconnects, and its browser reads the snapshot on a fresh ticket.
   */
  async resync(workspaceId: string): Promise<void> {
    if (!this.bind({ projectId: null, workspaceId })) throw new Error("Progress workspace scope mismatch");
    let closed = false;
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      const state = this.attachment(socket);
      if (state.replaying) continue;
      if (state.deadline !== null || Date.now() >= state.expiresAt) { this.reconnect(socket, "Renew progress authorization"); closed = true; continue; }
      if (!this.send(socket, { type: "snapshot" })) closed = true;
    }
    if (closed) await this.schedule();
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      const deadline = this.attachment(socket).deadline;
      if (deadline !== null && deadline <= now) this.reconnect(socket, "Progress deadline passed");
    }
    await this.schedule();
  }
  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) { try { await this.renew(socket, message); } finally { await this.schedule(); } }
  override async webSocketClose(socket: WebSocket, code: number, reason: string, _wasClean: boolean) { this.forget(socket); try { socket.close(code, reason); } catch { /* Already closed. */ } await this.schedule(); }
  override async webSocketError(socket: WebSocket) { this.forget(socket); try { socket.close(1011, "Progress connection failed"); } catch { /* Already closed. */ } await this.schedule(); }
}
