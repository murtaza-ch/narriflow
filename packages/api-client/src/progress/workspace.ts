import { type InfiniteData, type InvalidateQueryFilters, type Query, type QueryClient, focusManager } from "@tanstack/query-core";
import { WORKSPACE_NOTICE_KINDS, type WorkflowStageUpdatedEvent, type WorkspaceNotice } from "@narriflow/validators/api/progress";
import { type ApiTransport, type WorkspaceScope, scopedKey } from "../core";
import { EXPORT_RESOURCES } from "../exports/queries";
import { projectCollectionReads } from "../projects/mutations";
import { type ExplorerData, type HomeData, PROJECT_RESOURCES, type ProjectListPage } from "../projects/queries";
import { isTerminalProgress } from "./events";
import { nextStreamDown } from "./live-read";
import { workspaceNoticeReads } from "./notices";
import { PROGRESS_LINGER_MS, PROGRESS_REFRESH_WINDOW_MS } from "./hub";
import { type ProgressSocketOptions, runProgressSocket } from "./socket";

/** Projects whose last patch a connection remembers. Beyond it the oldest is forgotten, which only costs a card comparison. */
const SEEN_LIMIT = 1_000;

/** The lists a Workspace patch can change. */
export interface WorkspaceProgressWork {
  /** Home, the projects explorer and its pages: the card's progress, clip count or membership. */
  projects: boolean;
  /** The Exports page: an export's status, percent or files. */
  exports: boolean;
}

/** What a refresh window owes: the lists patches chose, and the jobs notices named. */
interface OwedWork extends WorkspaceProgressWork {
  /** Each distinct notice, keyed `kind:id`. */
  notices: Map<string, WorkspaceNotice>;
  /** A snapshot: every job of every kind, since a closed connection's notices are not replayed. */
  allJobs: boolean;
}

const noWork = (): OwedWork => ({ projects: false, exports: false, notices: new Map(), allJobs: false });

/** The part of a patch that decides a card: its stage and status. Percent shows on no card. */
export interface SeenPatch {
  seq: number;
  stage: string;
  status: string;
}

type Card = HomeData["items"][number];

/**
 * The Project's card in each mounted Project list (Home, the explorer's first
 * page, the loaded list pages), or `undefined` where that list does not show it.
 * Unmounted lists decide nothing: a prefetched page cannot speak for a mounted one.
 */
function activeListCards(queryClient: QueryClient, scope: WorkspaceScope, projectId: string): Array<Card | undefined> {
  const active = (resource: string) => queryClient.getQueryCache().findAll({ queryKey: scopedKey(scope, "projects", resource) as unknown[], type: "active" });
  const find = (items: readonly Card[] | undefined) => items?.find((item) => item.id === projectId);
  return [
    ...active(PROJECT_RESOURCES.home).map((query) => find((query.state.data as HomeData | undefined)?.items)),
    ...active(PROJECT_RESOURCES.explorer).map((query) => find((query.state.data as ExplorerData | undefined)?.page.items)),
    ...active(PROJECT_RESOURCES.list).map((query) => find((query.state.data as InfiniteData<ProjectListPage> | undefined)?.pages.flatMap((page) => page.items))),
  ];
}

/**
 * What one patch owes, given the Project's card in each mounted list
 * (`undefined` where a list lacks it) and the newest patch this connection saw
 * for it. Cards carry the seq they were read at, so a patch no newer than the
 * card in every mounted list is already in the Project lists. Otherwise the lists are
 * re-read for the first patch of a Project on this connection (it may not be
 * listed yet, or its label may differ), for a new run or an import's move (the
 * `project` item), for an ending, and when a newer patch's stage or status
 * differs from the last one seen; a percent owes nothing. Patches arrive out of
 * order, so an older one still owes its ending, marker or export, but its stage
 * and status decide nothing. Exports change with an `export` item, the
 * `project` marker past the cap, or an ending.
 */
export function workspacePatchWork(cards: ReadonlyArray<Pick<Card, "seq"> | undefined>, previous: SeenPatch | undefined, event: WorkflowStageUpdatedEvent): WorkspaceProgressWork {
  const changes = event.changes ?? [];
  const ending = isTerminalProgress(event) || changes.some((change) => change.kind === "project");
  const exports = ending || changes.some((change) => change.kind === "export");
  const listed = cards.length > 0 && cards.every((card) => card !== undefined && card.seq >= event.seq);
  const moved = !previous || (event.seq > previous.seq && (previous.stage !== event.stage || previous.status !== event.status));
  return { projects: !listed && (ending || moved), exports };
}

function workspaceReads(scope: WorkspaceScope, work: OwedWork): InvalidateQueryFilters[] {
  return [
    ...(work.projects ? projectCollectionReads(scope) : []),
    // The Exports page and its Project filter, which gains a Project with its first export.
    ...(work.exports ? [EXPORT_RESOURCES.workspaceList, EXPORT_RESOURCES.workspaceProjects].map((resource) => ({ queryKey: scopedKey(scope, "exports", resource) as unknown[] })) : []),
    ...(work.allJobs
      ? WORKSPACE_NOTICE_KINDS.flatMap((kind) => workspaceNoticeReads(scope, kind))
      : [...work.notices.values()].flatMap((notice) => workspaceNoticeReads(scope, notice.kind, notice.id))),
  ];
}

export interface WorkspaceProgressHub {
  /**
   * Joins the one Workspace connection of this identity and Workspace,
   * opening it if needed. Returns the unsubscribe function; the connection
   * closes shortly after its last subscriber leaves. `onDown` hears, at once
   * and on every change, whether the connection is known to be down.
   */
  subscribe(scope: WorkspaceScope, onDown?: (down: boolean) => void): () => void;
}

export interface WorkspaceProgressHubOptions {
  transport: ApiTransport;
  queryClient: QueryClient;
  /** Test seams. */
  runStream?: typeof runProgressSocket;
  lingerMs?: number;
  refreshWindowMs?: number;
}

interface Entry {
  scope: WorkspaceScope;
  members: number;
  abort: AbortController;
  lingerTimer: ReturnType<typeof setTimeout> | null;
  /** The last patch per Project on this connection; a snapshot clears it. */
  seen: Map<string, SeenPatch>;
  work: OwedWork | null;
  workTimer: ReturnType<typeof setTimeout> | null;
  /** A connection failed and none has opened since (`nextStreamDown`). */
  down: boolean;
  listeners: Set<(down: boolean) => void>;
}

/**
 * Keeps Home, the projects explorer, the Exports page and the jobs outside the
 * Project log (posts, finishing, generated images, render states after a
 * teammate's clip save) current; `liveRead` bounds a lost notice. One socket per
 * identity and Workspace carries a patch for every Project event, keyed by the
 * Project's seq, and a notice `{kind, id}` for every such job that changed.
 * Each open (the first and every reconnect) re-reads the mounted lists and
 * every job read, since the channel keeps no log; a patch then only chooses
 * which lists to re-read (`workspacePatchWork`), a notice which job reads
 * (`workspaceNoticeReads`), and neither writes into the cache. Reads are made
 * together at most once per 5-second refresh window, endings included: a list
 * needs no 250 ms reaction, so however busy the Workspace, one tab reads each
 * at most 12 times a minute. A connection that closes first marks them stale
 * instead, and so does a hidden tab, whose socket stays open: it reads nothing,
 * and on its return the query client's focus refetch (`refetchOnWindowFocus`,
 * on by default, which no read named here may turn off) reads each mounted
 * stale one once.
 */
export function createWorkspaceProgressHub(options: WorkspaceProgressHubOptions): WorkspaceProgressHub {
  const run = options.runStream ?? runProgressSocket;
  const lingerMs = options.lingerMs ?? PROGRESS_LINGER_MS;
  const refreshWindowMs = options.refreshWindowMs ?? PROGRESS_REFRESH_WINDOW_MS;
  const { queryClient } = options;
  const entries = new Map<string, Entry>();
  /** Reads in flight that will be read again when they land: later changes share that one read. */
  const rereading = new Set<Query>();
  const keyOf = (scope: WorkspaceScope) => JSON.stringify([scope.userId, scope.workspaceId]);

  /**
   * A read that was in flight may answer from before the change. Once it, and
   * any "load more" started meanwhile, has landed, the query is read again
   * (every page), or only marked stale if nothing shows it or the tab is
   * hidden. "Load more" cancels a running re-read, so a re-read that ends in a
   * page load is made again, a bounded number of times.
   */
  async function rereadAfter(query: Query): Promise<void> {
    if (rereading.has(query)) return;
    rereading.add(query);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      while (query.state.fetchStatus !== "idle") await query.promise?.catch(() => undefined);
      // From here a new change is not covered by this re-read.
      if (attempt === 0) rereading.delete(query);
      if (attempt > 0 && !query.state.fetchMeta?.fetchMore) return;
      const active = query.isActive() && focusManager.isFocused();
      await queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true, refetchType: active ? "active" : "none" }, { cancelRefetch: false });
      if (!active) return;
    }
  }

  /**
   * Re-reads the lists `work` names. A read already in flight is joined, not
   * restarted, so "load more" is never cancelled; it is read again once it
   * lands (an already-invalidated one emits no second invalidation to notice).
   * A hidden tab only marks them stale.
   */
  async function refresh(scope: WorkspaceScope, work: OwedWork): Promise<void> {
    const reads = workspaceReads(scope, work);
    const cache = queryClient.getQueryCache();
    const refetchType = focusManager.isFocused() ? "active" : "none";
    const inFlight = new Set(reads.flatMap((filters) => cache.findAll(filters)).filter((query) => query.state.fetchStatus !== "idle"));
    await Promise.all([
      // A family's own predicate (one Project's reads) still decides; in-flight reads are re-read after.
      ...reads.map((filters) => queryClient.invalidateQueries({ ...filters, refetchType, predicate: (query) => (filters.predicate?.(query) ?? true) && !inFlight.has(query) }, { cancelRefetch: false })),
      ...[...inFlight].map((query) => rereadAfter(query)),
    ]);
  }

  function owe(entry: Entry, add: WorkspaceProgressWork, notice?: WorkspaceNotice): void {
    if (!add.projects && !add.exports && !notice) return;
    const work = entry.work ?? noWork();
    work.projects ||= add.projects;
    work.exports ||= add.exports;
    if (notice) work.notices.set(`${notice.kind}:${notice.id}`, notice);
    entry.work = work;
    // A mark costs no request, so a hidden tab makes it at once: the return read then covers it.
    if (!focusManager.isFocused()) settle(entry);
    else entry.workTimer ??= setTimeout(() => settle(entry), refreshWindowMs);
  }

  /** Ends the refresh window: makes the reads it owes. */
  function settle(entry: Entry): void {
    const due = entry.work;
    cancelWork(entry);
    if (due && entries.get(keyOf(entry.scope)) === entry) void refresh(entry.scope, due).catch(() => undefined);
  }

  function cancelWork(entry: Entry): void {
    if (entry.workTimer !== null) clearTimeout(entry.workTimer);
    entry.workTimer = null;
    entry.work = null;
  }

  function patch(entry: Entry, event: WorkflowStageUpdatedEvent): void {
    const previous = entry.seen.get(event.projectId);
    const work = workspacePatchWork(activeListCards(queryClient, entry.scope, event.projectId), previous, event);
    // Only a newer patch is the Project's latest stage and status.
    if (!previous || event.seq > previous.seq) {
      entry.seen.delete(event.projectId);
      entry.seen.set(event.projectId, { seq: event.seq, stage: event.stage, status: event.status });
      if (entry.seen.size > SEEN_LIMIT) {
        const oldest = entry.seen.keys().next().value;
        if (oldest !== undefined) entry.seen.delete(oldest);
      }
    }
    owe(entry, work);
  }

  function drop(key: string, entry: Entry): void {
    entry.abort.abort();
    if (entry.lingerTimer !== null) clearTimeout(entry.lingerTimer);
    entry.lingerTimer = null;
    const owed = entry.work;
    cancelWork(entry);
    // Nothing replays these patches to a later connection: the marks carry them.
    if (owed) for (const filters of workspaceReads(entry.scope, owed)) void queryClient.invalidateQueries({ ...filters, refetchType: "none" });
    if (entries.get(key) === entry) entries.delete(key);
    // An ended connection is not down: no live reads against access that ended.
    if (entry.down) {
      entry.down = false;
      for (const listener of [...entry.listeners]) listener(false);
    }
  }

  function start(key: string, entry: Entry): void {
    const stream: ProgressSocketOptions = {
      transport: options.transport.scoped(entry.scope),
      projectId: null,
      signal: entry.abort.signal,
      onStatus: (status) => {
        const down = nextStreamDown(entry.down, status);
        if (down === entry.down || entry.abort.signal.aborted) return;
        entry.down = down;
        for (const listener of [...entry.listeners]) listener(down);
      },
      onEvent: (message) => {
        if (entry.abort.signal.aborted) return;
        if (message.kind === "patch") {
          patch(entry, message.event);
          return;
        }
        if (message.kind === "notice") {
          owe(entry, { projects: false, exports: false }, message.notice);
          return;
        }
        if (message.kind === "snapshot") {
          // A fresh snapshot covers every patch and notice owed so far and resets what this connection has seen.
          entry.seen.clear();
          cancelWork(entry);
          void refresh(entry.scope, { projects: true, exports: true, notices: new Map(), allJobs: true }).catch(() => undefined);
          return;
        }
        // Access to the Workspace ended; its own reads report it.
        if (message.kind === "revoked") drop(key, entry);
      },
    };
    void run(stream).then((end) => {
      if (end.reason === "fatal" && !entry.abort.signal.aborted) drop(key, entry);
    });
  }

  return {
    subscribe(scope, onDown) {
      const key = keyOf(scope);
      let entry = entries.get(key);
      if (!entry) {
        entry = { scope, members: 0, abort: new AbortController(), lingerTimer: null, seen: new Map(), work: null, workTimer: null, down: false, listeners: new Set() };
        entries.set(key, entry);
        start(key, entry);
      }
      // Each subscription is its own listener, even when one function is passed twice.
      const listener = onDown ? (down: boolean) => onDown(down) : null;
      if (listener) {
        entry.listeners.add(listener);
        listener(entry.down);
      }
      if (entry.lingerTimer !== null) {
        clearTimeout(entry.lingerTimer);
        entry.lingerTimer = null;
      }
      entry.members += 1;
      const joined = entry;
      let left = false;
      return () => {
        if (left) return;
        left = true;
        if (listener) joined.listeners.delete(listener);
        joined.members -= 1;
        if (joined.members > 0) return;
        joined.lingerTimer = setTimeout(() => {
          joined.lingerTimer = null;
          if (joined.members === 0) drop(key, joined);
        }, lingerMs);
      };
    },
  };
}
