import { getRequiredPrisma } from "./database";
import { ClerkDirectoryUnavailableError, isClerkNotFound, isClerkUnavailable } from "./clerk";
import { markUserDeletedByClerkId, type ClerkUserDirectory } from "./identity";

/**
 * Restoring the database to a point before an account deletion brings the person back: email, name, avatar, API
 * keys, memberships, grants, tokens. Clerk is the record. A Clerk user that was deleted stays deleted in Clerk
 * whatever the database says, so for every restored User that is not marked deleted this asks Clerk whether the user
 * exists, and repeats the whole identity erasure (`markUserDeletedByClerkId`) for each one Clerk no longer has. The
 * daily pages then close the person's ownerless Workspaces again and remove their Zoom connections and analytics,
 * because every closure selection is "owner User is deleted" or "Workspace is closed".
 */
export interface ClerkDeletionReplayPorts {
  /** Live Users after `after` (by id), at most `take`. */
  listLiveUsers(after: string | null, take: number): Promise<Array<{ id: string; clerkId: string }>>;
  /** True when Clerk has the user, false on a confirmed 404. Throws when Clerk cannot answer. */
  clerkUserExists(clerkId: string): Promise<boolean>;
  markDeleted(clerkId: string): Promise<unknown>;
}

export interface ClerkDeletionReplayResult {
  checked: number;
  /** Clerk IDs Clerk no longer has: erased, or only listed on a dry run. */
  missingFromClerk: string[];
}

export async function replayClerkDeletions(
  ports: ClerkDeletionReplayPorts,
  options: { apply: boolean; pageSize?: number },
): Promise<ClerkDeletionReplayResult> {
  const take = options.pageSize ?? 100;
  const result: ClerkDeletionReplayResult = { checked: 0, missingFromClerk: [] };
  let after: string | null = null;
  for (;;) {
    const users = await ports.listLiveUsers(after, take);
    for (const user of users) {
      result.checked += 1;
      // A Clerk outage stops the replay: an unknown answer is never read as "deleted".
      if (await ports.clerkUserExists(user.clerkId)) continue;
      result.missingFromClerk.push(user.clerkId);
      if (options.apply) await ports.markDeleted(user.clerkId);
    }
    if (users.length < take) return result;
    after = users.at(-1)!.id;
  }
}

/** Production ports: the current database scope and the Clerk Backend API. */
export function clerkDeletionReplayPorts(directory: ClerkUserDirectory): ClerkDeletionReplayPorts {
  return {
    listLiveUsers: (after, take) =>
      getRequiredPrisma().user.findMany({
        where: { deletedAt: null, ...(after ? { id: { gt: after } } : {}) },
        orderBy: { id: "asc" },
        take,
        select: { id: true, clerkId: true },
      }),
    async clerkUserExists(clerkId) {
      try {
        await directory.users.getUser(clerkId);
        return true;
      } catch (error) {
        if (isClerkNotFound(error)) return false;
        if (isClerkUnavailable(error)) throw new ClerkDirectoryUnavailableError(error);
        throw error;
      }
    },
    markDeleted: (clerkId) => markUserDeletedByClerkId(clerkId),
  };
}
