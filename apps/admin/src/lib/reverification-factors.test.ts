import { describe, expect, test } from "bun:test";
import { canReverify } from "./reverification-factors";

describe("step-up factors", () => {
  test("a social-only account cannot be checked again", () => {
    expect(canReverify([{ strategy: "oauth_google" }, { strategy: "reset_password_email_code" }])).toBe(false);
    expect(canReverify([])).toBe(false);
  });

  test("a password or passkey can", () => {
    expect(canReverify([{ strategy: "oauth_google" }, { strategy: "passkey" }])).toBe(true);
    expect(canReverify([{ strategy: "password" }])).toBe(true);
  });

  test("leaves it to Clerk when Clerk did not say", () => {
    expect(canReverify(null)).toBe(true);
  });
});
