import { nextStreamDown } from "./live-read";
import { runProgressSocket, type ProgressSocketOptions, type StreamEnd, type StreamStatus } from "./socket";
import type { QueryClient } from "@tanstack/query-core";
import type {
  ProgressRevokedControl,
  WorkflowStageUpdatedEvent,
} from "@narriflow/validators/api/progress";
import {
  type ApiError,
  type ApiTransport,
  type WorkspaceScope,
} from "../core";
import {
  isTerminalProgress,
  terminalProgressIdentity,
} from "./events";
import {
  type ProgressWork,
  applyProgressChanges,
  emptyProgressWork,
  markProgressStale,
  progressWorkIsEmpty,
  refreshAfterProgress,
} from "./invalidation";

/** How long an unused connection stays open, so a route change that unmounts one consumer and mounts the next reuses it. */
export const PROGRESS_LINGER_MS = 3_000;
/**
 * How long after the first change it owes a connection makes its reads: every
 * change in the window shares them. A terminal outcome or a log reset cuts the
 * wait to `PROGRESS_TERMINAL_REFRESH_MS`.
 */
export const PROGRESS_REFRESH_WINDOW_MS = 5_000;
export const PROGRESS_TERMINAL_REFRESH_MS = 250;
const BUFFER_LIMIT = 500;
const TERMINAL_MEMORY = 256;

export interface ProgressSubscriber {
  /**
   * The newest sequence this subscriber already holds. Only later events are
   * delivered, from the connection's buffer first and then live. Default 0:
   * everything the log still has.
   */
  sinceSeq?: number;
  onEvent?(event: WorkflowStageUpdatedEvent): void;
  /**
   * The connection (re)opened and its replay is current; `reconnected` is false
   * for the first open. A routine renewal of the subscription is not a reopen:
   * the stream stays "open" through it. Anything that expires while
   * disconnected should be re-read.
   */
  onStatus?(status: StreamStatus): void;
  onOpen?(info: { reconnected: boolean }): void;
  /** Access ended (membership removed, restriction, Project gone). The stream is closed and not retried. */
  onRevoked?(control: ProgressRevokedControl): void;
  /** Retrying cannot help: signed out, forbidden, missing, or the Workspace changed. The stream is closed. */
  onFatal?(error: ApiError): void;
}

export interface ProgressHub {
  /**
   * Joins the one connection for this Project in this identity + Workspace,
   * opening it if needed. Returns the unsubscribe function; the connection
   * closes shortly after its last subscriber leaves.
   */
  subscribe(scope: WorkspaceScope, projectId: string, subscriber: ProgressSubscriber): () => void;
}

export interface ProgressHubOptions {
  transport: ApiTransport;
  queryClient: QueryClient;
  /** Test seams. */
  runStream?: typeof runProgressSocket;
  lingerMs?: number;
  refreshWindowMs?: number;
  terminalRefreshMs?: number;
}

interface Member {
  subscriber: ProgressSubscriber;
  /** The newest sequence delivered to this subscriber. */
  delivered: number;
}

interface Entry {
  scope: WorkspaceScope;
  projectId: string;
  members: Set<Member>;
  /** Recent events, ascending, complete for every sequence after `floor`. */
  buffer: WorkflowStageUpdatedEvent[];
  floor: number;
  abort: AbortController;
  opens: number;
  lingerTimer: ReturnType<typeof setTimeout> | null;
  /** The reads the current window owes, made once when it closes at `workDueAt`. */
  work: ProgressWork | null;
  workTimer: ReturnType<typeof setTimeout> | null;
  workDueAt: number;
  terminalSeen: Set<string>;
  status: StreamStatus;
  /** The failure that left the stream known down (`nextStreamDown`), replayed to a late subscriber. */
  downSince: StreamStatus | null;
}

function remember(set: Set<string>, value: string): boolean {
  if (set.has(value)) return false;
  set.add(value);
  if (set.size > TERMINAL_MEMORY) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  return true;
}

function safely(callback: () => void): void {
  try {
    callback();
  } catch (error) {
    // One consumer's bug must not stop the others or the stream.
    console.warn(
      JSON.stringify({
        level: "error",
        message: "progress_subscriber_failed",
        errorName: error instanceof Error ? error.name : typeof error,
      }),
    );
  }
}

/**
 * Owns the progress connections of one app instance. At most one stream per
 * (identity, Workspace, Project) is open however many consumers are mounted;
 * the Project page, the upload import pill and the export delivery page all
 * join it. The hub also owns the cache effects of progress so they happen once.
 * Percent and stage go to the subscribers and cost no request. An event that
 * names changed items chooses what to re-read (`progressReads`) and writes
 * nothing into the cache. Each terminal outcome refreshes what its run produced
 * once. The reads a connection owes are made together, at most once per
 * refresh window (5 s from the first change, 250 ms after a terminal outcome);
 * a connection that closes first marks them stale instead.
 */
export function createProgressHub(options: ProgressHubOptions): ProgressHub {
  const run = options.runStream ?? runProgressSocket;
  const lingerMs = options.lingerMs ?? PROGRESS_LINGER_MS;
  const refreshWindowMs = options.refreshWindowMs ?? PROGRESS_REFRESH_WINDOW_MS;
  const terminalRefreshMs = options.terminalRefreshMs ?? PROGRESS_TERMINAL_REFRESH_MS;
  const entries = new Map<string, Entry>();

  const keyOf = (scope: WorkspaceScope, projectId: string) =>
    JSON.stringify([scope.userId, scope.workspaceId, projectId]);

  /** Adds to the window's reads; the first change opens the window, a terminal outcome shortens it. */
  function owe(entry: Entry, add: (work: ProgressWork) => void, soon = false): void {
    const work = entry.work ?? emptyProgressWork();
    add(work);
    if (progressWorkIsEmpty(work)) return;
    entry.work = work;
    const delay = soon ? terminalRefreshMs : refreshWindowMs;
    const dueAt = Date.now() + delay;
    if (entry.workTimer !== null) {
      if (dueAt >= entry.workDueAt) return;
      clearTimeout(entry.workTimer);
    }
    entry.workDueAt = dueAt;
    entry.workTimer = setTimeout(() => {
      entry.workTimer = null;
      const due = entry.work;
      entry.work = null;
      if (!due || entries.get(keyOf(entry.scope, entry.projectId)) !== entry) return;
      void refreshAfterProgress(options.queryClient, entry.scope, entry.projectId, due).catch(() => undefined);
    }, delay);
  }

  function deliver(member: Member, event: WorkflowStageUpdatedEvent): void {
    if (event.seq <= member.delivered) return;
    member.delivered = event.seq;
    const { onEvent } = member.subscriber;
    if (onEvent) safely(() => onEvent(event));
  }

  function applyEvent(entry: Entry, event: WorkflowStageUpdatedEvent): void {
    const last = entry.buffer.at(-1);
    if (last && event.seq <= last.seq) return;
    entry.buffer.push(event);
    if (entry.buffer.length > BUFFER_LIMIT) {
      const dropped = entry.buffer.shift();
      if (dropped) entry.floor = Math.max(entry.floor, dropped.seq);
    }
    for (const member of entry.members) deliver(member, event);
    const { changes } = event;
    if (changes) owe(entry, (work) => applyProgressChanges(changes, work));
    // A replayed history can hold several terminal events in one burst: refresh once for it.
    if (isTerminalProgress(event) && remember(entry.terminalSeen, terminalProgressIdentity(event))) {
      owe(entry, (work) => {
        work.terminal = true;
      }, true);
    }
  }

  function close(entry: Entry): void {
    entry.abort.abort();
    if (entry.lingerTimer !== null) clearTimeout(entry.lingerTimer);
    if (entry.workTimer !== null) clearTimeout(entry.workTimer);
    entry.lingerTimer = null;
    entry.workTimer = null;
    // A later subscription starts after these events: mark what they owe rather than drop it.
    if (entry.work) markProgressStale(options.queryClient, entry.scope, entry.projectId, entry.work);
    entry.work = null;
  }

  function drop(key: string, entry: Entry): void {
    close(entry);
    if (entries.get(key) === entry) entries.delete(key);
  }

  function start(key: string, entry: Entry, from: number): void {
    const abort = new AbortController();
    entry.abort = abort;
    entry.floor = from;
    entry.buffer = [];
    const stream: ProgressSocketOptions = {
      transport: options.transport.scoped(entry.scope),
      projectId: entry.projectId,
      signal: abort.signal,
      initialCursor: from,
      onStatus: (status) => {
        // A replaced stream reports its end late; the state belongs to the stream that replaced it.
        if (abort.signal.aborted) return;
        entry.status = status;
        entry.downSince = nextStreamDown(entry.downSince !== null, status) ? (entry.downSince ?? status) : null;
        for (const member of entry.members) if (member.subscriber.onStatus) safely(() => member.subscriber.onStatus!(status));
        if (status.state !== "open") return;
        const reconnected = entry.opens > 0;
        entry.opens += 1;
        for (const member of [...entry.members]) {
          const { onOpen } = member.subscriber;
          if (onOpen) safely(() => onOpen({ reconnected }));
        }
      },
      onEvent: (message) => {
        if (abort.signal.aborted) return;
        if (message.kind === "event") {
          applyEvent(entry, message.event);
          return;
        }
        if (message.kind === "reset") {
          entry.buffer = []; entry.floor = message.cursor;
          for (const member of entry.members) member.delivered = Math.max(member.delivered, message.cursor);
          owe(entry, (work) => {
            work.terminal = true;
          }, true);
          return;
        }
        if (message.kind !== "revoked") return;
        // A revocation ends access to this Project.
        const members = [...entry.members];
        drop(key, entry);
        for (const member of members) {
          const { onRevoked } = member.subscriber;
          if (onRevoked) safely(() => onRevoked(message.control));
        }
      },
    };
    void run(stream).then((end: StreamEnd) => {
      if (end.reason !== "fatal" || abort.signal.aborted) return;
      const members = [...entry.members];
      drop(key, entry);
      for (const member of members) {
        const { onFatal } = member.subscriber;
        if (onFatal) safely(() => onFatal(end.error));
      }
    });
  }

  return {
    subscribe(scope, projectId, subscriber) {
      const key = keyOf(scope, projectId);
      const sinceSeq = Math.max(0, subscriber.sinceSeq ?? 0);
      const member: Member = { subscriber, delivered: sinceSeq };
      let entry = entries.get(key);
      if (!entry) {
        entry = {
          scope,
          projectId,
          members: new Set(),
          buffer: [],
          floor: sinceSeq,
          abort: new AbortController(),
          opens: 0,
          lingerTimer: null,
          work: null,
          workTimer: null,
          workDueAt: 0,
          terminalSeen: new Set(),
          status: { state: "connecting", attempt: 0 },
          downSince: null,
        };
        entries.set(key, entry);
        entry.members.add(member);
        start(key, entry, sinceSeq);
        return unsubscribeOf(key, entry, member);
      }
      if (entry.lingerTimer !== null) {
        clearTimeout(entry.lingerTimer);
        entry.lingerTimer = null;
      }
      entry.members.add(member);
      // A late subscriber hears that the stream is down even while it is connecting again.
      if (subscriber.onStatus) safely(() => subscriber.onStatus!(entry!.downSince ?? entry!.status));
      if (sinceSeq < entry.floor) {
        // The buffer no longer reaches back far enough for this subscriber: reconnect from its cursor.
        // Subscribers that already hold the newer events skip them by their own cursor.
        entry.abort.abort();
        start(key, entry, sinceSeq);
      } else {
        for (const event of entry.buffer) deliver(member, event);
      }
      return unsubscribeOf(key, entry, member);
    },
  };

  function unsubscribeOf(key: string, entry: Entry, member: Member): () => void {
    return () => {
      if (!entry.members.delete(member) || entry.members.size > 0) return;
      entry.lingerTimer = setTimeout(() => {
        entry.lingerTimer = null;
        if (entry.members.size === 0) drop(key, entry);
      }, lingerMs);
    };
  }
}
