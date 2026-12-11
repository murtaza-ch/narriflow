import { describe, expect, test } from "bun:test";
import { CLIP_SELECTION_ROLE_BUDGET, clipSelectionMembership, clipSelectionPhase, isEditorSlot, providerBudget, startBudget } from "./clip-selection-window";

const row = (windowIndex: number, windowCount: number, status = "completed") => ({ windowIndex, windowCount, status, selectionHash: "a".repeat(64),
  inputStorageKey: "input", inputEtag: '"e"', inputChecksumSha256: "b".repeat(64), inputByteLength: 10n });
const proposers = (count: number, status = "completed") => Array.from({ length: count }, (_, index) => row(index, count, status));
const phase = (rows: ReturnType<typeof row>[]) => clipSelectionPhase(clipSelectionMembership(rows));

describe("membership", () => {
  test("the editor slot is the one after the proposers", () => {
    expect(isEditorSlot(row(3, 3))).toBe(true);
    expect(isEditorSlot(row(2, 3))).toBe(false);
  });

  test("accepts 1 to 6 proposers, with and without an editor, in any read order", () => {
    for (let count = 1; count <= 6; count++) {
      const windows = proposers(count), editor = row(count, count, "queued");
      expect(clipSelectionMembership(windows)).toEqual({ proposers: windows, editor: null });
      const read = [editor, ...[...windows].reverse()];
      expect(clipSelectionMembership(read)).toEqual({ proposers: windows, editor });
      expect(read[0]).toBe(editor);
    }
  });

  test("rejects an incomplete or mixed set", () => {
    const sets = {
      empty: [],
      short: proposers(3).slice(0, 2),
      gap: [row(0, 3), row(2, 3), row(4, 3)],
      "duplicate slot": [row(0, 3), row(1, 3), row(1, 3)],
      "two editors": [...proposers(2), row(2, 2), row(2, 2)],
      "editor beside a running proposer": [row(0, 2), row(1, 2, "running"), row(2, 2, "queued")],
      "editor beside a failed proposer": [row(0, 2), row(1, 2, "failed"), row(2, 2, "queued")],
      "editor with no proposers": [row(0, 0, "queued")],
      "seven proposers": proposers(7),
    };
    for (const [name, rows] of Object.entries(sets)) expect(() => clipSelectionMembership(rows), name).toThrow("Selection membership is incomplete");
  });

  test("rejects a row from another capsule, proposer or editor", () => {
    const others = [{ selectionHash: "c".repeat(64) }, { windowCount: 3 }, { inputStorageKey: "other" }, { inputEtag: '"f"' }, { inputChecksumSha256: "c".repeat(64) }, { inputByteLength: 11n }];
    for (const other of others) {
      expect(() => clipSelectionMembership([row(0, 2), { ...row(1, 2), ...other }]), JSON.stringify(Object.keys(other))).toThrow("incomplete");
      expect(() => clipSelectionMembership([...proposers(2), { ...row(2, 2), ...other }]), JSON.stringify(Object.keys(other))).toThrow("incomplete");
    }
  });
});

describe("phase", () => {
  test("follows the rows from proposing to edited", () => {
    expect(phase([row(0, 2), row(1, 2, "queued")])).toBe("proposing");
    expect(phase([row(0, 2, "running"), row(1, 2)])).toBe("proposing");
    expect(phase(proposers(2))).toBe("needs_editor");
    expect(phase([...proposers(2), row(2, 2, "queued")])).toBe("editing");
    expect(phase([...proposers(2), row(2, 2, "running")])).toBe("editing");
    expect(phase([...proposers(2), row(2, 2)])).toBe("edited");
  });

  test("a failed or cancelled row wins over every other state", () => {
    for (const status of ["failed", "cancelled"]) {
      for (const other of ["queued", "running", "completed"]) expect(phase([row(0, 2, other), row(1, 2, status)])).toBe("failed");
      expect(phase([...proposers(2), row(2, 2, status)])).toBe("failed");
    }
  });
});

const now = new Date("2026-01-01T00:00:00Z");
const after = (ms: number) => new Date(now.getTime() + ms);

describe("startBudget", () => {
  const minRemainingMs = CLIP_SELECTION_ROLE_BUDGET.editor.minRemainingAtStartMs;

  test("refuses one millisecond short of the minimum and starts at it", () => {
    expect(minRemainingMs).toBe(190_000);
    const times = { now, leaseExpiresAt: after(189_999), operationDeadlineAt: after(600_000) };
    expect(startBudget({ ...times, minRemainingMs })).toEqual({ kind: "insufficient_time", ...times });
    expect(startBudget({ ...times, leaseExpiresAt: after(190_000), minRemainingMs })).toEqual({ kind: "start" });
  });

  test("measures the nearer of lease and deadline", () => {
    expect(startBudget({ now, leaseExpiresAt: after(380_000), operationDeadlineAt: after(189_999), minRemainingMs }).kind).toBe("insufficient_time");
    expect(startBudget({ now, leaseExpiresAt: after(380_000), operationDeadlineAt: after(190_000), minRemainingMs }).kind).toBe("start");
  });
});

describe("providerBudget", () => {
  const budget = (leaseMs: number, options: { deadlineMs?: number; elapsedMs?: number; role?: "proposer" | "editor" } = {}) =>
    providerBudget({ startedNow: now, leaseExpiresAt: after(leaseMs), operationDeadlineAt: after(options.deadlineMs ?? 600_000), elapsedMs: options.elapsedMs ?? 0, role: options.role ?? "editor" });

  test("keeps the editor's settlement reserve and caps its call", () => {
    expect(budget(300_000)).toEqual({ kind: "send", abortMs: 180_000 });
    expect(budget(400_000)).toEqual({ kind: "send", abortMs: 240_000 });
    expect(budget(380_000, { deadlineMs: 300_000 })).toEqual({ kind: "send", abortMs: 180_000 });
  });

  test("subtracts the elapsed time one for one", () => {
    expect(budget(300_000, { elapsedMs: 30_000 })).toEqual({ kind: "send", abortMs: 150_000 });
    expect(budget(300_000, { elapsedMs: 120_000 })).toEqual({ kind: "send", abortMs: 60_000 });
    expect(budget(300_000, { elapsedMs: 120_001 })).toEqual({ kind: "too_late", limit: "lease" });
  });

  test("sends nothing under the smallest useful budget and names the nearer limit", () => {
    expect(budget(180_000)).toEqual({ kind: "send", abortMs: 60_000 });
    expect(budget(179_999)).toEqual({ kind: "too_late", limit: "lease" });
    expect(budget(380_000, { deadlineMs: 179_999 })).toEqual({ kind: "too_late", limit: "deadline" });
    // admit caps a lease at the deadline, so a tie is the deadline binding.
    expect(budget(179_999, { deadlineMs: 179_999 })).toEqual({ kind: "too_late", limit: "deadline" });
  });

  test("gives the proposer no reserve and a 90 s cap", () => {
    expect(budget(120_000, { role: "proposer" })).toEqual({ kind: "send", abortMs: 90_000 });
    expect(budget(60_000, { role: "proposer", elapsedMs: 20_000 })).toEqual({ kind: "send", abortMs: 40_000 });
    expect(budget(1, { role: "proposer" })).toEqual({ kind: "send", abortMs: 1 });
    expect(budget(20_000, { role: "proposer", elapsedMs: 20_000 })).toEqual({ kind: "too_late", limit: "lease" });
  });
});
