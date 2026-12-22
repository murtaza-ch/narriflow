import type { StaffRole } from "@narriflow/validators/admin/permissions";
import type { VerifiedClerkIdentity } from "./clerk";
import { getRequiredPrisma } from "./database";

/**
 * A dashboard user, distinct from signed-in users and Workspace Actor Scope.
 * Workspace roles, token claims, headers and client metadata never confer it;
 * only a `StaffMember` row or the server-side Clerk user id allowlist does.
 */
export interface StaffActor {
  readonly kind: "platform_staff";
  readonly userId: string;
  readonly clerkUserId: string;
  readonly email: string;
  readonly name: string | null;
  readonly imageUrl: string | null;
  readonly role: StaffRole;
}

export type StaffAllowlist = ReadonlySet<string>;

/** Parses `PLATFORM_STAFF_CLERK_USER_IDS`: comma-separated exact Clerk user ids, empty by default. */
export function parseStaffAllowlist(value: string | undefined): StaffAllowlist {
  return new Set(
    (value ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );
}

/** What staff resolution reads about one person. */
export interface StaffAccount {
  id: string;
  primaryEmail: string | null;
  firstName: string | null;
  lastName: string | null;
  imageUrl: string | null;
  deletedAt: Date | null;
  suspendedAt: Date | null;
  staffMember: { role: StaffRole; disabledAt: Date | null } | null;
}

export interface StaffDirectory {
  readAccount(clerkUserId: string): Promise<StaffAccount | null>;
}

export const staffDirectory: StaffDirectory = {
  readAccount: (clerkUserId) =>
    getRequiredPrisma().user.findUnique({
      where: { clerkId: clerkUserId },
      select: {
        id: true,
        primaryEmail: true,
        firstName: true,
        lastName: true,
        imageUrl: true,
        deletedAt: true,
        suspendedAt: true,
        staffMember: { select: { role: true, disabledAt: true } },
      },
    }),
};

/**
 * Read on every admin request, so removing, disabling or suspending a staff
 * member takes effect at once. An allowlisted id is always Owner, so no change
 * made in the dashboard can lock the founder out.
 */
export async function resolveStaffActor(
  identity: VerifiedClerkIdentity,
  options: {
    allowlist: StaffAllowlist;
    directory: StaffDirectory;
    /** Creates the App User of an allowlisted person who has never opened the product. */
    provision(clerkUserId: string): Promise<unknown>;
  },
): Promise<StaffActor | null> {
  // Someone acting as a staff member is never that staff member.
  if (identity.act) return null;
  const { clerkUserId } = identity;
  const allowlisted = options.allowlist.has(clerkUserId);
  let account = await options.directory.readAccount(clerkUserId);
  if (!account && allowlisted) {
    await options.provision(clerkUserId);
    account = await options.directory.readAccount(clerkUserId);
  }
  if (!account || account.deletedAt || account.suspendedAt) return null;
  const member = account.staffMember;
  const role = allowlisted ? "owner" : member && !member.disabledAt ? member.role : null;
  if (!role) return null;
  return {
    kind: "platform_staff",
    userId: account.id,
    clerkUserId,
    email: account.primaryEmail ?? "",
    name: [account.firstName, account.lastName].filter(Boolean).join(" ") || null,
    imageUrl: account.imageUrl,
    role,
  };
}
