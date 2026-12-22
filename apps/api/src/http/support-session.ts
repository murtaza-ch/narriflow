import {
  resolveStaffActor,
  type StaffAllowlist,
  type StaffDirectory,
  type SupportSessionDirectory,
  type SupportSessionRecord,
  type VerifiedClerkIdentity,
} from "@narriflow/auth";
import { hashSupportToken } from "@narriflow/services/admin/support-sessions";
import { staffCan } from "@narriflow/validators/admin/permissions";
import { supportSessionIdOf } from "@narriflow/validators/admin/support-sessions";
import { API_PLATFORM_ERROR_CODES } from "@narriflow/validators/api/errors";
import { AuthenticatedRequestFailure, type SupportSessionScope } from "./request-policy";

/** Everything a support session may not do answers this. */
export function supportSessionViewOnly(method: string): AuthenticatedRequestFailure {
  return new AuthenticatedRequestFailure({
    code: API_PLATFORM_ERROR_CODES.supportSessionViewOnly,
    category: "authorization",
    status: 403,
    message:
      method === "GET" || method === "HEAD"
        ? "Not available in a support session."
        : "This support session can only view. Changes are turned off.",
  });
}

/** One answer for every reason a session does not open, so it says nothing about which. */
export function supportSessionEnded(): AuthenticatedRequestFailure {
  return new AuthenticatedRequestFailure({
    code: API_PLATFORM_ERROR_CODES.supportSessionEnded,
    category: "authorization",
    status: 403,
    message: "This support session has ended. Start a new one from the dashboard.",
  });
}

/**
 * Whom a support token lets this caller view right now, or null. Every
 * fact is read for this request: the caller is the staff member who started the
 * session and still holds the permission, the session is live, and the person
 * viewed is still an active member of a Workspace that is open.
 */
export async function resolveSupportActor(input: {
  token: string;
  identity: VerifiedClerkIdentity;
  allowlist: StaffAllowlist;
  staffDirectory: StaffDirectory;
  sessions: SupportSessionDirectory;
  now: Date;
}): Promise<(NonNullable<SupportSessionRecord["member"]> & { supportSession: SupportSessionScope }) | null> {
  if (!supportSessionIdOf(input.token)) return null;
  const staff = await resolveStaffActor(input.identity, {
    allowlist: input.allowlist,
    directory: input.staffDirectory,
    // Whoever started a session already has an account; this path creates none.
    provision: async () => undefined,
  });
  if (!staff || !staffCan(staff.role, "support_session.start")) return null;
  const session = await input.sessions.read(hashSupportToken(input.token));
  if (!session || session.staffUserId !== staff.userId) return null;
  if (session.endedAt || session.expiresAt <= input.now) return null;
  if (session.workspaceStatus === "closed" || session.workspaceStatus === "suspended") return null;
  const member = session.member;
  if (!member || member.user.deletedAt || member.user.suspendedAt) return null;
  return {
    ...member,
    supportSession: {
      id: session.id,
      staff: { userId: staff.userId, email: staff.email, role: staff.role },
      expiresAt: session.expiresAt,
    },
  };
}
