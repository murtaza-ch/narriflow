import { getPrismaClient } from "@narriflow/db/client";
import { STAFF_ROLES, type StaffRole } from "@narriflow/validators/admin/permissions";
import type { AdminStaffListQuery, AdminStaffRow, AdminStaffUpdate } from "@narriflow/validators/admin/staff";
import type { Prisma, PrismaClient } from "@prisma/client";
import { ExpectedDomainFailureError } from "../expected-domain-failure";
import type { AdminActionOutcome } from "./admin-action";
import { fullName } from "./workspaces";

/** Clerk ids that are always Owner, from the API's configuration. */
type Allowlist = ReadonlySet<string>;

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

/**
 * The accounts with a staff record or an allowlisted id. Read from the staff
 * table first: one query over both conditions would scan every user.
 */
export async function readStaffUserIds(
  prisma: PrismaClient,
  allowlist: Allowlist,
  members: Prisma.StaffMemberWhereInput = {},
): Promise<string[]> {
  const [staff, owners] = await Promise.all([
    prisma.staffMember.findMany({ where: members, select: { userId: true } }),
    prisma.user.findMany({ where: { clerkId: { in: [...allowlist] } }, select: { id: true } }),
  ]);
  return [...new Set([...staff.map((member) => member.userId), ...owners.map((owner) => owner.id)])];
}

const ACCOUNT = {
  id: true,
  clerkId: true,
  primaryEmail: true,
  firstName: true,
  lastName: true,
  imageUrl: true,
  lastSignInAt: true,
  deletedAt: true,
  suspendedAt: true,
  staffMember: { select: { role: true, disabledAt: true, createdAt: true, addedByUserId: true } },
} satisfies Prisma.UserSelect;

export type StaffListAccount = Prisma.UserGetPayload<{ select: typeof ACCOUNT }>;

/** One row per person with a staff record or an allowlisted id, resolved as admission resolves them. */
export function staffRows(
  accounts: readonly StaffListAccount[],
  lastActions: ReadonlyMap<string, Date>,
  allowlist: Allowlist,
  query: Pick<AdminStaffListQuery, "q" | "role" | "status" | "sort">,
): AdminStaffRow[] {
  const needle = query.q?.toLowerCase();
  // Only staff add staff, and nobody leaves the table, so the author is one of these accounts.
  const names = new Map(accounts.map((account) => [account.id, fullName(account) ?? account.primaryEmail]));
  const rows = accounts.flatMap((account): AdminStaffRow[] => {
    const allowlisted = allowlist.has(account.clerkId);
    const member = account.staffMember;
    const role = allowlisted ? "owner" : member?.role;
    if (!role || account.deletedAt) return [];
    return [
      {
        userId: account.id,
        email: account.primaryEmail,
        name: fullName(account),
        imageUrl: account.imageUrl,
        role,
        allowlisted,
        status: account.suspendedAt ? "suspended" : !allowlisted && member?.disabledAt ? "disabled" : "active",
        lastSignInAt: account.lastSignInAt?.toISOString() ?? null,
        lastActionAt: lastActions.get(account.id)?.toISOString() ?? null,
        addedAt: member?.createdAt.toISOString() ?? null,
        addedBy: names.get(member?.addedByUserId ?? "") ?? null,
      },
    ];
  });

  const [field, direction] = query.sort.split(":") as ["role" | "createdAt" | "lastSignInAt", "asc" | "desc"];
  const sign = direction === "asc" ? 1 : -1;
  const value = (row: AdminStaffRow) =>
    field === "role" ? String(STAFF_ROLES.indexOf(row.role)) : (field === "createdAt" ? row.addedAt : row.lastSignInAt);

  return rows
    .filter((row) => !query.role || query.role.includes(row.role))
    .filter((row) => !query.status || query.status.includes(row.status))
    .filter((row) => !needle || `${row.userId} ${row.email ?? ""} ${row.name ?? ""}`.toLowerCase().includes(needle))
    .sort((a, b) => {
      const left = value(a);
      const right = value(b);
      // Rows without a value come last in both directions.
      const order = left === null || right === null ? Number(left === null) - Number(right === null) : sign * left.localeCompare(right);
      return order || (a.addedAt ?? "").localeCompare(b.addedAt ?? "") || a.userId.localeCompare(b.userId);
    });
}

/** The team is small, so it is read whole and answered as one page. */
export async function listAdminStaff(query: AdminStaffListQuery, allowlist: Allowlist) {
  const prisma = database();
  const ids = await readStaffUserIds(prisma, allowlist);
  // The log only grows, so each person's latest action is one index lookup.
  const [accounts, actions] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: ACCOUNT }),
    prisma.$queryRaw<Array<{ userId: string; at: Date }>>`
      SELECT staff.id::text AS "userId", latest."startedAt" AS at FROM unnest(${ids}::uuid[]) staff(id)
      CROSS JOIN LATERAL (SELECT "startedAt" FROM "AdminAuditEvent" WHERE "staffUserId" = staff.id ORDER BY "startedAt" DESC LIMIT 1) latest`,
  ]);
  const lastActions = new Map(actions.map((row) => [row.userId, row.at]));
  return { items: staffRows(accounts, lastActions, allowlist, query), nextCursor: null };
}

const refuse = (code: string, message: string) => new ExpectedDomainFailureError({ code, kind: "conflict", message });

/**
 * Staff changes run one at a time, and each rechecks that its author is still
 * an Owner. Nobody can change themselves, so the author always remains: the
 * last Owner cannot be removed, even by two Owners removing each other.
 */
async function lockAsOwner(tx: Prisma.TransactionClient, actorUserId: string, allowlist: Allowlist): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('admin-staff', 0)) IS NULL AS "locked"`;
  const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: ACCOUNT });
  const owner =
    actor !== null &&
    !actor.deletedAt &&
    !actor.suspendedAt &&
    (allowlist.has(actor.clerkId) || (actor.staffMember?.role === "owner" && !actor.staffMember.disabledAt));
  if (!owner) throw refuse("owner_required", "Your owner access has changed. Reload the page.");
}

export async function addStaffMember(
  tx: Prisma.TransactionClient,
  input: { email: string; role: StaffRole },
  actorUserId: string,
  allowlist: Allowlist,
): Promise<AdminActionOutcome<{ userId: string }>> {
  await lockAsOwner(tx, actorUserId, allowlist);
  const account = await tx.user.findFirst({
    where: { primaryEmail: { equals: input.email, mode: "insensitive" }, deletedAt: null },
    select: ACCOUNT,
  });
  if (!account) {
    throw new ExpectedDomainFailureError({
      code: "account_not_found",
      kind: "missing",
      message: "No Narriflow account uses this email. Ask them to sign up first.",
    });
  }
  if (allowlist.has(account.clerkId)) {
    throw refuse("staff_allowlisted", "They are already an Owner through the API configuration.");
  }
  if (account.suspendedAt) throw refuse("account_suspended", "This account is suspended.");
  if (account.staffMember) {
    throw refuse(
      "already_staff",
      account.staffMember.disabledAt
        ? "Their access is disabled. Enable it from the list instead."
        : "They are already on the team.",
    );
  }
  await tx.staffMember.create({ data: { userId: account.id, role: input.role, addedByUserId: actorUserId } });
  return { result: { userId: account.id }, targetId: account.id, changes: { after: { role: input.role } } };
}

export async function updateStaffMember(
  tx: Prisma.TransactionClient,
  targetUserId: string,
  input: Omit<AdminStaffUpdate, "reason">,
  actorUserId: string,
  allowlist: Allowlist,
  now: Date = new Date(),
): Promise<AdminActionOutcome<{ userId: string }>> {
  await lockAsOwner(tx, actorUserId, allowlist);
  if (targetUserId === actorUserId) throw refuse("staff_self_change", "You cannot change your own access.");
  const account = await tx.user.findUnique({ where: { id: targetUserId }, select: ACCOUNT });
  if (account && allowlist.has(account.clerkId)) {
    throw refuse("staff_allowlisted", "Allowlisted Owners are changed in the API configuration.");
  }
  const member = account?.staffMember;
  if (!member) {
    throw new ExpectedDomainFailureError({ code: "not_found", kind: "missing", message: "They are not on the team." });
  }
  const disabled = member.disabledAt !== null;
  if (input.role === member.role) throw refuse("staff_unchanged", "They already have this role.");
  if (input.disabled === disabled) {
    throw refuse("staff_unchanged", disabled ? "Their access is already disabled." : "Their access is already on.");
  }
  await tx.staffMember.update({
    where: { userId: targetUserId },
    data: input.role ? { role: input.role } : { disabledAt: input.disabled ? now : null },
  });
  return {
    result: { userId: targetUserId },
    changes: input.role
      ? { before: { role: member.role }, after: { role: input.role } }
      : { before: { disabled }, after: { disabled: input.disabled } },
  };
}

export const adminStaff = { list: listAdminStaff, add: addStaffMember, update: updateStaffMember };
