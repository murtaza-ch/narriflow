import { getPrismaClient } from "@narriflow/db/client";
import { ADMIN_SEARCH_LIMIT, type AdminSearchResult } from "@narriflow/validators/admin/search";
import type { Prisma } from "@prisma/client";
import { fullName, workspaceSearch } from "./workspaces";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
  return prisma;
}

/** Which users a search can mean. Null when it can only mean a Workspace. */
export function userSearch(q: string): Prisma.UserWhereInput | null {
  if (q.startsWith("cus_") || q.startsWith("sub_")) return null;
  if (UUID.test(q)) return { id: q };
  // A Clerk user id.
  if (q.startsWith("user_")) return { clerkId: q };
  const part = (value: string) => ({ contains: value, mode: "insensitive" as const });
  if (q.includes("@")) return { deletedAt: null, primaryEmail: part(q) };
  // Every word must appear somewhere, so "sam lee" finds Sam Lee.
  return {
    deletedAt: null,
    AND: q.split(/\s+/).map((word) => ({
      OR: [{ firstName: part(word) }, { lastName: part(word) }, { primaryEmail: part(word) }],
    })),
  };
}

/** At most `limit` results, shared evenly unless one side has fewer. */
export function shareResults<User, Workspace>(
  users: readonly User[],
  workspaces: readonly Workspace[],
  limit: number,
): { users: User[]; workspaces: Workspace[] } {
  const share = Math.max(Math.ceil(limit / 2), limit - workspaces.length);
  const taken = users.slice(0, share);
  return { users: taken, workspaces: workspaces.slice(0, limit - taken.length) };
}

export async function searchAdmin(q: string): Promise<{ results: AdminSearchResult[] }> {
  const prisma = database();
  const userWhere = userSearch(q);
  const [users, workspaces] = await Promise.all([
    userWhere
      ? prisma.user.findMany({
          where: userWhere,
          take: ADMIN_SEARCH_LIMIT,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { id: true, primaryEmail: true, firstName: true, lastName: true },
        })
      : [],
    prisma.workspace.findMany({
      where: workspaceSearch(q),
      take: ADMIN_SEARCH_LIMIT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, name: true, pricingTier: true, owner: { select: { primaryEmail: true } } },
    }),
  ]);
  const shared = shareResults(users, workspaces, ADMIN_SEARCH_LIMIT);
  return {
    results: [
      ...shared.users.map((user): AdminSearchResult => ({
        kind: "user",
        id: user.id,
        email: user.primaryEmail,
        name: fullName(user),
      })),
      ...shared.workspaces.map((workspace): AdminSearchResult => ({
        kind: "workspace",
        id: workspace.id,
        name: workspace.name,
        ownerEmail: workspace.owner.primaryEmail,
        tier: workspace.pricingTier,
      })),
    ],
  };
}

export const adminSearch = { search: searchAdmin };
