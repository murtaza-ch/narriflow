import { describe, expect, test } from "bun:test";
import { adminListQuery } from "@narriflow/validators/admin/list";
import { listSearchWithRecord } from "./open-record";

const schema = adminListQuery({ sorts: ["name"], defaultSort: "name:asc" });

describe("listSearchWithRecord", () => {
  test("keeps the open record beside the list state and drops other keys", () => {
    expect(listSearchWithRecord(schema)({ q: "a", open: "web.announcements", other: "x" })).toEqual({
      q: "a",
      open: "web.announcements",
    });
    expect(listSearchWithRecord(schema)({ open: "" })).toEqual({});
  });
});
