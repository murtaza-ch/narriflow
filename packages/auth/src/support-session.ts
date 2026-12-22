import { getRequiredPrisma } from "./database";
import type { AppUser } from "./identity";
import { toWorkspaceActorContext, type WorkspaceActorContext } from "./workspace";

/** What admission reads about one support session, all of it as it is now. */
export interface SupportSessionRecord {
  id: string;
  staffUserId: string;
  expiresAt: Date;
  endedAt: Date | null;
  workspaceStatus: WorkspaceActorContext["status"];
  /** The person being viewed. Null once they are no longer a member. */
  member: { user: AppUser; context: WorkspaceActorContext } | null;
}

export interface SupportSessionDirectory {
  /** `tokenHash` is the SHA-256 of the token: the token itself is never stored. */
  read(tokenHash: string): Promise<SupportSessionRecord | null>;
}

/** Read only: unlike sign-in, it provisions and refreshes nothing. */
export const supportSessionDirectory: SupportSessionDirectory = {
  async read(tokenHash) {
    const prisma = getRequiredPrisma();
    const session = await prisma.supportSession.findUnique({
      where: { tokenHash },
      select: {
        id: true,
        staffUserId: true,
        targetUserId: true,
        workspaceId: true,
        expiresAt: true,
        endedAt: true,
        workspace: {
          select: {
            id: true,
            name: true,
            ownerUserId: true,
            personalOwnerUserId: true,
            status: true,
            pricingTier: true,
          },
        },
      },
    });
    if (!session) return null;
    const membership = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: session.workspaceId, userId: session.targetUserId } },
      select: { role: true, user: true },
    });
    return {
      id: session.id,
      staffUserId: session.staffUserId,
      expiresAt: session.expiresAt,
      endedAt: session.endedAt,
      workspaceStatus: session.workspace.status,
      member: membership
        ? {
            user: membership.user,
            context: toWorkspaceActorContext({
              userId: session.targetUserId,
              role: membership.role,
              workspace: session.workspace,
            }),
          }
        : null,
    };
  },
};
