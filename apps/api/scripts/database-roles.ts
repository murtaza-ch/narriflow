#!/usr/bin/env bun
/**
 * Creates or repairs the two Database Lane roles and their Hyperdrive configs (docs/runbooks/environments.md).
 *
 *   bun run --cwd apps/api database:roles                                 # reads the current state, prints the plan
 *   bun run --cwd apps/api database:roles -- --apply                      # changes only what is missing
 *   bun run --cwd apps/api database:roles -- --apply --rotate=web         # also sets a new password for one lane
 *
 * It reads DIRECT_URL (the owner) from packages/db/.env and the Cloudflare login from Wrangler. A role password is
 * made here and sent to Postgres as a bound value and to Cloudflare in an HTTPS body. Wrangler's own
 * `hyperdrive create` takes a password only as a process argument, so this calls the API it calls.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import pg from "pg";
import ts from "typescript";

const OWNER = "neondb_owner";
const ORIGIN_CONNECTION_LIMIT = 30;
const LANES = [
  { lane: "web", binding: "HYPERDRIVE_WEB", role: "narriflow_web", configName: "narriflow-dev-web" },
  { lane: "exec", binding: "HYPERDRIVE_EXEC", role: "narriflow_exec", configName: "narriflow-dev-exec" },
] as const;
type Lane = (typeof LANES)[number];
const ROLES = LANES.map(({ role }) => role);

export interface RoleDatabase { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }
export interface Origin { host: string; port: number; database: string }
interface HyperdriveConfig {
  id: string; name: string; origin_connection_limit?: number;
  origin: { host?: string; port?: number; database?: string; user?: string };
  caching?: { disabled?: boolean };
}

/** The password travels as a bound value (`setPassword`), and this block reads it. `pg_stat_statements` keeps the
 * text of each statement a client sends, so the text must not hold it; Neon refuses a pre-hashed password. */
const setPassword = "SELECT set_config('narriflow.role_password', $1, true)";
const useLanePassword = (role: string) => `DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN
    EXECUTE format('ALTER ROLE ${role} PASSWORD %L', current_setting('narriflow.role_password'));
  ELSE
    EXECUTE format('CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L', current_setting('narriflow.role_password'));
  END IF;
END $$`;

/** Safe to repeat. Both roles get the same rights: the split measures and isolates, it does not authorize. */
export function grantStatements(database: string): string[] {
  const roles = ROLES.join(", ");
  const later = `ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA public`;
  return [
    ...ROLES.map(role => `ALTER ROLE ${role} LOGIN NOCREATEDB NOCREATEROLE`),
    `GRANT CONNECT ON DATABASE "${database.replaceAll('"', '""')}" TO ${roles}`,
    `GRANT USAGE ON SCHEMA public TO ${roles}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${roles}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${roles}`,
    `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${roles}`,
    `${later} GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${roles}`,
    `${later} GRANT USAGE, SELECT ON SEQUENCES TO ${roles}`,
    `${later} GRANT EXECUTE ON FUNCTIONS TO ${roles}`,
  ];
}

const READ_STATE = `SELECT current_user AS "user", current_setting('pg_stat_statements.track', true) AS "track",
  ARRAY(SELECT rolname::text FROM pg_roles WHERE rolname = ANY($1)) AS "roles"`;

/** A GRANT the owner cannot make is only a warning, and some attributes cannot be repaired in SQL on Neon, so the
 * result is read back before the commit. */
const READ_RESULT = `SELECT r.rolname AS "role",
  r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls) AS "limited",
  ARRAY(SELECT m.roleid::regrole::text FROM pg_auth_members m WHERE m.member = r.oid) AS "memberships",
  ARRAY(SELECT c.oid::regclass::text FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
    AND NOT (has_table_privilege(r.oid, c.oid, 'SELECT') AND has_table_privilege(r.oid, c.oid, 'INSERT')
      AND has_table_privilege(r.oid, c.oid, 'UPDATE') AND has_table_privilege(r.oid, c.oid, 'DELETE'))) AS "missing"
FROM pg_roles r WHERE r.rolname = ANY($1)`;

export function parseArguments(args: readonly string[]): { apply: boolean; rotate: Lane["lane"][] } {
  const rotate: Lane["lane"][] = [];
  let apply = false;
  for (const argument of args) {
    const lane = LANES.find(({ lane }) => argument === `--rotate=${lane}`)?.lane;
    if (argument === "--apply") apply = true;
    else if (lane) rotate.push(lane);
    else throw new Error("Usage: database-roles.ts [--apply] [--rotate=web] [--rotate=exec]");
  }
  return { apply, rotate };
}

export function ownerOrigin(directUrl: string): Origin & { password: string } {
  let url: URL;
  try { url = new URL(directUrl); } catch { throw new Error("DIRECT_URL is not a URL"); }
  if (url.hostname.includes("-pooler.")) throw new Error("DIRECT_URL must be the direct endpoint, not the pooler");
  if (decodeURIComponent(url.username) !== OWNER) throw new Error(`DIRECT_URL must log in as ${OWNER}, who runs migrations`);
  return { host: url.hostname, port: Number(url.port || 5432), database: decodeURIComponent(url.pathname.slice(1)), password: decodeURIComponent(url.password) };
}

/** The Hyperdrive endpoints Wrangler 4.156 calls. An error carries Cloudflare's codes and messages, never the request. */
export function hyperdriveApi(accountId: string, token: string, request: (url: string, init: RequestInit) => Promise<Response> = fetch) {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const response = await request(`https://api.cloudflare.com/client/v4/accounts/${accountId}/hyperdrive/configs${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const answer = await response.json().catch(() => null) as { success?: boolean; result?: T; errors?: { code: number; message: string }[] } | null;
    if (!response.ok || !answer?.success) throw new Error(`Cloudflare refused ${method} hyperdrive/configs (${response.status}): ${(answer?.errors ?? []).map(({ code, message }) => `${code} ${message}`).join("; ")}`);
    return answer.result as T;
  };
  return {
    list: () => call<HyperdriveConfig[]>("GET", "?per_page=100"),
    create: (body: object) => call<HyperdriveConfig>("POST", "", body),
    update: (id: string, body: object) => call<HyperdriveConfig>("PATCH", `/${id}`, body),
  };
}

function configDrift(config: HyperdriveConfig, origin: Origin, role: string): string[] {
  const expected = { host: origin.host, port: origin.port, database: origin.database, user: role } as const;
  return [
    ...(Object.keys(expected) as (keyof typeof expected)[]).filter(key => config.origin[key] !== expected[key]),
    ...(config.caching?.disabled === true ? [] : ["caching"]),
    ...(config.origin_connection_limit === ORIGIN_CONNECTION_LIMIT ? [] : ["origin_connection_limit"]),
  ];
}

export async function provisionLanes(input: {
  database: RoleDatabase;
  hyperdrive: ReturnType<typeof hyperdriveApi>;
  origin: Origin;
  apply: boolean;
  rotate: readonly Lane["lane"][];
  print: (line: string) => void;
}): Promise<void> {
  const { database, hyperdrive, print } = input;
  const origin: Origin = { host: input.origin.host, port: input.origin.port, database: input.origin.database };
  const passwords = new Map<string, string>();
  // PostgreSQL and Cloudflare word their own errors, so no message leaves here with a password in it.
  const clean = (error: unknown) => {
    let message = error instanceof Error ? error.message : "unknown failure";
    for (const password of passwords.values()) message = message.replaceAll(password, "[password]");
    return new Error(message);
  };

  const [state] = (await database.query(READ_STATE, [ROLES])).rows as [{ user: string; track: string | null; roles: string[] }];
  if (state.user !== OWNER) throw new Error(`Connected as ${state.user}; only ${OWNER} may grant on its tables`);
  if (state.track === "all") throw new Error("pg_stat_statements.track is 'all', which would store the role passwords");
  const configs = await hyperdrive.list();
  const plan = LANES.map(lane => {
    const config = configs.find(({ name }) => name === lane.configName);
    const drift = config ? configDrift(config, origin, lane.role) : [];
    if (drift.length) throw new Error(`${lane.configName} exists with a different ${drift.join(", ")}. Fix or delete it, then run this again`);
    // A password is readable in neither place, so whichever half is missing needs a new one in both.
    return { ...lane, config, newPassword: !state.roles.includes(lane.role) || !config || input.rotate.includes(lane.lane) };
  });
  const grants = grantStatements(origin.database);

  print(`Target: ${origin.host}:${origin.port}/${origin.database}, as ${OWNER}`);
  for (const lane of plan) {
    print(`${lane.role}: ${state.roles.includes(lane.role) ? "exists" : "will be created"}${lane.newPassword ? ", gets a new password" : ", keeps its password"}`);
    print(`${lane.configName}: ${lane.config ? `exists (${lane.config.id})${lane.newPassword ? ", gets the new password" : ""}` : `will be created (caching off, origin limit ${ORIGIN_CONNECTION_LIMIT})`}`);
  }
  if (!input.apply) {
    print("SQL, in one transaction:");
    for (const lane of plan) if (lane.newPassword) for (const sql of [setPassword, useLanePassword(lane.role)]) print(`${sql};`);
    for (const sql of grants) print(`${sql};`);
    print("Nothing was changed. Add --apply to run it.");
    return;
  }

  await database.query("BEGIN");
  try {
    for (const lane of plan) {
      if (!lane.newPassword) continue;
      const password = randomBytes(32).toString("base64url");
      passwords.set(lane.lane, password);
      await database.query(setPassword, [password]);
      await database.query(useLanePassword(lane.role));
    }
    for (const sql of grants) await database.query(sql);
    const result = (await database.query(READ_RESULT, [ROLES])).rows as { role: string; limited: boolean; memberships: string[]; missing: string[] }[];
    for (const role of ROLES) {
      const row = result.find(value => value.role === role);
      if (!row?.limited || row.memberships.length) throw new Error(`${role} has more rights than a lane role may have${row?.memberships.length ? ` (member of ${row.memberships.join(", ")})` : ""}. Drop it, then run this again`);
      if (row.missing.length) throw new Error(`${role} still lacks rights on ${row.missing.join(", ")}`);
    }
    await database.query("COMMIT");
  } catch (error) {
    await database.query("ROLLBACK").catch(() => {});
    throw clean(error);
  }
  print("Roles and grants are in place.");

  const failures: string[] = [];
  for (const lane of plan) {
    const password = passwords.get(lane.lane);
    let id = lane.config?.id;
    if (password) {
      const target = { origin: { scheme: "postgres", ...origin, user: lane.role, password } };
      try {
        if (id) await hyperdrive.update(id, target);
        else id = (await hyperdrive.create({ name: lane.configName, ...target, caching: { disabled: true }, origin_connection_limit: ORIGIN_CONNECTION_LIMIT })).id;
      } catch (error) {
        failures.push(`${lane.role} has a new password that ${lane.configName} did not take. Run again with --apply --rotate=${lane.lane}. ${clean(error).message}`);
        continue;
      }
    }
    print(`${lane.binding} id: ${id}`);
  }
  if (failures.length) throw new Error(failures.join("\n"));
}

/** Wrangler's stored login, refreshed if it has expired. */
async function cloudflareToken(api: string): Promise<string> {
  const wrangler = join(dirname(createRequire(join(api, "package.json")).resolve("wrangler/package.json")), "bin/wrangler.js");
  const { stdout } = await promisify(execFile)("node", [wrangler, "auth", "token", "--json"], { cwd: api })
    .catch(() => { throw new Error("Wrangler has no Cloudflare login. Run `wrangler login`"); });
  const { token } = JSON.parse(stdout) as { token?: string };
  if (!token) throw new Error("Wrangler must use an OAuth login or CLOUDFLARE_API_TOKEN, not a global API key");
  return token;
}

if (import.meta.main) {
  let client: pg.Client | undefined;
  try {
    const options = parseArguments(process.argv.slice(2));
    const { password, ...origin } = ownerOrigin(process.env.DIRECT_URL ?? "");
    const api = fileURLToPath(new URL("..", import.meta.url));
    const config = ts.readConfigFile(join(api, "wrangler.jsonc"), ts.sys.readFile).config as { account_id: string };
    const hyperdrive = hyperdriveApi(config.account_id, await cloudflareToken(api));
    client = new pg.Client({ ...origin, user: OWNER, password, ssl: true });
    await client.connect();
    const connected = client;
    await provisionLanes({ ...options, origin, hyperdrive, database: { query: (sql, values) => connected.query(sql, values) }, print: line => console.log(line) });
  } catch (error) {
    // The message only: a PostgreSQL error object also holds the failing statement.
    console.error(error instanceof Error ? error.message : "Provisioning failed");
    process.exitCode = 1;
  } finally {
    await client?.end().catch(() => {});
  }
}
