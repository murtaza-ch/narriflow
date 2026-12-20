import { type AnalyticsEventType, Prisma, type PrismaClient } from "@prisma/client";
import { getPrismaClient } from "@narriflow/db/client";
import { logFailure } from "./log-failure";

/** docs/tracking-plan.md is the catalog. Rows with no name here stay internal and are
 * never read, so the run limit counts only rows that are sent. Renders, downloads,
 * cancelled and failed posts stay in Postgres. */
const LEDGER_EVENTS: Partial<Record<AnalyticsEventType, string>> = {
  social_scheduled: "social_post_schedule",
  social_posted: "social_post_publish",
  dub_completed: "clip_dub_complete",
  review_sent: "review_send",
  review_opened: "review_open",
  review_changes_requested: "review_changes_request",
  review_item_approved: "review_item_approve",
  campaign_approved: "campaign_approve",
  campaign_scheduled: "campaign_schedule",
  assisted_copy_generated: "social_copy_generate",
  generated_asset_completed: "generated_image_complete",
  brand_profile_created: "brand_profile_create",
  brand_profile_applied: "brand_profile_apply",
};
const LEDGER_TYPES = Object.keys(LEDGER_EVENTS);
const OPERATION_NAMES: Record<string, string> = { intake: "import", generation: "clip_generation", export: "clip_export" };
const OPERATION_STATES: Record<string, string> = { completed: "complete", partial: "partial", failed: "fail", cancelled: "cancel" };
/** A finished intake that handed off finishes with its generation, so only how an import
 * stopped is sent: its success repeats `clip_generation_complete`. */
const INTAKE_STATES = ["failed", "cancelled"];
const TIER_RANK: Record<string, number> = { free: 0, creator: 1, pro: 2, business: 3 };

/** A row written just before the run may not have committed when the cron reads. It
 * exceeds the 30-second interactive transaction limit; docs/tracking-plan.md names
 * what it does not cover. */
const COMMIT_LAG_MS = 2 * 60_000;
const PAGE_SIZE = 2_000;
/** Events per PostHog request. A page of 2,000 takes four. */
const BATCH_SIZE = 500;
const SEND_TIMEOUT_MS = 30_000;
/** A backlog drains over several runs instead of in one unbounded send. */
const MAX_PAGES_PER_RUN = 10;
/** Its migration writes the one row. */
const CURSOR_ID = "posthog";

/** The last forwarded row, in `(cursorAt, id)` order. Every write-time column is
 * `timestamp(3)`, so a JS Date holds it exactly. */
export interface ProductEventCursor { at: Date; id: string }

export type ProductEventRow = {
  id: string; source: string; detail: string | null; state: string | null; at: Date; distinctId: string;
  workspaceId: string | null; projectId: string | null; clipId: string | null; platform: string | null; planTier: string | null;
  delaySeconds: number | null;
  /** When the row was written, which orders the cursor. `at` is when the event happened. */
  cursorAt: Date;
};
export interface ProductEvent {
  uuid: string; event: string; distinctId: string; timestamp: Date;
  properties: Record<string, string | number | Record<string, string>>;
}

function eventName(row: ProductEventRow): string | null {
  if (row.source === "user") return "user_sign_up";
  if (row.source === "workspace") return "workspace_create";
  if (row.source === "project") return "project_create";
  if (row.source === "ledger") return LEDGER_EVENTS[row.detail as AnalyticsEventType] ?? null;
  if (row.source === "operation") {
    if (row.detail === "intake" && !INTAKE_STATES.includes(row.state ?? "")) return null;
    const name = OPERATION_NAMES[row.detail ?? ""], state = OPERATION_STATES[row.state ?? ""];
    return name && state ? `${name}_${state}` : null;
  }
  if (row.source === "billing") {
    const previous = TIER_RANK[row.detail ?? ""], next = TIER_RANK[row.planTier ?? ""];
    if (previous === undefined || next === undefined || previous === next) return null;
    if (previous === 0) return "subscription_start";
    if (next === 0) return "subscription_cancel";
    return next > previous ? "subscription_upgrade" : "subscription_downgrade";
  }
  return null;
}

/** Built from named columns only. Metadata can hold captions, so it never leaves. */
export function toProductEvent(row: ProductEventRow): ProductEvent | null {
  const event = eventName(row);
  if (!event) return null;
  const properties: ProductEvent["properties"] = {};
  if (row.workspaceId) properties.workspace_id = row.workspaceId;
  if (row.projectId) properties.project_id = row.projectId;
  if (row.clipId) properties.clip_id = row.clipId;
  if (row.platform) properties.platform = row.platform;
  if (row.planTier) {
    properties.plan_tier = row.planTier;
    // One person can own several Workspaces and every new one starts Free, so only a
    // billing change moves their plan; anything else fills it in for a new person.
    properties[row.source === "billing" ? "$set" : "$set_once"] = { plan_tier: row.planTier };
  }
  if (row.source === "billing" && row.detail) properties.previous_tier = row.detail;
  if (row.source === "project" && row.detail) properties.source_type = row.detail;
  if (row.delaySeconds !== null && row.delaySeconds >= 0) properties.publish_delay_sec = Math.round(row.delaySeconds);
  return { uuid: row.id, event, distinctId: row.distinctId, timestamp: row.at, properties };
}

/** Rows written after `after` and before `before`, oldest first. Each source filters on
 * its write time, so a page boundary splits nothing: `(cursorAt, id)` is unique. */
export async function readProductEvents(database: Pick<PrismaClient, "$queryRaw">, page: { after: ProductEventCursor; before: Date; limit: number }): Promise<ProductEventRow[]> {
  const from = page.after.at, to = page.before;
  const written = (column: Prisma.Sql) => Prisma.sql`${column} >= (${from}::timestamp) AND ${column} < (${to}::timestamp)`;
  return database.$queryRaw<ProductEventRow[]>`
    SELECT * FROM (
      SELECT u.id::text AS id, 'user' AS source, NULL::text AS detail, NULL::text AS state, u."createdAt" AS at, u."clerkId" AS "distinctId",
        NULL::text AS "workspaceId", NULL::text AS "projectId", NULL::text AS "clipId", NULL::text AS platform, NULL::text AS "planTier",
        NULL::double precision AS "delaySeconds", u."createdAt" AS "cursorAt"
      FROM "User" u WHERE u."deletedAt" IS NULL AND ${written(Prisma.sql`u."createdAt"`)}
      UNION ALL
      SELECT w.id::text, 'workspace', NULL, NULL, w."createdAt", u."clerkId", w.id::text, NULL, NULL, NULL, 'free', NULL, w."createdAt"
      FROM "Workspace" w JOIN "User" u ON u.id = w."ownerUserId" WHERE ${written(Prisma.sql`w."createdAt"`)}
      UNION ALL
      -- Upload handoff backdates "createdAt" to the session's opening, so a Project pages on "insertedAt".
      SELECT p.id::text, 'project', p."sourceType"::text, NULL, p."createdAt", u."clerkId", p."workspaceId"::text, p.id::text, NULL, NULL, w."pricingTier"::text, NULL, p."insertedAt"
      FROM "Project" p JOIN "User" u ON u.id = p."createdByUserId" JOIN "Workspace" w ON w.id = p."workspaceId" WHERE ${written(Prisma.sql`p."insertedAt"`)}
      UNION ALL
      SELECT e.id::text, 'ledger', e.type::text, NULL, e."createdAt", u."clerkId", e."workspaceId"::text, e."projectId"::text, NULL, NULL, w."pricingTier"::text, NULL, e."createdAt"
      FROM "ProgramAnalyticsEvent" e JOIN "User" u ON u.id = e."actorUserId" JOIN "Workspace" w ON w.id = e."workspaceId"
      WHERE e.type = ANY(${LEDGER_TYPES}::"AnalyticsEventType"[]) AND ${written(Prisma.sql`e."createdAt"`)}
      UNION ALL
      SELECT e.id::text, 'ledger', e.type::text, NULL, e."createdAt", u."clerkId", p."workspaceId"::text, e."projectId"::text, e."clipId"::text, e.platform::text, w."pricingTier"::text,
        CASE WHEN e.type = 'social_posted' THEN EXTRACT(EPOCH FROM s."postedAt" - s."scheduledFor")::double precision END, e."createdAt"
      FROM "ProjectAnalyticsEvent" e JOIN "Project" p ON p.id = e."projectId" JOIN "User" u ON u.id = p."createdByUserId" JOIN "Workspace" w ON w.id = p."workspaceId"
        LEFT JOIN "SocialPost" s ON s.id::text = e.metadata ->> 'socialPostId'
      WHERE e.type = ANY(${LEDGER_TYPES}::"AnalyticsEventType"[]) AND ${written(Prisma.sql`e."createdAt"`)}
      UNION ALL
      -- An intake that failed before any Project existed is named by its Upload Session,
      -- whose dedupe key is operation.finished:intake:<session id>. Its uploader is the person.
      SELECT e.id::text, 'operation', e.subject -> 'operation' ->> 'kind', e.subject ->> 'state', e."occurredAt", u."clerkId", e."workspaceId"::text, e.subject ->> 'projectId', NULL, NULL, w."pricingTier"::text, NULL, e."createdAt"
      FROM "WorkspaceEvent" e JOIN "Workspace" w ON w.id = e."workspaceId"
        LEFT JOIN "Project" p ON p.id::text = e.subject ->> 'projectId'
        LEFT JOIN LATERAL (
          SELECT s."actorUserId" FROM "UploadSession" s WHERE s."workspaceId" = e."workspaceId" AND s.id = CASE
            WHEN e.subject ->> 'projectId' IS NULL AND e.subject -> 'operation' ->> 'kind' = 'intake' THEN split_part(e."dedupeKey", ':', 3)::uuid END
        ) us ON true
        JOIN "User" u ON u.id = COALESCE(p."createdByUserId", us."actorUserId")
      WHERE e.type = 'operation.finished' AND e.subject ->> 'state' IN ('completed', 'partial', 'failed', 'cancelled')
        AND (e.subject -> 'operation' ->> 'kind' IN ('generation', 'export') OR (e.subject -> 'operation' ->> 'kind' = 'intake' AND e.subject ->> 'state' = ANY(${INTAKE_STATES}::text[])))
        AND ${written(Prisma.sql`e."createdAt"`)}
      UNION ALL
      SELECT t.id::text, 'billing', t."previousTier"::text, NULL, t."effectiveAt", u."clerkId", w.id::text, NULL, NULL, NULL, t."nextTier"::text, NULL, t."createdAt"
      FROM "WorkspaceBillingTransition" t JOIN "WorkspaceBillingAccount" a ON a.id = t."billingAccountId"
        JOIN "Workspace" w ON w.id = a."workspaceId" JOIN "User" u ON u.id = w."ownerUserId"
      WHERE t."previousTier" <> t."nextTier" AND ${written(Prisma.sql`t."createdAt"`)}
    ) events WHERE ("cursorAt", id) > (${from}::timestamp, ${page.after.id}) ORDER BY "cursorAt", id LIMIT ${page.limit}`;
}

export async function readProductEventCursor(database: Pick<PrismaClient, "$queryRaw">): Promise<ProductEventCursor | null> {
  const [row] = await database.$queryRaw<Array<{ at: Date; id: string }>>`
    SELECT "forwardedAt" AS at, "forwardedId" AS id FROM "ProductEventCursor" WHERE id = ${CURSOR_ID}`;
  return row ? { at: row.at, id: row.id } : null;
}

/** Moves the cursor only from where this run read it. False when another run moved it
 * first, so two overlapping runs send at most one page twice, which PostHog
 * deduplicates by uuid. */
export async function moveProductEventCursor(database: Pick<PrismaClient, "$queryRaw">, from: ProductEventCursor, to: ProductEventCursor): Promise<boolean> {
  const moved = await database.$queryRaw<Array<{ id: string }>>`
    UPDATE "ProductEventCursor" SET "forwardedAt" = (${to.at}::timestamp), "forwardedId" = ${to.id}, "updatedAt" = now()
    WHERE id = ${CURSOR_ID} AND "forwardedAt" = (${from.at}::timestamp) AND "forwardedId" = ${from.id}
    RETURNING id`;
  return moved.length === 1;
}

/** Resolves only once PostHog accepted every event. Anything else throws. */
export type ProductEventSender = (events: ProductEvent[]) => Promise<void>;

/** Posts to PostHog's batch endpoint and requires a 2xx for every request, because the
 * SDK's `shutdown()` logs a rejected batch and resolves. A page fails as a whole: the
 * batches PostHog already took are sent again with the same uuids. */
export function createPostHogBatchSender(input: { token: string; host: string; fetch?: typeof fetch }): ProductEventSender {
  const post = input.fetch ?? fetch;
  return async (events) => {
    for (let start = 0; start < events.length; start += BATCH_SIZE) {
      const batch = events.slice(start, start + BATCH_SIZE).map(event => ({
        uuid: event.uuid, event: event.event, distinct_id: event.distinctId, timestamp: event.timestamp.toISOString(),
        properties: { ...event.properties, $geoip_disable: true },
      }));
      const response = await post(`${input.host}/batch/`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        // No `sent_at`: PostHog would shift each timestamp by the clock difference at send
        // time, so a resent event would not match the stored one.
        body: JSON.stringify({ api_key: input.token, batch }),
      });
      // Workers warn about a response body that is never read.
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok) throw Object.assign(new Error(`PostHog rejected a product event batch with HTTP ${response.status}`), { code: "product_events_rejected" });
    }
  };
}

/** Reads what committed, so analytics can never report work that rolled back. Pages
 * forward from the cursor and moves it only after PostHog accepted the page, so a
 * missed run or a failed send is caught up by the next run. A row keeps its ID as the
 * event uuid, so the rare resend is the same event. Without a sender, PostHog is not
 * configured: nothing is read and the cursor stays. */
export async function forwardProductEvents(input: { scheduledAt: Date; send: ProductEventSender | null; database?: Pick<PrismaClient, "$queryRaw"> }) {
  if (!input.send) return;
  try {
    const database = input.database ?? getPrismaClient();
    if (!database) throw new Error("Product events require a database scope");
    const before = new Date(input.scheduledAt.getTime() - COMMIT_LAG_MS);
    let cursor = await readProductEventCursor(database);
    if (!cursor) throw Object.assign(new Error("The product event cursor row is missing"), { code: "product_events_cursor_missing" });
    for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
      const rows = await readProductEvents(database, { after: cursor, before, limit: PAGE_SIZE });
      const last = rows.at(-1);
      if (!last) return;
      const events = rows.flatMap(row => toProductEvent(row) ?? []);
      if (events.length) await input.send(events);
      const next = { at: last.cursorAt, id: last.id };
      if (!await moveProductEventCursor(database, cursor, next)) return;
      cursor = next;
      if (rows.length < PAGE_SIZE) return;
    }
    logFailure("product_events_backlog", Object.assign(new Error("Product events exceeded one run's limit; the next run continues"), { code: "product_events_backlog" }));
  } catch (error) { logFailure("product_events_forward_failed", error); }
}
