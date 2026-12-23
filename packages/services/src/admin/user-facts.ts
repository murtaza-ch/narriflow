/** How staff reads find a person and read the state of their account. */
import type { AdminUserStatus } from "@narriflow/validators/admin/users";
import { UUID_PATTERN } from "@narriflow/validators/identifiers";
import type { Prisma } from "@prisma/client";

/** An ID, a Clerk ID, part of an address, or parts of a name and address. */
export function userSearch(q: string): Prisma.UserWhereInput {
  if (UUID_PATTERN.test(q)) return { id: q };
  if (q.startsWith("user_")) return { clerkId: q };
  const contains = (value: string) => ({ contains: value, mode: "insensitive" as const });
  if (q.includes("@")) return { primaryEmail: contains(q) };
  return {
    AND: q.split(/\s+/).map((word) => ({
      OR: [{ firstName: contains(word) }, { lastName: contains(word) }, { primaryEmail: contains(word) }],
    })),
  };
}

export const USER_STATUS_WHERE: Record<AdminUserStatus, Prisma.UserWhereInput> = {
  active: { deletedAt: null, suspendedAt: null },
  suspended: { deletedAt: null, suspendedAt: { not: null } },
  deleted: { deletedAt: { not: null } },
};

export function userStatus(user: { deletedAt: Date | null; suspendedAt: Date | null }): AdminUserStatus {
  return user.deletedAt ? "deleted" : user.suspendedAt ? "suspended" : "active";
}

export function fullName(user: { firstName: string | null; lastName: string | null }): string | null {
  return [user.firstName, user.lastName].filter(Boolean).join(" ") || null;
}
