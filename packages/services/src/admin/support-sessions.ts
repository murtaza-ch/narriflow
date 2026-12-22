import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getPrismaClient } from "@narriflow/db/client";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import {
  type AdminEndedSupportSession,
  type AdminStartSupportSessionCommand,
  type AdminStartedSupportSession,
  type AdminSupportSessionRow,
  type AdminSupportSessionsListQuery,
  SUPPORT_SESSION_MINUTES,
} from "@narriflow/validators/admin/support-sessions";
import type { Prisma } from "@prisma/client";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import type { AdminActionRequest } from "./admin-action";
import { type AdminActions, adminActions } from "./admin-action-runtime";
import { type KeysetClause, keysetPage } from "./keyset";

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for support sessions");
  return prisma;
}

/** Only this is stored: the database can never give a live token back. */
export function hashSupportToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function refused(code: string, message: string) {
  return new ExpectedDomainFailureError({ code, kind: "conflict", message });
}

export async function startSupportSession(
  actions: AdminActions,
  request: AdminActionRequest,
  command: AdminStartSupportSessionCommand,
  now: Date = new Date(),
): Promise<AdminStartedSupportSession> {
  return actions.database(request, async (tx, auditEventId) => {
    const workspace = await tx.workspace.findUnique({
      where: { id: command.workspaceId },
      select: { status: true, ownerUserId: true },
    });
    if (!workspace) {
      throw new ExpectedDomainFailureError({ code: "not_found", kind: "missing", message: "Workspace not found." });
    }
    if (workspace.status === "closed" || workspace.status === "suspended") {
      throw refused("workspace_unavailable", `This Workspace is ${workspace.status}. Nobody can view it as a member.`);
    }
    const userId = command.userId ?? workspace.ownerUserId;
    const member = await tx.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: command.workspaceId, userId } },
      select: { user: { select: { deletedAt: true, suspendedAt: true } } },
    });
    if (!member) throw refused("support_target_not_member", "That person is not a member of this Workspace.");
    if (member.user.deletedAt || member.user.suspendedAt) {
      throw refused("support_target_unavailable", "That account is deleted or suspended.");
    }

    const id = randomUUID();
    const token = `${id}.${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(now.getTime() + SUPPORT_SESSION_MINUTES * 60_000);
    await tx.supportSession.create({
      data: {
        id,
        tokenHash: hashSupportToken(token),
        staffUserId: request.staff.userId,
        targetUserId: userId,
        workspaceId: command.workspaceId,
        reason: command.reason,
        auditEventId,
        expiresAt,
      },
    });
    return {
      result: { id, workspaceId: command.workspaceId, targetUserId: userId, expiresAt: expiresAt.toISOString() },
      targetId: id,
      changes: { targetUserId: userId, expiresAt: expiresAt.toISOString() },
      once: { token },
    };
  });
}

/** Ending an ended session answers when it ended, so a second click is harmless. */
export async function endSupportSession(
  actions: AdminActions,
  request: AdminActionRequest,
  id: string,
  now: Date = new Date(),
): Promise<AdminEndedSupportSession> {
  return actions.database(request, async (tx) => {
    await tx.supportSession.updateMany({ where: { id, endedAt: null }, data: { endedAt: now } });
    const session = await tx.supportSession.findUnique({ where: { id }, select: { endedAt: true } });
    if (!session?.endedAt) {
      throw new ExpectedDomainFailureError({ code: "not_found", kind: "missing", message: "Support session not found." });
    }
    return { result: { id, endedAt: session.endedAt.toISOString() } };
  });
}

/**
 * The web app's Exit: the staff member who opened the session ends it. The
 * caller has already proven both facts at admission.
 */
export async function exitSupportSession(
  session: { id: string; workspaceId: string },
  staff: { userId: string; email: string; role: StaffRole },
  requestId: string,
  actions: AdminActions = adminActions,
): Promise<AdminEndedSupportSession> {
  return endSupportSession(
    actions,
    {
      staff,
      action: "support_session.end",
      target: { type: "support_session", id: session.id, workspaceId: session.workspaceId },
      input: { id: session.id },
      reason: null,
      idempotencyKey: `exit:${session.id}`,
      requestId,
    },
    session.id,
  );
}

/** Where a support session points, for the admin action that ends one. */
export async function findSupportSession(id: string): Promise<{ workspaceId: string } | null> {
  return database().supportSession.findUnique({ where: { id }, select: { workspaceId: true } });
}

export async function listLiveSupportSessions(query: AdminSupportSessionsListQuery, now: Date = new Date()) {
  const where: Prisma.SupportSessionWhereInput = {
    endedAt: null,
    expiresAt: { gt: now },
    ...(query.workspaceId ? { workspaceId: query.workspaceId } : {}),
    ...(query.userId ? { targetUserId: query.userId } : {}),
  };
  const page = await keysetPage({
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
    type: "date",
    rows: (clause: (column?: string) => KeysetClause) => {
      const keyset = clause();
      return database().supportSession.findMany({
        where: { AND: [where, keyset.where] },
        orderBy: keyset.orderBy,
        take: keyset.take,
        select: {
          id: true,
          workspaceId: true,
          targetUserId: true,
          staffUserId: true,
          reason: true,
          createdAt: true,
          expiresAt: true,
          workspace: { select: { name: true } },
        },
      });
    },
    position: (row) => ({ value: row.createdAt, id: row.id }),
  });
  const userIds = [...new Set(page.items.flatMap((row) => [row.staffUserId, row.targetUserId]))];
  const users = await database().user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, primaryEmail: true },
  });
  const emails = new Map(users.map((user) => [user.id, user.primaryEmail]));
  return {
    nextCursor: page.nextCursor,
    items: page.items.map(
      ({ workspace, createdAt, expiresAt, ...row }): AdminSupportSessionRow => ({
        ...row,
        workspaceName: workspace.name,
        targetEmail: emails.get(row.targetUserId) ?? null,
        staffEmail: emails.get(row.staffUserId) ?? null,
        createdAt: createdAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      }),
    ),
  };
}

export const adminSupportSessions = {
  list: (query: AdminSupportSessionsListQuery) => listLiveSupportSessions(query),
  start: (request: AdminActionRequest, command: AdminStartSupportSessionCommand) =>
    startSupportSession(adminActions, request, command),
  find: findSupportSession,
  end: (request: AdminActionRequest, id: string) => endSupportSession(adminActions, request, id),
};
