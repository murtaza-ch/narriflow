import { SUPPORT_SESSION_HEADER, SUPPORT_SESSION_PAGE, supportSessionIdOf } from "@narriflow/validators/admin/support-sessions";

export { SUPPORT_SESSION_HEADER, SUPPORT_SESSION_PAGE };

/** A staff member's view-only session in one browser tab. The token is the credential; never log it. */
export interface SupportSessionCredential {
  /** Not secret. Names the isolated cache scope. */
  sessionId: string;
  token: string;
}

/** Null when the token is not shaped like one. Whether it is live is the API's answer. */
export function supportSessionCredential(token: string | null | undefined): SupportSessionCredential | null {
  const sessionId = token ? supportSessionIdOf(token) : null;
  return token && sessionId ? { sessionId, token } : null;
}

const SCOPE_PREFIX = "support:";

/** The scope user of a support session: its cache never mixes with anyone's own. */
export function supportScopeUserId(sessionId: string): string {
  return `${SCOPE_PREFIX}${sessionId}`;
}

export function isSupportScopeUserId(userId: string): boolean {
  return userId.startsWith(SCOPE_PREFIX);
}

/** The API path of the one write a support session makes. */
export const SUPPORT_SESSION_END_PATH = "/api/session/support-session/end";
