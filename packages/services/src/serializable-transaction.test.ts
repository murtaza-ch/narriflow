import { describe, expect, test } from "bun:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import pg from "pg";
import { withSerializableTransaction } from "./serializable-transaction";
import { transactionConflict } from "./transaction-conflict";

/**
 * A pg pool with no server: every statement succeeds empty, except a locking
 * read, which fails with `sqlState` as PostgreSQL reports it the first
 * `failures` times. The real Prisma adapter and client turn that into the
 * error the service sees.
 */
class ConflictingPool extends pg.Pool {
  lockAttempts = 0;
  constructor(private readonly sqlState: string, private readonly failures: number) {
    super({ connectionString: "postgresql://user:password@localhost:1/none" });
  }
  private answer = async (query: string | { text: string }) => {
    const text = typeof query === "string" ? query : query.text;
    if (/FOR (UPDATE|SHARE)/.test(text)) {
      this.lockAttempts += 1;
      if (this.lockAttempts <= this.failures) {
        throw Object.assign(new Error("could not serialize access due to concurrent update"), { code: this.sqlState, severity: "ERROR" });
      }
    }
    return { command: "SELECT", fields: [], rows: [], rowCount: 0 };
  };
  override connect = (async () => ({ query: this.answer, release() {}, on() {}, removeListener() {} })) as never;
  override query = this.answer as never;
}

function clientOver(pool: ConflictingPool) {
  return new PrismaClient({ adapter: new PrismaPg(pool) });
}

const lockRow = (tx: Parameters<Parameters<typeof withSerializableTransaction>[1]>[0]) =>
  tx.$queryRaw`SELECT "id" FROM "VisualAsset" WHERE "id" = ${"00000000-0000-4000-8000-000000000001"}::uuid FOR UPDATE`;

describe("withSerializableTransaction", () => {
  test.each(["40001", "40P01"])("retries a raw lock that PostgreSQL aborts with %s", async (sqlState) => {
    const pool = new ConflictingPool(sqlState, 1);
    const prisma = clientOver(pool);
    await withSerializableTransaction(prisma as never, lockRow);
    expect(pool.lockAttempts).toBe(2);
  });

  test("gives up after three attempts", async () => {
    const pool = new ConflictingPool("40001", 5);
    const prisma = clientOver(pool);
    await expect(withSerializableTransaction(prisma as never, lockRow)).rejects.toMatchObject({ code: "40001" });
    expect(pool.lockAttempts).toBe(3);
  });

  test("does not retry another raw failure", async () => {
    const pool = new ConflictingPool("23505", 1);
    const prisma = clientOver(pool);
    await expect(withSerializableTransaction(prisma as never, lockRow)).rejects.toBeDefined();
    expect(pool.lockAttempts).toBe(1);
  });
});

describe("transactionConflict", () => {
  test("recognizes each way Prisma reports a serialization failure or deadlock", () => {
    expect(transactionConflict({ code: "P2034" })).toBe(true);
    expect(transactionConflict({ code: "40P01" })).toBe(true);
    expect(transactionConflict({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "40001", kind: "TransactionWriteConflict" } } } })).toBe(true);
    expect(transactionConflict(new Error("wrapped", { cause: { originalCode: "40P01" } }))).toBe(true);
    expect(transactionConflict({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "23505" } } } })).toBe(false);
    expect(transactionConflict({ code: "P2002" })).toBe(false);
    expect(transactionConflict(null)).toBe(false);
  });
});
