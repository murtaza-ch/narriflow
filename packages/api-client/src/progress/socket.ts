import { PROGRESS_FRAME_MAX_BYTES, type ProgressSocketRenewal, progressSocketFrameSchema, progressSocketPath, progressTicketResponseSchema } from "@narriflow/validators/api/progress";
import { ApiError, CLIENT_ERROR_CODES, scopeChangedError } from "../core/error";
import type { BoundTransport } from "../core/transport";
import { decodeProgressMessage, type ProgressMessage } from "./events";

export type StreamStatus = { state: "connecting"; attempt: number } | { state: "open"; attempt: number } | { state: "reconnecting"; attempt: number; retryInMs: number; error: ApiError | null } | { state: "closed" };
export type StreamEnd = { reason: "aborted" } | { reason: "fatal"; error: ApiError };
export interface ProgressSocketOptions {
  transport: BoundTransport;
  /** The Project's channel, or (null) the Workspace's: card patches with no log, read on a fresh snapshot each open. */
  projectId: string | null;
  signal: AbortSignal;
  initialCursor?: number;
  onEvent(message: ProgressMessage): void | Promise<void>;
  onStatus?(status: StreamStatus): void;
  /** Browser transport seams, used by the deterministic client gates. */
  createSocket?(url: string): WebSocket;
  sleep?(ms: number, signal: AbortSignal): Promise<void>;
  random?(): number;
}
/** A longer `Retry-After` is clamped to this, so a channel never stays down for good on one answer. */
export const MAX_STREAM_RETRY_AFTER_SECONDS = 300;
/** A connect ticket that has not answered by then is a failed connection: the channel is known down. */
export const PROGRESS_TICKET_TIMEOUT_MS = 10_000;
/** A Workspace connection ends its failure streak only after it stays open this long, so an open-then-close loop still backs off. */
export const PROGRESS_STABLE_OPEN_MS = 10_000;
/** The server waits this long for a renewal before closing; the client gives up at the same bound. */
export const PROGRESS_RENEWAL_TIMEOUT_MS = 10_000;
/** One ping per period, answered by the runtime without waking the server. A period that brings no frame at all ends
 * the connection, so a stalled one is replaced within two. The check counts periods, not time: a hidden tab's timer
 * fires about once a minute, and a clock would call its healthy connection silent. */
export const PROGRESS_HEARTBEAT_MS = 10_000;
const error = (code: string, message: string) => new ApiError({ code, message, status: 0 });
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms); signal.addEventListener("abort", done, { once: true });
  });
}
class ApplicationFailure extends Error { constructor(readonly original: unknown) { super("Progress consumer failed"); } }

/** One bounded queue, rather than one Promise per received message. */
async function* messages(socket: WebSocket, signal: AbortSignal): AsyncGenerator<string> {
  const queue: string[] = [];
  let finished = false;
  let failure: ApiError | undefined;
  let wake = () => {};
  let silent = false;
  const end = () => { finished = true; wake(); };
  const fail = (value: ApiError) => { failure = value; end(); socket.close(); };
  const onMessage = (event: MessageEvent) => {
    silent = false;
    if (event.data === "pong") return;
    if (typeof event.data !== "string" || new TextEncoder().encode(event.data).byteLength > PROGRESS_FRAME_MAX_BYTES || queue.length >= 256) {
      fail(error("stream_protocol", "Progress exceeded its frame or queue limit.")); return;
    }
    queue.push(event.data); wake();
  };
  const onError = () => fail(error(CLIENT_ERROR_CODES.network, "The progress connection was interrupted."));
  socket.addEventListener("message", onMessage);
  socket.addEventListener("close", end);
  socket.addEventListener("error", onError);
  signal.addEventListener("abort", end, { once: true });
  const timer = setInterval(() => {
    if (silent) { fail(error(CLIENT_ERROR_CODES.streamIdle, "The progress connection went silent.")); return; }
    silent = true;
    if (socket.readyState === 1) socket.send("ping");
  }, PROGRESS_HEARTBEAT_MS);
  try {
    while (!signal.aborted) {
      if (queue.length) { yield queue.shift()!; continue; }
      if (finished) { if (failure) throw failure; return; }
      await new Promise<void>((resolve) => { wake = resolve; });
    }
  } finally {
    clearInterval(timer); socket.removeEventListener("message", onMessage); socket.removeEventListener("close", end); socket.removeEventListener("error", onError); signal.removeEventListener("abort", end); socket.close();
  }
}

/** A Bearer-authorized ticket opens each connection. The socket then stays
 * open: when the server holds an event behind an authorization past its bound,
 * it sends `renew` and the same ticket route answers in band. Only the connect
 * ticket enters the socket URL. Idle sockets hold no HTTP request or SQL. */
export async function runProgressSocket(options: ProgressSocketOptions): Promise<StreamEnd> {
  const tracked = options.transport.track(options.signal);
  const signal = tracked.signal;
  const { projectId } = options;
  const ticketPath = projectId === null ? "/api/workspace/progress-ticket" : `/api/projects/${encodeURIComponent(projectId)}/progress-ticket`;
  const mint = (requestSignal: AbortSignal) => options.transport.json(ticketPath, { method: "POST", json: {}, signal: requestSignal, parse: progressTicketResponseSchema.parse });
  let cursor = options.initialCursor ?? 0;
  let attempt = 0;
  try {
    while (!signal.aborted) {
      options.onStatus?.({ state: "connecting", attempt });
      let failure: ApiError | null = null;
      let delivered = false;
      /** When a Workspace connection opened; it resets the backoff only once it has lasted. */
      let openedAt: number | null = null;
      // One connection's lifetime. Ending it stops its frame loop and any renewal in flight.
      const connection = new AbortController();
      const stop = () => connection.abort();
      signal.addEventListener("abort", stop, { once: true });
      let renewing = false;
      let renewalFailure: ApiError | null = null;
      // The renewal runs beside the frame loop, so a close or revocation is handled while it is in flight.
      const renew = (socket: WebSocket) => {
        renewing = true;
        const fail = (cause: unknown) => {
          if (connection.signal.aborted) return;
          renewalFailure = cause instanceof ApiError ? cause : error(CLIENT_ERROR_CODES.network, "Progress could not renew.");
          stop();
        };
        // Token lookup ignores abort signals, so the bound is our own timer, not the request's.
        // Once the connection has ended the timer is a no-op, so it needs no abort listener.
        const timer = setTimeout(() => fail(error(CLIENT_ERROR_CODES.network, "Progress renewal timed out.")), PROGRESS_RENEWAL_TIMEOUT_MS);
        mint(connection.signal).then((renewal) => {
          if (connection.signal.aborted) return;
          clearTimeout(timer); renewing = false;
          if (socket.readyState === 1) socket.send(JSON.stringify({ type: "ticket", ticket: renewal.ticket } satisfies ProgressSocketRenewal));
        }, fail);
      };
      try {
        // Token lookup ignores abort signals, so the bound is our own timer; the connection's end cancels the request.
        let ticketTimer: ReturnType<typeof setTimeout> | undefined;
        const ticket = await Promise.race([
          mint(connection.signal),
          new Promise<never>((_, reject) => { ticketTimer = setTimeout(() => reject(error(CLIENT_ERROR_CODES.network, "Progress ticket timed out.")), PROGRESS_TICKET_TIMEOUT_MS); }),
        ]).finally(() => clearTimeout(ticketTimer));
        if (signal.aborted) break;
        const url = new URL(progressSocketPath(projectId === null ? null : encodeURIComponent(projectId)), options.transport.baseUrl);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.searchParams.set("ticket", ticket.ticket);
        if (projectId !== null) url.searchParams.set("sinceSeq", String(cursor));
        const socket = (options.createSocket ?? ((address) => new WebSocket(address)))(url.href);
        for await (const raw of messages(socket, connection.signal)) {
          let frame;
          try { frame = progressSocketFrameSchema.parse(JSON.parse(raw)); }
          catch { throw error("stream_protocol", "Progress sent an invalid frame."); }
          if (frame.type === "resync") break;
          if (frame.type === "renew") {
            // The stream stays open and current: the server holds its events until the ticket arrives.
            // A renew read after the socket closed is moot: the reconnect replays instead.
            if (!renewing && socket.readyState === 1 && !connection.signal.aborted) renew(socket);
            continue;
          }
          // Each channel has its own frames; another's is a protocol fault.
          if ((projectId === null) !== (frame.type === "snapshot" || frame.type === "patch" || frame.type === "notice") && frame.type !== "revoked") throw error("stream_protocol", "Progress sent a frame of another channel.");
          if (frame.type === "snapshot") {
            openedAt ??= Date.now();
            options.onStatus?.({ state: "open", attempt });
          }
          if (frame.type === "connected") {
            if (frame.projectId !== projectId || frame.cursor !== cursor) throw error("stream_protocol", "Progress cursor or Project changed.");
            // A good connection ends the failure streak: the next drop is a first retry.
            attempt = 0;
            options.onStatus?.({ state: "open", attempt });
            continue;
          }
          if (frame.type === "event") {
            if (frame.event.projectId !== projectId) throw error("stream_protocol", "Progress crossed its Project scope.");
            if (frame.event.seq <= cursor) continue;
            if (frame.event.seq !== cursor + 1) break;
          }
          const message = decodeProgressMessage(frame);
          if (message) { try { await options.onEvent(message); } catch (cause) { throw new ApplicationFailure(cause); } }
          if (frame.type === "event") { cursor = frame.event.seq; delivered = true; }
          if (frame.type === "reset") { cursor = frame.cursor; delivered = true; }
          if (frame.type === "revoked") return { reason: "fatal", error: new ApiError({ code: frame.control.error, message: "Progress access ended.", status: 403 }) };
        }
        if (renewalFailure) throw renewalFailure;
      } catch (cause) {
        if (cause instanceof ApplicationFailure) throw cause.original;
        if (signal.aborted) break;
        failure = cause instanceof ApiError ? cause : error(CLIENT_ERROR_CODES.network, "Progress could not connect.");
        const retryable = failure.code !== CLIENT_ERROR_CODES.scopeChanged && (failure.status === 0 || failure.status === 408 || failure.status === 429 || failure.status >= 500);
        if (!retryable) return { reason: "fatal", error: failure };
      } finally { stop(); signal.removeEventListener("abort", stop); }
      if (signal.aborted) break;
      if (openedAt !== null && Date.now() - openedAt >= PROGRESS_STABLE_OPEN_MS) delivered = true;
      attempt = delivered ? 0 : attempt + 1;
      const ceiling = Math.min(1_000 * 2 ** Math.min(Math.max(attempt - 1, 0), 5), 30_000);
      const retryInMs = Math.max(Math.round(ceiling * (0.5 + (options.random ?? Math.random)() / 2)), Math.min(failure?.retryAfterSeconds ?? 0, MAX_STREAM_RETRY_AFTER_SECONDS) * 1_000);
      options.onStatus?.({ state: "reconnecting", attempt, retryInMs, error: failure });
      await (options.sleep ?? sleep)(retryInMs, signal);
    }
    return tracked.scopeAborted ? { reason: "fatal", error: scopeChangedError() } : { reason: "aborted" };
  } finally { tracked.release(); options.onStatus?.({ state: "closed" }); }
}
