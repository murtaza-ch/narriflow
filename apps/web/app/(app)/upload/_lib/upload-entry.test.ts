import { expect, test } from "bun:test";
import { type EntryState, nextEntry } from "./upload-entry";

const at = (projectId: string | null, committed: string | null = null): EntryState => ({ projectId, generation: 0, committed });

test("a link naming another import opens it anew", () => {
  expect(nextEntry(at("p1"), null).generation).toBe(1);
  expect(nextEntry(at("p1"), "p2").generation).toBe(1);
  // Back to a draft the page did not just commit.
  expect(nextEntry(at(null), "p1").generation).toBe(1);
});

test("Commit's own rewrite keeps the page, once: leaving its project ends the exception", () => {
  const committed = nextEntry(at(null, "p1"), "p1");
  expect(committed).toEqual({ projectId: "p1", generation: 0, committed: "p1" });
  const left = nextEntry(committed, null);
  expect(left).toEqual({ projectId: null, generation: 1, committed: null });
  expect(nextEntry(left, "p1").generation).toBe(2);
});

test("the same import keeps the page", () => {
  const state = at("p1");
  expect(nextEntry(state, "p1")).toBe(state);
});
