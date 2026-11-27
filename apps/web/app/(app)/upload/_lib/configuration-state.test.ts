import { describe, expect, test } from "bun:test";
import { configurationState } from "./configuration-state";

describe("the upload options read", () => {
  test("a first load that fails replaces the page with the retry notice", () => {
    expect(configurationState({ data: undefined, isError: true })).toBe("failed");
    expect(configurationState({ data: undefined, isError: false })).toBe("loading");
  });

  test("after a first load, a failed refresh keeps the form and only offers a quiet retry", () => {
    expect(configurationState({ data: {}, isError: false })).toBe("ready");
    expect(configurationState({ data: {}, isError: true })).toBe("stale");
  });
});
