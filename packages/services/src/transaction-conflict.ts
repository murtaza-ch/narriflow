const CONFLICT_SQLSTATES = ["40001", "40P01"];

/**
 * PostgreSQL aborted the transaction for a serialization failure or a
 * deadlock, so running it again can succeed. Prisma reports this as `P2034`,
 * or, for a raw query through the driver adapter, with the SQLSTATE as the
 * code, as an adapter error's `originalCode`, or in a cause chain.
 */
export function transactionConflict(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
    const detail = current as { code?: string; originalCode?: string; cause?: unknown; meta?: { driverAdapterError?: unknown } };
    if (detail.code === "P2034" || CONFLICT_SQLSTATES.includes(detail.code ?? "") || CONFLICT_SQLSTATES.includes(detail.originalCode ?? "")) return true;
    current = detail.meta?.driverAdapterError ?? detail.cause;
  }
  return false;
}
