import { expect, spyOn, test } from "bun:test";
import { Debug, getLogs } from "@prisma/debug";
import { createDatabaseScope, databaseIsolateId, getPrismaClient, releaseDatabaseClient, withDatabaseScope } from "./client";

type Logged = { message?: string; isolate?: string; live?: number };
function logged(calls: unknown[][], message: string): Logged[] {
  return calls.flatMap(([line]) => {
    if (typeof line !== "string") return [];
    try {
      const parsed = JSON.parse(line) as Logged;
      return parsed.message === message ? [parsed] : [];
    } catch { return []; }
  });
}

test("a request that does not use the database creates no client", async () => {
  let created = false;
  const scope = createDatabaseScope({
    createClient() {
      created = true;
      throw new Error("Static requests must not create a database client");
    },
  });
  const response = await withDatabaseScope(scope, () => Response.json({ ok: true }));
  expect(response.status).toBe(200);
  expect(created).toBe(false);
  expect(getPrismaClient()).toBeNull();
});

test("overlapping requests retain their own client across awaits and each releases it", async () => {
  const first = { identity: "first" } as unknown as import("@prisma/client").PrismaClient;
  const second = { identity: "second" } as unknown as import("@prisma/client").PrismaClient;
  const released: string[] = [];
  let releaseFirst!: () => void;
  const firstMayResume = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const requestOne = withDatabaseScope(createDatabaseScope({
    createClient: () => ({ client: first, dispose: async () => { released.push("first"); } }),
  }), async () => {
    expect(getPrismaClient()).toBe(first);
    await firstMayResume;
    expect(getPrismaClient()).toBe(first);
  });
  await withDatabaseScope(createDatabaseScope({
    createClient: () => ({ client: second, dispose: async () => { released.push("second"); } }),
  }), async () => {
    await Promise.resolve();
    expect(getPrismaClient()).toBe(second);
  });
  expect(getPrismaClient()).toBeNull();
  expect(released).toEqual(["second"]);
  releaseFirst();
  await requestOne;
  expect(released).toEqual(["second", "first"]);
});

test("failure closes its client and work retained after the handler cannot reuse it", async () => {
  let disposed = false;
  const failure = new Error("request failed");
  let delayedRead!: () => import("@prisma/client").PrismaClient | null;
  const scope = createDatabaseScope({
    createClient: () => ({
      client: {} as import("@prisma/client").PrismaClient,
      dispose: async () => { disposed = true; },
    }),
  });
  await expect(withDatabaseScope(scope, async () => {
    getPrismaClient();
    const { AsyncLocalStorage } = await import("node:async_hooks");
    delayedRead = AsyncLocalStorage.bind(getPrismaClient);
    throw failure;
  })).rejects.toBe(failure);
  expect(disposed).toBe(true);
  expect(delayedRead).toThrow("Database scope is closed");
  await expect(withDatabaseScope(scope, () => undefined)).rejects.toThrow("only run once");
  expect(getPrismaClient()).toBeNull();
});

test("a failing disposal neither replaces a successful result nor hides the original error", async () => {
  const failingScope = () => createDatabaseScope({
    createClient: () => ({ client: {} as unknown as import("@prisma/client").PrismaClient, dispose: async () => { throw new Error("pool already closed"); } }),
  });
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await withDatabaseScope(failingScope(), async () => { getPrismaClient(); return "committed"; })).toBe("committed");
    await expect(withDatabaseScope(failingScope(), async () => { getPrismaClient(); throw new Error("the real failure"); })).rejects.toThrow("the real failure");
    expect(logged(warn.mock.calls, "database_scope_dispose_failed").length).toBe(2);
  } finally { warn.mockRestore(); }
});

test("releasing disposes the current client once, and the next read opens a fresh one", async () => {
  const events: string[] = [];
  let made = 0;
  const scope = createDatabaseScope({
    createClient: () => {
      const name = `client-${++made}`;
      events.push(`open ${name}`);
      return { client: { name } as unknown as import("@prisma/client").PrismaClient, dispose: async () => { events.push(`dispose ${name}`); } };
    },
  });
  await withDatabaseScope(scope, async () => {
    // Nothing open yet: releasing opens nothing.
    await releaseDatabaseClient();
    const first = getPrismaClient();
    await releaseDatabaseClient();
    await releaseDatabaseClient();
    const second = getPrismaClient();
    expect(second).not.toBe(first);
    expect(getPrismaClient()).toBe(second);
  });
  expect(events).toEqual(["open client-1", "dispose client-1", "open client-2", "dispose client-2"]);
  // Outside any scope it does nothing.
  await releaseDatabaseClient();
});

test("a failing release disposal is logged and leaves the scope usable", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  let made = 0;
  try {
    const scope = createDatabaseScope({ createClient: () => ({ client: { n: ++made } as unknown as import("@prisma/client").PrismaClient,
      dispose: async () => { throw new Error("pool already closed"); } }) });
    await withDatabaseScope(scope, async () => {
      getPrismaClient();
      await releaseDatabaseClient();
      expect(getPrismaClient()).toEqual({ n: 2 } as never);
    });
    expect(logged(warn.mock.calls, "database_scope_dispose_failed").length).toBe(2);
  } finally { warn.mockRestore(); }
});

test("scope end, mid-scope release and a failing disposal all clear Prisma's debug history", async () => {
  const debug = Debug("narriflow:test");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    debug("x", { a: 1 });
    expect(getLogs()).not.toBe("");
    const fake = (dispose: () => Promise<void>) => createDatabaseScope({ createClient: () => ({ client: {} as never, dispose }) });
    expect(await withDatabaseScope(fake(async () => {}), async () => { getPrismaClient(); debug("during"); return "ran"; })).toBe("ran");
    expect(getLogs()).toBe("");

    await withDatabaseScope(fake(async () => {}), async () => {
      getPrismaClient();
      debug("before release");
      await releaseDatabaseClient();
      expect(getLogs()).toBe("");
    });

    debug("y");
    expect(await withDatabaseScope(fake(async () => { throw new Error("pool already closed"); }), async () => { getPrismaClient(); return "kept"; })).toBe("kept");
    expect(getLogs()).toBe("");
  } finally { warn.mockRestore(); }
});

test("a refused query's adapter error stays in the adapter's debug history until the scope ends", async () => {
  // Port 1 refuses at once; no server is involved. `getLogs` is imported exactly as client.ts imports `clearLogs`.
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    let during = "";
    await withDatabaseScope(createDatabaseScope({ connectionString: "postgresql://u:p@127.0.0.1:1/db?sslmode=disable", pool: { connectionTimeoutMillis: 2_000 } }), async () => {
      await expect(Promise.resolve().then(() => getPrismaClient()!.$queryRaw`SELECT 1`)).rejects.toThrow();
      during = getLogs();
    });
    expect(during).toContain("performIO");
    expect(getLogs()).toBe("");
  } finally { warn.mockRestore(); }
});

test("every client open and close logs this isolate's id and live count; the count falls only after disposal settles", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    let finishDispose!: () => void;
    const disposing = new Promise<void>((resolve) => { finishDispose = resolve; });
    const slow = createDatabaseScope({ createClient: () => ({ client: {} as never, dispose: () => disposing }) });
    const quick = createDatabaseScope({ createClient: () => ({ client: {} as never, dispose: async () => {} }) });
    let slowEnded!: Promise<void>;
    await withDatabaseScope(quick, async () => {
      getPrismaClient();
      slowEnded = withDatabaseScope(slow, () => { getPrismaClient(); });
      await Promise.resolve();
    });
    const opens = logged(warn.mock.calls, "db_client_open");
    const closes = logged(warn.mock.calls, "db_client_close");
    expect(opens.length).toBe(2);
    expect(opens[1]!.live).toBe(opens[0]!.live! + 1);
    // The quick scope closed while the slow one was still disposing.
    expect(closes.length).toBe(1);
    expect(closes[0]!.live).toBe(opens[0]!.live);
    finishDispose();
    await slowEnded;
    const after = logged(warn.mock.calls, "db_client_close");
    expect(after.length).toBe(2);
    expect(after[1]!.live).toBe(opens[0]!.live! - 1);
    const ids = new Set([...opens, ...after].map((line) => line.isolate));
    expect(ids).toEqual(new Set([databaseIsolateId()]));
    expect(databaseIsolateId()).toMatch(/^[0-9a-f]{8}$/);
  } finally { warn.mockRestore(); }
});

test("importing the client module makes no isolate id; the first scope does, and later scopes reuse it", () => {
  // A fresh process: workerd's crypto.randomUUID() fails at module load, so the import must not call it.
  const script = `
    let calls = 0;
    const original = crypto.randomUUID.bind(crypto);
    crypto.randomUUID = () => { calls += 1; return original(); };
    const lines = [];
    console.warn = (line) => lines.push(JSON.parse(line));
    const client = await import(${JSON.stringify(new URL("./client.ts", import.meta.url).pathname)});
    const afterImport = calls;
    const scope = () => client.createDatabaseScope({ createClient: () => ({ client: {}, dispose: async () => {} }) });
    await client.withDatabaseScope(scope(), () => { client.getPrismaClient(); });
    await client.withDatabaseScope(scope(), () => { client.getPrismaClient(); });
    const opens = lines.filter((line) => line.message === "db_client_open");
    process.stdout.write(JSON.stringify({ afterImport, calls, isolates: opens.map((line) => line.isolate) }));
  `;
  const result = Bun.spawnSync([process.execPath, "-e", script], { cwd: new URL("..", import.meta.url).pathname });
  expect(result.exitCode).toBe(0);
  const { afterImport, calls, isolates } = JSON.parse(result.stdout.toString()) as { afterImport: number; calls: number; isolates: string[] };
  expect(afterImport).toBe(0);
  expect(calls).toBe(1);
  expect(isolates.length).toBe(2);
  expect(isolates[0]).toBe(isolates[1]);
});
