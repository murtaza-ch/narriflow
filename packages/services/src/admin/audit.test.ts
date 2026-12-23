import { describe, expect, test } from "bun:test";
import { adminAuditListQuery } from "@narriflow/validators/admin/audit";
import { auditFilters, auditSearch } from "./audit";

const now = new Date("2026-12-22T12:00:00.000Z");
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("audit filters", () => {
  test("outcome unknown leaves out actions that may still be running", () => {
    expect(auditFilters(adminAuditListQuery.parse({ status: "started,failed" }), now)).toEqual([
      { OR: [{ status: "started", startedAt: { lte: new Date("2026-12-22T11:59:00.000Z") } }, { status: "failed" }] },
    ]);
  });

  test("several actions and staff narrow together", () => {
    expect(auditFilters(adminAuditListQuery.parse({ action: "staff.add,staff.update", staffUserId: ID }), now)).toEqual([
      { action: { in: ["staff.add", "staff.update"] } },
      { staffUserId: { in: [ID] } },
    ]);
  });

  test("an id is matched exactly; text also searches action, email and reason", () => {
    expect(auditSearch(ID).OR).toContainEqual({ workspaceId: ID });
    expect(auditSearch(ID).OR).toContainEqual({ id: ID });
    expect(auditSearch("refund").OR).toContainEqual({ reason: { contains: "refund", mode: "insensitive" } });
  });
});
