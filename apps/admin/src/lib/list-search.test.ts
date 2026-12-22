import { describe, expect, test } from "bun:test";
import { adminListQuery, adminMultiSelect } from "@narriflow/validators/admin/list";
import { isListFiltered, mergeListSearch, patchList } from "./list-search";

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
  });
});
