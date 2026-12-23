import { describe, expect, test } from "bun:test";
import { adminBoolean, adminListQuery, adminMultiSelect } from "@narriflow/validators/admin/list";
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { listSearch, parseSearch, stringifySearch } from "./search";

const schema = adminListQuery({
  filters: { tier: adminMultiSelect(["free", "pro"]), flagged: adminBoolean() },
  sorts: ["name", "created"],
  defaultSort: "created:desc",
});

function routerAt(url: string) {
  const root = createRootRoute();
  const list = createRoute({ getParentRoute: () => root, path: "/things", validateSearch: listSearch(schema) });
  return createRouter({
    routeTree: root.addChildren([list]),
    history: createMemoryHistory({ initialEntries: [url] }),
    parseSearch,
    stringifySearch,
  });
}

describe("search params in the router", () => {
  test("digits and booleans arrive as strings, not JSON values", () => {
    expect(parseSearch("?q=123&flagged=true&sort=name%3Aasc")).toEqual({ q: "123", flagged: "true", sort: "name:asc" });
  });

  test("a numeric search reaches a list route as text", async () => {
    const router = routerAt("/things?q=123");
    await router.load();
    expect(router.state.matches.at(-1)?.search).toEqual({ q: "123" });
    expect(router.state.location.searchStr).toBe("?q=123");
  });

  test("several values stay short and readable", async () => {
    const router = routerAt("/things");
    await router.load();
    const { href } = router.buildLocation({ to: "/things", search: { tier: ["free", "pro"], sort: "name:asc" } } as never);
    expect(href).toBe("/things?tier=free,pro&sort=name:asc");
  });

  test("what is written is what is read back", () => {
    const written = stringifySearch({ q: "a&b=c, d", tier: "free,pro" });
    expect(parseSearch(written)).toEqual({ q: "a&b=c, d", tier: "free,pro" });
  });

  test("empty values are left out", () => {
    expect(stringifySearch({ q: undefined, tier: [], cursor: "" })).toBe("");
  });
});
