import { describe, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import type { SocialPlatform } from "@prisma/client";
import {
  awaitingPublicationBudget,
  type BudgetedAttempt,
  recordPublicationBudgetTaken,
  settledBudgetWaitMs,
  PUBLICATION_BUDGET_WAIT_CREDIT_MAX_MS,
  PUBLICATION_WEBHOOK_CAPABILITY_VERSION,
  SOCIAL_PUBLICATION_BUDGETS,
  deferPublicationForBudget,
  publicationBudgetScope,
  publicationBudgetWindow,
  publicationRetryLineageDeadline,
  takePublicationBudget,
  type PublicationBudget,
} from "./publication-budget";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * An in-memory model of the upsert `takePublicationBudget` sends and of the
 * read it makes after a refusal. It applies the statement's rule; it does not
 * prove Postgres's locking, which `publication-execution.db.test.ts` races for
 * real.
 */
function budgetTable() {
  const rows = new Map<string, { windowStart: Date; used: number }>();
  const statements: string[] = [];
  return {
    rows,
    statements,
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      statements.push(sql);
      if (sql.trimStart().startsWith("SELECT")) {
        const row = rows.get(`${values[0]}:${values[1]}`);
        return row ? [{ windowStart: row.windowStart }] : [];
      }
      const [platform, scopeKey, windowStart, limit] = values as [string, string, Date, number];
      const key = `${platform}:${scopeKey}`, row = rows.get(key);
      if (!row || row.windowStart < windowStart) { rows.set(key, { windowStart, used: 1 }); return [{ used: 1 }]; }
      if (row.used >= limit) return [];
      row.used += 1;
      return [{ used: row.used }];
    },
  };
}

const scope = (platform: SocialPlatform, scopeKey = "account-digest") => ({ platform, scopeKey });

describe("the budget constants", () => {
  for (const [platform, budget] of Object.entries(SOCIAL_PUBLICATION_BUDGETS) as [SocialPlatform, PublicationBudget][]) {
    test(`${platform} stays inside every provider limit it cites`, () => {
      expect(budget.limit).toBeGreaterThanOrEqual(1);
      expect(budget.provider.length).toBeGreaterThan(0);
      const windowMs = budget.window.kind === "fixed" ? budget.window.ms : DAY;
      for (const provider of budget.provider) {
        expect(provider.source).toMatch(/^https:\/\//);
        if (provider.aligned) {
          expect(budget.limit * provider.perPublication).toBeLessThanOrEqual(provider.limit);
          continue;
        }
        // A rolling provider period no longer than our window overlaps two of
        // our windows, so two full adjacent windows must fit inside it.
        expect(provider.periodMs).toBeLessThanOrEqual(windowMs);
        expect(2 * budget.limit * provider.perPublication).toBeLessThanOrEqual(provider.limit);
      }
      if (budget.window.kind === "fixed") expect(DAY % budget.window.ms).toBe(0);
    });
  }

  test("YouTube is one budget for the whole app on the Pacific day its quota resets on", () => {
    expect(SOCIAL_PUBLICATION_BUDGETS.youtube_shorts.scope).toBe("application");
    expect(SOCIAL_PUBLICATION_BUDGETS.youtube_shorts.window).toEqual({ kind: "local_day", timeZone: "America/Los_Angeles" });
  });

  test("per-account platforms use one UTC day, except X's hour", () => {
    const windows = Object.fromEntries(Object.entries(SOCIAL_PUBLICATION_BUDGETS).filter(([, b]) => b.scope === "account").map(([p, b]) => [p, [b.window, b.limit]]));
    expect(windows).toEqual({
      tiktok: [{ kind: "fixed", ms: DAY }, 6], instagram_reels: [{ kind: "fixed", ms: DAY }, 25], facebook_reels: [{ kind: "fixed", ms: DAY }, 15],
      linkedin: [{ kind: "fixed", ms: DAY }, 10], x: [{ kind: "fixed", ms: HOUR }, 50],
    });
  });
});

describe("budget windows", () => {
  test("a fixed window is aligned to the epoch, so a day is the UTC day", () => {
    expect(publicationBudgetWindow(SOCIAL_PUBLICATION_BUDGETS.tiktok, new Date("2026-12-20T15:30:00.000Z"))).toEqual({
      start: new Date("2026-12-20T00:00:00.000Z"), end: new Date("2026-12-21T00:00:00.000Z"),
    });
    const x = SOCIAL_PUBLICATION_BUDGETS.x;
    expect(publicationBudgetWindow(x, new Date("2026-12-20T05:59:59.999Z")).end).toEqual(new Date("2026-12-20T06:00:00.000Z"));
    expect(publicationBudgetWindow(x, new Date("2026-12-20T06:00:00.000Z")).start).toEqual(new Date("2026-12-20T06:00:00.000Z"));
  });

  test("the YouTube window runs from Pacific midnight to Pacific midnight, through both clock changes", () => {
    const youtube = SOCIAL_PUBLICATION_BUDGETS.youtube_shorts;
    expect(publicationBudgetWindow(youtube, new Date("2026-12-20T07:59:00.000Z"))).toEqual({
      start: new Date("2026-12-19T08:00:00.000Z"), end: new Date("2026-12-20T08:00:00.000Z"),
    });
    expect(publicationBudgetWindow(youtube, new Date("2026-12-20T08:00:00.000Z")).start).toEqual(new Date("2026-12-20T08:00:00.000Z"));
    const spring = publicationBudgetWindow(youtube, new Date("2026-03-08T12:00:00.000Z"));
    expect(spring).toEqual({ start: new Date("2026-03-08T08:00:00.000Z"), end: new Date("2026-03-09T07:00:00.000Z") });
    const autumn = publicationBudgetWindow(youtube, new Date("2026-11-01T12:00:00.000Z"));
    expect(autumn.end.getTime() - autumn.start.getTime()).toBe(25 * HOUR);
  });
});

describe("which budget a start counts against", () => {
  const PAGE_ROW = "00000000-0000-4000-8000-000000000001", OTHER_WORKSPACE_ROW = "00000000-0000-4000-8000-000000000002", OTHER_PAGE_ROW = "00000000-0000-4000-8000-000000000003";
  const providerIds: Record<string, string> = { [PAGE_ROW]: "1355166031021910", [OTHER_WORKSPACE_ROW]: "1355166031021910", [OTHER_PAGE_ROW]: "990011" };
  const accounts = () => {
    const findUnique = mock(async (query: { where: { id: string } }) => providerIds[query.where.id] ? { providerAccountId: providerIds[query.where.id]! } : null);
    return { tx: { socialAccount: { findUnique } } as never, findUnique };
  };
  const native = (platform: SocialPlatform, socialAccountId: string | null, deliveryMode: "direct" | "tiktok_inbox" = "direct") =>
    ({ platform, socialAccountId, frozen: { capabilityVersion: `${platform}-native`, deliveryMode } });
  const webhook = (platform: SocialPlatform) => ({ platform, socialAccountId: null, frozen: { capabilityVersion: PUBLICATION_WEBHOOK_CAPABILITY_VERSION, deliveryMode: "direct" as const } });

  test("a webhook post takes no budget on any platform and reads no account", async () => {
    const { tx, findUnique } = accounts();
    for (const platform of ["facebook_reels", "youtube_shorts", "tiktok", "instagram_reels", "linkedin", "x"] as const)
      expect(await publicationBudgetScope(tx, webhook(platform))).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  test("a TikTok inbox delivery takes no Direct Post unit", async () => {
    const { tx } = accounts();
    expect(await publicationBudgetScope(tx, native("tiktok", PAGE_ROW, "tiktok_inbox"))).toBeNull();
    expect(await publicationBudgetScope(tx, native("tiktok", PAGE_ROW))).toEqual({ platform: "tiktok", scopeKey: digest("1355166031021910") });
  });

  test("one Page connected in two Workspaces shares a budget, and another Page has its own", async () => {
    const { tx } = accounts();
    const first = await publicationBudgetScope(tx, native("facebook_reels", PAGE_ROW));
    const second = await publicationBudgetScope(tx, native("facebook_reels", OTHER_WORKSPACE_ROW));
    const other = await publicationBudgetScope(tx, native("facebook_reels", OTHER_PAGE_ROW));
    expect(first).toEqual(second);
    expect(first).toEqual({ platform: "facebook_reels", scopeKey: digest("1355166031021910") });
    expect(other).not.toEqual(first);
    expect(first!.scopeKey).toHaveLength(64);
  });

  test("YouTube counts the whole app without reading the account", async () => {
    const { tx, findUnique } = accounts();
    expect(await publicationBudgetScope(tx, native("youtube_shorts", PAGE_ROW))).toEqual({ platform: "youtube_shorts", scopeKey: "application" });
    expect(findUnique).not.toHaveBeenCalled();
  });

  test("a native per-account post with no account, or a missing one, refuses", async () => {
    const { tx } = accounts();
    await expect(publicationBudgetScope(tx, native("tiktok", null))).rejects.toThrow("publication_budget_account_missing");
    await expect(publicationBudgetScope(tx, native("tiktok", "00000000-0000-4000-8000-0000000000ff"))).rejects.toThrow("publication_budget_account_missing");
  });
});

describe("taking a unit", () => {
  const NOW = new Date("2026-12-20T15:30:00.000Z");

  test("is one conditional upsert on the platform and scope row, never a read then a write", async () => {
    const table = budgetTable();
    await takePublicationBudget(table as never, scope("linkedin"), NOW);
    expect(table.statements).toHaveLength(1);
    const sql = table.statements[0]!.replace(/\s+/g, " ");
    expect(sql).toContain(`ON CONFLICT ("platform", "scopeKey") DO UPDATE`);
    expect(sql).toContain(`WHERE "PublicationBudgetWindow"."windowStart" < EXCLUDED."windowStart" OR "PublicationBudgetWindow"."used" < ?`);
    expect(sql).toContain(`RETURNING "used"`);
  });

  test("a spent budget answers with the window's end, so the caller defers instead of failing", async () => {
    const table = budgetTable(), limit = SOCIAL_PUBLICATION_BUDGETS.linkedin.limit;
    for (let n = 1; n <= limit; n++) expect(await takePublicationBudget(table as never, scope("linkedin"), NOW)).toEqual({ taken: true, used: n });
    expect(await takePublicationBudget(table as never, scope("linkedin"), NOW)).toEqual({ taken: false, until: new Date("2026-12-21T00:00:00.000Z") });
  });

  test("the next window resets the count", async () => {
    const table = budgetTable(), limit = SOCIAL_PUBLICATION_BUDGETS.x.limit;
    for (let n = 0; n < limit; n++) await takePublicationBudget(table as never, scope("x"), NOW);
    expect((await takePublicationBudget(table as never, scope("x"), NOW)).taken).toBe(false);
    expect(await takePublicationBudget(table as never, scope("x"), new Date("2026-12-20T16:00:00.000Z"))).toEqual({ taken: true, used: 1 });
  });

  test("an older request after a full newer window committed waits for the newer window's end", async () => {
    const table = budgetTable(), limit = SOCIAL_PUBLICATION_BUDGETS.x.limit, newer = new Date("2026-12-20T16:10:00.000Z");
    for (let n = 0; n < limit; n++) await takePublicationBudget(table as never, scope("x"), newer);
    // The caller's clock still reads the 15:00 hour.
    expect(await takePublicationBudget(table as never, scope("x"), NOW)).toEqual({ taken: false, until: new Date("2026-12-20T17:00:00.000Z") });
  });

  test("an older request takes from a newer window with room, which only errs high", async () => {
    const table = budgetTable();
    await takePublicationBudget(table as never, scope("x"), new Date("2026-12-20T16:10:00.000Z"));
    expect(await takePublicationBudget(table as never, scope("x"), NOW)).toEqual({ taken: true, used: 2 });
    expect(table.rows.get("x:account-digest")!.windowStart).toEqual(new Date("2026-12-20T16:00:00.000Z"));
  });
});

describe("deferring and settling a wait", () => {
  const NOW = new Date("2026-12-20T15:30:00.000Z"), UNTIL = new Date("2026-12-21T08:00:00.000Z");
  const deadlines = { processingDeadlineMs: HOUR, reconciliationDeadlineMs: 2 * HOUR };
  /** A fake attempt row the helpers update, and the post row beside it. */
  function rows(start: Partial<BudgetedAttempt> = {}) {
    const attempt: BudgetedAttempt & { nextActionAt?: Date } = {
      id: "attempt", processingDeadline: new Date("2026-12-20T16:00:00.000Z"), reconciliationDeadline: new Date("2026-12-20T17:00:00.000Z"),
      budgetWaitMs: 0, budgetTakenAt: null, budgetDeferredSince: null, ...start,
    };
    const post: Record<string, unknown> = { status: "publishing" };
    const tx = {
      socialPublicationAttempt: { update: mock(async (query: { data: Partial<typeof attempt> }) => Object.assign(attempt, query.data)) },
      socialPost: { update: mock(async (query: { data: Record<string, unknown> }) => Object.assign(post, query.data)) },
    };
    return { attempt, post, tx: tx as never, calls: tx };
  }

  test("a denial puts the post back to Scheduled, marks when the wait began, and credits nothing", async () => {
    const { attempt, post, tx } = rows();
    await deferPublicationForBudget(tx, { postId: "post", attempt, now: NOW, until: UNTIL });
    expect(post).toEqual({ status: "scheduled", nextAttemptAt: UNTIL });
    expect(attempt).toMatchObject({ nextActionAt: UNTIL, budgetDeferredSince: NOW, budgetWaitMs: 0, budgetTakenAt: null });
    expect(attempt.processingDeadline).toEqual(new Date("2026-12-20T16:00:00.000Z"));
    expect(awaitingPublicationBudget(attempt)).toBe(true);
  });

  test("a second denial keeps the first one's start, so a wait across windows settles once", async () => {
    const { attempt, tx } = rows();
    await deferPublicationForBudget(tx, { postId: "post", attempt, now: NOW, until: UNTIL });
    await deferPublicationForBudget(tx, { postId: "post", attempt, now: UNTIL, until: new Date(UNTIL.getTime() + DAY) });
    expect(attempt.budgetDeferredSince).toEqual(NOW);
  });

  test("taking a unit settles the elapsed wait and starts the deadlines from the take", async () => {
    const { attempt, tx } = rows({ budgetDeferredSince: NOW, budgetWaitMs: 1000 });
    const takenAt = new Date(NOW.getTime() + 5 * HOUR);
    await recordPublicationBudgetTaken(tx, { attempt: { ...attempt }, now: takenAt, deadlines });
    expect(attempt).toMatchObject({
      budgetTakenAt: takenAt, budgetDeferredSince: null, budgetWaitMs: 1000 + 5 * HOUR,
      processingDeadline: new Date(takenAt.getTime() + HOUR), reconciliationDeadline: new Date(takenAt.getTime() + 2 * HOUR),
    });
    expect(awaitingPublicationBudget(attempt)).toBe(false);
  });

  test("taking a unit with no wait changes no deadline and credits nothing", async () => {
    const { attempt, calls, tx } = rows();
    await recordPublicationBudgetTaken(tx, { attempt: { ...attempt }, now: NOW, deadlines });
    expect(calls.socialPublicationAttempt.update.mock.calls[0]![0]).toEqual({ where: { id: "attempt" }, data: { budgetTakenAt: NOW, budgetDeferredSince: null, budgetWaitMs: 0 } });
  });

  test("the settled credit is capped", () => {
    expect(settledBudgetWaitMs({ budgetWaitMs: PUBLICATION_BUDGET_WAIT_CREDIT_MAX_MS - 1000, budgetDeferredSince: NOW }, new Date(NOW.getTime() + DAY))).toBe(PUBLICATION_BUDGET_WAIT_CREDIT_MAX_MS);
  });

  test("two approvals with overlapping planned waits are credited only the time that actually passed", async () => {
    const midnight = new Date("2026-12-21T00:00:00.000Z");
    // The first approval is denied at 01:00 for a wait until midnight and retired at 01:05.
    const first = rows();
    await deferPublicationForBudget(first.tx, { postId: "post", attempt: first.attempt, now: new Date("2026-12-20T01:00:00.000Z"), until: midnight });
    // The second, approved at 02:00, waits for the same midnight and takes its unit then.
    const second = rows();
    await deferPublicationForBudget(second.tx, { postId: "post", attempt: second.attempt, now: new Date("2026-12-20T02:00:00.000Z"), until: midnight });
    await recordPublicationBudgetTaken(second.tx, { attempt: { ...second.attempt }, now: midnight, deadlines });
    // A retired wait never settles; only the 22 hours the second waited count.
    expect(first.attempt.budgetWaitMs + second.attempt.budgetWaitMs).toBe(22 * HOUR);
    const startedAt = new Date("2026-12-20T01:00:00.000Z");
    expect(publicationRetryLineageDeadline({ startedAt, budgetWaitMs: first.attempt.budgetWaitMs + second.attempt.budgetWaitMs, maxElapsedMs: HOUR }))
      .toBe(startedAt.getTime() + HOUR + 22 * HOUR);
  });
});

describe("the retry lineage deadline", () => {
  const startedAt = new Date("2026-12-20T00:00:00.000Z");
  test("adds the lineage's budget wait to the elapsed cap, up to a fixed credit", () => {
    expect(publicationRetryLineageDeadline({ startedAt, budgetWaitMs: 0, maxElapsedMs: DAY })).toBe(startedAt.getTime() + DAY);
    expect(publicationRetryLineageDeadline({ startedAt, budgetWaitMs: DAY, maxElapsedMs: DAY })).toBe(startedAt.getTime() + 2 * DAY);
    expect(publicationRetryLineageDeadline({ startedAt, budgetWaitMs: 30 * DAY, maxElapsedMs: DAY })).toBe(startedAt.getTime() + DAY + PUBLICATION_BUDGET_WAIT_CREDIT_MAX_MS);
  });
});
