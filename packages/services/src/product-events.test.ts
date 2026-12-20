import { describe, expect, test } from "bun:test";
import { Prisma } from "@prisma/client";
import { createPostHogBatchSender, forwardProductEvents, readProductEvents, toProductEvent, type ProductEventCursor, type ProductEventRow, type ProductEventSender } from "./product-events";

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
 * honours the SQL's `(cursorAt, id)` order, its bounds and its limit; the SQL itself is
 * checked separately below. The migration writes the cursor at 08:00. */
function ledger(rows: ProductEventRow[], cursor: ProductEventCursor | null = { at: at("08:00:00"), id: "" }) {
  const state = { cursor, queries: 0 };
  const order = (a: ProductEventCursor, b: ProductEventCursor) => a.at.getTime() - b.at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const key = (row: ProductEventRow) => ({ at: row.cursorAt, id: row.id });
  const database = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    state.queries += 1;
    const sql = strings.join("?");
    if (sql.includes('SELECT "forwardedAt"')) return state.cursor ? [state.cursor] : [];
    if (sql.includes('UPDATE "ProductEventCursor"')) {
      const [toAt, toId, , fromAt, fromId] = values as [Date, string, string, Date, string];
      if (!state.cursor || state.cursor.at.getTime() !== fromAt.getTime() || state.cursor.id !== fromId) return [];
      state.cursor = { at: toAt, id: toId };
      return [{ id: "posthog" }];
    }
    // The first bound fragment is `written(column)`: its values are [after, before].
    const before = (values.find(value => typeof value === "object" && value !== null && "values" in value) as { values: unknown[] }).values[1] as Date;
    const [afterAt, afterId, limit] = values.slice(-3) as [Date, string, number];
    const after = { at: afterAt, id: afterId };
    return rows.filter(row => row.cursorAt < before && order(key(row), after) > 0).sort((a, b) => order(key(a), key(b))).slice(0, limit);
  } };
  return { state, database: database as never };
}

/** PostHog's batch endpoint behind the production sender. `reply` picks each request's status. */
function posthog(reply: (request: number) => number | Error = () => 200) {
  const requests: Array<{ url: string; raw: string; body: { api_key: string; batch: Array<{ uuid: string; event: string; distinct_id: string; timestamp: string; properties: Record<string, unknown> }> } }> = [];
  const fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, raw: init.body as string, body: JSON.parse(init.body as string) });
    const status = reply(requests.length);
    if (status instanceof Error) throw status;
    return new Response(status === 200 ? '{"status":"Ok"}' : '{"type":"authentication_error"}', { status });
  }) as unknown as typeof globalThis.fetch;
  return { requests, send: createPostHogBatchSender({ token: "phc_test", host: "https://ph.test", fetch }) };
}

const at = (iso: string) => new Date(`2026-11-06T${iso}Z`);
const user = (id: string, written: string) => row({ id, source: "user", cursorAt: at(written), at: at(written) });
async function run(database: never, scheduled: string, send: ProductEventSender | null = posthog().send) {
  const sent: string[] = [];
  await forwardProductEvents({ scheduledAt: at(scheduled), database, send: send && (async events => { await send(events); sent.push(...events.map(event => event.uuid)); }) });
  return sent;
}

describe("createPostHogBatchSender", () => {
  test("posts each batch with the row id as uuid and resolves only on a 2xx", async () => {
    const { requests, send } = posthog();
    const event = toProductEvent(user("a", "08:30:00"))!;
    await send([event]);
    // The whole body: no `sent_at` or other send-time field.
    expect(requests.map(({ url, body }) => ({ url, body }))).toEqual([{ url: "https://ph.test/batch/", body: {
      api_key: "phc_test",
      batch: [{ uuid: "a", event: "user_sign_up", distinct_id: "user_clerk", timestamp: "2026-11-06T08:30:00.000Z", properties: { ...event.properties, $geoip_disable: true } }],
    } }]);
  });
  test("a rejected or unreachable batch throws", async () => {
    for (const status of [400, 401, 500]) await expect(posthog(() => status).send([toProductEvent(user("a", "08:30:00"))!])).rejects.toThrow(`HTTP ${status}`);
    await expect(posthog(() => new TypeError("fetch failed")).send([toProductEvent(user("a", "08:30:00"))!])).rejects.toThrow("fetch failed");
  });
});

describe("forwardProductEvents", () => {
  test("the first run sends from the migration's start and leaves the cursor at the last row", async () => {
    const { state, database } = ledger([user("old", "07:50:00"), user("b", "08:30:00"), user("late", "08:59:00")]);
    expect(await run(database, "09:00:00")).toEqual(["b"]);
    expect(state.cursor).toEqual({ at: at("08:30:00"), id: "b" });
  });

  test("a skipped run is caught up by the next one", async () => {
    const { database } = ledger([user("a", "08:30:00"), user("b", "09:30:00"), user("c", "10:30:00")]);
    expect(await run(database, "09:00:00")).toEqual(["a"]);
    // The 10:00 run never happened.
    expect(await run(database, "11:00:00")).toEqual(["b", "c"]);
  });

  test("a skipped first run still starts from the migration's cursor", async () => {
    const { database } = ledger([user("a", "08:30:00"), user("b", "09:30:00")]);
    expect(await run(database, "11:00:00")).toEqual(["a", "b"]);
  });

  for (const status of [400, 401]) {
    test(`PostHog answering ${status} leaves the cursor, and the retry sends the same request`, async () => {
      const { state, database } = ledger([user("a", "08:30:00"), user("b", "09:30:00")]);
      await run(database, "09:00:00");
      const cursor = state.cursor;
      const rejecting = posthog(() => status);
      expect(await run(database, "10:00:00", rejecting.send)).toEqual([]);
      expect(state.cursor).toEqual(cursor);
      const accepting = posthog();
      expect(await run(database, "11:00:00", accepting.send)).toEqual(["b"]);
      // Nothing in a request depends on when it is sent, so PostHog stores the resend unchanged.
      expect(accepting.requests.map(request => request.raw)).toEqual(rejecting.requests.map(request => request.raw));
    });
  }

  test("a failed first send leaves the migration's cursor, so the next run sends it", async () => {
    const { state, database } = ledger([user("a", "08:30:00")]);
    expect(await run(database, "09:00:00", posthog(() => 401).send)).toEqual([]);
    expect(state.cursor).toEqual({ at: at("08:00:00"), id: "" });
    expect(await run(database, "10:00:00")).toEqual(["a"]);
  });

  test("a page PostHog took only in part is sent whole again", async () => {
    const rows = Array.from({ length: 1_200 }, (_, index) => user(`r-${String(index).padStart(5, "0")}`, "08:30:00"));
    const { state, database } = ledger(rows);
    // Batches of 500: the first is accepted, the second rejected.
    const partial = posthog(request => (request === 1 ? 200 : 400));
    expect(await run(database, "09:00:00", partial.send)).toEqual([]);
    expect(partial.requests).toHaveLength(2);
    expect(state.cursor).toEqual({ at: at("08:00:00"), id: "" });
    const retry = posthog();
    expect(await run(database, "10:00:00", retry.send)).toHaveLength(1_200);
    expect(retry.requests).toHaveLength(3);
    expect(retry.requests.slice(0, 2).map(request => request.raw)).toEqual(partial.requests.map(request => request.raw));
  });

  test("without PostHog configured nothing is read and the cursor stays", async () => {
    const { state, database } = ledger([user("a", "08:30:00")]);
    expect(await run(database, "09:00:00", null)).toEqual([]);
    expect(state.queries).toBe(0);
    expect(state.cursor).toEqual({ at: at("08:00:00"), id: "" });
  });

  test("a missing cursor row sends nothing", async () => {
    const { state, database } = ledger([user("a", "08:30:00")], null);
    const { requests, send } = posthog();
    expect(await run(database, "09:00:00", send)).toEqual([]);
    expect(requests).toHaveLength(0);
    expect(state.cursor).toBeNull();
  });

  test("a database outage never breaks the cron", async () => {
    const database = { $queryRaw: async () => { throw new Error("down"); } } as never;
    await expect(forwardProductEvents({ scheduledAt: at("10:00:00"), database, send: posthog().send })).resolves.toBeUndefined();
  });

  test("a Project handed off after the cursor passed its backdated time is still sent", async () => {
    // The upload opened at 09:30; handoff wrote the Project at 10:05 with that time.
    const project = row({ id: "project", source: "project", detail: "upload", at: at("09:30:00"), cursorAt: at("10:05:00") });
    const { database } = ledger([user("a", "08:30:00"), user("b", "09:50:00"), project]);
    await run(database, "09:00:00");
    expect(await run(database, "10:00:00")).toEqual(["b"]);
    const { requests, send } = posthog();
    expect(await run(database, "11:00:00", send)).toEqual(["project"]);
    expect(requests[0]?.body.batch[0]).toMatchObject({ event: "project_create", timestamp: "2026-11-06T09:30:00.000Z" });
  });

  test("rows that share a write time are split across pages without a gap or a repeat", async () => {
    const tied = Array.from({ length: 2_500 }, (_, index) => user(`tie-${String(index).padStart(5, "0")}`, "09:15:00"));
    const { database } = ledger([user("a", "08:30:00"), ...tied]);
    await run(database, "09:00:00");
    const sent = await run(database, "10:00:00");
    expect(sent).toHaveLength(2_500);
    expect(new Set(sent).size).toBe(2_500);
    expect(await run(database, "11:00:00")).toEqual([]);
  });

  test("a row written at the run's bound goes in the next run, once", async () => {
    const { database } = ledger([user("a", "08:30:00"), user("edge", "09:58:00"), user("b", "09:57:59.999")]);
    await run(database, "09:00:00");
    expect(await run(database, "10:00:00")).toEqual(["b"]);
    expect(await run(database, "11:00:00")).toEqual(["edge"]);
    expect(await run(database, "12:00:00")).toEqual([]);
  });

  test("an unmapped row still moves the cursor, and a page with no events makes no request", async () => {
    const { state, database } = ledger([row({ id: "x", source: "billing", detail: "pro", planTier: "pro", cursorAt: at("08:30:00") })]);
    const { requests, send } = posthog();
    await run(database, "09:00:00", send);
    expect(requests).toHaveLength(0);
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

describe("readProductEvents SQL", () => {
  async function capture() {
    let statement: Prisma.Sql | undefined;
    const database = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => { statement = Prisma.sql(strings, ...values); return []; } } as never;
    await readProductEvents(database, { after: { at: at("09:00:00"), id: "cursor-id" }, before: at("09:58:00"), limit: 2_000 });
    const text = statement!.text.replace(/\s+/g, " ");
    // One SELECT per source, up to the next UNION ALL or the outer close.
    const arm = (source: string) => text.split("UNION ALL").find(part => part.includes(`'${source}'`))!;
    const value = (placeholder: string) => statement!.values[Number(placeholder.slice(1)) - 1];
    return { text, values: statement!.values, arm, value };
  }

  test("pages on (cursorAt, id) past the cursor, in the same order, and before the bound", async () => {
    const { text, value } = await capture();
    const keyset = text.match(/\) events WHERE \("cursorAt", id\) > \((\$\d+)::timestamp, (\$\d+)\) ORDER BY "cursorAt", id LIMIT (\$\d+)$/);
    expect(keyset).not.toBeNull();
    expect([value(keyset![1]!), value(keyset![2]!), value(keyset![3]!)]).toEqual([at("09:00:00"), "cursor-id", 2_000]);
    const bounds = [...text.matchAll(/>= \((\$\d+)::timestamp\) AND \S+ < \((\$\d+)::timestamp\)/g)];
    expect(bounds).toHaveLength(7);
    for (const bound of bounds) expect([value(bound[1]!), value(bound[2]!)]).toEqual([at("09:00:00"), at("09:58:00")]);
  });

  test("a Project pages on its insertion time and keeps its creation time as the event time", async () => {
    const { arm } = await capture();
    expect(arm("project")).toContain('p."createdAt", u."clerkId"');
    expect(arm("project")).toMatch(/p\."insertedAt" FROM "Project" p .* WHERE p\."insertedAt" >= /);
  });

  test("only forwarded ledger types and operation states are read", async () => {
    const { text, arm, value } = await capture();
    const ledgerArms = text.split("UNION ALL").filter(part => part.includes("'ledger'"));
    expect(ledgerArms).toHaveLength(2);
    for (const part of ledgerArms) {
      const placeholder = part.match(/WHERE e\.type = ANY\((\$\d+)::"AnalyticsEventType"\[\]\) AND /)?.[1];
      expect(value(placeholder!)).toEqual(["social_scheduled", "social_posted", "dub_completed", "review_sent", "review_opened", "review_changes_requested", "review_item_approved",
        "campaign_approved", "campaign_scheduled", "assisted_copy_generated", "generated_asset_completed", "brand_profile_created", "brand_profile_applied"]);
    }
    const operation = arm("operation");
    expect(operation).toContain("e.subject ->> 'state' IN ('completed', 'partial', 'failed', 'cancelled')");
    expect(operation).toContain("e.subject -> 'operation' ->> 'kind' IN ('generation', 'export')");
    expect(value(operation.match(/'intake' AND e\.subject ->> 'state' = ANY\((\$\d+)::text\[\]\)/)![1]!)).toEqual(["failed", "cancelled"]);
    expect(text).not.toContain("PublicationAnalyticsIntent");
    expect(text).not.toContain('"ClipExport"');
  });

  test("an intake with no Project is attributed to its Upload Session's uploader in the same Workspace", async () => {
    const operation = (await capture()).arm("operation");
    expect(operation).toContain(`LEFT JOIN "Project" p ON p.id::text = e.subject ->> 'projectId'`);
    expect(operation).toContain(`LEFT JOIN LATERAL ( SELECT s."actorUserId" FROM "UploadSession" s WHERE s."workspaceId" = e."workspaceId" AND s.id = CASE WHEN e.subject ->> 'projectId' IS NULL AND e.subject -> 'operation' ->> 'kind' = 'intake' THEN split_part(e."dedupeKey", ':', 3)::uuid END ) us ON true`);
    expect(operation).toContain(`JOIN "User" u ON u.id = COALESCE(p."createdByUserId", us."actorUserId")`);
    expect(operation).not.toMatch(/(?<!LEFT )JOIN "Project"/);
  });

  test("a same-tier billing row is filtered before the limit, so it never takes a page slot", async () => {
    expect((await capture()).arm("billing")).toMatch(/WHERE t\."previousTier" <> t\."nextTier" AND t\."createdAt" >= /);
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
