import type { Prisma, SocialPlatform } from "@prisma/client";
import { workspaceLocalDate, workspaceLocalDateTimeToUtc } from "./calendar-time";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

/** A limit the provider documents, in its own units over its own window.
 * `aligned` means our window is the provider's window exactly; otherwise the
 * provider's window is rolling or placed differently, and one provider period
 * can overlap `ceil(periodMs / ours) + 1` of our windows.
 * `perPublication` is how many of the provider's units one publication spends. */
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
 * together (the provider limits our app); `account` counts each Social Account
 * apart (the provider limits each user, Page or channel). */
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
 */
export const SOCIAL_PUBLICATION_BUDGETS: Record<SocialPlatform, PublicationBudget> = {
  // videos.insert has its own "Video Uploads" bucket: 100 calls a day per
  // Cloud project, reset at midnight Pacific. thumbnails.set and videos.list
  // draw on the separate 10,000-unit bucket. 90 leaves room for a session start
  // retried inside one claim and for operator tests. The extension request
  // (owner's action) raises the provider figure; raise this with it.
  youtube_shorts: {
    scope: "application", window: { kind: "local_day", timeZone: "America/Los_Angeles" }, limit: 90,
    provider: [{ limit: 100, periodMs: DAY, aligned: true, perPublication: 1, verified: true,
      source: "https://developers.google.com/youtube/v3/docs/videos/insert ; https://developers.google.com/youtube/data/determine_quota_cost" }],
  },
  // Direct Post: "typically around 15 posts per day per creator account",
  // shared by every API client and said to vary, so unverified. Init calls are
  // 6 a minute per user token, on a sliding minute.
  tiktok: {
    scope: "account", window: { kind: "fixed", ms: 6 * HOUR }, limit: 3,
    provider: [
      { limit: 15, periodMs: DAY, aligned: false, perPublication: 1, verified: false,
        source: "https://developers.tiktok.com/docs/en/content-sharing-guidelines" },
      { limit: 6, periodMs: MINUTE, aligned: false, perPublication: 1, verified: true,
        source: "https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post" },
    ],
  },
  // Meta's pages disagree: the Content Publishing guide says 100 posts per
  // rolling 24 hours, the media_publish and content_publishing_limit
  // references say 50. The lower one is used.
  instagram_reels: {
    scope: "account", window: { kind: "fixed", ms: 4 * HOUR }, limit: 7,
    provider: [{ limit: 50, periodMs: DAY, aligned: false, perPublication: 1, verified: false,
      source: "https://developers.facebook.com/docs/instagram-platform/content-publishing/ ; https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit" }],
  },
  // 30 API-published reels per rolling 24 hours, enforced on
  // POST /{page_id}/video_reels. The page does not say "per Page" in words.
  facebook_reels: {
    scope: "account", window: { kind: "fixed", ms: 4 * HOUR }, limit: 4,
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
  // integration guide says 200. The lower one is used. Media upload limits
  // per user were not checked, and the app-wide 10,000 a day is far off.
  x: {
    scope: "account", window: { kind: "fixed", ms: HOUR }, limit: 50,
    provider: [{ limit: 100, periodMs: 15 * MINUTE, aligned: false, perPublication: 1, verified: false,
      source: "https://docs.x.com/x-api/fundamentals/rate-limits ; https://docs.x.com/x-api/posts/manage-tweets/integrate" }],
  },
};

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

export type PublicationBudgetTake = { taken: true; used: number } | { taken: false; until: Date };

/**
 * Takes one unit of the platform's budget in the caller's transaction, so the
 * unit is returned if that transaction rolls back. One row per platform and
 * scope holds the current window's count. The statement is a conditional
 * upsert: a second transaction taking the same row waits on the first's row
 * lock, then re-reads the committed count before its own WHERE, so two
 * transactions can never both take the last unit. A later window resets the
 * count to 1.
 */
export async function takePublicationBudget(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  input: { platform: SocialPlatform; socialAccountId: string | null; now: Date },
): Promise<PublicationBudgetTake> {
  const budget = SOCIAL_PUBLICATION_BUDGETS[input.platform];
  const scopeKey = budget.scope === "application" ? "application" : input.socialAccountId;
  if (!scopeKey) throw new Error("publication_budget_account_missing");
  const window = publicationBudgetWindow(budget, input.now);
  const rows = await tx.$queryRaw<{ used: number }[]>`
    INSERT INTO "PublicationBudgetWindow" ("platform", "scopeKey", "windowStart", "used")
    VALUES (${input.platform}::"SocialPlatform", ${scopeKey}, (${window.start}::timestamp), 1)
    ON CONFLICT ("platform", "scopeKey") DO UPDATE SET
      "used" = CASE WHEN "PublicationBudgetWindow"."windowStart" < EXCLUDED."windowStart" THEN 1 ELSE "PublicationBudgetWindow"."used" + 1 END,
      "windowStart" = GREATEST("PublicationBudgetWindow"."windowStart", EXCLUDED."windowStart")
    WHERE "PublicationBudgetWindow"."windowStart" < EXCLUDED."windowStart" OR "PublicationBudgetWindow"."used" < ${budget.limit}
    RETURNING "used"`;
  return rows[0] ? { taken: true, used: Number(rows[0].used) } : { taken: false, until: window.end };
}

/**
 * Moves a publication whose budget is spent to the window's end. Nothing has
 * been sent, so this is a wait and not a failure: the attempt keeps its
 * identity and idempotency key, holds no claim, and spends no native start,
 * provider call or retry. Its processing and reconciliation deadlines move out
 * by the time it waits, as a scheduled retry's do, so the wait cannot expire it.
 * The post's own time moves too, so a slot release or the hourly re-drive does
 * not wake it early.
 */
export async function deferPublicationForBudget(
  tx: Pick<Prisma.TransactionClient, "socialPost" | "socialPublicationAttempt">,
  input: {
    postId: string;
    attempt: { id: string; processingDeadline: Date; reconciliationDeadline: Date };
    until: Date;
    deadlines: { processingDeadlineMs: number; reconciliationDeadlineMs: number };
  },
) {
  const later = (current: Date, ms: number) => new Date(Math.max(current.getTime(), input.until.getTime() + ms));
  await tx.socialPublicationAttempt.update({
    where: { id: input.attempt.id },
    data: {
      nextActionAt: input.until,
      processingDeadline: later(input.attempt.processingDeadline, input.deadlines.processingDeadlineMs),
      reconciliationDeadline: later(input.attempt.reconciliationDeadline, input.deadlines.reconciliationDeadlineMs),
    },
  });
  await tx.socialPost.update({ where: { id: input.postId }, data: { nextAttemptAt: input.until } });
}
