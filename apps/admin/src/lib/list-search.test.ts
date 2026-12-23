import { describe, expect, test } from "bun:test";
import { adminListQuery, adminMultiSelect } from "@narriflow/validators/admin/list";
import { firstPage, isListFiltered, mergeListSearch, type PagedList, type PagedListAction, pagedList, patchList } from "./list-search";

const schema = adminListQuery({
  filters: { tier: adminMultiSelect(["free", "pro"]) },
  sorts: ["name", "created"],
  defaultSort: "created:desc",
});

describe("list URL state", () => {
  test("changing a filter goes back to the first page", () => {
    const next = patchList<typeof schema>({ q: "acme", cursor: "abc" }, { tier: ["pro"] });
    expect(next).toEqual({ q: "acme", tier: ["pro"], cursor: undefined });
  });

  test("removing a value drops it from the URL and keeps keys the list does not own", () => {
    const next = mergeListSearch(schema, { tab: "x", q: "acme", cursor: "abc" }, { q: undefined, sort: "name:asc" });
    expect(next).toEqual({ tab: "x", sort: "name:asc" });
  });

  test("sorting and paging do not count as filtering", () => {
    expect(isListFiltered({ sort: "name:asc", cursor: "abc", limit: 50 })).toBe(false);
    expect(isListFiltered({ q: "a" })).toBe(true);
    expect(isListFiltered({ q: undefined, sort: "name:asc" })).toBe(false);
  });
});

describe("list held in component state", () => {
  const apply = (state: PagedList<typeof schema>, ...actions: PagedListAction[]) =>
    actions.reduce((current, action) => pagedList(schema, current, action), state);
  const onPageThree = apply(
    firstPage(schema),
    { type: "next", cursor: "two", shown: 25 },
    { type: "next", cursor: "three", shown: 25 },
  );

  test("turns pages forward and back, counting the rows before", () => {
    expect(onPageThree.turned).toEqual([
      { cursor: "two", offset: 25 },
      { cursor: "three", offset: 50 },
    ]);
    expect(apply(onPageThree, { type: "previous" }).turned).toEqual([{ cursor: "two", offset: 25 }]);
    expect(apply(firstPage(schema), { type: "previous" }).turned).toEqual([]);
  });

  test("a change of search, filter, sort or page size returns to the first page", () => {
    for (const patch of [{ q: "a" }, { tier: ["pro"] }, { sort: "name:asc" }, { limit: 50 }]) {
      expect(apply(onPageThree, { type: "update", patch })).toEqual({ list: patch, turned: [] });
    }
    expect(apply(onPageThree, { type: "set", next: { q: "a", cursor: "stale" } })).toEqual({ list: { q: "a" }, turned: [] });
    // A saved view does not undo the chosen page size.
    expect(apply(firstPage(schema, { limit: 50 }), { type: "set", next: { q: "a" } }).list).toEqual({ q: "a", limit: 50 });
  });

  test("defaults and removed values are left out, and clearing keeps sort and size", () => {
    const narrowed = apply(firstPage(schema, { tier: ["pro"] }), { type: "update", patch: { sort: "name:asc", limit: 50, q: "a" } });
    expect(apply(narrowed, { type: "clear" }).list).toEqual({ sort: "name:asc", limit: 50 });
    expect(apply(narrowed, { type: "update", patch: { limit: 25, q: undefined, tier: undefined } }).list).toEqual({ sort: "name:asc" });
  });
});
