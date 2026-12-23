import { describe, expect, test } from "bun:test";
import {
  censorRowDescription,
  emojiRowView,
  orderAiToolRows,
  rowControl,
  type AiToolRowState,
} from "./ai-tools-model";

describe("Add emojis row", () => {
  const base = { enabled: true, shown: 0, hasWords: true, run: { status: "idle" } as const };

  test("Apply while the clip has none", () => {
    expect(emojiRowView(base)).toEqual({ kind: "apply", description: "AI adds emojis that match what is said", busy: false });
  });

  test("progress shows inside the button while saving and running", () => {
    expect(emojiRowView({ ...base, run: { status: "saving", density: "balanced" } })).toEqual({ kind: "apply", description: "Saving your edits first", busy: true });
    expect(emojiRowView({ ...base, shown: 4, run: { status: "running", density: "balanced" } })).toMatchObject({ kind: "apply", busy: true });
  });

  test("emojis exist: the count, and the way to edit them", () => {
    expect(emojiRowView({ ...base, shown: 12 })).toEqual({ kind: "open", description: "12 emojis" });
    expect(emojiRowView({ ...base, shown: 1 })).toEqual({ kind: "open", description: "1 emoji" });
    expect(emojiRowView({ ...base, shown: 3, enabled: false })).toEqual({ kind: "open", description: "3 emojis, turned off" });
  });

  test("an empty answer says so and opens the Emojis panel, not Apply again", () => {
    expect(emojiRowView({ ...base, run: { status: "done", added: 0, leftOut: 0, partial: false } })).toEqual({ kind: "open", description: "No emojis fit this clip" });
  });

  test("a failed run on a clip with none keeps Apply, so the row can offer Try again", () => {
    expect(emojiRowView({ ...base, run: { status: "failed", failure: { reason: "request", code: null } } })).toEqual({ kind: "apply", description: "AI adds emojis that match what is said", busy: false });
    expect(emojiRowView({ ...base, shown: 2, run: { status: "failed", failure: { reason: "incomplete" } } })).toEqual({ kind: "open", description: "2 emojis" });
  });

  test("no caption words: left out", () => {
    expect(emojiRowView({ ...base, hasWords: false })).toEqual({ kind: "hidden" });
  });
});

describe("Auto-censor row", () => {
  test("the free scan's count", () => {
    expect(censorRowDescription(3, 0)).toBe("3 words found");
    expect(censorRowDescription(1, 0)).toBe("1 word found");
    expect(censorRowDescription(2, 4)).toBe("2 words found, 4 censored");
    expect(censorRowDescription(0, 4)).toBe("4 censored");
    expect(censorRowDescription(0, 0)).toBe("No sensitive words found");
  });
});

describe("which rows show", () => {
  const row = (id: AiToolRowState["id"]): AiToolRowState => ({ id, icon: null, title: id, description: "", control: { kind: "none" } });

  test("panel order, whatever order the hooks return, and left-out rows are gone", () => {
    const rows = orderAiToolRows([row("broll"), null, row("censor"), row("emojis"), null, row("cleanup")]);
    expect(rows.map((shown) => shown.id)).toEqual(["emojis", "cleanup", "censor", "broll"]);
  });

  test("read-only: Apply is not offered, chevrons still open panels", () => {
    const onApply = () => undefined;
    const onOpen = () => undefined;
    expect(rowControl({ kind: "apply", onApply }, true)).toEqual({ kind: "none" });
    expect(rowControl({ kind: "apply", onApply }, false)).toEqual({ kind: "apply", onApply });
    expect(rowControl({ kind: "open", onOpen }, true)).toEqual({ kind: "open", onOpen });
  });
});
