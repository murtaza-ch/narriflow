import { describe, expect, test } from "bun:test";
import { planLimits } from "@narriflow/validators";
import { adminWorkspaceMembersQuery, adminWorkspacesListQuery } from "@narriflow/validators/admin/workspaces";
import { mergeActivity } from "./keyset";
import { workspaceCredits } from "./workspace-credits";
import { inviteStatus, inviteStatusWhere, memberFilters, workspaceFilters, workspaceSearch } from "./workspaces";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

describe("workspaceCredits", () => {
  const facts = { tier: "pro" as const, override: null, granted: 0, settledSeconds: 0, reservedSeconds: 0 };
  const plan = planLimits("pro").monthlyCredits;

  test("an override only raises the plan allowance, and grants add to it", () => {
    expect(workspaceCredits(facts).limit).toBe(plan);
    expect(workspaceCredits({ ...facts, override: plan - 1 }).limit).toBe(plan);
    expect(workspaceCredits({ ...facts, override: plan + 500, granted: 20 }).limit).toBe(plan + 520);
  });

  test("used counts whole credits of settled and held seconds", () => {
    expect(workspaceCredits({ ...facts, settledSeconds: 120, reservedSeconds: 60 })).toMatchObject({
      used: 3,
      reserved: 1,
    });
  });
});

describe("workspace search", () => {
  test("routes each shape of search to an indexed column", () => {
    expect(workspaceSearch(ID)).toEqual({ OR: [{ id: ID }, { ownerUserId: ID }] });
    expect(workspaceSearch("cus_123")).toEqual({ billingAccount: { providerCustomerId: "cus_123" } });
    expect(workspaceSearch("sub_123")).toEqual({ billingAccount: { canonicalSubscriptionId: "sub_123" } });
    expect(workspaceSearch("sam@")).toEqual({ owner: { primaryEmail: { contains: "sam@", mode: "insensitive" } } });
    expect(workspaceSearch("studio")).toEqual({ name: { contains: "studio", mode: "insensitive" } });
  });

  test("hasOverrides=false excludes both live overrides and this month's grants", () => {
    const now = new Date("2026-12-22T10:00:00.000Z");
    const filters = workspaceFilters(adminWorkspacesListQuery.parse({ hasOverrides: "false" }), now);
    expect(filters).toEqual([
      { limitOverrides: { none: { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] } } },
      { creditGrants: { none: { periodStart: new Date("2026-12-01T00:00:00.000Z"), revokedAt: null } } },
    ]);
  });
});

describe("mergeActivity", () => {
  const row = (at: string, id: string) => ({ at: new Date(at), id, entry: null as never });

  test("orders by time then ID in the direction both sources were read", () => {
    const rows = () => [row("2026-01-02", "a"), row("2026-01-03", "b"), row("2026-01-02", "c")];
    expect(mergeActivity(rows(), "desc", 3).map((entry) => entry.id)).toEqual(["b", "c", "a"]);
    expect(mergeActivity(rows(), "asc", 2).map((entry) => entry.id)).toEqual(["a", "c"]);
  });
});

describe("member and invite pages", () => {
  test("members are narrowed inside the Workspace, by the person's account", () => {
    const query = adminWorkspaceMembersQuery.parse({ q: "sam@", role: "admin,editor", userStatus: "suspended" });
    expect(memberFilters(ID, query)).toEqual([
      { workspaceId: ID },
      { user: { primaryEmail: { contains: "sam@", mode: "insensitive" } } },
      { role: { in: ["admin", "editor"] } },
      { user: { OR: [{ deletedAt: null, suspendedAt: { not: null } }] } },
    ]);
  });

  test("an invite status filter and the status shown read the dates the same way", () => {
    const now = new Date("2026-12-22T10:00:00.000Z");
    const past = new Date("2026-12-01T00:00:00.000Z");
    const ahead = new Date("2027-01-01T00:00:00.000Z");
    const invite = { acceptedAt: null, revokedAt: null, expiresAt: ahead };
    expect([
      inviteStatus({ ...invite, acceptedAt: past, revokedAt: past }, now),
      inviteStatus({ ...invite, revokedAt: past, expiresAt: past }, now),
      inviteStatus({ ...invite, expiresAt: now }, now),
      inviteStatus(invite, now),
    ]).toEqual(["accepted", "revoked", "expired", "pending"]);
    expect(inviteStatusWhere("revoked", now)).toEqual({ acceptedAt: null, revokedAt: { not: null } });
    expect(inviteStatusWhere("expired", now)).toEqual({ acceptedAt: null, revokedAt: null, expiresAt: { lte: now } });
    expect(inviteStatusWhere("pending", now)).toEqual({ acceptedAt: null, revokedAt: null, expiresAt: { gt: now } });
  });
});
