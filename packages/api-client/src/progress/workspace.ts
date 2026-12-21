import type { InfiniteData, InvalidateQueryFilters, QueryClient } from "@tanstack/query-core";
import type { WorkflowStageUpdatedEvent } from "@narriflow/validators/api/progress";
import { type ApiTransport, type WorkspaceScope, scopedKey } from "../core";
import { EXPORT_RESOURCES } from "../exports/queries";
import { projectCollectionReads } from "../projects/mutations";
import { type ExplorerData, type HomeData, PROJECT_RESOURCES, type ProjectListPage } from "../projects/queries";
import { isTerminalProgress } from "./events";
import { PROGRESS_LINGER_MS, PROGRESS_REFRESH_WINDOW_MS, PROGRESS_TERMINAL_REFRESH_MS } from "./hub";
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

/** The part of a patch that decides a card: its stage and status. Percent shows on no card. */
export interface SeenPatch {
  seq: number;
  stage: string;
  status: string;
}

type Card = HomeData["items"][number];

/** Every cached card of one Project: Home, the explorer's first page and every loaded list page. */
function cachedCards(queryClient: QueryClient, scope: WorkspaceScope, projectId: string): Card[] {
  const cards: Card[] = [];
  const add = (items: readonly Card[] | undefined) => {
    for (const item of items ?? []) if (item.id === projectId) cards.push(item);
  };
  for (const [, data] of queryClient.getQueriesData<HomeData>({ queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.home) as unknown[] })) add(data?.items);
  for (const [, data] of queryClient.getQueriesData<ExplorerData>({ queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.explorer) as unknown[] })) add(data?.page.items);
  for (const [, data] of queryClient.getQueriesData<InfiniteData<ProjectListPage>>({ queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.list) as unknown[] })) {
    for (const page of data?.pages ?? []) add(page.items);
  }
  return cards;
}

/**
 * What one patch owes, given the newest patch this connection saw for its
 * Project. Cards carry the seq they were read at, so a patch no newer than
 * every cached card is already in the Project lists. Otherwise the lists are
 * re-read for the first patch of a Project on this connection (it may not be
 * listed yet, or its label may differ), for a new run or an import's move (the
 * `project` item), for an ending, and when a newer patch's stage or status
 * differs from the last one seen; a percent owes nothing. Patches arrive out of
 * order, so an older one still owes its ending, marker or export, but its stage
 * and status decide nothing. Exports change with an `export` item, the
 * `project` marker past the cap, or an ending.
 */
export function workspacePatchWork(cards: readonly Pick<Card, "seq">[], previous: SeenPatch | undefined, event: WorkflowStageUpdatedEvent): WorkspaceProgressWork {
  const changes = event.changes ?? [];
  const ending = isTerminalProgress(event) || changes.some((change) => change.kind === "project");
  const exports = ending || changes.some((change) => change.kind === "export");
  const listed = cards.length > 0 && cards.every((card) => card.seq >= event.seq);
  const moved = !previous || (event.seq > previous.seq && (previous.stage !== event.stage || previous.status !== event.status));
  return { projects: !listed && (ending || moved), exports };
}

function workspaceReads(scope: WorkspaceScope, work: WorkspaceProgressWork): InvalidateQueryFilters[] {
  return [
    ...(work.projects ? projectCollectionReads(scope) : []),
    // The Exports page and its Project filter, which gains a Project with its first export.
    ...(work.exports ? [EXPORT_RESOURCES.workspaceList, EXPORT_RESOURCES.workspaceProjects].map((resource) => ({ queryKey: scopedKey(scope, "exports", resource) as unknown[] })) : []),
  ];
}

export interface WorkspaceProgressHub {
  /**
   * Joins the one Workspace connection of this identity and Workspace,
   * opening it if needed. Returns the unsubscribe function; the connection
   * closes shortly after its last subscriber leaves.
   */
  subscribe(scope: WorkspaceScope): () => void;
}

export interface WorkspaceProgressHubOptions {
  transport: ApiTransport;
  queryClient: QueryClient;
  /** Test seams. */
  runStream?: typeof runProgressSocket;
  lingerMs?: number;
  refreshWindowMs?: number;
  terminalRefreshMs?: number;
}

interface Entry {
  scope: WorkspaceScope;
  members: number;
  abort: AbortController;
  lingerTimer: ReturnType<typeof setTimeout> | null;
  /** The last patch per Project on this connection; a snapshot clears it. */
  seen: Map<string, SeenPatch>;
  work: WorkspaceProgressWork | null;
  workTimer: ReturnType<typeof setTimeout> | null;
  workDueAt: number;
}

/**
 * Keeps Home, the projects explorer and the Exports page current without
 * polling. One socket per identity and Workspace carries a patch for every
 * Project event, keyed by the Project's seq. Each open (the first and every
 * reconnect) re-reads the mounted lists, since the channel keeps no log; a
 * patch then only chooses which lists to re-read (`workspacePatchWork`) and
 * writes nothing into the cache. Reads are made together at most once per
 * refresh window, as the Project hub does; a connection that closes first
 * marks them stale instead.
 */
export function createWorkspaceProgressHub(options: WorkspaceProgressHubOptions): WorkspaceProgressHub {
  const run = options.runStream ?? runProgressSocket;
  const lingerMs = options.lingerMs ?? PROGRESS_LINGER_MS;
  const refreshWindowMs = options.refreshWindowMs ?? PROGRESS_REFRESH_WINDOW_MS;
  const terminalRefreshMs = options.terminalRefreshMs ?? PROGRESS_TERMINAL_REFRESH_MS;
  const { queryClient } = options;
  const entries = new Map<string, Entry>();
  const keyOf = (scope: WorkspaceScope) => JSON.stringify([scope.userId, scope.workspaceId]);

  /**
   * Re-reads the lists `work` names. A read already in flight is joined, not
   * restarted, so "load more" is never cancelled; since that read may answer
   * from before this change (and an already-invalidated one emits no second
   * invalidation to notice), each such read is made once more after it lands.
   */
  async function refresh(scope: WorkspaceScope, work: WorkspaceProgressWork): Promise<void> {
    const reads = workspaceReads(scope, work);
    const cache = queryClient.getQueryCache();
    const inFlight = new Set(reads.flatMap((filters) => cache.findAll(filters)).filter((query) => query.state.fetchStatus === "fetching"));
    await Promise.all(reads.map((filters) => queryClient.invalidateQueries(filters, { cancelRefetch: false })));
    await Promise.all([...inFlight].map((query) => queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false })));
  }

  function owe(entry: Entry, add: WorkspaceProgressWork, soon: boolean): void {
    if (!add.projects && !add.exports) return;
    const work = entry.work ?? { projects: false, exports: false };
    work.projects ||= add.projects;
    work.exports ||= add.exports;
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
      if (due && entries.get(keyOf(entry.scope)) === entry) void refresh(entry.scope, due).catch(() => undefined);
    }, delay);
  }

  function cancelWork(entry: Entry): void {
    if (entry.workTimer !== null) clearTimeout(entry.workTimer);
    entry.workTimer = null;
    entry.work = null;
  }

  function patch(entry: Entry, event: WorkflowStageUpdatedEvent): void {
    const previous = entry.seen.get(event.projectId);
    const work = workspacePatchWork(cachedCards(queryClient, entry.scope, event.projectId), previous, event);
    // Only a newer patch is the Project's latest stage and status.
    if (!previous || event.seq > previous.seq) {
      entry.seen.delete(event.projectId);
      entry.seen.set(event.projectId, { seq: event.seq, stage: event.stage, status: event.status });
      if (entry.seen.size > SEEN_LIMIT) {
        const oldest = entry.seen.keys().next().value;
        if (oldest !== undefined) entry.seen.delete(oldest);
      }
    }
    owe(entry, work, isTerminalProgress(event));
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
  }

  function start(key: string, entry: Entry): void {
    const stream: ProgressSocketOptions = {
      transport: options.transport.scoped(entry.scope),
      projectId: null,
      signal: entry.abort.signal,
      onEvent: (message) => {
        if (entry.abort.signal.aborted) return;
        if (message.kind === "patch") {
          patch(entry, message.event);
          return;
        }
        if (message.kind === "snapshot") {
          // A fresh snapshot covers every patch owed so far and resets what this connection has seen.
          entry.seen.clear();
          cancelWork(entry);
          void refresh(entry.scope, { projects: true, exports: true }).catch(() => undefined);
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
    subscribe(scope) {
      const key = keyOf(scope);
      let entry = entries.get(key);
      if (!entry) {
        entry = { scope, members: 0, abort: new AbortController(), lingerTimer: null, seen: new Map(), work: null, workTimer: null, workDueAt: 0 };
        entries.set(key, entry);
        start(key, entry);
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
