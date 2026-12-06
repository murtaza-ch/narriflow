import { describe, expect, test } from "bun:test";
import {
  PURGE_ADMISSION_DELAY_MS,
  PURGE_OVERDUE_WARNING_MS,
  PURGE_PROVIDER_BLOCK_LIMIT_MS,
  PURGE_REDRIVE_DELAY_MS,
  providerOutcomeBlocksPurge,
  purgeAdmissionDue,
  purgeOverdue,
  wakeDrainedGeneratedInputs,
} from "./project-retention-execution";

const deadline = new Date("2026-12-01T00:00:00.000Z");
const at = (offsetMs: number) => new Date(deadline.getTime() + offsetMs);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

describe("purgeAdmissionDue", () => {
  test("the delays are one hour before a purge starts and 60 seconds to re-drive one", () => {
    expect(PURGE_ADMISSION_DELAY_MS).toBe(HOUR);
    expect(PURGE_REDRIVE_DELAY_MS).toBe(MINUTE);
  });

  test("a purge that has not started waits one hour past the deadline", () => {
    const project = { expiresAt: deadline, purgeStartedAt: null };
    expect(purgeAdmissionDue(project, at(HOUR - SECOND))).toBe(false);
    expect(purgeAdmissionDue(project, at(0))).toBe(false);
    expect(purgeAdmissionDue(project, at(HOUR))).toBe(true);
    expect(purgeAdmissionDue(project, at(HOUR + SECOND))).toBe(true);
  });

  test("a purge that already started is re-driven after 60 seconds", () => {
    const project = { expiresAt: deadline, purgeStartedAt: at(10 * SECOND) };
    expect(purgeAdmissionDue(project, at(59 * SECOND))).toBe(false);
    expect(purgeAdmissionDue(project, at(MINUTE))).toBe(true);
    expect(purgeAdmissionDue(project, at(61 * SECOND))).toBe(true);
  });

  test("a Project without a deadline is never due", () => {
    expect(purgeAdmissionDue({ expiresAt: null, purgeStartedAt: null }, at(100 * HOUR))).toBe(false);
    expect(purgeAdmissionDue({ expiresAt: null, purgeStartedAt: at(0) }, at(100 * HOUR))).toBe(false);
  });
});

const DAY = 24 * HOUR;
const started = new Date("2026-12-01T00:00:00.000Z");
const after = (offsetMs: number) => new Date(started.getTime() + offsetMs);

describe("providerOutcomeBlocksPurge", () => {
  test("the limit is 14 days", () => {
    expect(PURGE_PROVIDER_BLOCK_LIMIT_MS).toBe(14 * DAY);
  });

  test("blocks until the purge is more than 14 days old", () => {
    const project = { purgeStartedAt: started };
    expect(providerOutcomeBlocksPurge(project, after(0))).toBe(true);
    expect(providerOutcomeBlocksPurge(project, after(14 * DAY - 1))).toBe(true);
    expect(providerOutcomeBlocksPurge(project, after(14 * DAY))).toBe(true);
    expect(providerOutcomeBlocksPurge(project, after(14 * DAY + 1))).toBe(false);
  });

  test("a purge with no start time keeps blocking", () => {
    expect(providerOutcomeBlocksPurge({ purgeStartedAt: null }, after(100 * DAY))).toBe(true);
  });
});

describe("purgeOverdue", () => {
  test("warns once a purge is more than 7 days old", () => {
    expect(PURGE_OVERDUE_WARNING_MS).toBe(7 * DAY);
    const project = { purgeStartedAt: started };
    expect(purgeOverdue(project, after(7 * DAY - 1))).toBe(false);
    expect(purgeOverdue(project, after(7 * DAY))).toBe(false);
    expect(purgeOverdue(project, after(7 * DAY + 1))).toBe(true);
  });

  test("a purge that has not started is never overdue", () => {
    expect(purgeOverdue({ purgeStartedAt: null }, after(100 * DAY))).toBe(false);
  });
});

describe("wakeDrainedGeneratedInputs", () => {
  const projectId = "018f5f6a-4c31-7c75-9a4f-8f74f977bc10";
  function fakeTx() {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    const tx = {
      $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        calls.push({ sql: strings.join("?"), values });
        return 1;
      },
    };
    return { tx: tx as never, calls };
  }

  test("does nothing for an empty page", async () => {
    const { tx, calls } = fakeTx();
    expect(await wakeDrainedGeneratedInputs(tx, projectId, [])).toBe(0);
    expect(calls).toHaveLength(0);
  });

  test("pulls only this Project's never-attempted generated inputs forward, and only once every job has drained", async () => {
    const { tx, calls } = fakeTx();
    await wakeDrainedGeneratedInputs(tx, projectId, ["a", "b"]);
    expect(calls).toHaveLength(1);
    const [{ sql, values }] = calls;
    expect(values).toEqual([["a", "b"], projectId, projectId]);
    // A generated-media input admitted for prompt expiry plus a day becomes due now.
    expect(sql).toContain(`SET "nextAttemptAt"=clock_timestamp()`);
    expect(sql).toContain(`m.origin='generated_media_publication'`);
    expect(sql).toContain(`m."nextAttemptAt">clock_timestamp()`);
    // A storage-retry backoff, a parked row and a claimed or finished row keep their own time.
    expect(sql).toContain(`m."failureCode" IS NULL`);
    expect(sql).toContain(`m."claimId" IS NULL`);
    expect(sql).toContain(`m."completedAt" IS NULL`);
    // Nothing moves while a job of the Project is inside its operation deadline or claim plus the drain.
    expect(sql).toContain(`NOT EXISTS(SELECT 1 FROM "GeneratedMediaJob" j WHERE j."projectId"=?::uuid AND (j."operationDeadlineAt">(clock_timestamp() AT TIME ZONE 'UTC')-INTERVAL '120 seconds' OR j."claimExpiresAt">(clock_timestamp() AT TIME ZONE 'UTC')-INTERVAL '120 seconds'))`);
  });
});
