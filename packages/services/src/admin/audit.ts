/** Reads of the audit log. Rows are written by `admin-action.ts` only. */
import { getPrismaClient } from "@narriflow/db/client";
import {
  ADMIN_TARGET_TYPES,
  type AdminAuditDetail,
  type AdminAuditFacets,
  type AdminAuditListQuery,
  type AdminAuditListRow,
  type AdminTargetType,
} from "@narriflow/validators/admin/audit";
import { adminDateBounds } from "@narriflow/validators/admin/list";
import type { Prisma } from "@prisma/client";
import { ADMIN_ACTION_ABANDONED_AFTER_MS } from "./admin-action";
import { keysetPage } from "./keyset";
import { readStaffUserIds } from "./staff";
import { fullName } from "./workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

export function auditSearch(q: string): Prisma.AdminAuditEventWhereInput {
  const exact = [{ targetId: q }, { requestId: q }, { idempotencyKey: q }];
  if (UUID.test(q)) return { OR: [{ id: q }, { workspaceId: q }, { staffUserId: q }, ...exact] };
  const part = { contains: q, mode: "insensitive" as const };
  return { OR: [...exact, { action: part }, { staffEmail: part }, { reason: part }] };
}

export function auditFilters(query: AdminAuditListQuery, now: Date): Prisma.AdminAuditEventWhereInput[] {
  const { q, status, targetType, action, staffUserId, workspaceId, started } = query;
  // A `started` row younger than this is still running; its outcome is not unknown yet.
  const abandonedBefore = new Date(now.getTime() - ADMIN_ACTION_ABANDONED_AFTER_MS);
  return [
    ...(q ? [auditSearch(q)] : []),
    ...(status
      ? [
          {
            OR: status.map((value) =>
              value === "started" ? { status: value, startedAt: { lte: abandonedBefore } } : { status: value },
            ),
          },
        ]
      : []),
    ...(targetType ? [{ targetType: { in: targetType } }] : []),
    ...(action ? [{ action: { in: action } }] : []),
    ...(staffUserId ? [{ staffUserId: { in: staffUserId } }] : []),
    ...(workspaceId ? [{ workspaceId: { in: workspaceId } }] : []),
    ...(started ? [{ startedAt: adminDateBounds(started, now) }] : []),
  ];
}

const ROW = {
  id: true,
  startedAt: true,
  finishedAt: true,
  staffUserId: true,
  staffEmail: true,
  staffRole: true,
  action: true,
  targetType: true,
  targetId: true,
  workspaceId: true,
  reason: true,
  status: true,
  errorCode: true,
  requestId: true,
} satisfies Prisma.AdminAuditEventSelect;

type Row = Prisma.AdminAuditEventGetPayload<{ select: typeof ROW }>;

function targetType(value: string): AdminTargetType {
  return ADMIN_TARGET_TYPES.find((type) => type === value) ?? "job";
}

type Names = ReadonlyMap<string, string>;

function toRow(row: Row, names: Names): AdminAuditListRow {
  return {
    ...row,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    targetType: targetType(row.targetType),
    staffName: names.get(row.staffUserId) ?? null,
    targetName: names.get(row.targetId) ?? null,
    workspaceName: row.workspaceId ? (names.get(row.workspaceId) ?? null) : null,
  };
}

/** A log row keeps IDs, so a page's people, Workspaces and announcements are named in one read each. */
async function readNames(rows: readonly Row[]): Promise<Names> {
  const targets = (...types: AdminTargetType[]) =>
    rows.flatMap((row) => (types.some((type) => type === row.targetType) && UUID.test(row.targetId) ? [row.targetId] : []));
  const unique = (ids: Array<string | null>) => [...new Set(ids.filter((id): id is string => id !== null))];
  const people = unique([...rows.map((row) => row.staffUserId), ...targets("user", "staff")]);
  const workspaces = unique([...rows.map((row) => row.workspaceId), ...targets("workspace")]);
  const announcements = unique(targets("announcement"));
  const db = database();
  const [users, spaces, notices] = await Promise.all([
    people.length === 0
      ? []
      : db.user.findMany({
          where: { id: { in: people } },
          select: { id: true, primaryEmail: true, firstName: true, lastName: true },
        }),
    workspaces.length === 0
      ? []
      : db.workspace.findMany({ where: { id: { in: workspaces } }, select: { id: true, name: true } }),
    announcements.length === 0
      ? []
      : db.announcement.findMany({ where: { id: { in: announcements } }, select: { id: true, title: true } }),
  ]);
  return new Map([
    ...users.flatMap((user): Array<[string, string]> => {
      const name = fullName(user) ?? user.primaryEmail;
      return name ? [[user.id, name]] : [];
    }),
    ...spaces.map((space): [string, string] => [space.id, space.name]),
    ...notices.map((notice): [string, string] => [notice.id, notice.title]),
  ]);
}

export async function listAdminAudit(query: AdminAuditListQuery, now: Date = new Date()) {
  const filters = auditFilters(query, now);
  const page = await keysetPage({
    sort: query.sort,
    cursor: query.cursor,
    limit: query.limit,
    type: "date",
    rows: (clause) => {
      const { where, orderBy, take } = clause();
      return database().adminAuditEvent.findMany({ where: { AND: [...filters, where] }, orderBy, take, select: ROW });
    },
    position: (row) => ({ value: row.startedAt, id: row.id }),
  });
  const names = await readNames(page.items);
  return { nextCursor: page.nextCursor, items: page.items.map((row) => toRow(row, names)) };
}

const stored = (value: Prisma.JsonValue) => (value === null ? null : JSON.stringify(value, null, 2));

export async function readAdminAuditEvent(id: string): Promise<AdminAuditDetail | null> {
  const row = await database().adminAuditEvent.findUnique({
    where: { id },
    select: { ...ROW, idempotencyKey: true, inputHash: true, changes: true, result: true },
  });
  if (!row) return null;
  const { idempotencyKey, inputHash, changes, result, ...summary } = row;
  return {
    ...toRow(summary, await readNames([summary])),
    idempotencyKey,
    inputHash,
    changes: stored(changes),
    result: stored(result),
  };
}

/**
 * The filter choices, without reading the log, which only grows. `actions` are
 * the ones routes declare; staff are the team and the allowlisted Clerk IDs.
 */
export async function readAdminAuditFacets(
  actions: readonly string[],
  allowlist: ReadonlySet<string>,
): Promise<AdminAuditFacets> {
  const staff = await database().user.findMany({
    where: { id: { in: await readStaffUserIds(database(), allowlist) } },
    orderBy: [{ primaryEmail: "asc" }, { id: "asc" }],
    select: { id: true, primaryEmail: true, firstName: true, lastName: true },
  });
  return {
    actions: [...actions],
    staff: staff.map((user) => ({ userId: user.id, name: fullName(user) ?? user.primaryEmail ?? user.id })),
  };
}

export const adminAudit = { list: listAdminAudit, read: readAdminAuditEvent, facets: readAdminAuditFacets };
