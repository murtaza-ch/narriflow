/** Ways Clerk can ask someone to prove it is them again. Social sign-in is not one. */
const RECHECKABLE = new Set(["password", "email_code", "phone_code", "passkey", "enterprise_sso"]);

export const NO_FACTOR_MESSAGE =
  "Your account has no way to confirm it is you: a Google sign-in cannot be checked again. Open the account menu, choose Manage account, add a password or passkey under Security, then try again.";

/** `null` means Clerk did not say, so its own dialog is left to decide. */
export function canReverify(factors: readonly { strategy: string }[] | null): boolean {
  return factors === null || factors.some((factor) => RECHECKABLE.has(factor.strategy));
}
