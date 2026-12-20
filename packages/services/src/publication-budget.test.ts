import { describe, expect, mock, test } from "bun:test";
import type { SocialPlatform } from "@prisma/client";
import {
  SOCIAL_PUBLICATION_BUDGETS,
  deferPublicationForBudget,
  publicationBudgetWindow,
  takePublicationBudget,
  type PublicationBudget,
} from "./publication-budget";

const HOUR = 3_600_000, DAY = 24 * HOUR;
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

/**
 * An in-memory model of the one upsert `takePublicationBudget` sends, with
 * Postgres's row lock: a statement on a key waits for the transaction that
 * holds it, then reads the committed row. `hold` keeps a transaction open after
 * its statement, so a test can race a second one against it. The real
 * statement runs against Postgres in `publication-execution.db.test.ts`.
 */
function budgetTable() {
  const rows = new Map<string, { windowStart: Date; used: number }>();
  const locks = new Map<string, Promise<void>>();
  const statements: string[] = [];
  function transaction(hold?: Promise<void>) {
    return {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        statements.push(strings.join("?"));
        const [platform, scopeKey, windowStart, limit] = values as [string, string, Date, number];
        const key = `${platform}:${scopeKey}`;
        const before = locks.get(key) ?? Promise.resolve();
        let unlock!: () => void;
        locks.set(key, before.then(() => new Promise<void>((resolve) => { unlock = resolve; })));
        await before;
        try {
          const row = rows.get(key);
          if (!row) { rows.set(key, { windowStart, used: 1 }); return [{ used: 1 }]; }
          if (row.windowStart < windowStart) { rows.set(key, { windowStart, used: 1 }); return [{ used: 1 }]; }
          if (row.used >= limit) return [];
          row.used += 1;
          return [{ used: row.used }];
        } finally {
          // The row lock lasts until this transaction ends.
          void (hold ?? Promise.resolve()).then(() => unlock());
        }
      },
    };
  }
  return { rows, statements, transaction };
}

const take = (tx: { $queryRaw: unknown }, platform: SocialPlatform, now: Date, socialAccountId: string | null = ACCOUNT) =>
  takePublicationBudget(tx as never, { platform, socialAccountId, now });

describe("the budget constants", () => {
  for (const [platform, budget] of Object.entries(SOCIAL_PUBLICATION_BUDGETS) as [SocialPlatform, PublicationBudget][]) {
    test(`${platform} stays inside every provider limit it cites`, () => {
      expect(budget.limit).toBeGreaterThanOrEqual(1);
      expect(budget.provider.length).toBeGreaterThan(0);
      const windowMs = budget.window.kind === "fixed" ? budget.window.ms : DAY;
      for (const provider of budget.provider) {
        // A rolling or differently placed provider period overlaps one more of our windows than it spans.
        const overlapping = provider.aligned ? 1 : Math.ceil(provider.periodMs / windowMs) + 1;
        expect(budget.limit * provider.perPublication * overlapping).toBeLessThanOrEqual(provider.limit);
        expect(provider.source).toMatch(/^https:\/\//);
      }
      if (budget.window.kind === "fixed") expect(DAY % budget.window.ms).toBe(0);
    });
  }

  test("YouTube is one budget for the whole app on the Pacific day its quota resets on", () => {
    expect(SOCIAL_PUBLICATION_BUDGETS.youtube_shorts.scope).toBe("application");
    expect(SOCIAL_PUBLICATION_BUDGETS.youtube_shorts.window).toEqual({ kind: "local_day", timeZone: "America/Los_Angeles" });
  });
});

describe("budget windows", () => {
  test("a fixed window is aligned to the epoch, so a day is the UTC day", () => {
    const linkedin = SOCIAL_PUBLICATION_BUDGETS.linkedin;
    expect(publicationBudgetWindow(linkedin, new Date("2026-12-20T15:30:00.000Z"))).toEqual({
      start: new Date("2026-12-20T00:00:00.000Z"), end: new Date("2026-12-21T00:00:00.000Z"),
    });
    const tiktok = SOCIAL_PUBLICATION_BUDGETS.tiktok;
    expect(publicationBudgetWindow(tiktok, new Date("2026-12-20T05:59:59.999Z")).end).toEqual(new Date("2026-12-20T06:00:00.000Z"));
    expect(publicationBudgetWindow(tiktok, new Date("2026-12-20T06:00:00.000Z")).start).toEqual(new Date("2026-12-20T06:00:00.000Z"));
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

describe("taking a unit", () => {
  const NOW = new Date("2026-12-20T15:30:00.000Z");

  test("is one conditional upsert on the platform and scope row, never a read then a write", async () => {
    const table = budgetTable();
    await take(table.transaction(), "linkedin", NOW);
    expect(table.statements).toHaveLength(1);
    const sql = table.statements[0]!.replace(/\s+/g, " ");
    expect(sql).toContain(`ON CONFLICT ("platform", "scopeKey") DO UPDATE`);
    expect(sql).toContain(`WHERE "PublicationBudgetWindow"."windowStart" < EXCLUDED."windowStart" OR "PublicationBudgetWindow"."used" < ?`);
    expect(sql).toContain(`RETURNING "used"`);
  });

  test("a spent budget answers with the window's end, so the caller defers instead of failing", async () => {
    const table = budgetTable(), limit = SOCIAL_PUBLICATION_BUDGETS.linkedin.limit;
    for (let n = 1; n <= limit; n++) expect(await take(table.transaction(), "linkedin", NOW)).toEqual({ taken: true, used: n });
    expect(await take(table.transaction(), "linkedin", NOW)).toEqual({ taken: false, until: new Date("2026-12-21T00:00:00.000Z") });
  });

  test("the next window resets the count", async () => {
    const table = budgetTable(), limit = SOCIAL_PUBLICATION_BUDGETS.tiktok.limit;
    for (let n = 0; n < limit; n++) await take(table.transaction(), "tiktok", NOW);
    expect((await take(table.transaction(), "tiktok", NOW)).taken).toBe(false);
    expect(await take(table.transaction(), "tiktok", new Date("2026-12-20T18:00:00.000Z"))).toEqual({ taken: true, used: 1 });
  });

  test("two transactions racing for the last unit cannot both take it", async () => {
    const table = budgetTable(), limit = SOCIAL_PUBLICATION_BUDGETS.x.limit;
    for (let n = 1; n < limit; n++) await take(table.transaction(), "x", NOW);
    let commit!: () => void;
    const open = new Promise<void>((resolve) => { commit = resolve; });
    const first = take(table.transaction(open), "x", NOW);
    const second = take(table.transaction(), "x", NOW);
    await Bun.sleep(5);
    commit();
    expect(await Promise.all([first, second])).toEqual([
      { taken: true, used: limit },
      { taken: false, until: new Date("2026-12-20T16:00:00.000Z") },
    ]);
  });

  test("an account budget counts each account apart, and an application budget counts them together", async () => {
    const table = budgetTable();
    await take(table.transaction(), "instagram_reels", NOW, ACCOUNT);
    await take(table.transaction(), "instagram_reels", NOW, OTHER);
    await take(table.transaction(), "youtube_shorts", NOW, ACCOUNT);
    await take(table.transaction(), "youtube_shorts", NOW, OTHER);
    expect([...table.rows.keys()].sort()).toEqual([`instagram_reels:${ACCOUNT}`, `instagram_reels:${OTHER}`, "youtube_shorts:application"]);
    expect(table.rows.get("youtube_shorts:application")!.used).toBe(2);
  });

  test("an account budget without an account refuses rather than sharing one row", async () => {
    await expect(take(budgetTable().transaction(), "tiktok", NOW, null)).rejects.toThrow("publication_budget_account_missing");
  });
});

describe("deferring a publication", () => {
  const UNTIL = new Date("2026-12-21T08:00:00.000Z");
  function tx() {
    return {
      socialPublicationAttempt: { update: mock(async (_query: unknown) => ({})) },
      socialPost: { update: mock(async (_query: unknown) => ({})) },
    };
  }

  test("moves the attempt and the post to the window's end and writes nothing that fails them", async () => {
    const fake = tx();
    await deferPublicationForBudget(fake as never, {
      postId: "post", until: UNTIL,
      attempt: { id: "attempt", processingDeadline: new Date("2026-12-20T16:00:00.000Z"), reconciliationDeadline: new Date("2026-12-20T17:00:00.000Z") },
      deadlines: { processingDeadlineMs: HOUR, reconciliationDeadlineMs: 2 * HOUR },
    });
    expect(fake.socialPublicationAttempt.update.mock.calls[0]![0]).toEqual({
      where: { id: "attempt" },
      data: { nextActionAt: UNTIL, processingDeadline: new Date(UNTIL.getTime() + HOUR), reconciliationDeadline: new Date(UNTIL.getTime() + 2 * HOUR) },
    });
    expect(fake.socialPost.update.mock.calls[0]![0]).toEqual({ where: { id: "post" }, data: { nextAttemptAt: UNTIL } });
  });

  test("never shortens a deadline that is already later", async () => {
    const fake = tx(), far = new Date("2026-12-30T00:00:00.000Z");
    await deferPublicationForBudget(fake as never, {
      postId: "post", until: UNTIL, attempt: { id: "attempt", processingDeadline: far, reconciliationDeadline: far },
      deadlines: { processingDeadlineMs: HOUR, reconciliationDeadlineMs: HOUR },
    });
    expect(fake.socialPublicationAttempt.update.mock.calls[0]![0]).toMatchObject({ data: { processingDeadline: far, reconciliationDeadline: far } });
  });
});
