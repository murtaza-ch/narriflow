import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { clearLogs } from "@prisma/debug";

/** Connections one invocation may hold. Each Database Lane's origin limit is 30, and these
 * share the Worker's outbound connection budget with R2, Durable Object and Modal calls. */
export const DATABASE_POOL_MAX_PER_INVOCATION = 4;

/** Hyperdrive owns the origin pool. This pool belongs to just one invocation. */
export const DATABASE_POOL_DEFAULTS = {
  max: DATABASE_POOL_MAX_PER_INVOCATION,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  query_timeout: 60_000,
} as const;

export interface DatabasePoolOptions {
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  query_timeout?: number;
}

/** CLI callers may pass their environment explicitly. Workers pass bindings. */
export function databasePoolOptions(env: Record<string, string | undefined>): DatabasePoolOptions {
  const read = (name: string) => {
    const value = Number(env[name]);
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  };
  const max = read("DATABASE_POOL_MAX");
  const idleTimeoutMillis = read("DATABASE_POOL_IDLE_TIMEOUT_MS");
  const connectionTimeoutMillis = read("DATABASE_POOL_CONNECTION_TIMEOUT_MS");
  const queryTimeout = read("DATABASE_POOL_QUERY_TIMEOUT_MS");
  return {
    ...(max ? { max } : {}),
    ...(idleTimeoutMillis ? { idleTimeoutMillis } : {}),
    ...(connectionTimeoutMillis ? { connectionTimeoutMillis } : {}),
    ...(queryTimeout ? { query_timeout: queryTimeout } : {}),
  };
}

export function databasePoolConfig(env: Record<string, string | undefined> = {}): DatabasePoolOptions {
  return { ...DATABASE_POOL_DEFAULTS, ...databasePoolOptions(env) };
}

export interface DatabaseClientResource {
  readonly client: PrismaClient;
  dispose(): Promise<void>;
}

/** Connected clients one isolate may hold. Each holds a query compiler in the isolate's shared WASM memory,
 * about 2.8 MB, which is reused but never shrinks, and its pool's connections. The decoded parameter graph,
 * about 22 MB of heap, is one per isolate (`patches/@prisma%2Fclient`), not one per client. */
export const DATABASE_CLIENTS_PER_ISOLATE = 6;
/** How long a scope waits for a Database Slot before `DatabaseBusyError`. A fetch answers within an
 * executor's 20 s attempt; a Workflow step stays below Prisma's 10 s `maxWait`. */
export const DATABASE_CLIENT_WAIT_MS = { request: 4_000, background: 8_000 } as const;
/** A permit held this long was leaked by an invocation cancelled mid-scope; it is reclaimed on contention.
 * Accepted trade-off: a live scope held longer is no longer counted (`db_slot_reclaimed` shows it). */
export const DATABASE_SLOT_RECLAIM_MS = 150_000;
/** How often a waiter checks for a free slot. Each waiter takes its own permit from its own invocation,
 * so a slot is never handed to an invocation that has ended. */
export const DATABASE_SLOT_POLL_MS = 25;
/** A waiter not seen for this long belongs to an ended invocation (its timers died with it). A live
 * waiter pruned while slow to resume rejoins at its original place, so this can stay short. */
export const DATABASE_SLOT_STALE_WAITER_MS = 250;

/** Who is asking: a fetch is served before a Workflow step. Cron is never refused. */
export type DatabaseSlotPriority = "request" | "background" | "cron";
type WaitingPriority = Exclude<DatabaseSlotPriority, "cron">;

interface DatabaseScopeAdmission {
  /** Default "background". */
  priority?: DatabaseSlotPriority;
  /** Optional work handed to `waitUntil`, which outlives the invocation that started it. It has no
   * parent to borrow from and never waits: it takes a slot only while another stays free for
   * authoritative work, and otherwise its first query fails at once with `DatabaseBusyError`. */
  detached?: boolean;
  /** Default: this isolate's slots. */
  slots?: IsolateSlots;
}

/** The part of a Prisma driver adapter factory a client uses. */
export type DatabaseAdapterFactory = Pick<PrismaPg, "provider" | "adapterName" | "connect">;

export type DatabaseScopeOptions =
  | ({ connectionString: string; pool?: DatabasePoolOptions } & DatabaseScopeAdmission)
  /** A gated client over a given adapter, such as one over a fake pool in tests. */
  | ({ adapter: DatabaseAdapterFactory } & DatabaseScopeAdmission)
  /** Injected resources own their lifecycle and take no Database Slot. */
  | { createClient(): DatabaseClientResource };

const currentDatabaseScope = new AsyncLocalStorage<DatabaseScope>();

let isolate: string | undefined;
/** A short random id for this isolate, made on first use. Never at module load: workerd's
 * `crypto.randomUUID()` needs a live request context, and a top-level call would stop the Worker loading. */
export function databaseIsolateId(): string {
  isolate ??= crypto.randomUUID().slice(0, 8);
  return isolate;
}

function log(level: "info" | "warn", message: string, fields: Record<string, unknown>) {
  console.warn(JSON.stringify({ level, message, isolate: databaseIsolateId(), ...fields }));
}

/** No Database Slot freed up in time. Retry later: a fetch answers 503, a Workflow step retries. */
export class DatabaseBusyError extends Error {
  override readonly name = "DatabaseBusyError";
  constructor(readonly priority: WaitingPriority, readonly waitedMs: number) {
    super("The database is busy. Try again shortly.");
  }
}

/** No Database Slot freed up in time: load, not a fault of the request.
 * Walks the cause chain and Prisma's adapter error, as `transactionConflict` does. */
export function databaseBusy(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
    if (current instanceof DatabaseBusyError) return true;
    const detail = current as { name?: unknown; cause?: unknown; meta?: { driverAdapterError?: unknown } };
    if (detail.name === "DatabaseBusyError") return true;
    current = detail.meta?.driverAdapterError ?? detail.cause;
  }
  return false;
}

export interface IsolateSlotPermit {
  readonly acquiredAt: number;
}

interface Waiter {
  readonly priority: WaitingPriority;
  /** Arrival order; Workers clocks stand still within a turn, so timestamps tie. */
  readonly sequence: number;
  readonly enqueuedAt: number;
  seenAt: number;
}

interface IsolateSlotsOptions {
  /** Prefixes the log lines. The defaults are the Database Slots'. */
  label?: string;
  capacity?: number;
  waitMs?: Readonly<Record<WaitingPriority, number>>;
  reclaimMs?: number;
  pollMs?: number;
  staleWaiterMs?: number;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** At most `capacity` holders at once in this isolate, apart from logged overdrafts. The Database Slots are one
 * set (connected clients); clip selection's capsule decodes are another.
 * Waiters queue request class first, then by arrival; a waiter takes a slot when fewer waiters are ahead
 * of it than slots are free, so a slow head never idles the others. Nothing is granted across
 * invocations: a waiter whose invocation ended stops checking in and is pruned, and a waiter whose wait
 * ran out refuses itself, never taking a slot after its deadline. Time is the latest any invocation in
 * the isolate has seen, because invocation clocks can lag one another. Accepted: a nested borrow, or a
 * reopen or cron that waited out its budget, may take a free slot a waiter was about to take, and a live
 * waiter silent for the stale window is indistinguishable from an ended one; either way the waiter keeps
 * its place and budget. */
export class IsolateSlots {
  readonly capacity: number;
  private readonly label: string;
  private readonly held = new Set<IsolateSlotPermit>();
  private readonly queues: Record<WaitingPriority, Waiter[]> = { request: [], background: [] };
  private readonly waitMs: Readonly<Record<WaitingPriority, number>>;
  private readonly reclaimMs: number;
  private readonly pollMs: number;
  private readonly staleWaiterMs: number;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private arrivals = 0;
  private latest = Number.NEGATIVE_INFINITY;

  constructor(options: IsolateSlotsOptions = {}) {
    this.label = options.label ?? "db_slot";
    this.capacity = options.capacity ?? DATABASE_CLIENTS_PER_ISOLATE;
    this.waitMs = options.waitMs ?? DATABASE_CLIENT_WAIT_MS;
    this.reclaimMs = options.reclaimMs ?? DATABASE_SLOT_RECLAIM_MS;
    this.pollMs = options.pollMs ?? DATABASE_SLOT_POLL_MS;
    this.staleWaiterMs = options.staleWaiterMs ?? DATABASE_SLOT_STALE_WAITER_MS;
    this.clock = options.clock ?? (() => performance.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Held permits, including any taken over the cap. */
  get live(): number { return this.held.size; }
  get queued(): number { return this.queues.request.length + this.queues.background.length; }
  /** The latest time any invocation in this isolate has seen. */
  now(): number {
    const time = this.clock();
    if (time > this.latest) this.latest = time;
    return this.latest;
  }
  /** Whether this permit still counts: false once released or reclaimed. */
  holds(permit: IsolateSlotPermit): boolean { return this.held.has(permit); }

  /** Waits for a slot. Once this priority's wait runs out it rejects with `DatabaseBusyError`, or, for a
   * caller that must not fail (`overdraft`), takes a slot over the cap. */
  async acquire(priority: WaitingPriority, onTimeout: "refuse" | "overdraft" = "refuse"): Promise<IsolateSlotPermit> {
    const queue = this.queues[priority];
    const enqueuedAt = this.now();
    const waiter: Waiter = { priority, sequence: this.arrivals++, enqueuedAt, seenAt: enqueuedAt };
    queue.push(waiter);
    try {
      for (;;) {
        const now = this.now();
        waiter.seenAt = now;
        const waitedMs = now - waiter.enqueuedAt;
        if (waitedMs >= this.waitMs[priority]) {
          if (onTimeout === "overdraft") return this.take();
          log("warn", `${this.label}_timeout`, { priority, waitedMs: Math.round(waitedMs), queued: this.queued - (queue.includes(waiter) ? 1 : 0), live: this.held.size });
          throw new DatabaseBusyError(priority, Math.round(waitedMs));
        }
        // Pruned as stale while this invocation was slow to resume: rejoin at the original place.
        if (!queue.includes(waiter)) {
          const after = queue.findIndex((other) => other.sequence > waiter.sequence);
          queue.splice(after < 0 ? queue.length : after, 0, waiter);
        }
        this.prune(now);
        if (this.held.size >= this.capacity) this.reclaim(now);
        const ahead = [...this.queues.request, ...this.queues.background].indexOf(waiter);
        if (ahead < this.capacity - this.held.size) return this.take();
        await this.sleep(Math.min(this.pollMs, this.waitMs[priority] - waitedMs));
      }
    } finally {
      const index = queue.indexOf(waiter);
      if (index >= 0) queue.splice(index, 1);
    }
  }

  /** A slot now, for optional work, only with no one waiting and while a slot stays free after it. It never
   * reclaims: optional work can be skipped, so a long-lived permit is only reclaimed at capacity by `acquire`. */
  spare(): IsolateSlotPermit | null {
    this.prune(this.now());
    return this.queued === 0 && this.held.size < this.capacity - 1 ? this.take() : null;
  }

  /** Takes a slot without waiting, over the cap if need be. */
  take(): IsolateSlotPermit {
    const permit = { acquiredAt: this.now() };
    this.held.add(permit);
    return permit;
  }

  /** Returns a permit. Idempotent; a reclaimed permit is already gone. */
  release(permit: IsolateSlotPermit): void {
    this.held.delete(permit);
  }

  /** Drops waiters of ended invocations and waiters past their deadline, so they neither hold a place
   * nor pile up. A live stale one rejoins at its next poll; an expired one refuses itself. */
  private prune(now: number) {
    for (const queue of [this.queues.request, this.queues.background]) {
      for (let index = queue.length - 1; index >= 0; index--) {
        const waiter = queue[index]!;
        if (now - waiter.enqueuedAt >= this.waitMs[waiter.priority] || now - waiter.seenAt > this.staleWaiterMs) queue.splice(index, 1);
      }
    }
  }

  private reclaim(now: number) {
    for (const permit of this.held) {
      const heldMs = now - permit.acquiredAt;
      if (heldMs < this.reclaimMs) continue;
      this.held.delete(permit);
      log("warn", `${this.label}_reclaimed`, { heldMs: Math.round(heldMs), live: this.held.size });
    }
  }
}

const isolateSlots = new IsolateSlots();

/** Waits for `acquire` once per resource, then connects. Prisma builds a client's query compiler only
 * after `connect()` resolves, so this gates exactly the memory, and a client that never queries takes
 * no slot. A rejected wait is retried on Prisma's next connect. */
export function gateAdapterFactory(factory: DatabaseAdapterFactory, acquire: () => Promise<unknown>): DatabaseAdapterFactory {
  let admitted: Promise<unknown> | undefined;
  return {
    provider: factory.provider,
    adapterName: factory.adapterName,
    async connect() {
      admitted ??= acquire().catch((error: unknown) => {
        admitted = undefined;
        throw error;
      });
      await admitted;
      return factory.connect();
    },
  };
}

/** A pg connection as the pool hands it out; only `query` matters here. */
interface CountedConnection { query: (...args: never[]) => unknown }

/** The SQL text of a `query` call: a string or a config object with `text`. */
function statementText(argument: unknown): string | undefined {
  if (typeof argument === "string") return argument;
  const text = (argument as { text?: unknown } | null | undefined)?.text;
  return typeof text === "string" ? text : undefined;
}

/** Counts each statement the client hands to a PostgreSQL connection. The pinned adapter sends
 * queries, `BEGIN`, `SET TRANSACTION`, `COMMIT`, `ROLLBACK` and savepoints all through the
 * connection's `query`, so each counts once when it is sent. The pool emits `connect` only after a
 * physical connection opens, so a failed checkout counts nothing. An external pool (tests) that
 * never emits `connect` counts nothing. Read-only: every call passes through unchanged.
 * `transaction` hears how long each transaction took, from sending `BEGIN` until the answer to its
 * `COMMIT` or `ROLLBACK` (`ROLLBACK TO SAVEPOINT` does not end one). A connection runs one at a time.
 * Assumes each adapter connection owns a private pool, as a scope's `PrismaPg` built from a connection string does: a pool shared
 * between scopes would keep counting into the scope whose connection opened it. */
export function countingAdapterFactory(factory: DatabaseAdapterFactory, count: () => void,
  transaction?: (elapsedMs: number) => void, clock: () => number = () => performance.now()): DatabaseAdapterFactory {
  return {
    provider: factory.provider,
    adapterName: factory.adapterName,
    async connect() {
      const adapter = await factory.connect();
      const pool = (adapter as { underlyingDriver?(): unknown }).underlyingDriver?.() as
        { on?(event: "connect", listener: (connection: CountedConnection) => void): unknown } | undefined;
      pool?.on?.("connect", (connection) => {
        const send = connection.query;
        let openedAt: number | undefined;
        connection.query = function (this: unknown, ...args: never[]) {
          count();
          const sql = statementText(args[0]);
          if (sql === "BEGIN") openedAt = clock();
          const result = send.apply(this, args);
          if (transaction && openedAt !== undefined && (sql === "COMMIT" || sql === "ROLLBACK")) {
            const startedAt = openedAt;
            openedAt = undefined;
            const ended = () => { transaction(Math.max(0, clock() - startedAt)); };
            if (result && typeof (result as { then?: unknown }).then === "function") (result as PromiseLike<unknown>).then(ended, ended);
            else ended();
          }
          return result;
        };
      });
      return adapter;
    },
  };
}

interface ScopeResource extends DatabaseClientResource {
  holdsSlot?(): boolean;
  /** Returns this resource's slot, if it took one, and reports whether it held one. */
  releaseSlot?(): boolean;
}

async function disposeResource(resource: ScopeResource | undefined): Promise<boolean> {
  if (!resource) return false;
  // Cleanup must not replace the operation's result or its original error.
  try {
    await resource.dispose();
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", message: "database_scope_dispose_failed", errorName: error instanceof Error ? error.name : typeof error }));
  } finally {
    // Prisma's debug module keeps its last 100 argument lists even with DEBUG off. A failed query's
    // error lands there and its stack pins the client's engine. This must be the adapter's own module
    // instance; the Worker bundle audit checks that only one is emitted.
    clearLogs();
  }
  // Only after `$disconnect` settled. A rejected disconnect can leave the compiler unfreed (Prisma frees it
  // only after the executor disconnects); the slot still returns, so the cap counts scopes, not freed memory.
  return resource.releaseSlot?.() ?? false;
}

export interface DatabaseScopeTiming {
  slotWaitMs: number;
  /** Transactions that committed or rolled back. */
  transactions: number;
  transactionMs: number;
}

/** One request, Workflow step or CLI command. A scope cannot be reopened. */
export class DatabaseScope {
  private resource: ScopeResource | undefined;
  private started = false;
  private closed = false;
  private parent: DatabaseScope | undefined;
  /** A released client held a slot. Reopening is never refused: selection releases before a paid
   * provider call and must be able to settle its result. */
  private reopening = false;
  private statementCount = 0;
  private readonly measured: DatabaseScopeTiming = { slotWaitMs: 0, transactions: 0, transactionMs: 0 };

  constructor(private readonly options: DatabaseScopeOptions) {}

  /** SQL statements this scope's clients have sent to PostgreSQL, across releases, with those of
   * scopes nested in it. Injected clients are not counted. */
  get statements(): number { return this.statementCount; }

  /** Time this scope and scopes nested in it waited for a Database Slot and spent in transactions,
   * so far. Injected clients are not measured. A Worker's clock moves only across I/O. */
  get timing(): DatabaseScopeTiming { return { ...this.measured }; }

  private countStatement() {
    for (let scope: DatabaseScope | undefined = this; scope; scope = scope.parent) scope.statementCount++;
  }

  private measure(field: keyof DatabaseScopeTiming, ms: number) {
    for (let scope: DatabaseScope | undefined = this; scope; scope = scope.parent) {
      scope.measured[field] += ms;
      if (field === "transactionMs") scope.measured.transactions++;
    }
  }

  client(): PrismaClient {
    if (this.closed) throw new Error("Database scope is closed");
    this.resource ??= this.openResource();
    return this.resource.client;
  }

  /** Disposes the current client; the next `client()` opens a fresh one. For a step that waits on slow
   * I/O outside any transaction: a live client holds a Database Slot, and a waiting step needs none.
   * Disposal also clears Prisma's debug history, where a failed query's error would otherwise stay. */
  async release(): Promise<void> {
    const resource = this.resource;
    this.resource = undefined;
    if (await disposeResource(resource)) this.reopening = true;
  }

  async run<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.started) throw new Error("Database scope can only run once");
    this.started = true;
    this.parent = "detached" in this.options && this.options.detached ? undefined : currentDatabaseScope.getStore();
    return currentDatabaseScope.run(this, async () => {
      try {
        return await operation();
      } finally {
        this.closed = true;
        await this.release();
      }
    });
  }

  private holdsSlot(): boolean {
    return this.resource?.holdsSlot?.() ?? false;
  }

  private openResource(): ScopeResource {
    const options = this.options;
    if ("createClient" in options) return options.createClient();
    const slots = options.slots ?? isolateSlots;
    const priority = options.priority ?? "background";
    let permit: IsolateSlotPermit | undefined;
    const factory = "adapter" in options
      ? options.adapter
      : new PrismaPg({ connectionString: options.connectionString, ...DATABASE_POOL_DEFAULTS, ...options.pool });
    const client = new PrismaClient({
      adapter: countingAdapterFactory(gateAdapterFactory(factory, async () => { permit = await this.admit(slots, priority, options.detached ?? false); }),
        () => this.countStatement(), (ms) => this.measure("transactionMs", ms)),
      log: ["error"],
      transactionOptions: { timeout: 30_000, maxWait: 10_000 },
    });
    return {
      client,
      dispose: () => client.$disconnect(),
      holdsSlot: () => permit !== undefined && slots.holds(permit),
      releaseSlot: () => {
        if (!permit) return false;
        const held = permit;
        permit = undefined;
        slots.release(held);
        log("info", "db_client_close", { live: slots.live, priority, heldMs: Math.round(slots.now() - held.acquiredAt) });
        return true;
      },
    };
  }

  /** A scope nested in one that holds a slot borrows without waiting, which rules out deadlock. A reopened
   * scope (settling after a paid call) and cron (each window read once) must not fail: they wait at request
   * priority, then take a slot over the cap. Everyone else waits and may be refused. */
  private async admit(slots: IsolateSlots, priority: DatabaseSlotPriority, detached: boolean): Promise<IsolateSlotPermit> {
    if (detached) {
      const permit = slots.spare();
      if (!permit) {
        log("info", "db_client_skipped", { live: slots.live, priority });
        throw new DatabaseBusyError(priority === "request" ? "request" : "background", 0);
      }
      log("info", "db_client_open", { live: slots.live, priority, waitedMs: 0, detached: true });
      return permit;
    }
    const reason = priority === "cron" ? "cron" : this.parent?.holdsSlot() ? "nested" : this.reopening ? "reopen" : undefined;
    const startedAt = slots.now();
    let permit: IsolateSlotPermit;
    try {
      permit = reason === "nested" ? slots.take()
        : reason ? await slots.acquire("request", "overdraft")
        : await slots.acquire(priority as WaitingPriority);
    } catch (error) {
      // A refused wait (DatabaseBusyError) still cost this request its time.
      this.measure("slotWaitMs", slots.now() - startedAt);
      throw error;
    }
    const overdraft = reason !== undefined && slots.live > slots.capacity;
    if (overdraft) log("warn", "db_client_overdraft", { reason, live: slots.live, priority });
    const waitedMs = slots.now() - startedAt;
    this.measure("slotWaitMs", waitedMs);
    log("info", "db_client_open", {
      live: slots.live,
      priority,
      waitedMs: Math.round(waitedMs),
      ...(reason === "nested" ? { borrowed: true } : {}),
      ...(overdraft ? { overdraft: reason } : {}),
    });
    return permit;
  }
}

/** Construction is lazy, so liveness and DO-only requests never create a pool. */
export function createDatabaseScope(options: DatabaseScopeOptions): DatabaseScope {
  if ("connectionString" in options && !options.connectionString.trim()) {
    throw new Error("A database connection string is required");
  }
  return new DatabaseScope(options);
}

export function withDatabaseScope<T>(scope: DatabaseScope, operation: () => T | Promise<T>): Promise<T> {
  return scope.run(operation);
}

/** Reads only the injected invocation scope. There is no process-env fallback. */
export function getPrismaClient(): PrismaClient | null {
  return currentDatabaseScope.getStore()?.client() ?? null;
}

/** SQL statements the invocation scope has sent so far, or undefined outside a scope. */
export function databaseStatementCount(): number | undefined {
  return currentDatabaseScope.getStore()?.statements;
}

/** Releases the invocation scope's client, if it has one. A caller must hold no reference to the old
 * client across this, or its memory stays reachable; read `getPrismaClient()` again afterwards. */
export async function releaseDatabaseClient(): Promise<void> {
  await currentDatabaseScope.getStore()?.release();
}
