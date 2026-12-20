import { createHash } from "node:crypto";
import type { Prisma, SocialDeliveryMode, SocialPlatform } from "@prisma/client";
import { workspaceLocalDate, workspaceLocalDateTimeToUtc } from "./calendar-time";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** The capability version a webhook post freezes with: it has no Social
 * Account and goes to the configured receiver, never to a platform. */
export const PUBLICATION_WEBHOOK_CAPABILITY_VERSION = "publication-webhook-v1";

/** A limit the provider documents, in its own units over its own window.
 * `aligned` means our window is the provider's window exactly; otherwise the
 * provider's window is rolling or placed differently, and one provider period
 * can overlap `ceil(periodMs / ours) + 1` of our windows (two, for a rolling
 * day against our fixed day). `perPublication` is how many of the provider's
 * units one publication spends. */
export interface ProviderLimit {
  limit: number;
  periodMs: number;
  aligned: boolean;
  perPublication: number;
  source: string;
  verified: boolean;
}

/** One budget per platform. A unit is one publication start: a claim that may
 * call the provider's create endpoint. Resuming the same upload or reconciling
 * an operation already sent takes no unit. `application` counts every account
 * together (the provider limits our app); `account` counts each provider
 * account apart (the provider limits each user, Page or channel), however many
 * Workspaces have connected it. */
export interface PublicationBudget {
  scope: "application" | "account";
  window: { kind: "fixed"; ms: number } | { kind: "local_day"; timeZone: string };
  limit: number;
  provider: readonly ProviderLimit[];
}

/**
 * Sources checked 2026-12-20. A figure the provider does not publish, or
 * publishes inconsistently, is `verified: false`, and the lower reading is used.
 * `publication-budget.test.ts` proves each limit stays inside every provider
 * limit listed for it, so change a number here and the test says if it fits.
 * A per-account budget is one fixed UTC day at half or less of the provider's
 * rolling figure, so two adjacent days can never exceed it.
 */
export const SOCIAL_PUBLICATION_BUDGETS: Record<SocialPlatform, PublicationBudget> = {
  // videos.insert has its own "Video Uploads" bucket: 100 calls a day per
  // Cloud project, reset at midnight Pacific. thumbnails.set and videos.list
  // draw on the separate 10,000-unit bucket. The unit is taken when the claim
  // is prepared and the upload starts a little later, so a claim prepared just
  // before Pacific midnight can upload just after it; 90 of 100 leaves that
  // headroom, plus room for a session start retried inside one claim. The
  // extension request (owner's action) raises the provider figure; raise this
  // with it and keep the headroom.
  youtube_shorts: {
    scope: "application", window: { kind: "local_day", timeZone: "America/Los_Angeles" }, limit: 90,
    provider: [{ limit: 100, periodMs: DAY, aligned: true, perPublication: 1, verified: true,
      source: "https://developers.google.com/youtube/v3/docs/videos/insert ; https://developers.google.com/youtube/data/determine_quota_cost" }],
  },
  // Direct Post: "typically around 15 posts per day per creator account",
  // shared by every API client and said to vary, so unverified. Inbox
  // deliveries take no unit: they use the separate upload endpoint, whose five
  // pending shares depend on the creator and are handled as a refusal. Init
  // calls are capped at 6 a minute per user token; the account slot runs one
  // start at a time, so that cap is not budgeted here.
  tiktok: {
    scope: "account", window: { kind: "fixed", ms: DAY }, limit: 6,
    provider: [{ limit: 15, periodMs: DAY, aligned: false, perPublication: 1, verified: false,
      source: "https://developers.tiktok.com/docs/en/content-sharing-guidelines ; https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post" }],
  },
  // Meta's pages disagree: the Content Publishing guide says 100 posts per
  // rolling 24 hours, the media_publish and content_publishing_limit
  // references say 50. The lower one is used.
  instagram_reels: {
    scope: "account", window: { kind: "fixed", ms: DAY }, limit: 25,
    provider: [{ limit: 50, periodMs: DAY, aligned: false, perPublication: 1, verified: false,
      source: "https://developers.facebook.com/docs/instagram-platform/content-publishing/ ; https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit" }],
  },
  // 30 API-published reels per rolling 24 hours, enforced on
  // POST /{page_id}/video_reels. The page does not say "per Page" in words.
  facebook_reels: {
    scope: "account", window: { kind: "fixed", ms: DAY }, limit: 15,
    provider: [{ limit: 30, periodMs: DAY, aligned: false, perPublication: 1, verified: false,
      source: "https://developers.facebook.com/documentation/video-api/guides/reels-publishing" }],
  },
  // LinkedIn does not publish its standard limits; the Developer Portal's
  // Analytics tab shows the app's own. Share on LinkedIn lists 150 requests per
  // member per UTC day, which our epoch-aligned day matches. One video post
  // spends about 15 (initialize, finalize, status reads, create): an estimate.
  linkedin: {
    scope: "account", window: { kind: "fixed", ms: DAY }, limit: 10,
    provider: [{ limit: 150, periodMs: DAY, aligned: true, perPublication: 15, verified: false,
      source: "https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin ; https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits" }],
  },
  // POST /2/tweets: the rate-limit table says 100 per 15 minutes per user, the
  // integration guide says 200. The lower one is used. Any 15 minutes overlaps
  // at most two of our hours, so 50 an hour keeps it at 100. Media upload
  // limits per user were not checked, and the app-wide 10,000 a day is far off.
  x: {
    scope: "account", window: { kind: "fixed", ms: HOUR }, limit: 50,
    provider: [{ limit: 100, periodMs: 15 * MINUTE, aligned: false, perPublication: 1, verified: false,
      source: "https://docs.x.com/x-api/fundamentals/rate-limits ; https://docs.x.com/x-api/posts/manage-tweets/integrate" }],
  },
};

/** The most budget wait an attempt lineage is credited for retry time, so a
 * post deferred day after day still has an absolute bound on its retries. */
export const PUBLICATION_BUDGET_WAIT_CREDIT_MAX_MS = 7 * DAY;

const localMidnight = (date: { year: number; month: number; day: number }, timeZone: string) =>
  workspaceLocalDateTimeToUtc(`${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}T00:00`, timeZone);

/** The window `now` falls in. Fixed windows are aligned to the Unix epoch, so a
 * one-day window is the UTC day. A local day is 23 to 25 hours long. */
export function publicationBudgetWindow(budget: PublicationBudget, now: Date): { start: Date; end: Date } {
  if (budget.window.kind === "fixed") {
    const start = Math.floor(now.getTime() / budget.window.ms) * budget.window.ms;
    return { start: new Date(start), end: new Date(start + budget.window.ms) };
  }
  const { timeZone } = budget.window, today = workspaceLocalDate(now, timeZone);
  const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
  const next = { year: tomorrow.getUTCFullYear(), month: tomorrow.getUTCMonth() + 1, day: tomorrow.getUTCDate() };
  return { start: localMidnight(today, timeZone), end: localMidnight(next, timeZone) };
}

export interface PublicationBudgetScope { platform: SocialPlatform; scopeKey: string }

/**
 * Which budget row a fresh start counts against, or null when it calls no
 * budgeted provider endpoint: a webhook post goes to our receiver, and a
 * TikTok inbox delivery uses the upload endpoint, not Direct Post. A
 * per-account budget is keyed by a digest of the provider's own account ID
 * (Page, channel, user), read from the Social Account row the caller already
 * holds locked, so one Page connected in two Workspaces shares one budget.
 */
export async function publicationBudgetScope(
  tx: Pick<Prisma.TransactionClient, "socialAccount">,
  post: { platform: SocialPlatform; socialAccountId: string | null; frozen: { capabilityVersion: string; deliveryMode: SocialDeliveryMode } },
): Promise<PublicationBudgetScope | null> {
  if (post.frozen.capabilityVersion === PUBLICATION_WEBHOOK_CAPABILITY_VERSION) return null;
  if (post.platform === "tiktok" && post.frozen.deliveryMode === "tiktok_inbox") return null;
  if (SOCIAL_PUBLICATION_BUDGETS[post.platform].scope === "application") return { platform: post.platform, scopeKey: "application" };
  if (!post.socialAccountId) throw new Error("publication_budget_account_missing");
  const account = await tx.socialAccount.findUnique({ where: { id: post.socialAccountId }, select: { providerAccountId: true } });
  // A blank provider ID would make unrelated accounts share one budget. The
  // actor check fails such a post as a destination needing reconnection first.
  if (!account?.providerAccountId.trim()) throw new Error("publication_budget_account_missing");
  return { platform: post.platform, scopeKey: createHash("sha256").update(account.providerAccountId).digest("hex") };
}

export type PublicationBudgetTake = { taken: true; used: number } | { taken: false; until: Date };

/**
 * Takes one unit of the platform's budget in the caller's transaction, so the
 * unit is returned if that transaction rolls back. One row per platform and
 * scope holds the current window's count. The statement is a conditional
 * upsert: a second transaction taking the same row waits on the first's row
 * lock, then re-reads the committed count before its own WHERE, so two
 * transactions can never both take the last unit. A later window resets the
 * count to 1. A caller whose `now` is older than the stored window takes from
 * that newer window, which only errs high.
 */
export async function takePublicationBudget(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  scope: PublicationBudgetScope,
  now: Date,
): Promise<PublicationBudgetTake> {
  const budget = SOCIAL_PUBLICATION_BUDGETS[scope.platform], window = publicationBudgetWindow(budget, now);
  const rows = await tx.$queryRaw<{ used: number }[]>`
    INSERT INTO "PublicationBudgetWindow" ("platform", "scopeKey", "windowStart", "used")
    VALUES (${scope.platform}::"SocialPlatform", ${scope.scopeKey}, (${window.start}::timestamp), 1)
    ON CONFLICT ("platform", "scopeKey") DO UPDATE SET
      "used" = CASE WHEN "PublicationBudgetWindow"."windowStart" < EXCLUDED."windowStart" THEN 1 ELSE "PublicationBudgetWindow"."used" + 1 END,
      "windowStart" = GREATEST("PublicationBudgetWindow"."windowStart", EXCLUDED."windowStart")
    WHERE "PublicationBudgetWindow"."windowStart" < EXCLUDED."windowStart" OR "PublicationBudgetWindow"."used" < ${budget.limit}
    RETURNING "used"`;
  if (rows[0]) return { taken: true, used: Number(rows[0].used) };
  // Refused: the upsert locked the row without changing it. Wait for the end of
  // the stored window, which is later than ours when another start moved it on.
  const [stored] = await tx.$queryRaw<{ windowStart: Date }[]>`
    SELECT "windowStart" FROM "PublicationBudgetWindow" WHERE "platform" = ${scope.platform}::"SocialPlatform" AND "scopeKey" = ${scope.scopeKey}`;
  const end = publicationBudgetWindow(budget, stored?.windowStart ?? window.start).end;
  return { taken: false, until: end > window.end ? end : window.end };
}

/** The attempt fields the budget reads and writes. */
export interface BudgetedAttempt {
  id: string;
  processingDeadline: Date;
  reconciliationDeadline: Date;
  budgetWaitMs: number;
  budgetTakenAt: Date | null;
  budgetDeferredSince: Date | null;
}

/** The credit an attempt holds once a deferred wait settles at `now`: only the
 * time that actually elapsed, added to what is already settled, capped. */
export function settledBudgetWaitMs(attempt: Pick<BudgetedAttempt, "budgetWaitMs" | "budgetDeferredSince">, now: Date) {
  const elapsed = attempt.budgetDeferredSince ? Math.max(0, now.getTime() - attempt.budgetDeferredSince.getTime()) : 0;
  return Math.min(PUBLICATION_BUDGET_WAIT_CREDIT_MAX_MS, attempt.budgetWaitMs + elapsed);
}

/**
 * Records that this attempt took its one unit. An attempt takes a unit once,
 * before its first claim; every later lease of it (after an expiry, a restore,
 * an interrupted start) skips the budget. A wait that ends here settles: its
 * elapsed time joins `budgetWaitMs`. A deferred attempt did no work while it
 * waited, so its processing and reconciliation deadlines start from now, never
 * earlier than they were.
 */
export async function recordPublicationBudgetTaken(
  tx: Pick<Prisma.TransactionClient, "socialPublicationAttempt">,
  input: { attempt: BudgetedAttempt; now: Date; deadlines: { processingDeadlineMs: number; reconciliationDeadlineMs: number } },
) {
  const { attempt, now } = input;
  const from = (current: Date, ms: number) => new Date(Math.max(current.getTime(), now.getTime() + ms));
  return tx.socialPublicationAttempt.update({
    where: { id: attempt.id },
    data: {
      budgetTakenAt: now,
      budgetDeferredSince: null,
      budgetWaitMs: settledBudgetWaitMs(attempt, now),
      ...(attempt.budgetDeferredSince
        ? {
            processingDeadline: from(attempt.processingDeadline, input.deadlines.processingDeadlineMs),
            reconciliationDeadline: from(attempt.reconciliationDeadline, input.deadlines.reconciliationDeadlineMs),
          }
        : {}),
    },
  });
}

/**
 * Moves a publication whose budget is spent to the window's end. The caller
 * guarantees the attempt has never claimed, so nothing was sent and no
 * provider permission exists: the post goes back to Scheduled (cancellable),
 * and the attempt keeps its identity and idempotency key, is not failed, and
 * credits nothing yet. `budgetDeferredSince` keeps the first denial, so a wait
 * that spans several windows settles once, as its elapsed time, when a unit is
 * taken; a retired or cancelled attempt never settles it. The post's own time
 * moves too, so a slot release or the hourly re-drive does not wake it early.
 */
export async function deferPublicationForBudget(
  tx: Pick<Prisma.TransactionClient, "socialPost" | "socialPublicationAttempt">,
  input: { postId: string; attempt: Pick<BudgetedAttempt, "id" | "budgetDeferredSince">; now: Date; until: Date },
) {
  await tx.socialPublicationAttempt.update({
    where: { id: input.attempt.id },
    data: { nextActionAt: input.until, budgetDeferredSince: input.attempt.budgetDeferredSince ?? input.now },
  });
  await tx.socialPost.update({ where: { id: input.postId }, data: { status: "scheduled", nextAttemptAt: input.until } });
}

/** True while an attempt waits for its first unit: its deadlines start when
 * it takes one, so the wait cannot expire it. */
export function awaitingPublicationBudget(attempt: Pick<BudgetedAttempt, "budgetTakenAt" | "budgetDeferredSince">) {
  return attempt.budgetTakenAt === null && attempt.budgetDeferredSince !== null;
}

/** When a lineage's automatic retries must stop: the elapsed cap counted from
 * the first attempt's start, plus the budget waits it spent deferred, which are
 * credited up to `PUBLICATION_BUDGET_WAIT_CREDIT_MAX_MS`. */
export function publicationRetryLineageDeadline(input: { startedAt: Date; budgetWaitMs: number; maxElapsedMs: number }) {
  return input.startedAt.getTime() + input.maxElapsedMs + Math.min(PUBLICATION_BUDGET_WAIT_CREDIT_MAX_MS, Math.max(0, input.budgetWaitMs));
}
