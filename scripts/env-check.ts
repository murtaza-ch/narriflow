import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv as parseDotEnv } from "node:util";
import ts from "typescript";

export type EnvironmentValues = Record<string, string>;

export interface EnvironmentCheckIssue {
  message: string;
}

function parseEnv(text: string): EnvironmentValues {
  return parseDotEnv(text);
}

export function readEnvFile(path: string): EnvironmentValues {
  return parseEnv(readFileSync(path, "utf8"));
}

function required(values: EnvironmentValues, key: string, label: string, issues: EnvironmentCheckIssue[]) {
  if (!values[key]?.trim()) issues.push({ message: `${label} is missing ${key}` });
  return values[key]?.trim() ?? "";
}

function databaseIdentity(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return null;
    const isNeonHost = url.hostname.toLowerCase().endsWith(".neon.tech");
    const host = isNeonHost ? url.hostname.toLowerCase().replace(/-pooler(?=\.)/, "") : url.hostname.toLowerCase();
    const port = url.port || "5432";
    const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    const schema = url.searchParams.get("schema") || "public";
    if (!host || !database) return null;
    return `${host}|${port}|${database}|${schema}`;
  } catch {
    return null;
  }
}

export interface EnvironmentFiles {
  api: EnvironmentValues;
  web: EnvironmentValues;
  db: EnvironmentValues;
  /** `apps/admin/.env.local`, absent on machines that do not run the admin dashboard. */
  admin?: EnvironmentValues;
}

/** Variable name prefixes that belong to the API: a web file should not carry them. */
const BACKEND_NAME_PREFIXES = [
  "DATABASE_", "DIRECT_URL", "R2_", "UPSTASH_", "STRIPE_", "NEXT_PUBLIC_STRIPE_", "OPENAI_", "ELEVENLABS_", "RESEND_",
  "SOCIAL_", "TIKTOK_", "GOOGLE_CLIENT_", "META_", "LINKEDIN_", "X_CLIENT_", "ZOOM_", "REVIEW_", "CLERK_WEBHOOK_",
  "CLERK_OAUTH_", "MCP_", "PEXELS_", "GENERATED_", "NARRIFLOW_EMAIL_", "PLATFORM_STAFF_", "ALERT_WEBHOOK_", "HEARTBEAT_", "SUMMARY_HEARTBEAT_",
  "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_ANALYTICS_",
] as const;

/** Names (never values) of backend settings present in the web file. Vercel must not hold them either. */
export function webBackendVariables(web: EnvironmentValues): string[] {
  return Object.keys(web)
    .filter((name) => !name.startsWith("NEXT_PUBLIC_") || name.startsWith("NEXT_PUBLIC_STRIPE_"))
    .filter((name) => BACKEND_NAME_PREFIXES.some((prefix) => name.startsWith(prefix)))
    .sort();
}

function originOf(value: string | undefined): string | null {
  try {
    return value?.trim() ? new URL(value.trim()).origin : null;
  } catch {
    return null;
  }
}

function originList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => originOf(entry))
    .filter((entry): entry is string => entry !== null);
}

function sameWhenEither(a: EnvironmentValues, aKey: string, b: EnvironmentValues, bKey: string, message: string, issues: EnvironmentCheckIssue[]) {
  if ((a[aKey]?.trim() ?? "") !== (b[bKey]?.trim() ?? "")) issues.push({ message });
}

/** The dashboard is a browser bundle with its own origin; its file is checked only where one exists. */
function checkAdmin(api: EnvironmentValues, admin: EnvironmentValues | undefined, issues: EnvironmentCheckIssue[]) {
  const adminOrigin = originOf(api.ADMIN_ORIGIN);
  if (api.ADMIN_ORIGIN?.trim() && (!adminOrigin || adminOrigin === originOf(api.WEB_ORIGIN))) {
    issues.push({ message: "api ADMIN_ORIGIN must be an origin of its own, not the web origin" });
  }
  if (!admin) return;
  if (!adminOrigin) issues.push({ message: "api is missing ADMIN_ORIGIN, so it answers 404 to the admin dashboard" });
  for (const [adminKey, apiKey] of [["VITE_API_URL", "API_ORIGIN"], ["VITE_WEB_URL", "WEB_ORIGIN"]] as const) {
    const value = required(admin, adminKey, "admin", issues);
    if (value && originOf(value) !== originOf(api[apiKey])) {
      issues.push({ message: `admin ${adminKey} and api ${apiKey} are not the same origin` });
    }
  }
  required(admin, "VITE_CLERK_PUBLISHABLE_KEY", "admin", issues);
  sameWhenEither(api, "CLERK_PUBLISHABLE_KEY", admin, "VITE_CLERK_PUBLISHABLE_KEY", "api CLERK_PUBLISHABLE_KEY and admin VITE_CLERK_PUBLISHABLE_KEY do not agree", issues);
  for (const name of Object.keys(admin)) {
    if (!name.startsWith("VITE_")) issues.push({ message: `admin env file holds ${name}; it takes only VITE_ settings, which are public` });
  }
}

export function checkEnvironmentValues({ api, web, db, admin }: EnvironmentFiles): EnvironmentCheckIssue[] {
  const issues: EnvironmentCheckIssue[] = [];
  const apiDatabase = required(api, "DATABASE_URL", "api", issues);
  const dbDatabase = required(db, "DATABASE_URL", "db", issues);
  const directDatabase = required(db, "DIRECT_URL", "db", issues);
  const databaseIdentities: [string, string | null][] = [
    ["api DATABASE_URL", databaseIdentity(apiDatabase)],
    ["db DATABASE_URL", databaseIdentity(dbDatabase)],
    ["db DIRECT_URL", databaseIdentity(directDatabase)],
  ];
  for (const [label, values] of [["api", api]] as const) {
    if (values.DIRECT_URL?.trim()) {
      databaseIdentities.push([`${label} DIRECT_URL`, databaseIdentity(values.DIRECT_URL.trim())]);
    }
  }
  for (const [label, identity] of databaseIdentities) {
    if (!identity) issues.push({ message: `${label} is not a valid PostgreSQL URL` });
  }
  const validDatabaseIdentities = databaseIdentities.map(([, identity]) => identity).filter(Boolean);
  if (validDatabaseIdentities.length === databaseIdentities.length && new Set(validDatabaseIdentities).size !== 1) {
    issues.push({ message: "api and db PostgreSQL identities do not agree" });
  }

  // Origins: the browser calls the API directly; humans are sent to the web app.
  const apiOrigin = required(api, "API_ORIGIN", "api", issues);
  const webOrigin = required(api, "WEB_ORIGIN", "api", issues);
  required(api, "CLERK_AUTHORIZED_PARTIES", "api", issues);
  const publicApiUrl = required(web, "NEXT_PUBLIC_API_URL", "web", issues);
  const publicAppUrl = required(web, "NEXT_PUBLIC_APP_URL", "web", issues);
  if (apiOrigin && publicApiUrl && originOf(apiOrigin) !== originOf(publicApiUrl)) {
    issues.push({ message: "web NEXT_PUBLIC_API_URL and api API_ORIGIN are not the same origin" });
  }
  if (webOrigin && publicAppUrl && originOf(webOrigin) !== originOf(publicAppUrl)) {
    issues.push({ message: "web NEXT_PUBLIC_APP_URL and api WEB_ORIGIN are not the same origin" });
  }
  const webOriginValue = originOf(webOrigin);
  if (webOriginValue) {
    const cors = originList(api.CORS_ALLOWED_ORIGINS);
    if (cors.length > 0 && !cors.includes(webOriginValue)) {
      issues.push({ message: "api CORS_ALLOWED_ORIGINS does not include WEB_ORIGIN" });
    }
    if (!originList(api.CLERK_AUTHORIZED_PARTIES).includes(webOriginValue)) {
      issues.push({ message: "api CLERK_AUTHORIZED_PARTIES does not include WEB_ORIGIN" });
    }
  }

  // Clerk: the API verifies the tokens that the web app's Clerk instance issues.
  required(web, "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "web", issues);
  required(web, "CLERK_SECRET_KEY", "web", issues);
  required(api, "CLERK_SECRET_KEY", "api", issues);
  required(api, "CLERK_PUBLISHABLE_KEY", "api", issues);
  sameWhenEither(api, "CLERK_PUBLISHABLE_KEY", web, "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "api CLERK_PUBLISHABLE_KEY and web NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY do not agree", issues);
  sameWhenEither(api, "CLERK_SECRET_KEY", web, "CLERK_SECRET_KEY", "api and web CLERK_SECRET_KEY values do not agree", issues);
  sameWhenEither(api, "NEXT_PUBLIC_GOOGLE_CLIENT_ID", web, "NEXT_PUBLIC_GOOGLE_CLIENT_ID", "api and web NEXT_PUBLIC_GOOGLE_CLIENT_ID values do not agree", issues);

  required(api, "R2_ACCOUNT_ID", "api", issues);
  required(api, "R2_BUCKET", "api", issues);
  // Clip selection and social publishing have no defaults for these.
  for (const key of ["OPENAI_SELECTION_MAX_IN_FLIGHT_REQUESTS", "OPENAI_SELECTION_MAX_ESTIMATED_TOKENS"]) {
    const value = required(api, key, "api", issues);
    if (value && !(Number.isSafeInteger(Number(value)) && Number(value) > 0)) issues.push({ message: `api ${key} must be a positive integer` });
  }
  const checkpointKey = required(api, "SOCIAL_PUBLICATION_CHECKPOINT_KEY", "api", issues);
  if (checkpointKey && checkpointKey.length < 32) issues.push({ message: "api SOCIAL_PUBLICATION_CHECKPOINT_KEY must contain at least 32 characters" });
  for (const name of Object.keys(api)) {
    if (name.endsWith("_JSON") && api[name]?.trim()) {
      try { JSON.parse(api[name]!); }
      catch { issues.push({ message: `api ${name} must contain valid JSON` }); }
    }
    if ((name.startsWith("UPSTASH_") || name.startsWith("WORKER_HEALTH_") || name === "WORKER_URL" || name === "WORKER_APP_BASE_URL") && api[name]?.trim()) {
      issues.push({ message: `api still configures obsolete ${name}` });
    }
  }
  checkAdmin(api, admin, issues);
  return issues;
}

/** Bucket/account bindings and signing credentials must select one resource. */
export function checkStorageBindings(api: EnvironmentValues, config: { account_id?: string; r2_buckets?: Array<{ binding?: string; bucket_name?: string }> }): EnvironmentCheckIssue[] {
  const issues: EnvironmentCheckIssue[] = [];
  if (!config.account_id || config.account_id !== api.R2_ACCOUNT_ID) issues.push({ message: "api R2_ACCOUNT_ID and Wrangler account_id do not agree" });
  const bucket = config.r2_buckets?.filter(value => value.binding === "MEDIA_BUCKET");
  if (bucket?.length !== 1 || bucket[0]?.bucket_name !== api.R2_BUCKET) issues.push({ message: "api R2_BUCKET and Wrangler MEDIA_BUCKET do not agree" });
  return issues;
}

/** One Hyperdrive config per Database Lane: each binding once, on its own created config, and nothing else. */
export function checkHyperdriveBindings(config: { hyperdrive?: Array<{ binding?: string; id?: string }> }): EnvironmentCheckIssue[] {
  const issues: EnvironmentCheckIssue[] = [];
  const bindings = config.hyperdrive ?? [];
  const lanes = ["HYPERDRIVE_WEB", "HYPERDRIVE_EXEC"];
  for (const lane of lanes) {
    const found = bindings.filter(value => value.binding === lane);
    if (found.length !== 1) issues.push({ message: `Wrangler must bind ${lane} exactly once` });
    else if (!/^[0-9a-f]{32}$/.test(found[0]?.id ?? "")) issues.push({ message: `Wrangler ${lane} id is missing or a placeholder; run the database:roles script in apps/api` });
  }
  for (const { binding } of bindings) {
    if (!lanes.includes(binding ?? "")) issues.push({ message: `Wrangler still binds obsolete ${binding}` });
  }
  const ids = bindings.map(value => value.id).filter(Boolean);
  if (new Set(ids).size !== ids.length) issues.push({ message: "Wrangler Hyperdrive bindings must not share one id" });
  return issues;
}

export const ENVIRONMENT_FILES = {
  api: "apps/api/.dev.vars",
  web: "apps/web/.env.local",
  db: "packages/db/.env",
} as const;

export const ADMIN_ENVIRONMENT_FILE = "apps/admin/.env.local";

export function runEnvironmentCheck(root = process.cwd()): { issues: EnvironmentCheckIssue[]; warnings: string[] } {
  const issues: EnvironmentCheckIssue[] = [];
  for (const name of [".env", ".env.local", ".env.development", ".env.development.local", ".env.test", ".env.test.local", ".env.production", ".env.production.local"]) {
    if (existsSync(resolve(root, name))) issues.push({ message: `root ${name} is not supported; use app-specific env files` });
  }
  for (const [label, path] of Object.entries(ENVIRONMENT_FILES)) {
    if (!existsSync(resolve(root, path))) issues.push({ message: `${label} env file is missing (${path})` });
  }
  if (issues.length > 0) return { issues, warnings: [] };
  const files = Object.fromEntries(
    Object.entries(ENVIRONMENT_FILES).map(([label, path]) => [label, readEnvFile(resolve(root, path))]),
  ) as unknown as EnvironmentFiles;
  const adminFile = resolve(root, ADMIN_ENVIRONMENT_FILE);
  if (existsSync(adminFile)) files.admin = readEnvFile(adminFile);
  const leftovers = webBackendVariables(files.web);
  const config = ts.readConfigFile(resolve(root, "apps/api/wrangler.jsonc"), ts.sys.readFile);
  return {
    issues: [...checkEnvironmentValues(files), ...(config.error ? [{ message: "Wrangler configuration could not be read" }] : [...checkStorageBindings(files.api, config.config), ...checkHyperdriveBindings(config.config)])],
    warnings: leftovers.length > 0
      ? [`web env file still holds backend settings (remove them locally and on Vercel): ${leftovers.join(", ")}`]
      : [],
  };
}

if (import.meta.main) {
  const { issues, warnings } = runEnvironmentCheck();
  for (const warning of warnings) console.warn(`warning: ${warning}`);
  if (issues.length > 0) {
    console.error("Environment check failed:");
    for (const issue of issues) console.error(`- ${issue.message}`);
    process.exitCode = 1;
  } else {
    console.log("Environment check passed: API, web and migration files agree on database, origins, Clerk, storage and Hyperdrive bindings.");
  }
}
