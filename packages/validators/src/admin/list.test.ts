import { describe, expect, test } from "bun:test";
import {
  adminBoolean,
  adminDateBounds,
  adminDateRange,
  adminListQuery,
  adminMultiSelect,
  adminSearchParams,
  parseAdminDateRange,
  parseAdminListSearch,
  parseAdminSort,
} from "./list";

const query = adminListQuery({
  filters: {
    tier: adminMultiSelect(["free", "pro", "business"]),
    created: adminDateRange(),
    suspended: adminBoolean(),
  },
  sorts: ["createdAt", "name"],
  defaultSort: "createdAt:desc",
});

describe("strict parsing for the API", () => {
  test("applies defaults to an empty query", () => {
    expect(query.parse({})).toEqual({ limit: 25, sort: "createdAt:desc" });
  });

  test("reads a query string", () => {
    const parsed = query.parse({
      q: " acme ",
      limit: "100",
      sort: "name:asc",
      tier: "pro,business,pro",
      suspended: "false",
      created: "30d",
    });
    expect(parsed).toEqual({
      q: "acme",
      limit: 100,
      sort: "name:asc",
      tier: ["pro", "business"],
      suspended: false,
      created: "30d",
    });
  });

  test("accepts its own output", () => {
    const parsed = query.parse({ tier: "pro", suspended: "true", limit: "50" });
    expect(query.parse(parsed)).toEqual(parsed);
  });

  test.each([
    { limit: "101" },
    { limit: "0" },
    { sort: "email:asc" },
    { tier: "pro,enterprise" },
    { tier: "" },
    { suspended: "yes" },
    { created: "2026-02-30.." },
    { unknown: "1" },
  ])("rejects %o", (input) => {
    expect(query.safeParse(input).success).toBe(false);
  });
});

describe("lenient parsing for the browser", () => {
  test("keeps what it can read and drops the rest", () => {
    expect(
      parseAdminListSearch(query, {
        q: "acme",
        tier: "pro,enterprise",
        suspended: "true",
        sort: "email:asc",
        limit: "500",
        utm_source: "mail",
      }),
    ).toEqual({ q: "acme", suspended: true });
  });

  test("leaves defaults and empty search out so URLs stay short", () => {
    expect(
      parseAdminListSearch(query, {
        q: "  ",
        sort: "createdAt:desc",
        limit: 25,
      }),
    ).toEqual({});
  });

  test("round-trips through the query string", () => {
    const state = parseAdminListSearch(query, {
      tier: "pro,free",
      sort: "name:asc",
      suspended: "false",
      created: "2026-01-01..",
    });
    const params = adminSearchParams(state);
    expect(params).toEqual({
      tier: "pro,free",
      sort: "name:asc",
      suspended: "false",
      created: "2026-01-01..",
    });
    expect(parseAdminListSearch(query, params)).toEqual(state);
    expect(query.parse(params)).toMatchObject(state);
  });

  test("writes no empty values", () => {
    expect(adminSearchParams({ q: "", tier: [], cursor: undefined })).toEqual({});
  });
});

test("a filter cannot take a reserved name", () => {
  expect(() =>
    adminListQuery({
      filters: { sort: adminBoolean() },
      sorts: ["name"],
      defaultSort: "name:asc",
    }),
  ).toThrow("reserved");
});

test("splits a sort into field and direction", () => {
  expect(parseAdminSort("createdAt:desc")).toEqual({
    field: "createdAt",
    direction: "desc",
  });
});

describe("date ranges", () => {
  test.each(["", "..", "8d", "2026-01-02..2026-01-01", "2026-01-01", "a..b..c"])(
    "rejects %p",
    (value) => {
      expect(parseAdminDateRange(value)).toBeNull();
    },
  );

  const now = new Date("2026-03-10T23:30:00.000Z");

  test("presets count whole UTC days including today", () => {
    expect(adminDateBounds("today", now)).toEqual({
      gte: new Date("2026-03-10T00:00:00.000Z"),
    });
    expect(adminDateBounds("7d", now)).toEqual({
      gte: new Date("2026-03-04T00:00:00.000Z"),
    });
  });

  test("24h is a rolling window, not the calendar day", () => {
    expect(adminDateBounds("24h", now)).toEqual({
      gte: new Date("2026-03-09T23:30:00.000Z"),
    });
  });

  test("an explicit end date includes that whole day", () => {
    expect(adminDateBounds("2026-02-01..2026-02-28", now)).toEqual({
      gte: new Date("2026-02-01T00:00:00.000Z"),
      lt: new Date("2026-03-01T00:00:00.000Z"),
    });
    expect(adminDateBounds("..2026-02-28", now)).toEqual({
      lt: new Date("2026-03-01T00:00:00.000Z"),
    });
  });
});
