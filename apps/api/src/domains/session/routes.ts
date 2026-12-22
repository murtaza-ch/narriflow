import type {
  listUserWorkspaces,
  resolveWorkspaceContext,
  selectListedWorkspace,
  selectWorkspaceForActor,
} from "@narriflow/auth";
import { type exitSupportSession } from "@narriflow/services/admin/support-sessions";
import { type projectService } from "@narriflow/services/project.service";
import { type workspaceMembershipService } from "@narriflow/services/workspace-membership.service";
import { type workspaceService } from "@narriflow/services/workspace.service";
import { WorkspaceOperationError } from "@narriflow/services/workspace.service";
import { resolvePricingTier, type WorkspaceAccessStatus } from "@narriflow/validators";
import {
  type AuthContinuationConfig,
  type InviteAcceptance,
  type InvitePreview,
  bootstrapQuerySchema,
  inviteTokenParamSchema,
  type SessionBootstrap,
  type WorkspaceSelection,
  workspaceCapabilities,
  workspaceSelectionRequestSchema,
} from "@narriflow/validators/api/session";
import { createRouteApp, getActor, getSignedInActor } from "../../http/admission";
import { COMMON_FAILURES, requestIdOf } from "../../http/errors";
import { AuthenticatedRequestFailure } from "../../http/request-policy";
import { type BrowserActorScope, WORKSPACE_HEADER, workspaceSelectionChanged } from "../../http/request-policy-runtime";
import { validate } from "../../http/route";
import { sessionAdmission as access } from "./admission";
import { projectMemberships, toSessionUser, toUsage } from "./projection";

/** Services the session routes call. `runtime.ts` supplies the production instances. */
export interface SessionRouteDeps {
  resolveWorkspaceContext: typeof resolveWorkspaceContext;
  selectListedWorkspace: typeof selectListedWorkspace;
  selectWorkspaceForActor: typeof selectWorkspaceForActor;
  listUserWorkspaces: typeof listUserWorkspaces;
  workspaceService: Pick<typeof workspaceService, "getAvatarUrls" | "presignAvatarUrls" | "getInvitePreview">;
  workspaceMembershipService: Pick<typeof workspaceMembershipService, "acceptInvite">;
  projectService: Pick<typeof projectService, "getAuthorizedUsageSummary">;
  exitSupportSession: typeof exitSupportSession;
  /** Validated Clerk origins for client navigation; never request-supplied. */
  authContinuation: AuthContinuationConfig;
}

/** Identity bootstrap, Workspace selection and invite acceptance (signed-in admissions). */
export function createSessionRoutes(deps: SessionRouteDeps) {
  const { workspaceService } = deps;

  async function selectionOf(
    userId: string,
    context: { workspaceId: string; workspaceName: string; role: "owner" | "admin" | "editor" | "viewer"; status: WorkspaceAccessStatus; pricingTier: string; isPersonal: boolean },
  ): Promise<WorkspaceSelection> {
    const avatarUrls = await workspaceService.getAvatarUrls(userId, [context.workspaceId]);
    return {
      workspace: {
        id: context.workspaceId,
        name: context.workspaceName,
        role: context.role,
        status: context.status,
        pricingTier: resolvePricingTier(context.pricingTier),
        isPersonal: context.isPersonal,
        avatarUrl: avatarUrls[context.workspaceId] ?? null,
      },
      capabilities: workspaceCapabilities(context),
    };
  }

  /**
   * The bootstrap of a support session. It provisions nothing and names one
   * Workspace: the customer's other Workspaces are not part of the session.
   */
  async function supportBootstrap(actor: BrowserActorScope): Promise<SessionBootstrap> {
    const listed = (await deps.listUserWorkspaces(actor.actorUserId)).filter(
      ({ workspace }) => workspace.id === actor.workspaceId,
    );
    const capabilities = workspaceCapabilities(actor);
    const [memberships, usage] = await Promise.all([
      projectMemberships(deps, listed),
      capabilities["content.view"] ? deps.projectService.getAuthorizedUsageSummary(actor).then(toUsage) : null,
    ]);
    const session = actor.supportSession;
    if (!session) throw new Error("A support bootstrap needs a support session");
    return {
      user: toSessionUser(actor),
      memberships,
      selection: { workspaceId: actor.workspaceId, workspaceSelectionChanged: false },
      capabilities,
      usage,
      authContinuation: deps.authContinuation,
      supportSession: {
        id: session.id,
        expiresAt: session.expiresAt.toISOString(),
        workspaceName: actor.workspaceName,
        customer: {
          name: [actor.firstName, actor.lastName].filter(Boolean).join(" ") || null,
          email: actor.primaryEmail,
        },
      },
    };
  }

  return createRouteApp(access)
    // Provisions the user on first use, so it is idempotent despite GET. It lists memberships
    // without enforcing any one Workspace's status, so recovery pages work from a restricted one.
    .get("/session/bootstrap", validate("query", bootstrapQuerySchema), async (c) => {
      const user = getSignedInActor(c);
      // Identity-only client requests never carry the header, so the hint may also come as a query parameter.
      const hint = c.req.header(WORKSPACE_HEADER)?.trim() || c.req.valid("query").workspaceId;
      if (user.supportSession) {
        const actor = getActor(c);
        // Admission compared the header; this is the query form of the same hint.
        if (hint && hint !== actor.workspaceId) throw workspaceSelectionChanged();
        c.header("X-Workspace-Id", actor.workspaceId);
        return c.json(await supportBootstrap(actor), 200);
      }
      // The listing is the live membership read, so it also answers which Workspace
      // applies and proves access to each avatar. Only first use reads anything more.
      let listed = await deps.listUserWorkspaces(user.actorUserId);
      let context = deps.selectListedWorkspace(user.actorUserId, listed, hint);
      if (!context) {
        context = await deps.resolveWorkspaceContext({ id: user.actorUserId }, hint);
        if (!context) throw new Error("A signed-in user has no Workspace to select");
        listed = await deps.listUserWorkspaces(user.actorUserId);
      }
      const capabilities = workspaceCapabilities(context);
      // The shell's credits ride along so it needs no second request. A Workspace
      // this member cannot view gets none: its own bootstrap says why.
      const [memberships, usage] = await Promise.all([
        projectMemberships(deps, listed),
        capabilities["content.view"]
          ? deps.projectService.getAuthorizedUsageSummary(context).then(toUsage)
          : null,
      ]);
      c.header("X-Workspace-Id", context.workspaceId);
      const body: SessionBootstrap = {
        user: toSessionUser(user),
        memberships,
        selection: {
          workspaceId: context.workspaceId,
          workspaceSelectionChanged: context.workspaceSelectionChanged,
        },
        capabilities,
        usage,
        authContinuation: deps.authContinuation,
      };
      return c.json(body, 200);
    })

    // The web app's Exit. Admission has already proven whose session this is and that it is live.
    .post("/session/support-session/end", async (c) => {
      const session = getSignedInActor(c).supportSession;
      if (!session) throw new AuthenticatedRequestFailure(COMMON_FAILURES.notFound);
      await deps.exitSupportSession(
        { id: session.id, workspaceId: getActor(c).workspaceId },
        session.staff,
        requestIdOf(c),
      );
      return c.json({ ended: true as const }, 200);
    })

    // Validates live membership only. The browser stores the hint; nothing later trusts that storage.
    .post(
      "/session/workspace-selection",
      validate("json", workspaceSelectionRequestSchema),
      async (c) => {
        const user = getSignedInActor(c);
        const { workspaceId } = c.req.valid("json");
        const context = await deps.selectWorkspaceForActor(user.actorUserId, workspaceId);
        // A foreign and a nonexistent Workspace answer the same way.
        if (!context) {
          throw new WorkspaceOperationError(
            "workspace_access_denied",
            "You do not have access to this Workspace",
          );
        }
        c.header("X-Workspace-Id", context.workspaceId);
        const body: WorkspaceSelection = await selectionOf(user.actorUserId, context);
        return c.json(body, 200);
      },
    )

    .get("/invites/:token", validate("param", inviteTokenParamSchema), async (c) => {
      const { token } = c.req.valid("param");
      const invite = await workspaceService.getInvitePreview(token);
      if (!invite) {
        throw new WorkspaceOperationError(
          "workspace_invite_invalid",
          "This invitation is invalid or has expired",
        );
      }
      const body: InvitePreview = {
        workspaceName: invite.workspace.name,
        workspaceStatus: invite.workspace.status,
        role: invite.role,
        email: invite.email,
        expiresAt: invite.expiresAt.toISOString(),
      };
      return c.json(body, 200);
    })

    // The accepted Workspace is returned as the explicit selection; the client adopts it and
    // navigates to `destination`. Nothing here sets a cookie.
    .post("/invites/:token/accept", validate("param", inviteTokenParamSchema), async (c) => {
      const user = getSignedInActor(c);
      const { token } = c.req.valid("param");
      const accepted = await deps.workspaceMembershipService.acceptInvite(user.actorUserId, token);
      const context = await deps.selectWorkspaceForActor(user.actorUserId, accepted.workspaceId);
      if (!context) {
        throw new WorkspaceOperationError(
          "workspace_invite_unavailable",
          "This invitation is no longer available",
        );
      }
      c.header("X-Workspace-Id", context.workspaceId);
      const body: InviteAcceptance = { ...(await selectionOf(user.actorUserId, context)), destination: "/home" };
      return c.json(body, 200);
    });
}

export type SessionRoutes = ReturnType<typeof createSessionRoutes>;
