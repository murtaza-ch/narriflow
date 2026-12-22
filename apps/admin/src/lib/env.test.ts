import { describe, expect, test } from "bun:test";
import { parseEnv } from "./env";

const valid = {
  VITE_API_URL: "http://localhost:4000",
  VITE_CLERK_PUBLISHABLE_KEY: "pk_test_abc",
  VITE_WEB_URL: "http://localhost:3000",
  VITE_APP_ENV: "development",
};

describe("environment", () => {
  test("accepts the four public values", () => {
    expect(parseEnv(valid)).toMatchObject({ ok: true, env: { apiUrl: "http://localhost:4000", appEnv: "development" } });
  });

  test("names every variable that is missing", () => {
    const result = parseEnv({});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((problem) => problem.split(" ")[0]).sort()).toEqual(Object.keys(valid).sort());
  });

  test("never repeats a value, so a secret pasted in the wrong place stays hidden", () => {
    const result = parseEnv({ ...valid, VITE_CLERK_PUBLISHABLE_KEY: "sk_live_do_not_print", VITE_API_URL: "ftp://secret-host" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toHaveLength(2);
    expect(result.problems.join(" ")).not.toMatch(/sk_live|secret-host/);
  });
});
