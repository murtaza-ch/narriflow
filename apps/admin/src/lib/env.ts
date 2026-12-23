import { z } from "zod";

const httpUrl = z.url({ protocol: /^https?$/, error: "must be an http(s) URL" });

const envSchema = z.object({
  VITE_API_URL: httpUrl,
  VITE_CLERK_PUBLISHABLE_KEY: z
    .string({ error: "is missing" })
    .regex(/^pk_(test|live)_/, "must be a Clerk publishable key"),
  VITE_WEB_URL: httpUrl,
  VITE_APP_ENV: z.enum(["development", "production"], {
    error: "must be development or production",
  }),
});

export interface AdminEnv {
  apiUrl: string;
  clerkPublishableKey: string;
  webUrl: string;
  appEnv: "development" | "production";
}

export type EnvResult =
  | { ok: true; env: AdminEnv }
  | { ok: false; problems: string[] };

/** Problems name the variable and the rule, never the value. */
export function parseEnv(values: Record<string, unknown>): EnvResult {
  const parsed = envSchema.safeParse(values);
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map(
        (issue) => `${issue.path.join(".")} ${issue.message}`,
      ),
    };
  }
  return {
    ok: true,
    env: {
      apiUrl: parsed.data.VITE_API_URL,
      clerkPublishableKey: parsed.data.VITE_CLERK_PUBLISHABLE_KEY,
      webUrl: parsed.data.VITE_WEB_URL,
      appEnv: parsed.data.VITE_APP_ENV,
    },
  };
}
