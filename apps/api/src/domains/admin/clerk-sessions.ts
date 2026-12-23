import type { createServerClerkClient } from "@narriflow/auth";
import type { UserSessionDirectory } from "@narriflow/services/admin/users";

type ClerkClient = ReturnType<typeof createServerClerkClient>;

/** The part of the Clerk Backend API this uses. */
export interface ClerkSessionsClient {
  sessions: Pick<ClerkClient["sessions"], "getSessionList" | "revokeSession">;
  users: Pick<ClerkClient["users"], "getUser">;
}

const PAGE_SIZE = 100;
/** Statuses in which a session still grants access, or can still come to. */
const LIVE = ["active", "pending"] as const;

export function clerkSessionDirectory(clerk: () => ClerkSessionsClient): UserSessionDirectory {
  async function liveSessions(userId: string) {
    const found = [];
    for (const status of LIVE) {
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const { data } = await clerk().sessions.getSessionList({ userId, status, limit: PAGE_SIZE, offset });
        found.push(...data);
        if (data.length < PAGE_SIZE) break;
      }
    }
    return found;
  }

  return {
    async read(userId) {
      let banned: boolean;
      try {
        banned = (await clerk().users.getUser(userId)).banned;
      } catch (error) {
        if ((error as { status?: unknown }).status === 404) return null;
        throw error;
      }
      const sessions = await liveSessions(userId);
      return {
        banned,
        sessions: sessions
          .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
          .map((session) => {
            const activity = session.latestActivity;
            const join = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(" ") || null;
            return {
              id: session.id,
              status: session.status,
              browser: join(activity?.browserName, activity?.browserVersion),
              device: activity?.deviceType ?? null,
              ipAddress: activity?.ipAddress ?? null,
              location: [activity?.city, activity?.country].filter(Boolean).join(", ") || null,
              createdAt: new Date(session.createdAt).toISOString(),
              lastActiveAt: new Date(session.lastActiveAt).toISOString(),
              expiresAt: new Date(session.expireAt).toISOString(),
            };
          }),
      };
    },

    async revokeAll(userId) {
      // Listed in full first: revoking while paging would shift sessions past the offset.
      const sessions = await liveSessions(userId);
      let failure: unknown;
      for (const session of sessions) {
        try {
          await clerk().sessions.revokeSession(session.id);
        } catch (error) {
          failure = error;
        }
      }
      // One that ended on its own refuses the call. Only a session still live is a failure.
      if (failure && (await liveSessions(userId)).length > 0) throw failure;
      return sessions.length;
    },
  };
}
