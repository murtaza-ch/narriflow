import type { StaffActor } from "@narriflow/auth";
import type { AdminActionRequest } from "@narriflow/services/admin/admin-action";
import { staffCan } from "@narriflow/validators/admin/permissions";
import { API_PLATFORM_ERROR_CODES } from "@narriflow/validators/api/errors";
import type { Context, MiddlewareHandler } from "hono";
import { routePath } from "hono/route";
import type { StaffDeclaration } from "./admission";
import type { ApiEnv } from "./env";
import {
  failureResponse,
  GENERIC_SERVER_MESSAGE,
  jsonError,
  markEnvelope,
  requestIdOf,
} from "./errors";
import { getIdempotencyKey, requireIdempotencyKey } from "./idempotency";
import { RATE_TIERS } from "./limits";
import type { AuthenticatedRequestFailureValue } from "./request-policy";

/** A step-up route needs the session's first factor verified fewer than this many minutes ago. */
export const STEP_UP_MINUTES = 10;

type Refusal = Omit<AuthenticatedRequestFailureValue, "requestId">;

const SIGN_IN: Refusal = {
  code: "authentication_required",
  category: "authentication",
  status: 401,
  message: "Sign in to continue.",
};
const STAFF_REQUIRED: Refusal = {
  code: "staff_required",
  category: "authorization",
  status: 403,
  message: "This area is restricted to platform staff.",
};
const CAPABILITY_DENIED: Refusal = {
  code: "capability_denied",
  category: "authorization",
  status: 403,
  message: "Your staff role does not allow this.",
};
const REVERIFY: Refusal = {
  code: API_PLATFORM_ERROR_CODES.reverificationRequired,
  category: "authorization",
  status: 403,
  message: "Confirm it is you to continue.",
};
const LIMITER_UNAVAILABLE: Refusal = {
  code: "mutations_unavailable",
  category: "unavailable",
  status: 503,
  message: "New mutations are paused while the request limiter is unavailable",
  retryAfterSeconds: 5,
};

function recentlyVerified(fva: readonly [number, number] | null): boolean {
  const minutes = fva?.[0];
  // -1 means the factor was never verified.
  return minutes !== undefined && minutes >= 0 && minutes < STEP_UP_MINUTES;
}

/**
 * Staff admission, declared per route as `{ kind: "staff", permission }`: a
 * verified session minted for the admin origin, a live staff record whose role
 * holds the permission, and for `stepUp` routes a recent first factor. A
 * refusal happens here, before any audit row. Staff get their own limits,
 * keyed by person, and never a Workspace.
 */
export function admitStaff(declaration: StaffDeclaration): MiddlewareHandler<ApiEnv> {
  const requireKey = requireIdempotencyKey();
  return async (c, next) => {
    const runtime = c.get("policyRuntime");
    const actors = c.get("requestActors");
    if (!runtime || !actors) throw new Error("installRequestPolicy must precede admin routes");
    const requestId = requestIdOf(c);
    const refuse = (failure: Refusal) => markEnvelope(c, failureResponse({ ...failure, requestId }));
    const mutation = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);

    if (!(await actors.session())) return refuse(SIGN_IN);
    const session = await actors.adminSession();
    if (!session) return refuse(STAFF_REQUIRED);
    const tier = mutation ? RATE_TIERS.adminMutation : RATE_TIERS.adminRead;
    const check = await runtime.rateLimit({
      key: `api-admin-${mutation ? "mutation" : "read"}:${session.clerkUserId}`,
      ...tier,
    });
    if (mutation && check.availability === "unavailable") return refuse(LIMITER_UNAVAILABLE);
    if (!check.allowed) {
      return refuse({
        code: "rate_limited",
        category: "rate_limit",
        status: 429,
        message: "Too many requests. Wait before trying again.",
        retryAfterSeconds: Math.max(1, Math.ceil(check.retryAfterSeconds ?? tier.windowSeconds)),
      });
    }
    const staff = await actors.staff();
    if (!staff) return refuse(STAFF_REQUIRED);
    if (!staffCan(staff.role, declaration.permission)) return refuse(CAPABILITY_DENIED);
    if (declaration.stepUp && !recentlyVerified(session.fva)) return refuse(REVERIFY);

    c.set("staff", staff);
    c.set("staffDeclaration", declaration);
    if (!mutation) return next();

    // Read before `next`: later handlers move the request's route index on.
    const route = routePath(c);
    // Every mutation is keyed, so a retry answers with the first outcome.
    await requireKey(c, async () => {
      await next();
    });
    if (c.res.status < 400 && !c.get("adminAudited")) {
      console.warn(
        JSON.stringify({
          level: "error",
          message: "admin_mutation_without_audit",
          method: c.req.method,
          route,
          requestId,
        }),
      );
      c.res = markEnvelope(c, jsonError(500, "internal_error", GENERIC_SERVER_MESSAGE, requestId));
    }
  };
}

export function getStaff(c: Context<ApiEnv>): StaffActor {
  const staff = c.get("staff");
  if (!staff) throw new Error("Staff admission did not admit this route");
  return staff;
}

/**
 * What `adminActions.database` or `.provider` needs from the request: the
 * admitted staff member, the route's declared audit name, the request ID and
 * the Idempotency-Key. Pass the validated input, never the raw body.
 */
export function adminActionRequest(
  c: Context<ApiEnv>,
  fields: Pick<AdminActionRequest, "target" | "input" | "reason">,
): AdminActionRequest {
  const { userId, email, role } = getStaff(c);
  const action = c.get("staffDeclaration")?.audit;
  if (!action) throw new Error(`Route ${routePath(c)} declares no audit action`);
  return {
    ...fields,
    staff: { userId, email, role },
    action,
    idempotencyKey: getIdempotencyKey(c),
    requestId: requestIdOf(c),
    onRecorded({ replayed }) {
      c.set("adminAudited", true);
      if (replayed) c.header("Idempotent-Replayed", "true");
    },
  };
}
