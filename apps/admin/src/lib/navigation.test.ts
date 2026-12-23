import { describe, expect, test } from "bun:test";
import { NAV_ITEMS, navItemFor } from "./navigation";

describe("navigation", () => {
  test("every page has its own G shortcut", () => {
    expect(new Set(NAV_ITEMS.map((item) => item.key)).size).toBe(NAV_ITEMS.length);
  });

  test("a record belongs to its list's entry", () => {
    expect(navItemFor("/workspaces/ws_1/billing")?.label).toBe("Workspaces");
    expect(navItemFor("/")?.label).toBe("Overview");
    expect(navItemFor("/_dev/components")).toBeUndefined();
  });
});
