import { describe, expect, test } from "bun:test";
import { matchesView, removeView, saveView } from "./saved-views";

describe("saved views", () => {
  test("remember filters and sort, never the page", () => {
    const [view] = saveView([], " Over limit ", { tier: ["pro"], sort: "name:asc", cursor: "abc", limit: 50 });
    expect(view).toEqual({ name: "Over limit", search: { tier: "pro", sort: "name:asc" } });
  });

  test("saving the same name replaces the view", () => {
    const views = saveView(saveView([], "Mine", { q: "a" }), "Mine", { q: "b" });
    expect(views).toEqual([{ name: "Mine", search: { q: "b" } }]);
    expect(removeView(views, "Mine")).toEqual([]);
  });

  test("a view is current whatever page you are on, but not with an extra filter", () => {
    expect(matchesView({ q: "a", cursor: "x", limit: 100 }, { q: "a" })).toBe(true);
    expect(matchesView({ q: "a", tier: ["pro"] }, { q: "a" })).toBe(false);
  });

  test("the order options were picked in does not matter", () => {
    expect(matchesView({ tier: ["pro", "creator"] }, { tier: ["creator", "pro"] })).toBe(true);
    expect(matchesView({ tier: ["pro", "creator"] }, saveView([], "Mine", { tier: ["creator", "pro"] })[0]!.search)).toBe(true);
  });
});
