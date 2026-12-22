import { describe, expect, test } from "bun:test";
import { runsText } from "./runs";

const now = new Date("2026-12-22T12:00:00.000Z");
const base = {
  startsAt: "2026-12-01T00:00:00.000Z",
  endsAt: null,
  publishedAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
};

describe("runsText", () => {
  test("an ended announcement with no end says when it was ended, never that it runs on", () => {
    expect(runsText({ ...base, state: "ended" }, now)).toBe("Ended Dec 9, no end was set");
    expect(runsText({ ...base, state: "live" }, now)).toBe("Since Dec 1, no end");
  });

  test("tells an early end from a window that ran out", () => {
    expect(runsText({ ...base, state: "ended", endsAt: "2026-12-31T00:00:00.000Z" }, now)).toBe("Ended Dec 9, before its end");
    expect(runsText({ ...base, state: "ended", endsAt: "2026-12-14T00:00:00.000Z" }, now)).toBe("Dec 1 to Dec 14");
  });

  test("a draft has not started", () => {
    expect(runsText({ ...base, state: "draft", startsAt: null, publishedAt: null }, now)).toBe("On publish, no end");
    expect(runsText({ ...base, state: "ended", publishedAt: null }, now)).toBe("Never published");
  });
});
