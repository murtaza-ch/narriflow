import { describe, expect, test } from "bun:test";
import { toggleSort } from "./sort";

describe("column sort", () => {
  test("flips the sorted column and takes up a new one", () => {
    expect(toggleSort("created:desc", "created")).toBe("created:asc");
    expect(toggleSort("created:asc", "created")).toBe("created:desc");
    expect(toggleSort("created:desc", "name", "asc")).toBe("name:asc");
    expect(toggleSort(undefined, "spend")).toBe("spend:desc");
  });
});
