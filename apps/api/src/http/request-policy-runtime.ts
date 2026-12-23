import {
  AccountSuspendedError,
  type AppUser,
  ClerkDirectoryUnavailableError,
  ClerkEmailConflictError,
  ClerkIdentityDeletedError,
  isClerkNotFound,
  type BearerAuthResult,
  getAppUserForClerkIdentity,
  isWorkspaceId,
  readWorkspaceRequestActor,
  type ClerkUserDirectory,
  resolveScopedWorkspaceContext,
  resolveStaffActor,
  type StaffActor,
  type StaffAllowlist,
  type StaffDirectory,
  staffDirectory,
  supportSessionDirectory,
  type SupportSessionDirectory,
  type VerifiedClerkIdentity,
  type WorkspaceActorContext,
} from "@narriflow/auth";
import { getPrismaClient } from "@narriflow/db/client";
import { checkRateLimit } from "@narriflow/services/rate-limit";
import { SUPPORT_SESSION_HEADER } from "@narriflow/validators/admin/support-sessions";
import { resolveAuthenticatedProject } from "./project-admission";
import {
  type ActorScope,
  type AuthenticatedActorScope,
  AuthenticatedRequestFailure,
  type AuthenticatedRequestPolicy,
  type AuthenticatedRequestPolicyDependencies,
  createAuthenticatedRequestPolicy,
} from "./request-policy";
import { resolveSupportActor, supportSessionEnded, supportSessionViewOnly } from "./support-session";

export interface BrowserActorScope extends ActorScope, Omit<AppUser, "id"> {
  workspace: WorkspaceActorContext;
}

export interface SignedInActorScope
  extends AuthenticatedActorScope,
    Omit<AppUser, "id"> {}

/**
 * Request-local actor resolution. Each promise is created at most once for one
 * request and dies with it: the memo only deduplicates the several admissions
 * and operations of a single request, and is never shared across requests.
 */
export interface RequestActors {
  /** Any verified Clerk session, including one minted for the admin dashboard. */
  session(): Promise<VerifiedClerkIdentity | null>;
  /**
   * The customer session: verified Clerk identity, or null when no valid Bearer
   * session exists. A token minted for the admin origin is not one.
   */
  identity(): Promise<VerifiedClerkIdentity | null>;
  signedIn(): Promise<SignedInActorScope | null>;
  /** Requires the explicit `X-Workspace-Id` selection to be a current membership. */
  workspace(): Promise<BrowserActorScope | null>;
  /** A session whose audience is exactly the admin origin and that is not an impersonation. */
  adminSession(): Promise<VerifiedClerkIdentity | null>;
  /** The live staff record of `adminSession()`, read for this request. */
  staff(): Promise<StaffActor | null>;
  /**
   * The view-only actor of the support session named by `X-Support-Session`, or
   * null when nobody is signed in. A request with that header has no other
   * customer actor: `identity`, `signedIn` and `workspace` refuse it, so only an
   * admission that asks for this one can answer it. `workspace` also requires
   * the Workspace hint to be the session's; `signed_in` refuses a different one.
   */
  support(admission: "signed_in" | "workspace"): Promise<BrowserActorScope | null>;
}

export const WORKSPACE_HEADER = "x-workspace-id";

export interface RequestPolicyRuntimeOptions {
  authenticate(request: Request): Promise<BearerAuthResult>;
  loadAppUser(clerkUserId: string): Promise<AppUser>;
  resolveScopedWorkspace(
    user: Pick<AppUser, "id">,
    requestedWorkspaceId: string | undefined,
  ): Promise<WorkspaceActorContext | null>;
  /**
   * Single-round-trip answer for a provisioned, fresh user with a current
   * membership of the selected Workspace. Null means "take the full path"
   * (`loadAppUser` then `resolveScopedWorkspace`), which provisions, refreshes
   * or refuses; it is never a refusal by itself.
   */
  readWorkspaceActor?(
    clerkUserId: string,
    requestedWorkspaceId: string | undefined,
  ): Promise<{ user: AppUser; context: WorkspaceActorContext } | null>;
  /**
   * Whether a non-empty `X-Workspace-Id` is shaped like a Workspace id. A
   * header that is not is a 400 `invalid_input` before any read; a well-formed
   * id that is not a current membership stays a 409. Defaults to accepting any.
   */
  isWorkspaceHint?(hint: string): boolean;
  staffAllowlist: StaffAllowlist;
  /** The only `azp` that is staff. Null or absent: nobody is. */
  adminOrigin?: string | null;
  /** Defaults to the database. */
  staffDirectory?: StaffDirectory;
  /** Defaults to the database. */
  supportSessions?: SupportSessionDirectory;
  /** Defaults to the clock. */
  supportSessionNow?: () => Date;
  policy: AuthenticatedRequestPolicyDependencies;
}

export interface RequestPolicyRuntime {
  policy: AuthenticatedRequestPolicy;
  /** The shared limiter, for admissions that do not run through `policy`. */
  rateLimit: AuthenticatedRequestPolicyDependencies["rateLimit"];
  /** Fresh actor promises for one request. Call again to re-verify, e.g. for each stream heartbeat. */
  actorsFor(request: Request): RequestActors;
}

function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= load();
    return pending;
  };
}

function browserActor(user: AppUser, context: WorkspaceActorContext): BrowserActorScope {
  const { id, ...rest } = user;
  return {
    ...rest,
    actorUserId: id,
    workspaceId: context.workspaceId,
    workspaceName: context.workspaceName,
    workspaceOwnerUserId: context.workspaceOwnerUserId,
    role: context.role,
    status: context.status,
    pricingTier: context.pricingTier,
    isPersonalWorkspace: context.isPersonal,
    workspaceSelectionChanged: context.workspaceSelectionChanged,
    workspace: context,
  };
}

export function workspaceSelectionChanged(): AuthenticatedRequestFailure {
  return new AuthenticatedRequestFailure({
    code: "workspace_selection_changed",
    category: "workspace_selection",
    status: 409,
    message: "Your Workspace selection changed. Reload to continue.",
  });
}

/** A header that is not a Workspace id at all is a malformed request, not a stale selection. */
function malformedWorkspaceHeader(): AuthenticatedRequestFailure {
  return new AuthenticatedRequestFailure({
    code: "invalid_input",
    category: "validation",
    status: 400,
    message: "Check the highlighted fields and try again.",
    issues: [{ path: ["header", WORKSPACE_HEADER], code: "invalid_string", message: "Must be a Workspace id" }],
  });
}

function emailConflict(): AuthenticatedRequestFailure {
  return new AuthenticatedRequestFailure({
    code: "account_email_conflict",
    category: "conflict",
    status: 409,
    message: "This email address is already used by another Narriflow account. Contact support to merge them.",
  });
}

function accountSuspended(): AuthenticatedRequestFailure {
  return new AuthenticatedRequestFailure({
    code: "account_suspended",
    category: "authorization",
    status: 403,
    message: "This account is suspended. Contact support.",
  });
}

function authenticationUnavailable(): AuthenticatedRequestFailure {
  return new AuthenticatedRequestFailure({
    code: "authentication_unavailable",
    category: "unavailable",
    status: 503,
    message: "Sign-in is temporarily unavailable. Try again shortly.",
    retryAfterSeconds: 5,
  });
}

export function createRequestPolicyRuntime(
  options: RequestPolicyRuntimeOptions,
): RequestPolicyRuntime {
  async function loadUser(clerkUserId: string): Promise<AppUser | null> {
    try {
      return await options.loadAppUser(clerkUserId);
    } catch (error) {
      // The session is valid; only the Clerk directory lookup that
      // provisions or refreshes the App User could not be answered.
      if (error instanceof ClerkDirectoryUnavailableError) throw authenticationUnavailable();
      // A deleted or unknown identity holds a token that no longer names anyone: sign it out (401), not a 500.
      if (error instanceof ClerkIdentityDeletedError || isClerkNotFound(error)) return null;
      if (error instanceof ClerkEmailConflictError) throw emailConflict();
      if (error instanceof AccountSuspendedError) throw accountSuspended();
      throw error;
    }
  }

  return {
    policy: createAuthenticatedRequestPolicy(options.policy),
    rateLimit: options.policy.rateLimit,
    actorsFor(request) {
      const session = once(async () => {
        const result = await options.authenticate(request);
        if (result.status === "authenticated") return result.identity;
        if (result.status === "unavailable") {
          throw authenticationUnavailable();
        }
        return null;
      });
      const supportToken = request.headers.get(SUPPORT_SESSION_HEADER);
      const identity = once(async () => {
        if (supportToken !== null) throw supportSessionViewOnly(request.method);
        const verified = await session();
        return verified && options.adminOrigin && verified.azp === options.adminOrigin ? null : verified;
      });
      const appUser = once(async () => {
        const verified = await identity();
        return verified ? loadUser(verified.clerkUserId) : null;
      });
      const signedIn = once(async (): Promise<SignedInActorScope | null> => {
        const user = await appUser();
        if (!user) return null;
        const { id, ...rest } = user;
        return { ...rest, actorUserId: id };
      });
      const workspace = once(async (): Promise<BrowserActorScope | null> => {
        const verified = await identity();
        if (!verified) return null;
        const hint = request.headers.get(WORKSPACE_HEADER)?.trim() || undefined;
        if (hint !== undefined && options.isWorkspaceHint?.(hint) === false) throw malformedWorkspaceHeader();
        const fast = await options.readWorkspaceActor?.(verified.clerkUserId, hint);
        let user: AppUser;
        let context: WorkspaceActorContext | null;
        if (fast) {
          ({ user, context } = fast);
        } else {
          const loaded = await appUser();
          if (!loaded) return null;
          user = loaded;
          context = await options.resolveScopedWorkspace(user, hint);
        }
        // An absent or removed selection never falls through to another Workspace.
        if (!context || context.userId !== user.id) {
          throw workspaceSelectionChanged();
        }
        return browserActor(user, context);
      });
      const adminSession = once(async () => {
        const verified = await session();
        if (!verified || !options.adminOrigin || supportToken !== null) return null;
        // A missing audience is refused, and so is a session staff opened as someone else.
        return verified.azp === options.adminOrigin && !verified.act ? verified : null;
      });
      const staff = once(async () => {
        const verified = await adminSession();
        return verified
          ? resolveStaffActor(verified, {
              allowlist: options.staffAllowlist,
              directory: options.staffDirectory ?? staffDirectory,
              provision: loadUser,
            })
          : null;
      });
      const supportActor = once(async (): Promise<BrowserActorScope | null> => {
        const verified = await session();
        if (!verified) return null;
        // The caller is the staff member in the customer app: never a dashboard or impersonation session.
        const own = !verified.act && !(options.adminOrigin && verified.azp === options.adminOrigin);
        const viewed = own && supportToken !== null
          ? await resolveSupportActor({
              token: supportToken,
              identity: verified,
              allowlist: options.staffAllowlist,
              staffDirectory: options.staffDirectory ?? staffDirectory,
              sessions: options.supportSessions ?? supportSessionDirectory,
              now: options.supportSessionNow?.() ?? new Date(),
            })
          : null;
        if (!viewed) throw supportSessionEnded();
        return { ...browserActor(viewed.user, viewed.context), supportSession: viewed.supportSession };
      });
      async function support(admission: "signed_in" | "workspace") {
        const actor = await supportActor();
        if (!actor) return null;
        const hint = request.headers.get(WORKSPACE_HEADER)?.trim() || undefined;
        const required = admission === "workspace" || hint !== undefined;
        if (required && hint !== actor.workspaceId) throw workspaceSelectionChanged();
        return actor;
      }
      return { session, identity, signedIn, workspace, adminSession, staff, support };
    },
  };
}

function logDiagnostic(
  diagnostic: Parameters<
    NonNullable<AuthenticatedRequestPolicyDependencies["recordDiagnostic"]>
  >[0],
): void {
  console.warn(
    JSON.stringify({
      level: diagnostic.disposition === "failed" ? "error" : "info",
      message: "authenticated_request_decision",
      ...diagnostic,
    }),
  );
}

/** Production wiring: Clerk Bearer verification, the shared Prisma client and rate limiter. */
export function createProductionRequestPolicyRuntime(config: {
  authenticate: RequestPolicyRuntimeOptions["authenticate"];
  clerkClient: ClerkUserDirectory;
  staffAllowlist: StaffAllowlist;
  adminOrigin: string | null;
}): RequestPolicyRuntime {
  return createRequestPolicyRuntime({
    authenticate: config.authenticate,
    loadAppUser: (clerkUserId) =>
      getAppUserForClerkIdentity(clerkUserId, config.clerkClient),
    resolveScopedWorkspace: resolveScopedWorkspaceContext,
    readWorkspaceActor: readWorkspaceRequestActor,
    isWorkspaceHint: isWorkspaceId,
    staffAllowlist: config.staffAllowlist,
    adminOrigin: config.adminOrigin,
    policy: {
      async resolveProject(input) {
        const prisma = getPrismaClient();
        if (!prisma) {
          throw new Error("DATABASE_URL is required for Project admission");
        }
        return resolveAuthenticatedProject(prisma, input);
      },
      rateLimit: ({ key, limit, windowSeconds }) =>
        checkRateLimit(key, limit, windowSeconds),
      now: Date.now,
      recordDiagnostic: logDiagnostic,
    },
  });
}
