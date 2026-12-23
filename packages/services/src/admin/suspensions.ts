import { getPrismaClient } from "@narriflow/db/client";
import { resolvePricingTier } from "@narriflow/validators";
import type { AdminSuspensionCommand, AdminUserSuspendCommand } from "@narriflow/validators/admin/suspensions";
import type { Prisma, PrismaClient } from "@prisma/client";
import { readExecutionAdmission } from "../execution-admission";
import type { ExecutionDispatchRecord } from "../execution-dispatch";
import { ExpectedDomainFailureError, type ExpectedDomainFailureKind } from "../expected-domain-failure";
import { lockWorkspaceUsage, PROCESSING_USAGE_TRANSACTION } from "../processing-usage";
import { appendProgressRevocation, deliverProgressAfterCommit } from "../progress-outbox";
import { projectWorkspaceAccessStatus } from "../workspace-billing.service";
import type { AdminActionRequest } from "./admin-action";
import type { AdminActions } from "./admin-action-runtime";

/** The sign-in provider's ban, which ends a person's sessions. Both calls are safe to repeat. */
export interface SignInBanPort {
  ban(clerkUserId: string): Promise<void>;
  unban(clerkUserId: string): Promise<void>;
}

/** A pending Workspace cannot do anything yet, and a closed one never will. */
const SUSPENDABLE = ["active", "restricted"] as const;

const WORKSPACE = {
  id: true,
  status: true,
  suspendedAt: true,
  pricingTier: true,
  owner: { select: { clerkId: true, staffMember: { select: { disabledAt: true } } } },
  members: { where: { role: { not: "owner" } }, select: { id: true }, take: 1 },
} satisfies Prisma.WorkspaceSelect;

type SuspensionWorkspace = Prisma.WorkspaceGetPayload<{ select: typeof WORKSPACE }>;
type Tx = Prisma.TransactionClient;

function refuse(code: string, message: string, kind: ExpectedDomainFailureKind = "conflict") {
  return new ExpectedDomainFailureError({ code, kind, message });
}

export function createAdminSuspensions(options: {
  actions: AdminActions;
  signIn: SignInBanPort;
  /** Clerk user IDs that are always staff Owners. */
  allowlist: ReadonlySet<string>;
  database?: () => PrismaClient;
  revoke?: typeof appendProgressRevocation;
  now?: () => Date;
}) {
  const { actions, signIn, allowlist, revoke = appendProgressRevocation, now = () => new Date() } = options;
  const database =
    options.database ??
    (() => {
      const prisma = getPrismaClient();
      if (!prisma) throw new Error("DATABASE_URL is required for the admin dashboard");
      return prisma;
    });

  /** A suspension must never lock out the people who can lift it. */
  const isStaff = (user: SuspensionWorkspace["owner"]) =>
    allowlist.has(user.clerkId) || user.staffMember?.disabledAt === null;

  /** The Workspace as it is now. The caller's transaction holds its usage lock, as both billing commits do. */
  async function lockedWorkspace(tx: Tx, workspaceId: string) {
    await tx.$queryRaw`SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId}::uuid FOR UPDATE`;
    return tx.workspace.findUnique({ where: { id: workspaceId }, select: WORKSPACE });
  }

  function project(workspace: SuspensionWorkspace, suspendedAt: Date | null) {
    return projectWorkspaceAccessStatus({
      tier: resolvePricingTier(workspace.pricingTier),
      hasNonOwnerMembers: workspace.members.length > 0,
      // Only an active or restricted Workspace is ever suspended, and billing never makes one pending again.
      awaitingFirstPayment: false,
      suspendedAt,
      currentStatus: workspace.status,
    });
  }

  async function suspend(tx: Tx, workspace: SuspensionWorkspace, reason: string) {
    const suspendedAt = now();
    const status = project(workspace, suspendedAt);
    await tx.workspace.update({
      where: { id: workspace.id },
      data: { status, suspendedAt, suspensionReason: reason },
    });
    const revocation = await revoke(tx, { workspaceId: workspace.id, error: "workspace_restricted" });
    return { status, revocation };
  }

  async function findUser(tx: Pick<Tx, "user">, userId: string) {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: {
        clerkId: true,
        deletedAt: true,
        suspendedAt: true,
        staffMember: { select: { disabledAt: true } },
      },
    });
    if (!user) throw refuse("user_not_found", "That user does not exist.", "missing");
    if (user.deletedAt) throw refuse("user_deleted", "This user has been deleted.");
    return user;
  }

  /**
   * Tells Clerk what the database says, and again if that changed meanwhile: a
   * suspend and an unsuspend that overlap must not leave an active person
   * banned. `told` is what Clerk was last told, when the caller already told it.
   * Resolves to whether the person is banned.
   */
  async function matchSignInBan(userId: string, clerkId: string, told?: boolean) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const user = await database().user.findUnique({ where: { id: userId }, select: { suspendedAt: true } });
      const suspended = Boolean(user?.suspendedAt);
      if (suspended === told) return suspended;
      await (suspended ? signIn.ban(clerkId) : signIn.unban(clerkId));
      told = suspended;
    }
    throw new Error("The suspension kept changing while Clerk was updated");
  }

  return {
    async suspendWorkspace(workspaceId: string, command: AdminSuspensionCommand, request: AdminActionRequest) {
      const revocations: ExecutionDispatchRecord[] = [];
      const result = await actions.database(request, async (tx) => {
        await readExecutionAdmission(tx);
        await lockWorkspaceUsage(tx, workspaceId);
        const workspace = await lockedWorkspace(tx, workspaceId);
        if (!workspace) throw refuse("workspace_not_found", "That Workspace does not exist.", "missing");
        if (workspace.suspendedAt) throw refuse("workspace_already_suspended", "This Workspace is already suspended.");
        if (!(SUSPENDABLE as readonly string[]).includes(workspace.status)) {
          throw refuse("workspace_not_suspendable", "Only an active or restricted Workspace can be suspended.");
        }
        if (isStaff(workspace.owner)) {
          throw refuse("workspace_staff_owned", "Its owner is staff. An Owner must remove their staff role first.");
        }
        const { status, revocation } = await suspend(tx, workspace, command.reason);
        revocations.push(revocation);
        return {
          result: { workspaceId, status },
          changes: { status: { before: workspace.status, after: status } },
        };
      });
      await deliverProgressAfterCommit(database(), revocations);
      return result;
    },

    /** Projects from the plan and members of this moment, never from the status before the suspension. */
    unsuspendWorkspace(workspaceId: string, _command: AdminSuspensionCommand, request: AdminActionRequest) {
      return actions.database(request, async (tx) => {
        await readExecutionAdmission(tx);
        await lockWorkspaceUsage(tx, workspaceId);
        const workspace = await lockedWorkspace(tx, workspaceId);
        if (!workspace) throw refuse("workspace_not_found", "That Workspace does not exist.", "missing");
        if (!workspace.suspendedAt) throw refuse("workspace_not_suspended", "This Workspace is not suspended.");
        if (workspace.status === "closed") throw refuse("workspace_closed", "This Workspace is closed.");
        const status = project(workspace, null);
        await tx.workspace.update({
          where: { id: workspaceId },
          data: { status, suspendedAt: null, suspensionReason: null },
        });
        return {
          result: { workspaceId, status },
          changes: { status: { before: workspace.status, after: status } },
        };
      });
    },

    /**
     * Narriflow refuses the person from the commit on, so a failed ban leaves
     * them blocked here. Running it again keeps the first suspension and retries.
     */
    suspendUser(userId: string, command: AdminUserSuspendCommand, request: AdminActionRequest) {
      return actions.provider(request, async (auditEventId) => {
        const revocations: ExecutionDispatchRecord[] = [];
        const committed = await database().$transaction(async (tx) => {
          await readExecutionAdmission(tx);
          // The User row, then usage locks, then Workspace rows: the order work admitted for a person takes them.
          await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid FOR NO KEY UPDATE`;
          const user = await findUser(tx, userId);
          if (userId === request.staff.userId) throw refuse("cannot_suspend_yourself", "You cannot suspend yourself.");
          if (isStaff(user)) {
            throw refuse("user_is_staff", "This person is staff. An Owner must remove their staff role first.");
          }
          const owned = command.includeOwnedWorkspaces
            ? await tx.workspace.findMany({
                where: { ownerUserId: userId, suspendedAt: null, status: { in: [...SUSPENDABLE] } },
                select: { id: true },
                orderBy: { id: "asc" },
              })
            : [];
          // Every Workspace usage lock before any Workspace row lock, in one order.
          for (const { id } of owned) await lockWorkspaceUsage(tx, id);
          if (!user.suspendedAt) {
            await tx.user.update({
              where: { id: userId },
              data: { suspendedAt: now(), suspensionReason: command.reason },
            });
          }
          const memberships = await tx.workspaceMember.findMany({
            where: { userId },
            select: { workspaceId: true },
          });
          for (const { workspaceId } of memberships) {
            revocations.push(
              await revoke(tx, { workspaceId, actorUserId: userId, error: "workspace_membership_required" }),
            );
          }
          const suspendedWorkspaceIds: string[] = [];
          for (const { id } of owned) {
            const workspace = await lockedWorkspace(tx, id);
            // Billing or another staff member may have moved it since the list was read.
            if (!workspace || workspace.suspendedAt) continue;
            if (!(SUSPENDABLE as readonly string[]).includes(workspace.status)) continue;
            revocations.push((await suspend(tx, workspace, command.reason)).revocation);
            suspendedWorkspaceIds.push(id);
          }
          return { clerkId: user.clerkId, wasSuspended: Boolean(user.suspendedAt), suspendedWorkspaceIds };
        }, PROCESSING_USAGE_TRANSACTION);
        await deliverProgressAfterCommit(database(), revocations);
        const signInBlocked = await matchSignInBan(userId, committed.clerkId).catch(() => {
          console.warn(JSON.stringify({ level: "warn", message: "admin_suspension_ban_failed", userId, auditEventId }));
          return false;
        });
        return {
          result: { userId, signInBlocked, workspacesSuspended: committed.suspendedWorkspaceIds.length },
          changes: {
            suspended: { before: committed.wasSuspended, after: true },
            signInBan: signInBlocked ? "confirmed" : "not confirmed",
            suspendedWorkspaceIds: committed.suspendedWorkspaceIds,
          },
        };
      });
    },

    /** The ban is lifted first: if that fails, nothing changes and the person stays refused. */
    unsuspendUser(userId: string, _command: AdminSuspensionCommand, request: AdminActionRequest) {
      return actions.provider(request, async (auditEventId) => {
        const user = await findUser(database(), userId);
        try {
          await signIn.unban(user.clerkId);
        } catch {
          // Nothing was done, so the same request may run again.
          throw new ExpectedDomainFailureError({
            code: "sign_in_unban_failed",
            kind: "conflict",
            message: "Clerk did not confirm that the ban was lifted. Nothing changed. Try again.",
            rerunnable: true,
          });
        }
        await database().user.update({ where: { id: userId }, data: { suspendedAt: null, suspensionReason: null } });
        // A suspension that committed meanwhile is banned again here.
        await matchSignInBan(userId, user.clerkId, false).catch(() => {
          console.warn(JSON.stringify({ level: "warn", message: "admin_suspension_ban_failed", userId, auditEventId }));
        });
        return {
          result: { userId },
          changes: { suspended: { before: Boolean(user.suspendedAt), after: false } },
        };
      });
    },
  };
}

export type AdminSuspensions = ReturnType<typeof createAdminSuspensions>;
