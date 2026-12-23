import { describe, expect, test } from "bun:test";
import { dismissAnnouncement, readDismissed } from "./dismissed-announcements";

function memory(initial: string | null = null) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => {
      value = next;
    },
  };
}

describe("dismissed announcements", () => {
  test("remembers each id once and drops the oldest past the cap", () => {
    const storage = memory();
    for (let index = 0; index < 52; index++) dismissAnnouncement(`a${index}`, storage);
    dismissAnnouncement("a51", storage);
    const stored = readDismissed(storage);
    expect(stored).toHaveLength(50);
    expect(stored[0]).toBe("a2");
    expect(stored.filter((id) => id === "a51")).toHaveLength(1);
  });

  test.each([["not json"], ['{"a":1}'], [null]])("reads %s as nothing dismissed", (value) => {
    expect(readDismissed(memory(value))).toEqual([]);
  });

  test("blocked storage does not break the page", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readDismissed(blocked)).toEqual([]);
    expect(() => dismissAnnouncement("a", blocked)).not.toThrow();
  });
});
