import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { clearLogs } from "@prisma/debug";

/** Connections one invocation may hold. Hyperdrive's origin limit is 30, and these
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

/** Connected clients one isolate may hold. Each holds its own query compiler in the isolate's shared
 * WASM memory, which never shrinks, so this bounds the isolate's high-water mark. */
export const DATABASE_CLIENTS_PER_ISOLATE = 3;
/** How long a scope waits for a Database Slot before `DatabaseBusyError`. A fetch answers within an
 * executor's 20 s attempt; a Workflow step stays below Prisma's 10 s `maxWait`. */
export const DATABASE_CLIENT_WAIT_MS = { request: 4_000, background: 8_000 } as const;
/** A permit held this long was leaked by an invocation cancelled mid-scope; it is reclaimed on contention.
 * Accepted trade-off: a live scope held longer is no longer counted (`db_slot_reclaimed` shows it). */
export const DATABASE_SLOT_RECLAIM_MS = 150_000;
/** A granted permit its waiter has not taken up within this time was handed to an invocation that has
 * ended: Workers drops a continuation whose context is gone, so nothing would ever release it. */
export const DATABASE_SLOT_HANDOFF_MS = 2_000;

/** Who is asking: a fetch is served before a Workflow step. Cron never waits. */
export type DatabaseSlotPriority = "request" | "background" | "cron";
type WaitingPriority = Exclude<DatabaseSlotPriority, "cron">;

interface DatabaseScopeAdmission {
  /** Default "background". */
  priority?: DatabaseSlotPriority;
  /** Default: this isolate's slots. */
  slots?: DatabaseClientSlots;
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

export interface DatabaseSlotPermit {
  readonly acquiredAt: number;
}

interface Waiter {
  readonly priority: WaitingPriority;
  readonly enqueuedAt: number;
  readonly grant: (permit: DatabaseSlotPermit) => void;
  reject?: (error: Error) => void;
  timer?: unknown;
}

interface DatabaseClientSlotsOptions {
  capacity?: number;
  waitMs?: Readonly<Record<WaitingPriority, number>>;
  reclaimMs?: number;
  handoffMs?: number;
  clock?: () => number;
  timers?: { set(callback: () => void, ms: number): unknown; clear(handle: unknown): void };
}

/** The isolate's Database Slots: at most `capacity` connected clients. Waiters are served request
 * class first, then FIFO. A waiter whose wait has run out is never granted. A grant counts as held
 * at once, but the waiter must take it up; one never taken up is reclaimed after the handoff time. */
export class DatabaseClientSlots {
  readonly capacity: number;
  private readonly held = new Set<DatabaseSlotPermit>();
  /** Granted permits whose waiter has not resumed yet, by grant time. */
  private readonly unclaimed = new Map<DatabaseSlotPermit, number>();
  private readonly queues: Record<WaitingPriority, Waiter[]> = { request: [], background: [] };
  private readonly waitMs: Readonly<Record<WaitingPriority, number>>;
  private readonly reclaimMs: number;
  private readonly handoffMs: number;
  private readonly clock: () => number;
  private readonly timers: NonNullable<DatabaseClientSlotsOptions["timers"]>;

  constructor(options: DatabaseClientSlotsOptions = {}) {
    this.capacity = options.capacity ?? DATABASE_CLIENTS_PER_ISOLATE;
    this.waitMs = options.waitMs ?? DATABASE_CLIENT_WAIT_MS;
    this.reclaimMs = options.reclaimMs ?? DATABASE_SLOT_RECLAIM_MS;
    this.handoffMs = options.handoffMs ?? DATABASE_SLOT_HANDOFF_MS;
    this.clock = options.clock ?? (() => performance.now());
    this.timers = options.timers ?? { set: (callback, ms) => setTimeout(callback, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };
  }

  /** Held permits, including any taken over the cap. */
  get live(): number { return this.held.size; }
  get queued(): number { return this.queues.request.length + this.queues.background.length; }
  now(): number { return this.clock(); }
  /** Whether this permit still counts: false once released or reclaimed. */
  holds(permit: DatabaseSlotPermit): boolean { return this.held.has(permit); }

  /** Waits for a slot, or rejects with `DatabaseBusyError` once this priority's wait runs out. */
  acquire(priority: WaitingPriority): Promise<DatabaseSlotPermit> {
    const granted = new Promise<DatabaseSlotPermit>((resolve, reject) => {
      const waiter: Waiter = { priority, enqueuedAt: this.clock(), grant: resolve };
      this.queues[priority].push(waiter);
      if (this.held.size >= this.capacity) this.reclaim();
      this.pump();
      if (!this.queues[priority].includes(waiter)) return;
      waiter.timer = this.timers.set(() => {
        const queue = this.queues[priority];
        const index = queue.indexOf(waiter);
        if (index < 0) return;
        queue.splice(index, 1);
        const waitedMs = Math.round(this.clock() - waiter.enqueuedAt);
        log("warn", "db_slot_timeout", { priority, waitedMs, queued: this.queued, live: this.held.size });
        reject(new DatabaseBusyError(priority, waitedMs));
      }, this.waitMs[priority]);
      waiter.reject = reject;
    });
    // This continuation runs in the waiter's own invocation, so it runs only if that invocation is alive.
    return granted.then((permit) => this.claim(permit));
  }

  /** The waiter took up its grant. Protected so a test can model an ended invocation that never does. */
  protected claim(permit: DatabaseSlotPermit): DatabaseSlotPermit {
    this.unclaimed.delete(permit);
    // Reclaimed as abandoned while this invocation was slow to resume: count it again.
    if (!this.held.has(permit)) this.held.add(permit);
    return permit;
  }

  /** Takes a slot without waiting, over the cap if need be. */
  take(): DatabaseSlotPermit {
    const permit = { acquiredAt: this.clock() };
    this.held.add(permit);
    return permit;
  }

  /** Returns a permit. Idempotent; a reclaimed permit is already gone. */
  release(permit: DatabaseSlotPermit): void {
    this.unclaimed.delete(permit);
    if (this.held.delete(permit)) this.pump();
  }

  private pump() {
    while (this.held.size < this.capacity) {
      const waiter = this.queues.request.shift() ?? this.queues.background.shift();
      if (!waiter) return;
      if (waiter.timer !== undefined) this.timers.clear(waiter.timer);
      // Its timer belongs to its invocation and may never fire if that invocation ended.
      const waitedMs = this.clock() - waiter.enqueuedAt;
      if (waitedMs >= this.waitMs[waiter.priority]) {
        log("warn", "db_slot_timeout", { priority: waiter.priority, waitedMs: Math.round(waitedMs), queued: this.queued, live: this.held.size });
        waiter.reject?.(new DatabaseBusyError(waiter.priority, Math.round(waitedMs)));
        continue;
      }
      const permit = this.take();
      this.unclaimed.set(permit, this.clock());
      waiter.grant(permit);
    }
  }

  private reclaim() {
    const now = this.clock();
    for (const [permit, grantedAt] of this.unclaimed) {
      if (now - grantedAt < this.handoffMs) continue;
      this.unclaimed.delete(permit);
      this.held.delete(permit);
      log("warn", "db_slot_reclaimed", { reason: "handoff", heldMs: Math.round(now - grantedAt), live: this.held.size });
    }
    for (const permit of this.held) {
      const heldMs = now - permit.acquiredAt;
      if (heldMs < this.reclaimMs) continue;
      this.held.delete(permit);
      log("warn", "db_slot_reclaimed", { reason: "age", heldMs: Math.round(heldMs), live: this.held.size });
    }
  }
}

const isolateSlots = new DatabaseClientSlots();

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
    // error lands there and its stack pins the ~22 MB engine. This must be the adapter's own module
    // instance; the Worker bundle audit checks that only one is emitted.
    clearLogs();
  }
  // Only after `$disconnect` settled. A rejected disconnect can leave the compiler unfreed (Prisma frees it
  // only after the executor disconnects); the slot still returns, so the cap counts scopes, not freed memory.
  return resource.releaseSlot?.() ?? false;
}

/** One request, Workflow step or CLI command. A scope cannot be reopened. */
export class DatabaseScope {
  private resource: ScopeResource | undefined;
  private started = false;
  private closed = false;
  private parent: DatabaseScope | undefined;
  /** A released client held a slot. Reopening never waits: selection releases before a paid
   * provider call and must be able to settle its result. */
  private reopening = false;

  constructor(private readonly options: DatabaseScopeOptions) {}

  client(): PrismaClient {
    if (this.closed) throw new Error("Database scope is closed");
    this.resource ??= this.openResource();
    return this.resource.client;
  }

  /** Disposes the current client; the next `client()` opens a fresh one. For a step that waits on slow
   * I/O outside any transaction: a live client is about 22 MB of heap, and a waiting step needs none.
   * Disposal also clears Prisma's debug history, where a failed query's error would otherwise stay. */
  async release(): Promise<void> {
    const resource = this.resource;
    this.resource = undefined;
    if (await disposeResource(resource)) this.reopening = true;
  }

  async run<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.started) throw new Error("Database scope can only run once");
    this.started = true;
    this.parent = currentDatabaseScope.getStore();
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
    let permit: DatabaseSlotPermit | undefined;
    const factory = "adapter" in options
      ? options.adapter
      : new PrismaPg({ connectionString: options.connectionString, ...DATABASE_POOL_DEFAULTS, ...options.pool });
    const client = new PrismaClient({
      adapter: gateAdapterFactory(factory, async () => { permit = await this.admit(slots, priority); }),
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

  /** A scope nested in one that holds a slot, a reopened scope and cron take a slot without waiting. */
  private async admit(slots: DatabaseClientSlots, priority: DatabaseSlotPriority): Promise<DatabaseSlotPermit> {
    const reason = priority === "cron" ? "cron" : this.parent?.holdsSlot() ? "nested" : this.reopening ? "reopen" : undefined;
    const startedAt = slots.now();
    const permit = reason ? slots.take() : await slots.acquire(priority as WaitingPriority);
    const overdraft = reason !== undefined && slots.live > slots.capacity;
    if (overdraft) log("warn", "db_client_overdraft", { reason, live: slots.live, priority });
    log("info", "db_client_open", {
      live: slots.live,
      priority,
      waitedMs: Math.round(slots.now() - startedAt),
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

/** Releases the invocation scope's client, if it has one. A caller must hold no reference to the old
 * client across this, or its memory stays reachable; read `getPrismaClient()` again afterwards. */
export async function releaseDatabaseClient(): Promise<void> {
  await currentDatabaseScope.getStore()?.release();
}
