import { describe, expect, test } from "bun:test";
import { DETACHED_RUN_PAGE, eligibleAdmittingRunsSql } from "./clip-preparation-runs";
import { RUN_ENDED_STATUSES } from "./clip-preparation-authority";

const job = { id: "02fd9a96-e78d-455f-a676-3b3909a1589a", projectId: "36b818df-487f-4429-ab59-53be156ab532", deploymentEpoch: 4 };

describe("the detached cancel fence's candidate query", () => {
  const query = eligibleAdmittingRunsSql(job), text = query.sql.replace(/\s+/g, " ");

  test("ended runs are filtered in the statement that applies the page limit, so more than a page of them cannot hide a survivor", () => {
    // Both ended statuses are excluded, before the ORDER BY id / LIMIT that selects the page.
    for (const status of RUN_ENDED_STATUSES) expect(text).toContain(`'${status}'`);
    expect(text).toMatch(/run\.status NOT IN \('cancelled', 'failed'\) ORDER BY run\.id LIMIT \?/);
    expect(text.indexOf("NOT IN")).toBeLessThan(text.indexOf("LIMIT"));
    expect(query.values.at(-1)).toBe(DETACHED_RUN_PAGE);
    expect(DETACHED_RUN_PAGE).toBe(100);
  });

  test("it is scoped to this preparation, its epoch and its project, and orders by id for the lock order", () => {
    expect(query.values.slice(0, 3)).toEqual([job.id, job.deploymentEpoch, job.projectId]);
    expect(text).toContain('g."preparationId" =');
    expect(text).toContain('g."deploymentEpoch" =');
    expect(text).toContain('run."projectId" =');
    expect(text).toContain("ORDER BY run.id");
  });

  test("the candidate statuses stay in step with the pure fence", () => {
    expect([...RUN_ENDED_STATUSES].sort()).toEqual(["cancelled", "failed"]);
  });
});
