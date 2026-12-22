import { type SupportSessionCredential, supportSessionCredential } from "@narriflow/api-client/core";

/**
 * The support session of this browser tab. `sessionStorage`, so no other tab
 * has it and nothing keeps it once the tab closes.
 */
const KEY = "narriflow:support-session";

export function readSupportSession(): SupportSessionCredential | null {
  try {
    return supportSessionCredential(window.sessionStorage.getItem(KEY));
  } catch {
    // No window (server render) or blocked storage: not a support session.
    return null;
  }
}

/** False when the token is not one, or this browser will not store it. */
export function storeSupportSession(token: string): boolean {
  if (!supportSessionCredential(token)) return false;
  try {
    window.sessionStorage.setItem(KEY, token);
    return true;
  } catch {
    return false;
  }
}

export function clearSupportSession(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was stored.
  }
}
