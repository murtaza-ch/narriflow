import { Prisma } from "@prisma/client";
import type { getPrismaClient } from "@narriflow/db/client";
import { transactionConflict } from "./transaction-conflict";

type NarriflowPrismaClient = NonNullable<ReturnType<typeof getPrismaClient>>;

export async function withSerializableTransaction<T>(
  prisma: NarriflowPrismaClient,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(operation, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10_000,
        timeout: 30_000,
      });
    } catch (error) {
      lastError = error;
      // A serialization failure or deadlock, also one PostgreSQL raised on a raw lock (`FOR UPDATE`, `FOR SHARE`).
      if (!transactionConflict(error) || attempt === 2) throw error;
    }
  }
  throw lastError;
}
