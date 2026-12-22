import { describe, expect, test } from "bun:test";
import { hyperdriveApi, ownerOrigin, parseArguments, provisionLanes, type Origin } from "../apps/api/scripts/database-roles";

const origin: Origin = { host: "ep-test.us-east-1.aws.neon.tech", port: 5432, database: "neondb" };
const CONNECTIONS = { web: 30, exec: 60 };
const ids = { "narriflow-dev-web": "a".repeat(32), "narriflow-dev-exec": "b".repeat(32) } as Record<string, string>;
const existing = (lane: "web" | "exec", change: object = {}) => ({ id: ids[`narriflow-dev-${lane}`]!, name: `narriflow-dev-${lane}`,
  origin: { ...origin, scheme: "postgres", user: `narriflow_${lane}` }, caching: { disabled: true }, origin_connection_limit: CONNECTIONS[lane], ...change });

const GRANTS = [
  "ALTER ROLE narriflow_web LOGIN NOCREATEDB NOCREATEROLE",
  "ALTER ROLE narriflow_exec LOGIN NOCREATEDB NOCREATEROLE",
  'GRANT CONNECT ON DATABASE "neondb" TO narriflow_web, narriflow_exec',
  "GRANT USAGE ON SCHEMA public TO narriflow_web, narriflow_exec",
  "GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO narriflow_web, narriflow_exec",
  "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO narriflow_web, narriflow_exec",
  "GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO narriflow_web, narriflow_exec",
  "ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO narriflow_web, narriflow_exec",
  "ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO narriflow_web, narriflow_exec",
  "ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO narriflow_web, narriflow_exec",
];
const SET_PASSWORD = "SELECT set_config('narriflow.role_password', $1, true)";

/** Records every statement, bound value and API request; nothing is contacted. */
async function run(input: { roles?: string[]; configs?: object[]; apply?: boolean; rotate?: ("web" | "exec")[]; user?: string; track?: string | null;
  result?: object; failSql?: (sql: string, password: string) => string | undefined; failApi?: (method: string, body: string) => string | undefined } = {}) {
  const statements: string[] = [], passwords: string[] = [], output: string[] = [];
  const requests: { method: string; path: string; body: any }[] = [];
  const hyperdrive = hyperdriveApi("account", "cloudflare-token", async (url, init) => {
    const body = String(init.body ?? "null"), refusal = input.failApi?.(init.method!, body);
    requests.push({ method: init.method!, path: url.split("/hyperdrive/configs")[1]!, body: JSON.parse(body) });
    if (refusal) return Response.json({ success: false, errors: [{ code: 2008, message: refusal }] }, { status: 400 });
    return Response.json({ success: true, result: init.method === "GET" ? input.configs ?? [] : { id: ids[JSON.parse(body).name] ?? "updated" } });
  });
  const error = await provisionLanes({
    hyperdrive, origin: { ...origin, password: "owner-password" } as Origin, apply: input.apply ?? true, rotate: input.rotate ?? [], print: line => output.push(line),
    database: { async query(sql, values) {
      statements.push(sql);
      if (sql === SET_PASSWORD) passwords.push(String(values![0]));
      const refusal = input.failSql?.(sql, passwords.at(-1) ?? "");
      if (refusal) throw new Error(refusal);
      if (sql.includes("pg_stat_statements.track")) return { rows: [{ user: input.user ?? "neondb_owner", track: input.track === undefined ? "top" : input.track, roles: input.roles ?? [] }] };
      if (sql.includes("pg_auth_members")) return { rows: ["narriflow_web", "narriflow_exec"].map(role => ({ role, limited: true, memberships: [], missing: [], ...input.result })) };
      return { rows: [] };
    } },
  }).then(() => undefined, (cause: Error) => cause);
  const writes = requests.filter(request => request.method !== "GET");
  const visible = [...statements, ...output, error?.message ?? ""].join("\n");
  for (const secret of [...passwords, "owner-password", "cloudflare-token"]) expect(visible).not.toContain(secret);
  return { statements, passwords, output, writes, error };
}

describe("database lane roles", () => {
  test("a first run creates both roles in one transaction, then both configs, and shows no password", async () => {
    const { statements, passwords, output, writes, error } = await run();
    expect(error).toBeUndefined();
    expect(statements[1]).toBe("BEGIN");
    expect(statements[2]).toBe(SET_PASSWORD);
    expect(statements[3]).toContain("CREATE ROLE narriflow_web LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L");
    expect(statements[4]).toBe(SET_PASSWORD);
    expect(statements[5]).toContain("CREATE ROLE narriflow_exec LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L");
    expect(statements.slice(6, 6 + GRANTS.length)).toEqual(GRANTS);
    expect(statements.slice(6 + GRANTS.length + 1)).toEqual(["COMMIT"]);
    expect(new Set(passwords).size).toBe(2);
    for (const password of passwords) expect(password).toMatch(/^[\w-]{43}$/);
    const config = (lane: "web" | "exec", password: string) => ({ method: "POST", path: "", body: { name: `narriflow-dev-${lane}`,
      origin: { scheme: "postgres", ...origin, user: `narriflow_${lane}`, password }, caching: { disabled: true }, origin_connection_limit: CONNECTIONS[lane] } });
    expect(writes).toEqual([config("web", passwords[0]!), config("exec", passwords[1]!)]);
    expect(output.slice(-2)).toEqual([`HYPERDRIVE_WEB id: ${ids["narriflow-dev-web"]}`, `HYPERDRIVE_EXEC id: ${ids["narriflow-dev-exec"]}`]);
  });

  test("a second run repeats the grants and changes no password or config", async () => {
    const { statements, passwords, writes, error } = await run({ roles: ["narriflow_web", "narriflow_exec"], configs: [existing("web"), existing("exec")] });
    expect(error).toBeUndefined();
    expect(statements.slice(1, 2 + GRANTS.length)).toEqual(["BEGIN", ...GRANTS]);
    expect([passwords, writes]).toEqual([[], []]);
  });

  test("a new password goes only to the lane that is asked for or lost one half", async () => {
    const both = ["narriflow_web", "narriflow_exec"];
    const rotated = await run({ roles: both, configs: [existing("web"), existing("exec")], rotate: ["exec"] });
    expect(rotated.writes).toEqual([{ method: "PATCH", path: `/${ids["narriflow-dev-exec"]}`, body: { origin: { scheme: "postgres", ...origin, user: "narriflow_exec", password: rotated.passwords[0] } } }]);
    expect(rotated.statements.filter(sql => sql.startsWith("DO"))).toHaveLength(1);
    expect((await run({ roles: both, configs: [existing("exec")] })).writes.map(({ method, body }) => [method, body.name])).toEqual([["POST", "narriflow-dev-web"]]);
    expect((await run({ roles: ["narriflow_exec"], configs: [existing("web"), existing("exec")] })).writes.map(({ method, path }) => [method, path])).toEqual([["PATCH", `/${ids["narriflow-dev-web"]}`]]);
  });

  test("without --apply it reads the state, prints every statement and writes nothing", async () => {
    const { statements, passwords, output, writes, error } = await run({ apply: false });
    expect(error).toBeUndefined();
    expect(statements).toHaveLength(1);
    expect([passwords, writes]).toEqual([[], []]);
    for (const sql of [SET_PASSWORD, ...GRANTS]) expect(output).toContain(`${sql};`);
    expect(output.at(-1)).toBe("Nothing was changed. Add --apply to run it.");
  });

  test("a role with extra rights or missing grants rolls everything back before Cloudflare is changed", async () => {
    for (const [result, message] of [[{ memberships: ["neon_superuser"] }, "member of neon_superuser"], [{ limited: false }, "more rights"], [{ missing: ['"Clip"'] }, 'still lacks rights on "Clip"']] as const) {
      const { statements, writes, error } = await run({ result });
      expect(error?.message).toContain(message);
      expect(statements.at(-1)).toBe("ROLLBACK");
      expect(statements).not.toContain("COMMIT");
      expect(writes).toEqual([]);
    }
  });

  test("nothing starts as another user, where statement text would keep a password, or over a different config", async () => {
    for (const [input, message] of [[{ user: "someone" }, "Connected as someone"], [{ track: "all" }, "pg_stat_statements.track"],
      [{ configs: [existing("web", { origin_connection_limit: 60, caching: {} })] }, "narriflow-dev-web exists with a different caching, origin_connection_limit"]] as const) {
      const { statements, writes, error } = await run(input);
      expect(error?.message).toContain(message);
      expect([statements.length, writes]).toEqual([1, []]);
    }
  });

  test("a failure never repeats a password, and says how to finish each lane Cloudflare refused", async () => {
    // `run` checks that no secret is visible; both messages below contain one.
    const sql = await run({ failSql: (statement, password) => statement.startsWith("DO") ? `bad statement: PASSWORD '${password}'` : undefined });
    expect(sql.error?.message).toBe("bad statement: PASSWORD '[password]'");
    expect(sql.statements.at(-1)).toBe("ROLLBACK");
    const api = await run({ failApi: (method, body) => method === "POST" ? `cannot connect with ${JSON.parse(body).origin.password}` : undefined });
    expect(api.error?.message).toContain("--rotate=web. Cloudflare refused POST hyperdrive/configs (400): 2008 cannot connect with [password]");
    expect(api.error?.message).toContain("--rotate=exec");
  });

  test("arguments and the owner's URL are checked, without repeating the URL", () => {
    expect(parseArguments([])).toEqual({ apply: false, rotate: [] });
    expect(parseArguments(["--apply", "--rotate=web"])).toEqual({ apply: true, rotate: ["web"] });
    expect(() => parseArguments(["--rotate"])).toThrow("Usage");
    expect(ownerOrigin("postgresql://neondb_owner:p%40ss@ep-test.neon.tech/neondb?sslmode=require")).toEqual({ host: "ep-test.neon.tech", port: 5432, database: "neondb", password: "p@ss" });
    for (const [url, message] of [["postgresql://neondb_owner:secret@ep-test-pooler.neon.tech/neondb", "direct endpoint"], ["postgresql://other:secret@ep-test.neon.tech/neondb", "neondb_owner"], ["secret", "not a URL"]] as const) {
      const attempt = () => ownerOrigin(url);
      expect(attempt).toThrow(message);
      expect(attempt).not.toThrow("secret");
    }
  });
});
