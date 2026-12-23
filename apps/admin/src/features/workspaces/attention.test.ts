import { describe, expect, test } from "bun:test";
import type { AdminWorkspaceDetail } from "@narriflow/validators/admin/workspaces";
import { workspaceHealth } from "../../components/workspace-status";
import { attentionItems } from "./attention";

const record = (over: { billing?: object | null; attention?: object; suspendedAt?: string }) =>
  ({
    id: "w1",
    suspendedAt: over.suspendedAt ?? null,
    suspensionReason: null,
    billing: over.billing ?? null,
    attention: { failedImports: 0, failedRuns: 0, openSourceRefunds: 0, ...over.attention },
  }) as unknown as AdminWorkspaceDetail;

describe("attentionItems", () => {
  test("says nothing about a workspace with nothing wrong", () => {
    expect(attentionItems(record({ billing: { health: "current", attentionReason: null } }))).toEqual([]);
  });

  test("counts in the singular and the plural", () => {
    const items = attentionItems(record({ attention: { failedImports: 1, openSourceRefunds: 2 } }));
    expect(items.map((item) => item.summary)).toEqual(["1 import failed", "2 source refunds are open"]);
  });

  test("puts a suspension before billing, in words", () => {
    const items = attentionItems(
      record({
        suspendedAt: "2026-12-22T10:00:00.000Z",
        billing: { health: "attention_required", attentionReason: "unmapped_price" },
      }),
    );
    expect(items.map((item) => item.id)).toEqual(["suspended", "billing"]);
    expect(items[1]?.summary).toBe("The Stripe price is not in the plan catalog");
  });
});

describe("workspaceHealth", () => {
  test("names the worst fact first", () => {
    const failed = { billingHealth: "current", providerStatus: "past_due" } as const;
    expect(workspaceHealth({ status: "suspended", ...failed }).label).toBe("Suspended");
    expect(workspaceHealth({ status: "restricted", ...failed }).label).toBe("Payment failed");
    expect(workspaceHealth({ status: "active", billingHealth: null, providerStatus: null }).label).toBe("Good");
    expect(workspaceHealth({ status: "active", cancelAtPeriodEnd: true }).label).toBe("Cancels");
  });
});
