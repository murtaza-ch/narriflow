import { describe, expect, test } from "bun:test";
import { auditActionWords, auditSentence } from "./action-words";

describe("audit words", () => {
  test("a key without words is shown as it is, even one that names an object member", () => {
    expect(auditActionWords("workspace.suspend")).toBe("Suspended workspace");
    expect(auditActionWords("something.new")).toBe("something.new");
    expect(auditActionWords("constructor")).toBe("constructor");
  });

  test("only a finished action reads as done", () => {
    expect(auditActionWords("user.suspend", "refused")).toBe("Tried to suspend user");
    expect(auditActionWords("user.suspend", "running")).toBe("Trying to suspend user");
    expect(auditSentence("workspace.suspend", "succeeded")).toEqual({ lead: "suspended", tail: ".", about: "target" });
    expect(auditSentence("workspace.suspend", "refused").lead).toBe("tried to suspend");
    expect(auditSentence("workspace.suspend", "unknown").tail).toContain("never finished");
  });
});
