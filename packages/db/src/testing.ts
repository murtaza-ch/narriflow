import { PrismaPg } from "@prisma/adapter-pg";
import type { PrismaClient } from "@prisma/client";
import { EventEmitter } from "node:events";
import pg from "pg";
import { createDatabaseScope, withDatabaseScope } from "./client";

/** A pg pool with no server: every statement succeeds empty. */
class EmptyPool extends pg.Pool {
  constructor() { super({ connectionString: "postgresql://user:password@localhost:1/none" }); }
  private answer = async () => ({ command: "SELECT", fields: [], rows: [], rowCount: 0 });
  override connect = (async () => ({ query: this.answer, release() {}, on() {}, removeListener() {} })) as never;
  override query = this.answer as never;
}

/** The real Prisma adapter over a pool with no server, for a gated scope in fast tests. */
export function emptyPgAdapter(): PrismaPg {
  // The adapter types its own copy of `pg`; the pool is the same at runtime.
  return new PrismaPg(new EmptyPool() as never);
}

/** A pg connection with no server that records each statement it is sent. */
class RecordingConnection extends EventEmitter {
  _queryable = true;
  _ending = false;
  constructor(private readonly sent: string[], private readonly refuse: boolean) { super(); }
  connect(callback: (error?: Error) => void) { setTimeout(() => callback(this.refuse ? new Error("connect refused") : undefined), 0); }
  query(config: string | { text: string }, values?: unknown, callback?: (error: Error | null, result: unknown) => void) {
    this.sent.push(typeof config === "string" ? config : config.text);
    const result = { command: "SELECT", fields: [], rows: [], rowCount: 0 };
    const done = typeof values === "function" ? values as typeof callback : callback;
    if (done) { setTimeout(() => done(null, result), 0); return undefined; }
    return Promise.resolve(result);
  }
  end(callback?: () => void) { this._ending = true; this.emit("end"); callback?.(); return Promise.resolve(); }
  ref() {}
  unref() {}
}

/** The real Prisma adapter whose pg connections record what they are sent, so a test can compare
 * the statement count with the SQL that reached the driver. Like production, the adapter gets a
 * config, not a pool, so every `connect()` opens a private pool. `refuseConnections` fails every
 * checkout. */
export function recordingPgAdapter(options: { refuseConnections?: boolean } = {}): { adapter: PrismaPg; sent: string[] } {
  const sent: string[] = [];
  const refuse = options.refuseConnections ?? false;
  class Connection extends RecordingConnection { constructor() { super(sent, refuse); } }
  return { adapter: new PrismaPg({ Client: Connection, max: 4, idleTimeoutMillis: 1, allowExitOnIdle: true } as never), sent };
}

/** A fixture owns its client until afterAll. Each callback gets its own scope.
 * A mutable, test-local client permits the existing Prisma fault extensions. */
export function createDatabaseTestContext() {
  const context = {
    client: undefined as PrismaClient | undefined,
    bind<Args extends unknown[], Result>(callback: (...args: Args) => Result | Promise<Result>) {
      return (...args: Args): Promise<Result> => withDatabaseScope(
        createDatabaseScope({
          createClient: () => ({
            get client() {
              if (!context.client) throw new Error("Test database client is unavailable");
              return context.client;
            },
            dispose: async () => {},
          }),
        }),
        () => callback(...args),
      );
    },
  };
  return context;
}
