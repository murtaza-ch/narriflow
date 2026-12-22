import { describe, expect, test } from "bun:test";
import { describeValue, fieldLabel, readChanges } from "./changes";

const read = (value: unknown) => readChanges(JSON.stringify(value));

describe("readChanges", () => {
  test("compares the two sides field by field and leaves out what stayed", () => {
    expect(read({ before: { title: "A", tone: "info" }, after: { title: "B", tone: "info" }, bodyChanged: false })).toEqual({
      changed: [{ field: "title", before: "A", after: "B" }],
      facts: [{ field: "bodyChanged", value: false }],
    });
  });

  test("a side that did not exist is null, a field it did not record is undefined", () => {
    expect(read({ limitKey: "seats", before: null, after: { value: 8 } })?.changed).toEqual([
      { field: "value", before: null, after: 8 },
    ]);
    expect(read({ before: { state: "default" }, after: { state: "on", percentage: 15 } })?.changed).toContainEqual({
      field: "percentage",
      before: undefined,
      after: 15,
    });
  });

  test("reads pairs kept per field", () => {
    expect(read({ suspended: { before: false, after: true }, signInBan: "confirmed" })).toEqual({
      changed: [{ field: "suspended", before: false, after: true }],
      facts: [{ field: "signInBan", value: "confirmed" }],
    });
  });

  test("gives up on text that is not an object, so it can be shown as written", () => {
    expect(readChanges("not json")).toBeNull();
    expect(readChanges("[1]")).toBeNull();
    expect(readChanges(null)).toBeNull();
  });
});

describe("stored values in words", () => {
  test("money is exact and counted from cents, codes and lists are words", () => {
    expect(describeValue("amountCents", 2900)).toBe("$29.00");
    expect(describeValue("status", "past_due")).toBe("Past due");
    expect(describeValue("workspaceIds", ["0f8fad5b-d9cb-469f-a165-70867728950e"])).toBe("1 workspace");
    expect(describeValue("title", "New_captions")).toBe("New_captions");
    expect(describeValue("after", null)).toBe("None");
    expect(fieldLabel("cancelAtPeriodEnd")).toBe("Cancel at period end");
  });
});
