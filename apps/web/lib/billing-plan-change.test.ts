import { describe, expect, test } from "bun:test";
import type { PlanChangeQuote, WorkspaceBillingView } from "@narriflow/validators";
import { canChangePaidPlan, planChangeNeedsLibraryFigures, planChangeQuotePresentation, stripeInvoicePaymentUrl } from "./billing-plan-change";

const GIB = 1024 ** 3;

const quote: PlanChangeQuote = {
  id: "018f5f6a-4c31-7c75-9a4f-8f74f977bc12",
  tier: "pro", interval: "monthly", kind: "immediate", amountDue: 745, currency: "usd",
  effectiveAt: "2026-10-27T12:00:00.000Z", expiresAt: "2026-10-27T12:10:00.000Z",
};
const paid: WorkspaceBillingView = {
  workspaceId: "018f5f6a-4c31-7c75-9a4f-8f74f977bc10",
  plan: "pro", interval: "monthly", status: "active", workspaceAccessStatus: "active", health: "current",
  renewalOrEndAt: null, cancelAtPeriodEnd: false, planChange: null, graceDeadlineAt: null,
  lastSuccessfulSyncAt: null, desiredAdditionalSeats: 0, synchronizedAdditionalSeats: null,
  actions: ["open_portal"],
};

describe("plan change review", () => {
  test("names the exact prorated charge before payment and preserves payment gating", () => {
    expect(planChangeQuotePresentation(quote)).toMatchObject({
      title: "Switch to Pro", due: "$7.45", action: "Pay $7.45 and upgrade now",
      body: expect.stringContaining("as soon as payment succeeds"),
    });
  });

  test("a downgrade promises retained access and no payment today", () => {
    expect(planChangeQuotePresentation({ ...quote, kind: "scheduled", amountDue: 0 })).toMatchObject({
      due: "$0", action: "Schedule plan change",
      body: expect.stringContaining("Your current plan stays active until Oct 27, 2026 UTC"),
    });
  });

  test("a move to a lower paid plan says projects are kept and which accounts can publish", () => {
    const lower = { ...quote, tier: "creator" as const, kind: "scheduled" as const, amountDue: 0 };
    expect(planChangeQuotePresentation(lower, null, "pro").body).toBe(
      "Your plan changes to Creator on Oct 27, 2026 UTC. Your projects are kept. Anything over the new plan's limits stays, but you can't add more until you're under the limit. Brand kits over the new plan's count are locked for editing; you can still use or delete them. Your Asset library becomes read-only. Your files are kept and clips that already use them keep working. Only your 3 oldest connected accounts can publish. No payment is collected today.",
    );
    // The same tier on another interval is not a lower plan.
    expect(planChangeQuotePresentation({ ...quote, kind: "scheduled", amountDue: 0 }, null, "pro").body).not.toContain("projects are kept");
  });

  test("the brand sentences appear only for what the move takes away", () => {
    const scheduled = { ...quote, kind: "scheduled" as const, amountDue: 0 };
    // Business to Pro: 10 kits become 2 (locked), but Pro keeps uploads.
    const toPro = planChangeQuotePresentation({ ...scheduled, tier: "pro" }, null, "business", { usedBytes: 0, fonts: 0 }).body;
    expect(toPro).toContain("Brand kits over the new plan's count are locked for editing");
    expect(toPro).not.toContain("read-only");
    // Pro to Creator drops uploads as well as a kit; Business to Creator too.
    expect(planChangeQuotePresentation({ ...scheduled, tier: "creator" }, null, "pro").body).toContain("Your Asset library becomes read-only. Your files are kept and clips that already use them keep working.");
    expect(planChangeQuotePresentation({ ...scheduled, tier: "creator" }, null, "business").body).toContain("Your Asset library becomes read-only.");
    // Nothing anywhere promises every clip an export.
    for (const tier of ["creator", "pro"] as const) {
      expect(planChangeQuotePresentation({ ...scheduled, tier }, null, "business").body).not.toMatch(/still export/i);
    }
  });

  test("a staff raise follows the Workspace to a plan that has the limit, not to one without it", () => {
    const scheduled = { ...quote, kind: "scheduled" as const, amountDue: 0 };
    const raised = { socialDestinations: 40, libraryStorageBytes: 500 * GIB };
    const library = { usedBytes: 300 * GIB, fonts: 0 };
    const toPro = planChangeQuotePresentation({ ...scheduled, tier: "pro" }, null, "business", library, raised).body;
    expect(toPro).toContain("Only your 40 oldest connected accounts can publish.");
    expect(toPro).not.toContain("you can't add files");
    expect(planChangeNeedsLibraryFigures("business", "pro", raised)).toBe(true); // Pro still has fewer fonts.
    expect(planChangeQuotePresentation({ ...scheduled, tier: "creator" }, null, "pro", null, raised).body).toContain("Only your 40 oldest");
  });

  describe("Business to Pro names what the Asset library holds over Pro's caps", () => {
    const toPro = (library: { usedBytes: number; fonts: number } | null) =>
      planChangeQuotePresentation({ ...quote, kind: "scheduled", amountDue: 0 }, null, "business", library).body;

    test("only Business to Pro needs the library's figures", () => {
      expect(planChangeNeedsLibraryFigures("business", "pro")).toBe(true);
      expect(planChangeNeedsLibraryFigures("business", "creator")).toBe(false);
      expect(planChangeNeedsLibraryFigures("pro", "creator")).toBe(false);
      expect(planChangeNeedsLibraryFigures("pro", "business")).toBe(false);
      expect(planChangeNeedsLibraryFigures("creator", "pro")).toBe(false);
    });

    test("over the storage cap: the figure and the cap", () => {
      const body = toPro({ usedBytes: 180 * GIB, fonts: 2 });
      expect(body).toContain("Your Asset library holds 180 GB. Pro includes 100 GB, so you can't add files until you are under it.");
      expect(body).not.toContain("fonts. Pro includes");
    });

    test("over the font cap: the count and the cap", () => {
      const body = toPro({ usedBytes: 12 * GIB, fonts: 7 });
      expect(body).toContain("You have 7 fonts. Pro includes 3, so you can't add fonts until you are under it.");
      expect(body).not.toContain("Your Asset library holds");
    });

    test("over both: both lines, storage first", () => {
      const body = toPro({ usedBytes: 101 * GIB, fonts: 4 });
      expect(body.indexOf("Your Asset library holds 101 GB.")).toBeGreaterThan(-1);
      expect(body.indexOf("You have 4 fonts.")).toBeGreaterThan(body.indexOf("Your Asset library holds"));
    });

    test("within both caps, exactly at them: no library line", () => {
      const body = toPro({ usedBytes: 100 * GIB, fonts: 3 });
      expect(body).not.toContain("Asset library");
      expect(body).not.toContain("fonts");
    });

    test("when the summary could not be read: the generic line, without figures", () => {
      const body = toPro(null);
      expect(body).toContain(
        "Pro includes 100 GB of Asset library storage and 3 fonts. Your files are kept. With more than 100 GB in your library, you can't add files until you are under it. With more than 3 fonts, you can't add fonts until you are under it.",
      );
      // Over the font cap blocks fonts only: the fallback never says extra fonts stop file uploads.
      expect(body).not.toContain("If your library holds more");
      expect(body).not.toContain("Your Asset library holds");
      expect(body).not.toContain("You have");
    });
  });

  test("a change covered by unused time asks for nothing today", () => {
    expect(planChangeQuotePresentation({ ...quote, amountDue: 0 })).toMatchObject({
      due: "$0", action: "Upgrade now", body: expect.stringContaining("nothing is due today"),
    });
  });

  test("a new change says it replaces the one already scheduled", () => {
    const scheduled = { tier: "creator" as const, effectiveAt: "2027-10-27T00:00:00.000Z" };
    expect(planChangeQuotePresentation(quote, scheduled).body).toContain("This replaces your scheduled switch to Creator on Oct 27, 2027.");
    expect(planChangeQuotePresentation(quote).body).not.toContain("replaces");
  });

  test("only healthy paid owners can start changes, including a team restricted by its tier", () => {
    const input = { view: paid, canManageBilling: true, isConfigured: true };
    expect(canChangePaidPlan(input)).toBe(true);
    expect(canChangePaidPlan({ ...input, view: { ...paid, workspaceAccessStatus: "restricted" } })).toBe(true);
    expect(canChangePaidPlan({ ...input, canManageBilling: false })).toBe(false);
    expect(canChangePaidPlan({ ...input, isConfigured: false })).toBe(false);
    for (const view of [
      { ...paid, plan: "free" as const },
      { ...paid, health: "retrying" as const },
      { ...paid, health: "attention_required" as const },
      { ...paid, status: "payment_past_due" as const },
      { ...paid, cancelAtPeriodEnd: true },
      { ...paid, planChange: { state: "pending_payment" as const, tier: "business" as const, interval: "monthly" as const, effectiveAt: null } },
    ]) expect(canChangePaidPlan({ ...input, view })).toBe(false);
  });

  test("invoice recovery accepts the hosted Stripe invoice origin only", () => {
    expect(stripeInvoicePaymentUrl("https://invoice.stripe.com/i/acct_test/example")).toBe("https://invoice.stripe.com/i/acct_test/example");
    for (const url of ["javascript:alert(1)", "http://invoice.stripe.com/i/test", "https://invoice.stripe.com.evil.test/i/test", "https://stripe.com@evil.test", "https://evil@invoice.stripe.com/i/test"]) {
      expect(stripeInvoicePaymentUrl(url)).toBeNull();
    }
  });
});
