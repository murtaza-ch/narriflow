import { describe, expect, test } from "bun:test";
import { defaultStudioBackground, studioBackgroundSchema } from "@narriflow/validators";
import { isHttpUrl, setTileStyle, tileStyleOf } from "./background-menu-model";

describe("tile style per layout kind", () => {
  test("reads 0 / 0 for a kind with no entry", () => {
    expect(tileStyleOf(defaultStudioBackground(), "split")).toEqual({ cornerPct: 0, paddingPct: 0 });
  });

  test("a patch keeps the other field and only touches its own kind", () => {
    const first = setTileStyle(defaultStudioBackground(), "split", { cornerPct: 12 });
    const second = setTileStyle(first, "split", { paddingPct: 4 });
    expect(second.tiles).toEqual({ split: { cornerPct: 12, paddingPct: 4 } });
    expect(setTileStyle(second, "fit", { cornerPct: 3 }).tiles).toEqual({
      split: { cornerPct: 12, paddingPct: 4 },
      fit: { cornerPct: 3, paddingPct: 0 },
    });
  });

  test("a kind back at 0 / 0 is dropped, and the input is not mutated", () => {
    const start = setTileStyle(defaultStudioBackground(), "four", { cornerPct: 5 });
    const reset = setTileStyle(start, "four", { cornerPct: 0 });
    expect(reset.tiles).toEqual({});
    expect(start.tiles).toEqual({ four: { cornerPct: 5, paddingPct: 0 } });
  });

  test("results pass the clip schema", () => {
    const next = setTileStyle(defaultStudioBackground(), "three", { cornerPct: 50, paddingPct: 20 });
    expect(studioBackgroundSchema.safeParse(next).success).toBe(true);
  });
});

describe("isHttpUrl", () => {
  test("accepts http(s) only", () => {
    expect(isHttpUrl("https://example.com/a.jpg")).toBe(true);
    expect(isHttpUrl("http://example.com/a.jpg")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("example.com/a.jpg")).toBe(false);
  });
});
