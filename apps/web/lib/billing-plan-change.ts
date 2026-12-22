import {
  formatUsdCents,
  hasFeature,
  PLAN_CATALOG,
  PRICING_TIER_ORDER,
  type PlanChangeQuote,
  type PricingTier,
  type WorkspaceBillingView,
} from "@narriflow/validators";
import type { WorkspaceUsage } from "@narriflow/validators/api/workspace";
import { formatStorage, formatStorageLimit } from "./asset-library/format";

/** Leaving Pro or Business for Creator or Free (plan 5.6). Other gates (Scenes) still apply, so no clip is promised an export. */
export const ASSET_LIBRARY_READ_ONLY = "Your Asset library becomes read-only. Your files are kept and clips that already use them keep working.";

/** The Workspace's limits now, from its usage summary; staff can raise one above its plan's. */
export type EffectiveLimits = Pick<WorkspaceUsage, "socialDestinations" | "libraryStorageBytes">;

/** `target`'s limit for this Workspace: a raise above the current plan stays, except where `target` has none. */
function limitAfter(current: PricingTier, target: PricingTier, key: keyof EffectiveLimits, now: EffectiveLimits | undefined): number {
  const planned = PLAN_CATALOG[target].limits[key];
  const raised = now && now[key] > PLAN_CATALOG[current].limits[key] ? now[key] : 0;
  return planned > 0 ? Math.max(planned, raised) : planned;
}

/** What the Workspace's Asset Library holds now, from its summary: live bytes and live fonts. */
export interface LibraryHoldings {
  usedBytes: number;
  fonts: number;
}

/**
 * True when a move from `current` to `target` keeps the Asset Library but lowers its storage or font cap (Business to
 * Pro), so the warning names the library's own figures. The caller reads the summary only then.
 */
export function planChangeNeedsLibraryFigures(current: PricingTier, target: PricingTier, now?: EffectiveLimits): boolean {
  if (!hasFeature(target, "brand.customFonts")) return false;
  const from = PLAN_CATALOG[current].limits;
  const to = PLAN_CATALOG[target].limits;
  const fewerFonts = to.brandFonts !== null && (from.brandFonts === null || to.brandFonts < from.brandFonts);
  const storageNow = now?.libraryStorageBytes ?? from.libraryStorageBytes;
  return limitAfter(current, target, "libraryStorageBytes", now) < storageNow || fewerFonts;
}

/**
 * What a lower plan does to the Asset Library (plan 5.6). Losing the upload entitlement makes it read-only; a smaller
 * cap names what is over it, from `library`. When the summary could not be read (`null`), the cap is stated without
 * figures. A plan change never deletes a file.
 */
function libraryConsequences(current: PricingTier, target: PricingTier, library: LibraryHoldings | null, now: EffectiveLimits | undefined): string {
  if (hasFeature(current, "brand.customFonts") && !hasFeature(target, "brand.customFonts")) {
    return ` ${ASSET_LIBRARY_READ_ONLY}`;
  }
  if (!planChangeNeedsLibraryFigures(current, target, now)) return "";
  const { name, limits } = PLAN_CATALOG[target];
  const storageBytes = limitAfter(current, target, "libraryStorageBytes", now);
  const storage = formatStorageLimit(storageBytes);
  const includes = storageBytes === limits.libraryStorageBytes ? `${name} includes` : "Your workspace keeps";
  const fontCap = limits.brandFonts;
  if (!library) {
    // Storage and fonts are separate caps: over the font cap still lets media in, so each is stated on its own.
    const fontCapText = fontCap === null ? "" : `${fontCap} ${fontCap === 1 ? "font" : "fonts"}`;
    const fonts = fontCap === null ? "" : ` and ${fontCapText}`;
    const fontLine = fontCap === null ? "" : ` With more than ${fontCapText}, you can't add fonts until you are under it.`;
    return ` ${includes} ${storage} of Asset library storage${fonts}. Your files are kept. With more than ${storage} in your library, you can't add files until you are under it.${fontLine}`;
  }
  const overStorage = library.usedBytes > storageBytes
    ? ` Your Asset library holds ${formatStorage(library.usedBytes)}. ${includes} ${storage}, so you can't add files until you are under it.`
    : "";
  const overFonts = fontCap !== null && library.fonts > fontCap
    ? ` You have ${library.fonts} fonts. ${name} includes ${fontCap}, so you can't add fonts until you are under it.`
    : "";
  return `${overStorage}${overFonts}`;
}

export function canChangePaidPlan(input: {
  view: WorkspaceBillingView;
  canManageBilling: boolean;
  isConfigured: boolean;
}): boolean {
  return input.canManageBilling && input.isConfigured &&
    input.view.plan !== "free" && input.view.status === "active" &&
    input.view.health === "current" && !input.view.cancelAtPeriodEnd &&
    input.view.planChange?.state !== "pending_payment";
}

export function formatBillingChangeDate(value: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  }).format(new Date(value));
}

/**
 * The confirmation copy for a quote. A new change replaces any change already
 * scheduled, so the owner is told before confirming rather than finding out later.
 */
export function planChangeQuotePresentation(
  quote: PlanChangeQuote,
  scheduled?: { tier: WorkspaceBillingView["plan"]; effectiveAt: string | null } | null,
  currentPlan?: WorkspaceBillingView["plan"],
  /** The Asset Library's holdings when `planChangeNeedsLibraryFigures`; `null` when that read failed. */
  library: LibraryHoldings | null = null,
  now?: EffectiveLimits,
) {
  const name = PLAN_CATALOG[quote.tier].name;
  const replaces = scheduled
    ? ` This replaces your scheduled switch to ${PLAN_CATALOG[scheduled.tier].name}${scheduled.effectiveAt ? ` on ${formatBillingChangeDate(scheduled.effectiveAt)}` : ""}.`
    : "";
  const lowerPaidPlan =
    currentPlan !== undefined &&
    PRICING_TIER_ORDER.indexOf(quote.tier) < PRICING_TIER_ORDER.indexOf(currentPlan);
  if (quote.kind === "scheduled" && lowerPaidPlan) {
    const publishing = limitAfter(currentPlan, quote.tier, "socialDestinations", now);
    // Only what the move actually takes away: kits over the new count lock for editing, and the Asset Library becomes
    // read-only or holds more than the new cap.
    const kitsLocked = PLAN_CATALOG[quote.tier].limits.brandProfiles < PLAN_CATALOG[currentPlan].limits.brandProfiles
      ? " Brand kits over the new plan's count are locked for editing; you can still use or delete them."
      : "";
    const libraryLines = libraryConsequences(currentPlan, quote.tier, library, now);
    return {
      title: `Switch to ${name}`,
      body: `Your plan changes to ${name} on ${formatBillingChangeDate(quote.effectiveAt)} UTC. Your projects are kept. Anything over the new plan's limits stays, but you can't add more until you're under the limit.${kitsLocked}${libraryLines} ${publishing === 1 ? "Only your oldest connected account can publish." : `Only your ${publishing} oldest connected accounts can publish.`} No payment is collected today.${replaces}`,
      action: "Schedule plan change",
      due: formatUsdCents(0),
    };
  }
  if (quote.kind === "scheduled") {
    return {
      title: `Switch to ${name}`,
      body: `Your current plan stays active until ${formatBillingChangeDate(quote.effectiveAt)} UTC. The new plan starts then. No payment is collected today.${replaces}`,
      action: "Schedule plan change",
      due: formatUsdCents(0),
    };
  }
  // Stripe never asks for a negative amount: unused-time credit beyond the
  // upgrade's cost goes to the account balance, so nothing is due today.
  const due = Math.max(0, quote.amountDue);
  return {
    title: `Switch to ${name}`,
    body: (due > 0
      ? "Stripe credits your unused time and charges the difference now. The new plan starts as soon as payment succeeds."
      : "Your unused time covers the change, so nothing is due today. The new plan starts as soon as Stripe confirms it.") + replaces,
    action: due > 0 ? `Pay ${formatUsdCents(due)} and upgrade now` : "Upgrade now",
    due: formatUsdCents(due),
  };
}

/** A hosted Stripe invoice can collect payment without accepting arbitrary redirects. */
export function stripeInvoicePaymentUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "invoice.stripe.com" && !url.username && !url.password
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}
