import type { Prisma } from "@prisma/client";
import { workspaceAllowsCapability, type WorkspaceAccessRole, type WorkspaceAccessStatus, type WorkspaceCapability } from "@narriflow/validators";
import { WorkspaceOperationError } from "./workspace.service";

/**
 * The check every credential or connection write makes inside its own transaction, before it writes: the
 * Workspace is not `closed`, and the acting person is still an active member (not deleted or suspended) with the
 * capability.
 *
 * `requireActor` before provider I/O is not enough. A callback waits on provider HTTP while closure commits, and
 * would then save live tokens into a Workspace that has none left. `FOR KEY SHARE` on the Workspace row waits for
 * closure's explicit `FOR UPDATE` on it: the write either commits first (and closure then destroys it) or sees
 * `closed` / no membership. It is the lock a foreign-key insert into any child row already takes, so it does not
 * wait on ordinary Workspace updates (owner succession, billing state) and adds no lock edge between two writers of
 * a living Workspace. A member removal racing the callback is not serialized here, as before this guard existed.
 *
 * The Workspace lock wait is the first statement; closure sets `closed` under its row lock and deletes the
 * memberships in the same transaction. Refusals are the same `workspace_access_denied`
 * `requireActor` throws, and nothing has been written yet.
 */
export async function requireActiveCredentialActor(
	tx: Prisma.TransactionClient,
	input: { workspaceId: string; actorUserId: string; capability: WorkspaceCapability },
): Promise<void> {
	// The statement order is load-bearing: the membership read must run after the Workspace lock wait, so it sees closure's deletes.
	const [workspace] = await tx.$queryRaw<Array<{ status: string }>>`SELECT status::text AS status FROM "Workspace" WHERE id = ${input.workspaceId}::uuid FOR KEY SHARE`;
	if (!workspace) throw new WorkspaceOperationError("workspace_access_denied", "You do not have access to this Workspace");
	const members = await tx.$queryRaw<Array<{ role: string }>>`SELECT m.role::text AS role
		FROM "WorkspaceMember" m
		JOIN "User" u ON u.id = m."userId"
		WHERE m."workspaceId" = ${input.workspaceId}::uuid AND m."userId" = ${input.actorUserId}::uuid AND u."deletedAt" IS NULL AND u."suspendedAt" IS NULL`;
	const member = members[0];
	if (!member) throw new WorkspaceOperationError("workspace_access_denied", "You do not have access to this Workspace");
	if (!workspaceAllowsCapability({ role: member.role as WorkspaceAccessRole, status: workspace.status as WorkspaceAccessStatus }, input.capability))
		throw new WorkspaceOperationError("workspace_access_denied", "You do not have permission to perform this Workspace action");
}
