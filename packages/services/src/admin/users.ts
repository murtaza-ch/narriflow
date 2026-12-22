import { getPrismaClient } from "@narriflow/db/client";
import { adminDateBounds, type AdminPage } from "@narriflow/validators/admin/list";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import type {
  AdminUserActivityEntry,
  AdminUserActivityQuery,
  AdminUserApiKey,
  AdminUserApiKeysQuery,
  AdminUserDetail,
  AdminUserRow,
  AdminUserSession,
  AdminUserSessions,
  AdminUsersListQuery,
  AdminUserWorkspace,
  AdminUserWorkspacesQuery,
} from "@narriflow/validators/admin/users";
import type { Prisma } from "@prisma/client";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import type { AdminActionRequest } from "./admin-action";
import type { AdminActions } from "./admin-action-runtime";
import { type KeysetClause, keysetPage } from "./keyset";
import { readStaffUserIds } from "./staff";
import { USER_STATUS_WHERE, userSearch, userStatus } from "./user-facts";
import { fullName, mergeActivity } from "./workspaces";

export { userSearch, userStatus };

/** Clerk user IDs that are always staff Owners. */
type StaffAllowlist = ReadonlySet<string>;

/** The accounts at the sign-in provider. Implemented over the Clerk Backend API. */
export interface UserSessionDirectory {
  /** Null when the provider has no such user. */
  read(clerkUserId: string): Promise<{ banned: boolean; sessions: AdminUserSession[] } | null>;
  /** Ends every live session and returns how many. */
  revokeAll(clerkUserId: string): Promise<number>;
}

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

/** `taggedIds` carry one of the filtered tags; `staffIds` have a live staff role. */
export function userFilters(
  query: AdminUsersListQuery,
  context: { staffIds: string[]; taggedIds: string[]; now: Date },
): Prisma.UserWhereInput[] {
  const staff: Prisma.UserWhereInput = { id: { in: context.staffIds }, deletedAt: null, suspendedAt: null };
  return [
    ...(query.q ? [userSearch(query.q)] : []),
    ...(query.status ? [{ OR: query.status.map((status) => USER_STATUS_WHERE[status]) }] : []),
    ...(query.verified === undefined ? [] : [{ emailVerifiedAt: query.verified ? { not: null } : null }]),
    ...(query.staff === undefined ? [] : [query.staff ? staff : { NOT: staff }]),
    ...(query.tag ? [{ id: { in: context.taggedIds } }] : []),
    ...(query.created ? [{ createdAt: adminDateBounds(query.created, context.now) }] : []),
  ];
}

export function userWorkspaceFilters(
  userId: string,
  query: AdminUserWorkspacesQuery,
): Prisma.WorkspaceMemberWhereInput[] {
  return [
    { userId },
    ...(query.q ? [{ workspace: { name: { contains: query.q, mode: "insensitive" as const } } }] : []),
    ...(query.role ? [{ role: { in: query.role } }] : []),
    ...(query.status ? [{ workspace: { status: { in: query.status } } }] : []),
  ];
}

/** The role staff admission would give this person now. */
export function userStaffRole(
  user: {
    clerkId: string;
    deletedAt: Date | null;
    suspendedAt: Date | null;
    staffMember: { role: StaffRole; disabledAt: Date | null } | null;
  },
  allowlist: StaffAllowlist,
): StaffRole | null {
  if (user.deletedAt || user.suspendedAt) return null;
  if (allowlist.has(user.clerkId)) return "owner";
  return user.staffMember && !user.staffMember.disabledAt ? user.staffMember.role : null;
}

const ROW = {
  id: true,
  clerkId: true,
  primaryEmail: true,
  firstName: true,
  lastName: true,
  imageUrl: true,
  deletedAt: true,
  suspendedAt: true,
  lastSignInAt: true,
  createdAt: true,
  staffMember: { select: { role: true, disabledAt: true } },
} satisfies Prisma.UserSelect;

type UserRecord = Prisma.UserGetPayload<{ select: typeof ROW }>;

function summary(user: UserRecord, allowlist: StaffAllowlist) {
  return {
    id: user.id,
    clerkId: user.clerkId,
    email: user.primaryEmail,
    name: fullName(user),
    imageUrl: user.imageUrl,
    status: userStatus(user),
    staffRole: userStaffRole(user, allowlist),
    lastSignInAt: user.lastSignInAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}

export interface AdminUsersOptions {
  allowlist: StaffAllowlist;
  sessions: UserSessionDirectory;
  actions: Pick<AdminActions, "provider">;
  database?: typeof database;
}

/** Accounts, their Workspaces and sign-ins. Never a social token, key hash or customer content. */
export function createAdminUsers(options: AdminUsersOptions) {
  const db = options.database ?? database;
  const { allowlist, sessions, actions } = options;

  async function clerkIdOf(userId: string): Promise<string | null> {
    const user = await db().user.findUnique({ where: { id: userId }, select: { clerkId: true } });
    return user?.clerkId ?? null;
  }

  return {
    async list(query: AdminUsersListQuery, now: Date = new Date()) {
      const tagged = query.tag
        ? await db().staffTag.findMany({
            where: { targetType: "user", label: { in: query.tag } },
            select: { targetId: true },
            distinct: ["targetId"],
          })
        : [];
      const staffIds = query.staff === undefined ? [] : await readStaffUserIds(db(), allowlist, { disabledAt: null });
      const filters = userFilters(query, { staffIds, taggedIds: tagged.map((tag) => tag.targetId), now });
      const field = query.sort.slice(0, query.sort.indexOf(":")) as "createdAt" | "lastSignInAt" | "primaryEmail";
      const page = await keysetPage({
        sort: query.sort,
        cursor: query.cursor,
        limit: query.limit,
        type: field === "primaryEmail" ? "string" : "date",
        nullable: field !== "createdAt",
        rows: (clause) => {
          const { where, orderBy, take } = clause();
          return db().user.findMany({
            where: { AND: [...filters, where] },
            orderBy,
            take,
            select: { ...ROW, _count: { select: { workspaceMemberships: true } } },
          });
        },
        position: (row) => ({ value: row[field], id: row.id }),
      });
      const tags = await db().staffTag.findMany({
        where: { targetType: "user", targetId: { in: page.items.map((row) => row.id) } },
        orderBy: { label: "asc" },
        select: { targetId: true, label: true },
      });
      return {
        nextCursor: page.nextCursor,
        items: page.items.map(
          (row): AdminUserRow => ({
            ...summary(row, allowlist),
            workspaces: row._count.workspaceMemberships,
            tags: tags.filter((tag) => tag.targetId === row.id).map((tag) => tag.label),
          }),
        ),
      };
    },

    async read(userId: string): Promise<AdminUserDetail | null> {
      const user = await db().user.findUnique({
        where: { id: userId },
        select: {
          ...ROW,
          emailVerifiedAt: true,
          suspensionReason: true,
          authIdentities: { select: { provider: true }, orderBy: { linkedAt: "asc" } },
        },
      });
      if (!user) return null;
      const tags = await db().staffTag.findMany({
        where: { targetType: "user", targetId: userId },
        orderBy: { label: "asc" },
        select: { label: true },
      });
      return {
        ...summary(user, allowlist),
        tags: tags.map((tag) => tag.label),
        emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
        providers: [...new Set(user.authIdentities.map((identity) => identity.provider))],
        suspendedAt: user.suspendedAt?.toISOString() ?? null,
        suspensionReason: user.suspensionReason,
        deletedAt: user.deletedAt?.toISOString() ?? null,
      };
    },

    async workspaces(userId: string, query: AdminUserWorkspacesQuery): Promise<AdminPage<AdminUserWorkspace> | null> {
      const filters = userWorkspaceFilters(userId, query);
      const [user, page] = await Promise.all([
        db().user.findUnique({ where: { id: userId }, select: { id: true } }),
        keysetPage({
          sort: query.sort,
          cursor: query.cursor,
          limit: query.limit,
          type: "date",
          rows: (clause) => {
            const { where, orderBy, take } = clause();
            return db().workspaceMember.findMany({
              where: { AND: [...filters, where] },
              orderBy,
              take,
              select: {
                id: true,
                role: true,
                joinedAt: true,
                workspace: {
                  select: { id: true, name: true, personalOwnerUserId: true, pricingTier: true, status: true },
                },
              },
            });
          },
          position: (row) => ({ value: row.joinedAt, id: row.id }),
        }),
      ]);
      if (!user) return null;
      return {
        nextCursor: page.nextCursor,
        items: page.items.map(({ role, joinedAt, workspace }) => ({
          id: workspace.id,
          name: workspace.name,
          isPersonal: workspace.personalOwnerUserId !== null,
          tier: workspace.pricingTier,
          status: workspace.status,
          role,
          joinedAt: joinedAt.toISOString(),
        })),
      };
    },

    async apiKeys(userId: string, query: AdminUserApiKeysQuery): Promise<AdminPage<AdminUserApiKey> | null> {
      const filters: Prisma.ApiKeyWhereInput[] = [
        { userId },
        ...(query.active === undefined ? [] : [{ revokedAt: query.active ? null : { not: null } }]),
      ];
      const [user, page] = await Promise.all([
        db().user.findUnique({ where: { id: userId }, select: { id: true } }),
        keysetPage({
          sort: query.sort,
          cursor: query.cursor,
          limit: query.limit,
          type: "date",
          rows: (clause) => {
            const { where, orderBy, take } = clause();
            return db().apiKey.findMany({
              where: { AND: [...filters, where] },
              orderBy,
              take,
              select: { id: true, name: true, prefix: true, scopes: true, lastUsedAt: true, revokedAt: true, createdAt: true },
            });
          },
          position: (row) => ({ value: row.createdAt, id: row.id }),
        }),
      ]);
      if (!user) return null;
      return {
        nextCursor: page.nextCursor,
        items: page.items.map((key) => ({
          ...key,
          lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
          revokedAt: key.revokedAt?.toISOString() ?? null,
          createdAt: key.createdAt.toISOString(),
        })),
      };
    },

    /** A provider that does not answer is reported, so the rest of the page still works. */
    async sessions(userId: string): Promise<AdminUserSessions | null> {
      const clerkUserId = await clerkIdOf(userId);
      if (!clerkUserId) return null;
      try {
        const account = await sessions.read(clerkUserId);
        return { available: true, banned: account?.banned ?? false, sessions: account?.sessions ?? [] };
      } catch (error) {
        console.warn(
          JSON.stringify({
            level: "warn",
            message: "admin_user_sessions_unavailable",
            userId,
            error: error instanceof Error ? error.name : "unknown",
          }),
        );
        return { available: false };
      }
    },

    revokeSessions(userId: string, request: AdminActionRequest) {
      // Ending a session twice is harmless, so a retried action needs no provider key.
      return actions.provider(request, async () => {
        const clerkUserId = await clerkIdOf(userId);
        if (!clerkUserId) {
          throw new ExpectedDomainFailureError({
            code: "not_found",
            kind: "missing",
            message: "This user was not found.",
          });
        }
        const revoked = await sessions.revokeAll(clerkUserId);
        return { result: { revoked }, changes: { sessionsRevoked: revoked } };
      });
    },

    async activity(userId: string, query: AdminUserActivityQuery) {
      const user = await db().user.findUnique({ where: { id: userId }, select: { id: true } });
      if (!user) return null;
      const shows = (kind: AdminUserActivityEntry["kind"]) => !query.kind || query.kind.includes(kind);
      type Unnamed = AdminUserActivityEntry extends infer Entry
        ? Entry extends AdminUserActivityEntry
          ? Omit<Entry, "workspaceName">
          : never
        : never;
      type Timed = { at: Date; id: string; entry: Unnamed };
      const timed = (at: Date, entry: Unnamed): Timed => ({ at, id: entry.id, entry });

      const audit = async ({ where, orderBy, take }: KeysetClause): Promise<Timed[]> => {
        const rows = await db().adminAuditEvent.findMany({
          where: { AND: [{ targetType: "user", targetId: userId }, where] },
          orderBy,
          take,
          select: { id: true, startedAt: true, action: true, staffEmail: true, status: true, reason: true },
        });
        return rows.map(({ startedAt, ...row }) =>
          timed(startedAt, { kind: "audit", at: startedAt.toISOString(), ...row }),
        );
      };
      const supportSessions = async ({ where, orderBy, take }: KeysetClause): Promise<Timed[]> => {
        const rows = await db().supportSession.findMany({
          where: { AND: [{ targetUserId: userId }, where] },
          orderBy,
          take,
          select: {
            id: true,
            createdAt: true,
            staffUserId: true,
            workspaceId: true,
            reason: true,
            expiresAt: true,
            endedAt: true,
          },
        });
        const staff = await db().user.findMany({
          where: { id: { in: rows.map((row) => row.staffUserId) } },
          select: { id: true, primaryEmail: true },
        });
        return rows.map((row) =>
          timed(row.createdAt, {
            kind: "support_session",
            id: row.id,
            at: row.createdAt.toISOString(),
            staffEmail: staff.find((member) => member.id === row.staffUserId)?.primaryEmail ?? null,
            workspaceId: row.workspaceId,
            reason: row.reason,
            expiresAt: row.expiresAt.toISOString(),
            endedAt: row.endedAt?.toISOString() ?? null,
          }),
        );
      };
      const usage = async ({ where, orderBy, take }: KeysetClause): Promise<Timed[]> => {
        const rows = await db().processingUsageReservation.findMany({
          where: { AND: [{ actorUserId: userId }, where] },
          orderBy,
          take,
          select: {
            id: true,
            createdAt: true,
            workspaceId: true,
            projectId: true,
            intakeKind: true,
            state: true,
            reservedSeconds: true,
            settledSeconds: true,
          },
        });
        return rows.map(({ createdAt, reservedSeconds, settledSeconds, ...row }) =>
          timed(createdAt, {
            kind: "usage",
            at: createdAt.toISOString(),
            // A released reservation cost nothing; a refunded one shows what it had cost.
            credits: row.state === "released" ? 0 : Math.floor((settledSeconds ?? reservedSeconds) / 60),
            ...row,
          }),
        );
      };
      const events = async ({ where, orderBy, take }: KeysetClause): Promise<Timed[]> => {
        const rows = await db().programAnalyticsEvent.findMany({
          where: { AND: [{ actorUserId: userId }, where] },
          orderBy,
          take,
          select: { id: true, createdAt: true, workspaceId: true, type: true },
        });
        return rows.map(({ createdAt, ...row }) =>
          timed(createdAt, { kind: "event", at: createdAt.toISOString(), ...row }),
        );
      };

      const direction = query.sort.endsWith(":asc") ? "asc" : "desc";
      const page = await keysetPage<Timed>({
        sort: query.sort,
        cursor: query.cursor,
        limit: query.limit,
        type: "date",
        rows: async (clause) => {
          const reads = await Promise.all([
            shows("audit") ? audit(clause("startedAt")) : [],
            shows("support_session") ? supportSessions(clause("createdAt")) : [],
            shows("usage") ? usage(clause("createdAt")) : [],
            shows("event") ? events(clause("createdAt")) : [],
          ]);
          return mergeActivity(reads.flat(), direction, query.limit + 1);
        },
        position: (row) => ({ value: row.at, id: row.id }),
      });
      const workspaceIds = page.items.flatMap(({ entry }) => ("workspaceId" in entry ? [entry.workspaceId] : []));
      const workspaces = await db().workspace.findMany({
        where: { id: { in: [...new Set(workspaceIds)] } },
        select: { id: true, name: true },
      });
      const names = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
      return {
        nextCursor: page.nextCursor,
        items: page.items.map(({ entry }): AdminUserActivityEntry =>
          "workspaceId" in entry ? { ...entry, workspaceName: names.get(entry.workspaceId) ?? null } : entry,
        ),
      };
    },
  };
}

export type AdminUsers = ReturnType<typeof createAdminUsers>;
