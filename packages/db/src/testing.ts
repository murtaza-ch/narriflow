import { PrismaPg } from "@prisma/adapter-pg";
import type { PrismaClient } from "@prisma/client";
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
