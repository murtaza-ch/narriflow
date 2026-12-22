import { describe, expect, test } from "bun:test";
import { outcomeOf } from "./audit-outcome";

const startedAt = "2026-12-22T10:00:00.000Z";
const at = (seconds: number) => Date.parse(startedAt) + seconds * 1000;

describe("outcomeOf", () => {
  test("a started action is unknown only once it can no longer be running", () => {
    expect(outcomeOf({ status: "started", startedAt }, at(59))).toBe("running");
    expect(outcomeOf({ status: "started", startedAt }, at(60))).toBe("unknown");
    expect(outcomeOf({ status: "failed", startedAt }, at(5))).toBe("failed");
  });
});
