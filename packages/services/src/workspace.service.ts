import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { ApiKey, Prisma, PricingTier, WorkspaceRole, WorkspaceStatus } from "@prisma/client";

import { getPrismaClient } from "@narriflow/db/client";
import {
  roleHasWorkspaceCapability,
  workspaceAllowsCapability,
  WORKSPACE_API_KEY_SCOPES,
  WORKSPACE_API_KEY_READ_SCOPES,
  type WorkspaceApiKeyScope,
  type WorkspaceCapability,
} from "@narriflow/validators";
import { canRemovePendingBusinessWorkspace, pendingBusinessWorkspaceSelection } from "./pending-business-workspace.service";
import { requirePlanFeature } from "./plan-features";
import {
	ExpectedDomainFailureError,
	type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import {
  isR2Configured,
  presignDownloadUrl,
  presignSingleUploadUrl,
} from "./r2-storage";

export type { WorkspaceCapability } from "@narriflow/validators";

export interface WorkspaceActorContext {
  actorUserId: string;
  workspaceId: string;
  workspaceName: string;
  workspaceOwnerUserId: string;
  role: WorkspaceRole;
  status: WorkspaceStatus;
  pricingTier: PricingTier;
	isPersonalWorkspace: boolean;
}

export interface WorkspaceApiKeyPrincipal {
  apiKeyId: string;
  userId: string;
  workspaceId: string;
  name: string;
  scopes: string[];
}

export { WORKSPACE_API_KEY_SCOPES, type WorkspaceApiKeyScope } from "@narriflow/validators";

export const workspaceOperationFailureCatalog = {
	workspace_name_invalid: "invalid",
	workspace_timezone_invalid: "invalid",
	workspace_admin_invite_owner_required: "forbidden",
	workspace_access_denied: "forbidden",
	workspace_avatar_invalid: "invalid",
	workspace_avatar_storage_mismatch: "forbidden",
	workspace_invite_email_invalid: "invalid",
	workspace_member_already_exists: "conflict",
	workspace_invite_unavailable: "unavailable",
	workspace_api_name_required: "invalid",
	workspace_api_scope_invalid: "invalid",
	workspace_paid_members_unavailable: "unavailable",
	workspace_personal_not_initialized: "missing",
	workspace_billing_action_required: "payment_required",
	workspace_invite_invalid: "invalid",
	workspace_invite_email_mismatch: "forbidden",
	workspace_members_unavailable: "unavailable",
	workspace_storage_unavailable: "unavailable",
	workspace_admin_promotion_owner_required: "forbidden",
	workspace_member_not_found: "missing",
	workspace_owner_role_immutable: "conflict",
	workspace_admin_peer_forbidden: "forbidden",
	workspace_owner_removal_forbidden: "forbidden",
	workspace_user_not_found: "missing",
	workspace_limit_reached: "conflict",
	workspace_checkout_state_invalid: "conflict",
	workspace_no_longer_exists: "missing",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type WorkspaceOperationErrorCode =
	keyof typeof workspaceOperationFailureCatalog;

export class WorkspaceOperationError extends ExpectedDomainFailureError<WorkspaceOperationErrorCode> {
	constructor(
		code: WorkspaceOperationErrorCode,
		message: string,
	) {
		super({ code, kind: workspaceOperationFailureCatalog[code], message });
		this.name = "WorkspaceOperationError";
	}
}

export function assertWorkspaceInviteEntitlement(input: {
  pricingTier: PricingTier;
  status: WorkspaceStatus;
  actorRole: WorkspaceRole;
  invitedRole: Exclude<WorkspaceRole, "owner">;
}): void {
  // Any new member, Viewers included, needs a plan with team members and an
  // active Workspace, as accepting does. A restricted owner keeps
  // `members.invite` only to remove, demote and revoke.
  requirePlanFeature(input.pricingTier, "workspace.members");
  if (input.status !== "active") {
    throw new WorkspaceOperationError(
      "workspace_members_unavailable",
      "This workspace cannot accept members right now",
    );
  }
  if (input.invitedRole === "admin" && input.actorRole !== "owner") {
    throw new WorkspaceOperationError(
      "workspace_admin_invite_owner_required",
      "Only workspace owners can invite admins",
    );
  }
}

export function normalizeWorkspaceApiKeyInput(
  pricingTier: PricingTier,
  input: { name: string; scopes?: string[] },
): { name: string; scopes: WorkspaceApiKeyScope[] } {
  requirePlanFeature(pricingTier, "integrations.api");
  const name = input.name.trim().slice(0, 80);
  if (!name) {
    throw new WorkspaceOperationError(
      "workspace_api_name_required",
      "API key name is required",
    );
  }
  const scopes = input.scopes?.length
    ? [...new Set(input.scopes)]
    : [...WORKSPACE_API_KEY_READ_SCOPES];
  const invalidScopes = scopes.filter(
    (scope) => !WORKSPACE_API_KEY_SCOPES.includes(scope as WorkspaceApiKeyScope),
  );
  if (invalidScopes.length) {
    throw new WorkspaceOperationError(
      "workspace_api_scope_invalid",
      "One or more API key scopes are unsupported",
    );
  }
  return { name, scopes: scopes as WorkspaceApiKeyScope[] };
}

export { roleHasWorkspaceCapability, workspaceAllowsCapability };

function requiredPrisma() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("DATABASE_URL is required for workspace operations");
  return prisma;
}

export function normalizeWorkspaceName(value: string) {
  const name = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 80) {
    throw new WorkspaceOperationError(
      "workspace_name_invalid",
      "Workspace names must be between 1 and 80 characters",
    );
  }
  return name;
}

export interface ActorCheck {
  /**
   * Set only by server work already accepted from this person: suspending them
   * refuses new work, not that. Membership, role and Workspace state still apply.
   */
  acceptedWork?: boolean;
}

export class WorkspaceService {
  async listAccessibleWorkspaces(userId: string) {
    return requiredPrisma().workspaceMember.findMany({
      where: { userId },
      select: {
        role: true,
        workspace: {
          select: {
            id: true,
            name: true,
            status: true,
            pricingTier: true,
            personalOwnerUserId: true,
          },
        },
      },
      orderBy: { joinedAt: "asc" },
    });
  }

  /** `db` lets a receipt-backed command create the Workspace in its acceptance transaction. */
  async createPendingBusinessWorkspace(
    userId: string,
    input: { name: string },
    db?: Prisma.TransactionClient,
  ): Promise<{ id: string; name: string; status: WorkspaceStatus; pricingTier: PricingTier }> {
    if (!db) {
      return requiredPrisma().$transaction((tx) => this.createPendingBusinessWorkspace(userId, input, tx));
    }
    const prisma = db;
    const name = normalizeWorkspaceName(input.name);
    // Different receipt keys still represent one unfinished purchase per creator.
    await prisma.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`pending-business-${userId}`}, 0))::text`;
    const pending = await prisma.workspace.findFirst({
      where: { ownerUserId: userId, personalOwnerUserId: null, status: "pending_payment" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, name: true, status: true, pricingTier: true },
    });
    if (pending) {
      await prisma.$queryRaw`SELECT id FROM "Workspace" WHERE id = ${pending.id}::uuid FOR UPDATE`;
      await prisma.$queryRaw`SELECT id FROM "WorkspaceBillingAccount" WHERE "workspaceId" = ${pending.id}::uuid FOR UPDATE`;
      const current = await prisma.workspace.findUnique({ where: { id: pending.id }, select: pendingBusinessWorkspaceSelection });
      if (current && canRemovePendingBusinessWorkspace(current)) {
        return prisma.workspace.update({ where: { id: pending.id }, data: { name }, select: { id: true, name: true, status: true, pricingTier: true } });
      }
      if (current) return { ...pending, status: current.status, pricingTier: current.pricingTier };
    }
    const [user, ownedCount, personalWorkspace] = await Promise.all([
      prisma.user.findFirst({ where: { id: userId, deletedAt: null, suspendedAt: null }, select: { id: true } }),
      prisma.workspace.count({ where: { ownerUserId: userId } }),
      prisma.workspace.findUnique({
        where: { personalOwnerUserId: userId },
        select: { timezone: true },
      }),
    ]);
    if (!user) {
      throw new WorkspaceOperationError(
        "workspace_user_not_found",
        "User not found",
      );
    }
    if (ownedCount >= 25) {
      throw new WorkspaceOperationError(
        "workspace_limit_reached",
        "Workspace limit reached",
      );
    }

    const workspace = await prisma.workspace.create({
      data: {
        name,
        ownerUserId: userId,
        status: "pending_payment",
        pricingTier: "free",
        timezone: personalWorkspace?.timezone ?? "UTC",
        billingAccount: { create: { health: "activating" } },
        members: { create: { userId, role: "owner" } },
      },
      select: { id: true, name: true, status: true, pricingTier: true },
    });
    console.warn(JSON.stringify({
      level: "info",
      message: "workspace_pending_payment_created",
      workspaceId: workspace.id,
      userId,
      role: "owner",
      action: "workspace.create",
    }));
    return workspace;
  }

  /**
   * The member's role and the Workspace's state and plan, with no capability
   * check, or null for a non-member. For pages that explain why an action is
   * unavailable (role, status, plan) instead of refusing outright; anything
   * that acts goes through `requireActor`.
   */
  async findActor(userId: string, workspaceId: string, check: ActorCheck = {}): Promise<WorkspaceActorContext | null> {
    const membership = await requiredPrisma().workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: {
        role: true,
        user: { select: { deletedAt: true, suspendedAt: true } },
        workspace: {
          select: {
            id: true,
            name: true,
            ownerUserId: true,
            status: true,
            pricingTier: true,
					personalOwnerUserId: true,
          },
        },
      },
    });
    if (!membership || membership.user.deletedAt || (membership.user.suspendedAt && !check.acceptedWork)) return null;
    return {
      actorUserId: userId,
      workspaceId: membership.workspace.id,
      workspaceName: membership.workspace.name,
      workspaceOwnerUserId: membership.workspace.ownerUserId,
      role: membership.role,
      status: membership.workspace.status,
      pricingTier: membership.workspace.pricingTier,
			isPersonalWorkspace: membership.workspace.personalOwnerUserId !== null,
    };
  }

  async requireActor(
    userId: string,
    workspaceId: string,
    capability: WorkspaceCapability = "content.view",
    check: ActorCheck = {},
  ): Promise<WorkspaceActorContext> {
    const context = await this.findActor(userId, workspaceId, check);
    if (!context) {
      throw new WorkspaceOperationError(
        "workspace_access_denied",
        "You do not have access to this Workspace",
      );
    }
    if (!workspaceAllowsCapability(context, capability)) {
      throw new WorkspaceOperationError(
        "workspace_access_denied",
        "You do not have permission to perform this Workspace action",
      );
    }
    return context;
  }

  async getPersonalWorkspaceId(userId: string): Promise<string> {
    const workspace = await requiredPrisma().workspace.findUnique({
      where: { personalOwnerUserId: userId },
      select: { id: true },
    });
    if (!workspace) {
      throw new WorkspaceOperationError(
        "workspace_personal_not_initialized",
        "Personal Workspace not initialized",
      );
    }
    return workspace.id;
  }

  async getWorkspace(userId: string, workspaceId: string) {
    await this.requireActor(userId, workspaceId, "content.view");
    return requiredPrisma().workspace.findUnique({
      where: { id: workspaceId },
      select: {
        id: true,
        name: true,
        avatarStorageKey: true,
        status: true,
        timezone: true,
        pricingTier: true,
        billingAccount: {
          select: {
            billingInterval: true,
            currentPeriodEndAt: true,
          },
        },
        personalOwnerUserId: true,
        createdAt: true,
      },
    });
  }

  async updateWorkspace(
    userId: string,
    workspaceId: string,
    input: { name: string; timezone?: string },
  ) {
    await this.requireActor(userId, workspaceId, "workspace.manage");
    const name = normalizeWorkspaceName(input.name);
    const timezone = input.timezone?.trim() || "UTC";
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
    } catch {
      throw new WorkspaceOperationError(
        "workspace_timezone_invalid",
        "Enter a valid IANA timezone, such as America/New_York",
      );
    }
    return requiredPrisma().workspace.update({
      where: { id: workspaceId },
      data: { name, timezone },
      select: { id: true, name: true, timezone: true },
    });
  }

  async presignAvatarUpload(
    userId: string,
    workspaceId: string,
    input: { contentType: string; sizeBytes: number },
  ) {
    await this.requireActor(userId, workspaceId, "workspace.manage");
    const types: Record<string, string> = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
    };
    const extension = types[input.contentType];
    if (!extension || !Number.isInteger(input.sizeBytes) || input.sizeBytes < 1 || input.sizeBytes > 5 * 1024 * 1024) {
      throw new WorkspaceOperationError(
        "workspace_avatar_invalid",
        "Use a JPG, PNG, or WebP image up to 5 MB",
      );
    }
    if (!isR2Configured()) {
      throw new WorkspaceOperationError(
        "workspace_storage_unavailable",
        "Workspace storage is temporarily unavailable",
      );
    }
    const key = `workspaces/${workspaceId}/avatar/${randomUUID()}.${extension}`;
    const uploadUrl = await presignSingleUploadUrl({
      key,
      contentType: input.contentType,
    });
    return { key, uploadUrl, contentType: input.contentType };
  }

  async setAvatar(
    userId: string,
    workspaceId: string,
    storageKey: string | null,
  ) {
    await this.requireActor(userId, workspaceId, "workspace.manage");
    if (storageKey && !storageKey.startsWith(`workspaces/${workspaceId}/avatar/`)) {
      throw new WorkspaceOperationError(
        "workspace_avatar_storage_mismatch",
        "Avatar upload does not belong to this workspace",
      );
    }
    await requiredPrisma().workspace.update({
      where: { id: workspaceId },
      data: { avatarStorageKey: storageKey },
    });
  }

  async getAvatarUrls(
    userId: string,
    workspaceIds: string[],
  ): Promise<Record<string, string | null>> {
    const memberships = await requiredPrisma().workspaceMember.findMany({
      where: { userId, workspaceId: { in: workspaceIds } },
      select: { workspace: { select: { id: true, avatarStorageKey: true } } },
    });
    return this.presignAvatarUrls(memberships.map((membership) => membership.workspace));
  }

  /** Signs avatars of Workspaces the caller already read through a membership. */
  async presignAvatarUrls(
    workspaces: ReadonlyArray<{ id: string; avatarStorageKey: string | null }>,
  ): Promise<Record<string, string | null>> {
    const entries = await Promise.all(
      workspaces.map(async (workspace) => [
        workspace.id,
        workspace.avatarStorageKey
          ? await presignDownloadUrl({ key: workspace.avatarStorageKey, expiresIn: 60 * 60 }).catch(() => null)
          : null,
      ] as const),
    );
    return Object.fromEntries(entries);
  }

  async listMembers(userId: string, workspaceId: string) {
    await this.requireActor(userId, workspaceId, "content.view");
    const prisma = requiredPrisma();
    const [members, invites] = await Promise.all([
      prisma.workspaceMember.findMany({
        where: { workspaceId },
        select: {
          id: true,
          role: true,
          joinedAt: true,
          user: {
            select: {
              id: true,
              primaryEmail: true,
              firstName: true,
              lastName: true,
              imageUrl: true,
            },
          },
        },
        orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
      }),
      prisma.workspaceInvite.findMany({
        where: { workspaceId, acceptedAt: null, revokedAt: null },
        select: {
          id: true,
          email: true,
          role: true,
          expiresAt: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
    ]);
    return { members, invites };
  }

  async createInvite(
    userId: string,
    workspaceId: string,
    input: { email: string; role: Exclude<WorkspaceRole, "owner"> },
  ) {
    const actor = await this.requireActor(userId, workspaceId, "members.invite");
    assertWorkspaceInviteEntitlement({
      pricingTier: actor.pricingTier,
      status: actor.status,
      actorRole: actor.role,
      invitedRole: input.role,
    });
    return requiredPrisma().$transaction((tx) => this.issueInvite(tx, userId, workspaceId, input));
  }

  /**
   * Replaces any pending invite for the email and returns the new one with its
   * one-time raw token. The caller has already admitted the actor and checked
   * the entitlement. `db` must be a transaction: the lock serializes concurrent
   * invites, and `WorkspaceInvite_pending_email_key` enforces the outcome.
   */
  async issueInvite(
    db: Prisma.TransactionClient,
    userId: string,
    workspaceId: string,
    input: { email: string; role: Exclude<WorkspaceRole, "owner"> },
  ) {
    const email = input.email.trim().toLocaleLowerCase("en-US");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new WorkspaceOperationError(
        "workspace_invite_email_invalid",
        "Enter a valid email address",
      );
    }
    const existingUser = await db.user.findFirst({
      where: { primaryEmail: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    if (existingUser) {
      const member = await db.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: existingUser.id } },
      });
      if (member) {
        throw new WorkspaceOperationError(
          "workspace_member_already_exists",
          "This person is already a workspace member",
        );
      }
    }
    await db.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`workspace_invite:${workspaceId}:${email}`}, 0)) IS NULL AS locked`;
    await db.workspaceInvite.updateMany({
      where: { workspaceId, email: { equals: email, mode: "insensitive" }, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const invite = await db.workspaceInvite.create({
      data: {
        workspaceId,
        email,
        role: input.role,
        tokenHash,
        invitedByUserId: userId,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
      select: { id: true, email: true, role: true, expiresAt: true },
    });
    return { ...invite, token };
  }

  async revokeInvite(userId: string, workspaceId: string, inviteId: string) {
    await this.requireActor(userId, workspaceId, "members.invite");
    await requiredPrisma().workspaceInvite.updateMany({
      where: { id: inviteId, workspaceId, acceptedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async resendInvite(userId: string, workspaceId: string, inviteId: string) {
    await this.requireActor(userId, workspaceId, "members.invite");
    const invite = await this.readResendableInvite(requiredPrisma(), workspaceId, inviteId);
    return this.createInvite(userId, workspaceId, invite);
  }

  /** The pending invite a resend replaces, or a refusal when it is gone. */
  async readResendableInvite(
    db: Prisma.TransactionClient,
    workspaceId: string,
    inviteId: string,
  ): Promise<{ email: string; role: Exclude<WorkspaceRole, "owner"> }> {
    const invite = await db.workspaceInvite.findFirst({
      where: {
        id: inviteId,
        workspaceId,
        acceptedAt: null,
        revokedAt: null,
      },
      select: { email: true, role: true },
    });
    if (!invite || invite.role === "owner") {
      throw new WorkspaceOperationError(
        "workspace_invite_unavailable",
        "Invitation is no longer available",
      );
    }
    return { email: invite.email, role: invite.role };
  }

  async getInvitePreview(rawToken: string) {
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    const invite = await requiredPrisma().workspaceInvite.findUnique({
      where: { tokenHash },
      select: {
        email: true,
        role: true,
        expiresAt: true,
        acceptedAt: true,
        revokedAt: true,
        workspace: { select: { name: true, status: true } },
      },
    });
    // A closed or suspended Workspace's invites are dead links: no preview, no invited email.
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= new Date()) return null;
    if (invite.workspace.status === "closed" || invite.workspace.status === "suspended") return null;
    return invite;
  }

  async listApiKeys(userId: string, workspaceId: string) {
    await this.requireActor(userId, workspaceId, "api.manage");
    return requiredPrisma().apiKey.findMany({
      where: { workspaceId, revokedAt: null },
      select: { id: true, name: true, prefix: true, scopes: true, lastUsedAt: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
  }

  /**
   * Writes a new key inside the caller's transaction (the Operation Receipt's).
   * `secret` is returned once and exists nowhere else: only its hash is stored.
   */
  async issueApiKey(
    db: Prisma.TransactionClient,
    userId: string,
    workspaceId: string,
    normalized: { name: string; scopes: WorkspaceApiKeyScope[] },
  ) {
    const secret = `nf_${randomBytes(32).toString("base64url")}`;
    const prefix = secret.slice(0, 11);
    const hashedSecret = createHash("sha256").update(secret).digest("hex");
    const key = await db.apiKey.create({
      data: {
        userId,
        workspaceId,
        createdByUserId: userId,
        name: normalized.name,
        prefix,
        hashedSecret,
        scopes: normalized.scopes,
      },
      select: { id: true, name: true, prefix: true, scopes: true, createdAt: true },
    });
    return { ...key, secret };
  }

  async revokeApiKey(userId: string, workspaceId: string, keyId: string) {
    await this.requireActor(userId, workspaceId, "api.manage");
    await requiredPrisma().apiKey.updateMany({
      where: { id: keyId, workspaceId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async authenticateApiKey(secret: string): Promise<WorkspaceApiKeyPrincipal | null> {
    if (!secret.startsWith("nf_") || secret.length < 32) return null;

    const prefix = secret.slice(0, 11);
    const prisma = requiredPrisma();
    const [key] = await prisma.$queryRaw<Array<Pick<ApiKey,
      "id" | "userId" | "createdByUserId" | "workspaceId" | "name" | "scopes" | "hashedSecret" | "revokedAt" | "lastUsedAt"
    > & {
      userDeletedAt: Date | null;
      userSuspendedAt: Date | null;
      creatorId: string | null;
      creatorDeletedAt: Date | null;
      creatorSuspendedAt: Date | null;
    }>>`
      SELECT key.id, key."userId", key."createdByUserId", key."workspaceId", key.name, key.scopes,
        key."hashedSecret", key."revokedAt", key."lastUsedAt", key_user."deletedAt" AS "userDeletedAt",
        key_user."suspendedAt" AS "userSuspendedAt", creator.id AS "creatorId",
        creator."deletedAt" AS "creatorDeletedAt", creator."suspendedAt" AS "creatorSuspendedAt"
      FROM "ApiKey" key JOIN "User" key_user ON key_user.id = key."userId"
      LEFT JOIN "User" creator ON creator.id = key."createdByUserId"
      WHERE key.prefix = ${prefix}`;
    if (!key || key.revokedAt || !key.workspaceId || key.userDeletedAt || key.userSuspendedAt) return null;

    const suppliedHash = Buffer.from(createHash("sha256").update(secret).digest("hex"), "hex");
    const storedHash = Buffer.from(key.hashedSecret, "hex");
    if (suppliedHash.length !== storedHash.length || !timingSafeEqual(suppliedHash, storedHash)) {
      return null;
    }

    // The principal is the key's creator when it has one. Deleting either user
    // revokes the key; this refuses a key that somehow survived. Suspension
    // revokes nothing, so both users are checked here.
    const principalUserId = key.createdByUserId ?? key.userId;
    if (
      principalUserId !== key.userId &&
      (!key.creatorId || key.creatorDeletedAt || key.creatorSuspendedAt)
    ) {
      return null;
    }

    const lastUsedCutoff = new Date(Date.now() - 5 * 60 * 1000);
    if (!key.lastUsedAt || key.lastUsedAt < lastUsedCutoff) {
      const usedAt = new Date();
      // Preserve Prisma's updatedAt behavior, without an implicit transaction
      // around this single conditional telemetry write. Failure is still awaited.
      await prisma.$executeRaw`UPDATE "ApiKey" SET "lastUsedAt" = ${usedAt}, "updatedAt" = ${usedAt}
        WHERE id = ${key.id}::uuid AND "revokedAt" IS NULL
          AND ("lastUsedAt" IS NULL OR "lastUsedAt" < ${lastUsedCutoff})`;
    }

    return {
      apiKeyId: key.id,
      userId: principalUserId,
      workspaceId: key.workspaceId,
      name: key.name,
      scopes: key.scopes,
    };
  }
}

export const workspaceService = new WorkspaceService();
