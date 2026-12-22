import { getPrismaClient } from "@narriflow/db/client";
import type { Prisma } from "@prisma/client";
import { PROCESSING_USAGE_TRANSACTION } from "../processing-usage";
import { type AdminActionStore, createAdminActions } from "./admin-action";

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for admin actions");
  return prisma;
}

const RECORD = {
  id: true,
  inputHash: true,
  status: true,
  startedAt: true,
  result: true,
  errorCode: true,
} satisfies Prisma.AdminAuditEventSelect;

const store: AdminActionStore<Prisma.TransactionClient> = {
  async start(row) {
    // Skipping the duplicate keeps an ordinary retry out of the error log.
    const [created] = await database().adminAuditEvent.createManyAndReturn({
      data: [{ ...row, status: "started" }],
      skipDuplicates: true,
      select: RECORD,
    });
    if (created) return { created: true, record: created };
    const record = await database().adminAuditEvent.findUniqueOrThrow({
      where: {
        staffUserId_idempotencyKey: { staffUserId: row.staffUserId, idempotencyKey: row.idempotencyKey },
      },
      select: RECORD,
    });
    return { created: false, record };
  },
  async claim(id, previous, next) {
    const { count } = await database().adminAuditEvent.updateMany({
      where: { id, status: { in: ["started", "failed"] }, startedAt: previous },
      data: { status: "started", startedAt: next, finishedAt: null, errorCode: null },
    });
    return count === 1;
  },
  async finish(id, claimedAt, { result, changes, ...finish }, tx) {
    const { count } = await (tx ?? database()).adminAuditEvent.updateMany({
      where: { id, status: "started", startedAt: claimedAt },
      data: {
        ...finish,
        ...(result ? { result: result as Prisma.InputJsonObject } : {}),
        ...(changes ? { changes: changes as Prisma.InputJsonObject } : {}),
      },
    });
    return count === 1;
  },
  // An action can queue on a Workspace's usage lock, so it gets the admission bounds, not Prisma's defaults.
  transaction: (run) => database().$transaction(run, PROCESSING_USAGE_TRANSACTION),
};

export const adminActions = createAdminActions(store);
export type AdminActions = ReturnType<typeof createAdminActions<Prisma.TransactionClient>>;
