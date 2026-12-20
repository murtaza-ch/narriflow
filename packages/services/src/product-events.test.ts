import { describe, expect, test } from "bun:test";
import { forwardProductEvents, toProductEvent, type ProductEvent, type ProductEventCursor, type ProductEventRow } from "./product-events";

const row = (overrides: Partial<ProductEventRow>): ProductEventRow => ({ id: "row-1", source: "ledger", detail: null, state: null, at: new Date("2026-11-06T10:30:00Z"), distinctId: "user_clerk",
  workspaceId: "w", projectId: "p", clipId: null, platform: null, planTier: "pro", delaySeconds: null, cursorAt: new Date("2026-11-06T10:30:00Z"), ...overrides });
const name = (overrides: Partial<ProductEventRow>) => toProductEvent(row(overrides))?.event ?? null;

describe("toProductEvent", () => {
  test("the funnel has one name per step", () => {
    expect(name({ source: "user" })).toBe("user_sign_up");
    expect(name({ source: "workspace" })).toBe("workspace_create");
    expect(name({ source: "project", detail: "upload" })).toBe("project_create");
    expect(name({ source: "operation", detail: "generation", state: "completed" })).toBe("clip_generation_complete");
    expect(name({ source: "operation", detail: "export", state: "completed" })).toBe("clip_export_complete");
    expect(name({ source: "ledger", detail: "social_posted" })).toBe("social_post_publish");
  });
  test("a failed operation can never be counted as a success", () => {
    expect(name({ source: "operation", detail: "generation", state: "failed" })).toBe("clip_generation_fail");
    expect(name({ source: "operation", detail: "export", state: "partial" })).toBe("clip_export_partial");
    expect(name({ source: "operation", detail: "intake", state: "cancelled" })).toBe("import_cancel");
    expect(name({ source: "operation", detail: "generation", state: "unknown" })).toBeNull();
  });
  test("plan changes read as revenue events", () => {
    expect(name({ source: "billing", detail: "free", planTier: "pro" })).toBe("subscription_start");
    expect(name({ source: "billing", detail: "creator", planTier: "business" })).toBe("subscription_upgrade");
    expect(name({ source: "billing", detail: "business", planTier: "pro" })).toBe("subscription_downgrade");
    expect(name({ source: "billing", detail: "pro", planTier: "free" })).toBe("subscription_cancel");
    expect(name({ source: "billing", detail: "pro", planTier: "pro" })).toBeNull();
  });
  test("internal ledger rows stay internal", () => {
    expect(name({ source: "ledger", detail: "motion_render_outcome" })).toBeNull();
  });
  test("repeated work stays in Postgres", () => {
    for (const detail of ["render_completed", "download_opened", "social_cancelled", "social_failed"]) expect(name({ source: "ledger", detail })).toBeNull();
    expect(name({ source: "export" })).toBeNull();
    expect(name({ source: "operation", detail: "intake", state: "completed" })).toBeNull();
    expect(name({ source: "operation", detail: "intake", state: "partial" })).toBeNull();
  });
  test("an intake that stopped is still an import event", () => {
    expect(name({ source: "operation", detail: "intake", state: "failed", projectId: null })).toBe("import_fail");
    expect(toProductEvent(row({ source: "operation", detail: "intake", state: "failed", projectId: null }))?.properties).not.toHaveProperty("project_id");
  });
  test("a row keeps its id and time, so a resend is the same event", () => {
    const event = toProductEvent(row({ source: "user" }))!;
    expect(event.uuid).toBe("row-1");
    expect(event.timestamp).toEqual(new Date("2026-11-06T10:30:00Z"));
    expect(event.distinctId).toBe("user_clerk");
  });
  test("properties come from named columns and fill in a new person's plan", () => {
    const event = toProductEvent(row({ source: "project", detail: "youtube", clipId: "c", platform: "tiktok" }))!;
    expect(event.properties).toEqual({ workspace_id: "w", project_id: "p", clip_id: "c", platform: "tiktok", plan_tier: "pro", $set_once: { plan_tier: "pro" }, source_type: "youtube" });
  });
  test("an event with no plan or project leaves those properties out", () => {
    expect(toProductEvent(row({ source: "user", workspaceId: null, projectId: null, planTier: null }))!.properties).toEqual({});
  });
});

describe("publishing outcomes", () => {
  test("a published post carries how long it waited past its time", () => {
    expect(toProductEvent(row({ detail: "social_posted", delaySeconds: 761.4 }))?.properties.publish_delay_sec).toBe(761);
  });

  test("a post with no schedule or a clock skew reports no delay", () => {
    expect(toProductEvent(row({ detail: "social_posted" }))?.properties).not.toHaveProperty("publish_delay_sec");
    expect(toProductEvent(row({ detail: "social_posted", delaySeconds: -2 }))?.properties).not.toHaveProperty("publish_delay_sec");
  });
});

/** The ledgers as `readProductEvents` and the cursor statements see them. The page read
 * honours the SQL's `(cursorAt, id)` order, its bounds and its limit. */
function ledger(rows: ProductEventRow[]) {
  const state = { cursor: null as ProductEventCursor | null, pages: 0 };
  const order = (a: ProductEventCursor, b: ProductEventCursor) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const key = (row: ProductEventRow) => ({ at: row.cursorAt, id: row.id });
  const database = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?");
    if (sql.includes('SELECT "forwardedAt"')) return state.cursor ? [state.cursor] : [];
    if (sql.includes('INSERT INTO "ProductEventCursor"')) {
      const [, at, id, fromAt, fromId] = values as [string, Date, string, Date | null, string | null];
      const matches = state.cursor ? fromAt !== null && state.cursor.at.getTime() === fromAt.getTime() && state.cursor.id === fromId : true;
      if (!matches) return [];
      state.cursor = { at, id };
      return [{ id: "posthog" }];
    }
    state.pages += 1;
    // The first bound fragment is `written(column)`: its values are [after, before].
    const before = (values.find(value => typeof value === "object" && value !== null && "values" in value) as { values: unknown[] }).values[1] as Date;
    const [afterAt, afterId, limit] = values.slice(-3) as [Date, string, number];
    const after = { at: afterAt, id: afterId };
    return rows.filter(row => row.cursorAt < before && order(key(row), after) > 0).sort((a, b) => order(key(a), key(b))).slice(0, limit);
  } };
  return { state, database: database as never };
}

const at = (iso: string) => new Date(`2026-11-06T${iso}Z`);
const user = (id: string, written: string) => row({ id, source: "user", cursorAt: at(written), at: at(written) });
async function run(database: never, scheduled: string, send: (events: ProductEvent[]) => Promise<void> = async () => undefined) {
  const sent: string[] = [];
  await forwardProductEvents({ scheduledAt: at(scheduled), database, send: async events => { await send(events); sent.push(...events.map(event => event.uuid)); } });
  return sent;
}

describe("forwardProductEvents", () => {
  test("the first run sends the hour before it and leaves a cursor at the last row", async () => {
    const { state, database } = ledger([user("a", "07:50:00"), user("b", "08:30:00"), user("c", "08:59:00")]);
    expect(await run(database, "09:00:00")).toEqual(["b"]);
    expect(state.cursor).toEqual({ at: at("08:30:00"), id: "b" });
  });

  test("a skipped run is caught up by the next one", async () => {
    const { database } = ledger([user("a", "08:30:00"), user("b", "09:30:00"), user("c", "10:30:00")]);
    expect(await run(database, "09:00:00")).toEqual(["a"]);
    // The 10:00 run never happened.
    expect(await run(database, "11:00:00")).toEqual(["b", "c"]);
  });

  test("a failed send leaves the cursor in place, so the next run sends the same events", async () => {
    const { state, database } = ledger([user("a", "08:30:00"), user("b", "09:30:00")]);
    await run(database, "09:00:00");
    const cursor = state.cursor;
    expect(await run(database, "10:00:00", async () => { throw new Error("PostHog down"); })).toEqual([]);
    expect(state.cursor).toEqual(cursor);
    expect(await run(database, "11:00:00")).toEqual(["b"]);
  });

  test("a database outage never breaks the cron", async () => {
    const database = { $queryRaw: async () => { throw new Error("down"); } } as never;
    await expect(forwardProductEvents({ scheduledAt: at("10:00:00"), database, send: async () => undefined })).resolves.toBeUndefined();
  });

  test("rows that share a write time are split across pages without a gap or a repeat", async () => {
    const tied = Array.from({ length: 2_500 }, (_, index) => user(`tie-${String(index).padStart(5, "0")}`, "09:15:00"));
    const { state, database } = ledger([user("a", "08:30:00"), ...tied]);
    await run(database, "09:00:00");
    const sent = await run(database, "10:00:00");
    expect(sent).toHaveLength(2_500);
    expect(new Set(sent).size).toBe(2_500);
    expect(state.pages).toBe(3);
    expect(await run(database, "11:00:00")).toEqual([]);
  });

  test("a row written at the run's bound goes in the next run, once", async () => {
    const { database } = ledger([user("a", "08:30:00"), user("edge", "09:58:00"), user("b", "09:57:59.999")]);
    await run(database, "09:00:00");
    expect(await run(database, "10:00:00")).toEqual(["b"]);
    expect(await run(database, "11:00:00")).toEqual(["edge"]);
    expect(await run(database, "12:00:00")).toEqual([]);
  });

  test("an unmapped row still moves the cursor, and an empty page makes no request", async () => {
    const { state, database } = ledger([row({ id: "x", source: "ledger", detail: "motion_render_outcome", cursorAt: at("08:30:00") })]);
    let calls = 0;
    await run(database, "09:00:00", async () => { calls += 1; });
    expect(calls).toBe(0);
    expect(state.cursor).toEqual({ at: at("08:30:00"), id: "x" });
  });

  test("one run sends a bounded backlog and the next run continues", async () => {
    const backlog = Array.from({ length: 25_000 }, (_, index) => user(`r-${String(index).padStart(6, "0")}`, "09:30:00"));
    const { database } = ledger([user("a", "08:30:00"), ...backlog]);
    await run(database, "09:00:00");
    const first = await run(database, "10:00:00");
    expect(first).toHaveLength(20_000);
    const second = await run(database, "11:00:00");
    expect(second).toHaveLength(5_000);
    expect(new Set([...first, ...second]).size).toBe(25_000);
  });

  test("a run that finds the cursor moved by another run stops", async () => {
    const { state, database } = ledger([user("a", "08:30:00"), user("b", "09:30:00")]);
    await run(database, "09:00:00");
    const moved = { at: at("09:30:00"), id: "b" };
    const sent = await run(database, "10:00:00", async () => { state.cursor = moved; });
    expect(sent).toEqual(["b"]);
    expect(state.cursor).toEqual(moved);
  });
});

test("only a billing change moves a person's plan", () => {
  const base = { id: "e1", detail: null, state: null, at: new Date(0), distinctId: "user_1", workspaceId: "w1", projectId: null, clipId: null, platform: null };
  const created = toProductEvent({ ...base, source: "workspace", planTier: "free" });
  expect(created?.properties.$set).toBeUndefined();
  expect(created?.properties.$set_once).toEqual({ plan_tier: "free" });
  const upgraded = toProductEvent({ ...base, source: "billing", detail: "creator", planTier: "business" });
  expect(upgraded?.event).toBe("subscription_upgrade");
  expect(upgraded?.properties).toMatchObject({ plan_tier: "business", previous_tier: "creator", $set: { plan_tier: "business" } });
  expect(upgraded?.properties.$set_once).toBeUndefined();
});
