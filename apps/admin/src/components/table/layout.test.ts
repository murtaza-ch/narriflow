import { describe, expect, test } from "bun:test";
import { columnVisibility, phoneSlots, shownRange } from "./layout";

describe("phone slots", () => {
  test("first column is identity, actions is the menu, unnamed columns are left out", () => {
    const slots = phoneSlots([
      { id: "name" },
      { id: "status", meta: { mobile: "status" } },
      { id: "id" },
      { id: "actions" },
    ]);
    expect(Object.fromEntries(slots)).toEqual({ name: "identity", status: "status", actions: "actions" });
  });

  test("two details, and an empty one gives its place away", () => {
    const detail = { mobile: "detail" } as const;
    const slots = phoneSlots([
      { id: "name" },
      { id: "a", meta: detail, empty: true },
      { id: "b", meta: detail },
      { id: "c", meta: detail },
      { id: "d", meta: detail },
    ]);
    expect([...slots.keys()]).toEqual(["name", "b", "c"]);
  });
});

test("the range needs a known start", () => {
  expect(shownRange(0, 25)).toBe("1–25 shown");
  expect(shownRange(50, 7)).toBe("51–57 shown");
  expect(shownRange(undefined, 25)).toBe("25 shown");
  expect(shownRange(0, 0)).toBe("0 shown");
});

test("a stored choice wins over the column's default", () => {
  const columns = [{ accessorKey: "id", meta: { hidden: true } }, { id: "tags", meta: { hidden: true } }];
  expect(columnVisibility(columns, {})).toEqual({ id: false, tags: false });
  expect(columnVisibility(columns, { id: true, name: false })).toEqual({ id: true, tags: false, name: false });
});
