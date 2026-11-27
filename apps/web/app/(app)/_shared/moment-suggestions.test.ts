import { describe, expect, test } from "bun:test";
import { appendMoment } from "./moment-suggestions";

describe("moment suggestions", () => {
  test("a suggestion goes on its own line and leaves the written text as typed", () => {
    expect(appendMoment("pricing ", "Funny or surprising moments")).toBe("pricing \nFunny or surprising moments");
    expect(appendMoment("  the demo\n", "Personal stories")).toBe("  the demo\nPersonal stories");
  });

  test("an empty field takes the suggestion alone", () => {
    expect(appendMoment("", "Personal stories")).toBe("Personal stories");
    expect(appendMoment("  ", "Personal stories")).toBe("Personal stories");
  });
});
