import { bindServiceTestEnvironment } from "./runtime-test-support";
import { describe, expect, test } from "bun:test";
import { PAID_ACCESS_ENDED_GRACE_DAYS, planLimits } from "@narriflow/validators";
import {
  RETENTION_POLICIES,
  ProjectRetentionService,
  isProjectAccessible,
  retentionAssignmentForNewProject,
  retentionTransitionForTierChange,
} from "./project-retention.service";
import { purgeAdmissionDue } from "./project-retention-execution";

describe("project retention policy", () => {
  test("a new Free project gets the catalog's 72-hour deadline without any configuration", bindServiceTestEnvironment(() => {
    const createdAt = new Date("2026-08-21T05:06:07.008Z");
    const assignment = retentionAssignmentForNewProject({ tier: "free", createdAt });
    expect(assignment?.retentionPolicyKey).toBe("free_project_v1");
    expect(assignment?.expiresAt.getTime()).toBe(createdAt.getTime() + 72 * 60 * 60 * 1000);
    expect(RETENTION_POLICIES.free_project_v1.durationMs).toBe(
      (planLimits("free").projectRetentionHours ?? 0) * 60 * 60 * 1000,
    );
  }));

  test("a Free deadline is assigned even when legacy retention variables say observe", bindServiceTestEnvironment(async () => {
    const prior = process.env.PROJECT_RETENTION_MODE;
    process.env.PROJECT_RETENTION_MODE = "observe";
    try {
      const createdAt = new Date("2026-08-21T00:00:00.000Z");
      const tx = { workspace: { findUnique: async () => ({ pricingTier: "free" }) } } as never;
      expect(await new ProjectRetentionService().assignmentForWorkspace(tx, "workspace-1", createdAt)).toEqual({
        retentionPolicyKey: "free_project_v1",
        expiresAt: new Date(createdAt.getTime() + RETENTION_POLICIES.free_project_v1.durationMs),
      });
    } finally {
      if (prior === undefined) delete process.env.PROJECT_RETENTION_MODE;
      else process.env.PROJECT_RETENTION_MODE = prior;
    }
  }));

  test("paid projects never receive the Free deadline", bindServiceTestEnvironment(() => {
    expect(
      retentionAssignmentForNewProject({
        tier: "creator",
        createdAt: new Date("2026-08-21T00:00:00.000Z"),
      }),
    ).toBeNull();
  }));

  test("paid-to-Free transition assigns an exact 28-day grace deadline", bindServiceTestEnvironment(() => {
    const effectiveAt = new Date("2026-08-25T10:00:00.000Z");
    const transition = retentionTransitionForTierChange({
      previousTier: "creator",
      nextTier: "free",
      effectiveAt,
    });
    expect(transition.kind).toBe("assign_downgrade");
    if (transition.kind !== "assign_downgrade") return;
    expect(transition.assignment.retentionPolicyKey).toBe(
      "downgrade_to_free_v1",
    );
    expect(transition.assignment.expiresAt.getTime()).toBe(
      effectiveAt.getTime() +
        RETENTION_POLICIES.downgrade_to_free_v1.durationMs,
    );
  }));

  test("an upgrade clears still-unexpired project deadlines", bindServiceTestEnvironment(() => {
    expect(
      retentionTransitionForTierChange({
        previousTier: "free",
        nextTier: "creator",
        effectiveAt: new Date("2026-08-25T10:00:00.000Z"),
      }),
    ).toEqual({ kind: "clear_unexpired" });
  }));

  test("upgrade persistence uses a strict greater-than deadline boundary", bindServiceTestEnvironment(async () => {
    const calls: Array<Record<string, unknown>> = [];
    const service = new ProjectRetentionService();
    const effectiveAt = new Date("2026-08-25T10:00:00.000Z");
    await service.applyWorkspaceTierTransition(
      {
        project: {
          updateMany: async (input: Record<string, unknown>) => {
            calls.push(input);
            return { count: 1 };
          },
        },
      } as never,
      {
        workspaceId: "workspace-1",
        previousTier: "free",
        nextTier: "creator",
        effectiveAt,
      },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      where: {
        workspaceId: "workspace-1",
        expiresAt: { gt: effectiveAt },
        purgeStartedAt: null,
        retentionPolicyKey: { not: "user_deleted_v1" },
      },
      data: { retentionPolicyKey: null, expiresAt: null },
    });
  }));

  test("the paid-to-Free grace is the catalog's 28 days", bindServiceTestEnvironment(() => {
    expect(RETENTION_POLICIES.downgrade_to_free_v1.durationMs).toBe(
      PAID_ACCESS_ENDED_GRACE_DAYS * 24 * 60 * 60 * 1000,
    );
    expect(
      retentionTransitionForTierChange({
        previousTier: "free",
        nextTier: "free",
        effectiveAt: new Date("2026-08-25T10:00:00.000Z"),
      }),
    ).toEqual({ kind: "none" });
  }));

  test("access locks at the exact deadline and when purge is fenced", bindServiceTestEnvironment(() => {
    const deadline = new Date("2026-08-24T00:00:00.000Z");
    expect(
      isProjectAccessible(
        { expiresAt: deadline, purgeStartedAt: null },
        new Date(deadline.getTime() - 1),
      ),
    ).toBe(true);
    expect(
      isProjectAccessible(
        { expiresAt: deadline, purgeStartedAt: null },
        deadline,
      ),
    ).toBe(false);
    expect(
      isProjectAccessible(
        { expiresAt: null, purgeStartedAt: new Date() },
        new Date(0),
      ),
    ).toBe(false);
  }));

});

const deadline = new Date("2026-12-01T00:00:00.000Z");
const at = (offsetMs: number) => new Date(deadline.getTime() + offsetMs);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

type Row = { workspaceId: string; expiresAt: Date | null; purgeStartedAt: Date | null; retentionPolicyKey: string | null };

/** Evaluates only the where clause shapes the rescue uses, so the filter is tested against rows. */
function matches(row: Row, where: Record<string, unknown>): boolean {
  const gt = (where.expiresAt as { gt: Date }).gt;
  const not = (where.retentionPolicyKey as { not: string }).not;
  return (
    row.workspaceId === where.workspaceId &&
    row.expiresAt !== null &&
    row.expiresAt.getTime() > gt.getTime() &&
    row.purgeStartedAt === (where.purgeStartedAt as null) &&
    row.retentionPolicyKey !== null &&
    row.retentionPolicyKey !== not
  );
}

async function rescue(rows: Row[], effectiveAt: Date) {
  const calls: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];
  await new ProjectRetentionService().applyWorkspaceTierTransition(
    {
      project: {
        updateMany: async (input: (typeof calls)[number]) => {
          calls.push(input);
          let count = 0;
          for (const row of rows) {
            if (!matches(row, input.where)) continue;
            Object.assign(row, input.data);
            count++;
          }
          return { count };
        },
      },
    } as never,
    { workspaceId: "w1", previousTier: "free", nextTier: "creator", effectiveAt },
  );
  return calls;
}

const project = (overrides: Partial<Row> = {}): Row => ({
  workspaceId: "w1",
  expiresAt: deadline,
  purgeStartedAt: null,
  retentionPolicyKey: "free_project_v1",
  ...overrides,
});

describe("rescue on upgrade by payment time", () => {
  test("the filter and data are exactly the rescue contract", bindServiceTestEnvironment(async () => {
    const calls = await rescue([], at(-HOUR));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.where).toEqual({
      workspaceId: "w1",
      expiresAt: { gt: at(-HOUR) },
      purgeStartedAt: null,
      retentionPolicyKey: { not: "user_deleted_v1" },
    });
    expect(calls[0]!.data).toEqual({ retentionPolicyKey: null, expiresAt: null });
  }));

  test("paid before the deadline with the purge not started is rescued", bindServiceTestEnvironment(async () => {
    const row = project();
    await rescue([row], at(-MINUTE));
    expect(row).toMatchObject({ expiresAt: null, retentionPolicyKey: null });
  }));

  test("paid before the deadline but verified after it is still rescued", bindServiceTestEnvironment(async () => {
    // effectiveAt is the provider time; the verification clock no longer matters.
    const row = project();
    await rescue([row], at(-SECOND));
    expect(row.expiresAt).toBeNull();
  }));

  test("a purge that has started is never restored", bindServiceTestEnvironment(async () => {
    const row = project({ purgeStartedAt: at(HOUR) });
    await rescue([row], at(-MINUTE));
    expect(row.expiresAt).toEqual(deadline);
    expect(row.retentionPolicyKey).toBe("free_project_v1");
  }));

  test("paid after the deadline is not rescued", bindServiceTestEnvironment(async () => {
    const row = project();
    await rescue([row], at(SECOND));
    expect(row.expiresAt).toEqual(deadline);
  }));

  test("paid exactly at the deadline is not rescued", bindServiceTestEnvironment(async () => {
    const row = project();
    await rescue([row], deadline);
    expect(row.expiresAt).toEqual(deadline);
  }));

  test("a user's delete is never rescued", bindServiceTestEnvironment(async () => {
    const row = project({ retentionPolicyKey: "user_deleted_v1", purgeStartedAt: at(-2 * HOUR) });
    const fresh = project({ retentionPolicyKey: "user_deleted_v1" });
    await rescue([row, fresh], at(-HOUR));
    expect(row.expiresAt).toEqual(deadline);
    expect(fresh.expiresAt).toEqual(deadline);
  }));
});

describe("both orders of billing and the planner, payment before the deadline", () => {
  const paidAt = at(-MINUTE);
  // Billing verifies after the deadline, inside the planner's one-hour wait.
  const plannerClock = at(30 * MINUTE);

  test("billing first: the deadline is cleared, so the planner's re-read skips the Project", bindServiceTestEnvironment(async () => {
    const row = project();
    expect(purgeAdmissionDue(row, plannerClock)).toBe(false);
    await rescue([row], paidAt);
    expect(row.expiresAt).toBeNull();
    // Even a much later cutoff never admits it.
    expect(purgeAdmissionDue(row, at(100 * HOUR))).toBe(false);
  }));

  test("planner first: it admits the purge only after the hour, and a started purge blocks the rescue", bindServiceTestEnvironment(async () => {
    const row = project();
    const plannerRuns = at(HOUR + SECOND);
    expect(purgeAdmissionDue(row, plannerRuns)).toBe(true);
    row.purgeStartedAt = plannerRuns;
    await rescue([row], paidAt);
    expect(row.expiresAt).toEqual(deadline);
    expect(row.purgeStartedAt).toEqual(plannerRuns);
  }));
});
