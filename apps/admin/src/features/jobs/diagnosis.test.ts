import { describe, expect, test } from "bun:test";
import type { AdminJobHistory, AdminJobRow } from "@narriflow/validators/admin/jobs";
import { defaultStatus } from "./default-view";
import { creditsSentence, creditsWords, diagnose, reasonLine } from "./diagnosis";
import { headline, outcomeChart, totals } from "./history";

const NOW = new Date("2026-12-23T12:00:00.000Z");

const job = (patch: Partial<AdminJobRow> = {}) => ({
  kind: "imports" as AdminJobRow["kind"],
  type: "link_import",
  status: "failed",
  errorCode: "link_unavailable" as string | null,
  stuck: false,
  waitingSince: null as string | null,
  progress: null as number | null,
  actions: ["retry"] as AdminJobRow["actions"],
  updatedAt: "2026-12-23T09:00:00.000Z",
  ...patch,
});

describe("credits", () => {
  test("say the state and the number", () => {
    expect(creditsWords({ state: "settled", settled: 1200 })).toBe("1,200 charged");
    expect(creditsWords({ state: "refunded", settled: 12 })).toBe("12 refunded");
    expect(creditsWords({ state: "reserved", settled: null })).toBe("Held");
    expect(creditsWords({ state: "released", settled: null })).toBe("Not charged");
    expect(creditsWords(null)).toBe("—");
  });

  test("a sentence agrees with one credit", () => {
    expect(creditsSentence({ state: "settled", settled: 1 })).toBe("1 credit was charged for this video.");
    expect(creditsSentence({ state: "refunded", settled: 2 })).toBe("2 credits for this video were refunded.");
  });
});

describe("diagnosis", () => {
  test("warns that a bad source fails the same way again", () => {
    expect(diagnose(job({ errorCode: "source_media_invalid" }), NOW).next).toContain("new copy");
    expect(diagnose(job(), NOW).next).not.toContain("new copy");
  });

  test("never offers a retry the job does not accept", () => {
    for (const kind of ["runs", "renders", "exports", "posts"] as const) {
      expect(diagnose(job({ kind, actions: [] }), NOW).next).not.toMatch(/^Retry /);
    }
    expect(diagnose(job({ type: "drive_import", actions: [] }), NOW).next).toContain("Drive");
  });

  test("an unconfirmed post leads with the safe action", () => {
    const next = diagnose(job({ kind: "posts", status: "needs_attention", actions: ["recheck", "publish_again"] }), NOW).next;
    expect(next).toContain("Recheck first");
    expect(next).toContain("twice");
  });

  test("a healthy job has nothing to say", () => {
    expect(diagnose(job({ status: "completed", errorCode: null, actions: [] }), NOW)).toEqual({ cause: null, next: null });
  });

  test("the line under a status says why, how long or how far", () => {
    expect(reasonLine(job(), NOW)).toBe("Link unavailable");
    expect(reasonLine(job({ status: "queued", errorCode: null, stuck: true }), NOW)).toBe("No change for 3 h");
    expect(reasonLine(job({ kind: "renders", status: "queued", errorCode: null, waitingSince: "2026-12-23T11:54:00.000Z" }), NOW)).toBe("Waiting 6 min");
    expect(reasonLine(job({ status: "running", errorCode: null, progress: 42 }), NOW)).toBe("42% done");
    expect(reasonLine(job({ status: "completed", errorCode: null, progress: 100 }), NOW)).toBeNull();
  });
});

describe("the default view", () => {
  const failed = ["failed"];

  test("is Failed only when the URL says nothing and something failed", () => {
    expect(defaultStatus({}, false, 3, failed)).toEqual(failed);
    expect(defaultStatus({ open: "id" }, false, 3, failed)).toEqual(failed);
    expect(defaultStatus({}, false, 0, failed)).toBeNull();
    expect(defaultStatus({ show: "all" }, false, 3, failed)).toBeNull();
    expect(defaultStatus({ q: "code" }, true, 3, failed)).toBeNull();
    // Page two of All stays All when something fails meanwhile.
    expect(defaultStatus({ cursor: "two" }, false, 3, failed)).toBeNull();
  });
});

describe("outcomes", () => {
  const history: AdminJobHistory = {
    kind: "imports",
    range: "7d",
    buckets: [
      { at: "2026-12-22T00:00:00.000Z", completed: 320, failed: 12, other: 8 },
      { at: "2026-12-23T00:00:00.000Z", completed: 0, failed: 0, other: 0 },
    ],
  };

  test("the headline counts every job that changed", () => {
    expect(headline(totals(history))).toEqual({ count: "12 of 340 failed", share: "3.5%" });
    expect(headline({ failed: 0, total: 5 })).toEqual({ count: "None of 5 failed", share: null });
  });

  test("a month of days is labelled", () => {
    const buckets = Array.from({ length: 30 }, (_, index) => ({
      at: new Date(Date.UTC(2026, 10, 24 + index)).toISOString(),
      completed: 1,
      failed: 0,
      other: 0,
    }));
    const { ticks, tickText } = outcomeChart({ kind: "imports", range: "30d", buckets });
    expect(ticks.wide.map(tickText).length).toBeGreaterThan(3);
    expect(ticks.narrow.length).toBeGreaterThan(1);
  });

  test("today is partial", () => {
    expect(outcomeChart(history).points.map((point) => point.partial)).toEqual([false, true]);
  });
});
