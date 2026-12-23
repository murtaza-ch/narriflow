import { describe, expect, test } from "bun:test";
import { createShortcutReader, SEQUENCE_TIMEOUT_MS } from "./shortcuts";

const press = (key: string, at = 0, extra: { blocked?: boolean; metaKey?: boolean } = {}) => ({ key, at, blocked: false, ...extra });
const reader = () => createShortcutReader(new Set(["u", "w"]));

describe("keyboard shortcuts", () => {
  test("G then a letter goes to that page", () => {
    const read = reader();
    expect(read(press("g"))).toBeNull();
    expect(read(press("u", 200))).toEqual({ type: "go", key: "u" });
  });

  test("the sequence expires", () => {
    const read = reader();
    read(press("g"));
    expect(read(press("u", SEQUENCE_TIMEOUT_MS + 1))).toBeNull();
  });

  test("Shift on the way to ? does not break anything", () => {
    const read = reader();
    expect(read(press("Shift"))).toBeNull();
    expect(read(press("?"))).toEqual({ type: "help" });
    expect(read(press("/"))).toEqual({ type: "search" });
  });

  test("nothing fires in a field or with a modifier, and a pending G is forgotten", () => {
    const read = reader();
    expect(read(press("/", 0, { blocked: true }))).toBeNull();
    expect(read(press("/", 0, { metaKey: true }))).toBeNull();
    read(press("g"));
    read(press("x", 10, { blocked: true }));
    expect(read(press("u", 20))).toBeNull();
  });
});
