import { describe, expect, test } from "bun:test";
import { ApiError } from "@narriflow/api-client";
import { canSubmitAction, describeActionFailure, isOutcomeUnknown, REASON_MAX } from "./action-form";

const form = { requireReason: true, reason: "Duplicate charge", confirmText: undefined, typed: "", ready: true };

describe("when an action may be confirmed", () => {
  test("needs a reason of a real length", () => {
    expect(canSubmitAction(form)).toBe(true);
    expect(canSubmitAction({ ...form, reason: "   short   " })).toBe(false);
    expect(canSubmitAction({ ...form, reason: "a".repeat(REASON_MAX + 1) })).toBe(false);
    expect(canSubmitAction({ ...form, requireReason: false, reason: "" })).toBe(true);
  });

  test("needs the exact confirmation text", () => {
    expect(canSubmitAction({ ...form, confirmText: "Acme", typed: "acme" })).toBe(false);
    expect(canSubmitAction({ ...form, confirmText: "Acme", typed: "Acme " })).toBe(true);
  });

  test("waits for the extra fields", () => {
    expect(canSubmitAction({ ...form, ready: false })).toBe(false);
  });
});

describe("what a failed action says", () => {
  const failure = (status: number) => describeActionFailure(new ApiError({ code: "x", message: "No.", status, requestId: "req_1" }));

  test("a refusal is final and carries the request ID", () => {
    expect(failure(409)).toEqual({ message: "No.", requestId: "req_1", note: null });
  });

  test("a lost or failed reply says the change may have happened", () => {
    expect(failure(0).note).toContain("may have gone through");
    expect(failure(502).note).toContain("may have gone through");
  });
});

test("only a clear refusal lets the next attempt use a new key", () => {
  const error = (status: number, code = "x") => new ApiError({ code, message: "No.", status, requestId: "req_1" });
  expect(isOutcomeUnknown(error(409))).toBe(false);
  expect(isOutcomeUnknown(error(422))).toBe(false);
  expect(isOutcomeUnknown(error(0))).toBe(true);
  expect(isOutcomeUnknown(error(502))).toBe(true);
  expect(isOutcomeUnknown(error(409, "action_in_progress"))).toBe(true);
  expect(isOutcomeUnknown(new Error("network"))).toBe(true);
});
