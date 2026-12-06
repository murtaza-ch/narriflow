import { describe, expect, test } from "bun:test";
import {
  PURGE_ADMISSION_DELAY_MS,
  PURGE_REDRIVE_DELAY_MS,
  purgeAdmissionDue,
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
