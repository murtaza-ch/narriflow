import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import {
  formatUsdCents,
  PLAN_CATALOG,
  type BillingInterval,
  type WorkspaceBillingView,
} from "@narriflow/validators";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const browser = new Window({ url: "http://localhost:3000/settings/billing" });

mock.module("next/navigation", () => ({
  useRouter: () => ({ replace: () => undefined }),
}));

let BillingPlans: typeof import("./billing-plans").BillingPlans;
let createApi: () => import("./billing-plans").BillingPlansApi;
let views: WorkspaceBillingView[] = [];
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let root: Root | null = null;

const retryingView: WorkspaceBillingView = {
  workspaceId: "018f5f6a-4c31-7c75-9a4f-8f74f977bc10",
  plan: "pro",
  interval: "monthly",
  status: "active",
  workspaceAccessStatus: "active",
  health: "retrying",
  renewalOrEndAt: null,
  cancelAtPeriodEnd: false,
  planChange: null,
  graceDeadlineAt: null,
  lastSuccessfulSyncAt: null,
  desiredAdditionalSeats: 0,
  synchronizedAdditionalSeats: null,
  actions: ["retry"],
};

function installBrowserGlobals() {
  Object.assign(globalThis, {
    window: browser,
    document: browser.document,
    navigator: browser.navigator,
    HTMLElement: browser.HTMLElement,
    HTMLInputElement: browser.HTMLInputElement,
    HTMLTextAreaElement: browser.HTMLTextAreaElement,
    Element: browser.Element,
    Node: browser.Node,
    Event: browser.Event,
    MouseEvent: browser.MouseEvent,
    KeyboardEvent: browser.KeyboardEvent,
    MutationObserver: browser.MutationObserver,
    ResizeObserver: browser.ResizeObserver,
    requestAnimationFrame: (callback: FrameRequestCallback) =>
      browser.setTimeout(() => callback(browser.performance.now()), 0),
    cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
    getComputedStyle: browser.getComputedStyle.bind(browser),
    CSS: browser.CSS,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
}

const API = "http://api.test";
const USER = "user_focus";

/** An API client bound to this Workspace that sends every request through the test's `globalThis.fetch`. */
async function loadApi() {
  const { createApiRuntime } = await import("@narriflow/api-client");
  const { createBillingActions, readBillingState } = await import("@narriflow/api-client/billing");
  return () => {
    const runtime = createApiRuntime({
      baseUrl: API,
      getToken: async () => "session-token",
      fetch: ((input: string | URL | Request, init?: RequestInit) => globalThis.fetch(input, init)) as typeof fetch,
    });
    runtime.setIdentity(USER);
    runtime.selectWorkspace(retryingView.workspaceId);
    const scope = { userId: USER, workspaceId: retryingView.workspaceId };
    return {
      ...createBillingActions(runtime.transport, scope),
      readState: () => readBillingState(runtime.transport, scope),
      readLibraryHoldings: async () => ({ usedBytes: 0, fonts: 0 }),
    };
  };
}

const settings = { availableTiers: ["creator", "pro", "business"], isConfigured: true };

function billingElement(
  initialView: WorkspaceBillingView,
  requestedInterval: BillingInterval | null = null,
  checkoutReturnSessionId: string | null = null,
) {
  return (
    <ChakraProvider value={system}>
      <BillingPlans
        initialView={initialView}
        availableTiers={["creator", "pro", "business"]}
        isConfigured
        canManageBilling
        checkoutReturnSessionId={checkoutReturnSessionId}
        checkoutCancelled={false}
        requestedInterval={requestedInterval}
        api={createApi()}
        onViewChange={(view) => views.push(view)}
      />
    </ChakraProvider>
  );
}

async function renderBilling(initialView = retryingView, checkoutReturnSessionId: string | null = null) {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLDivElement);
  await act(async () => {
    root?.render(billingElement(initialView, null, checkoutReturnSessionId));
  });
  return container;
}

beforeAll(async () => {
  installBrowserGlobals();
  ({ BillingPlans } = await import("./billing-plans"));
  createApi = await loadApi();
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
});

afterEach(async () => {
  views = [];
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
});

afterAll(() => browser.close());

describe("BillingPlans focus recovery", () => {
  test("moves focus to the live status after recovery settles", async () => {
    const activatingView: WorkspaceBillingView = {
      ...retryingView,
      plan: "free",
      interval: null,
      health: "activating",
      workspaceAccessStatus: "pending_payment",
      status: "payment_pending",
      actions: [],
    };
    globalThis.fetch = mock(async () =>
      Response.json({
        view: { ...retryingView, health: "current", actions: ["open_portal"] },
        ...settings,
      }),
    ) as unknown as typeof fetch;
    const container = await renderBilling(activatingView);

    await act(async () => {
      await browser.happyDOM.waitUntilComplete();
    });

    expect(browser.document.activeElement).toBe(
      container.querySelector('[role="status"]'),
    );
    // The verified state is handed to the container, which owns the cache.
    expect(views.at(-1)?.health).toBe("current");
  });

  test("returns focus to the originating action after an inline failure", async () => {
    globalThis.fetch = mock(async () =>
      Response.json({ error: "provider_unavailable" }, { status: 503 }),
    ) as unknown as typeof fetch;
    const container = await renderBilling();
    const retry = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Retry sync"),
    );
    expect(retry).toBeDefined();
    retry?.focus();

    await act(async () => {
      retry?.click();
      await browser.happyDOM.waitUntilComplete();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Billing sync is still delayed",
    );
    expect(browser.document.activeElement).toBe(retry);
  });

  test("follows a new requested interval when the same route re-renders", async () => {
    const freeView: WorkspaceBillingView = {
      ...retryingView,
      plan: "free",
      interval: null,
      health: "current",
      actions: ["start_checkout"],
    };
    const monthlyPrice = formatUsdCents(PLAN_CATALOG.pro.monthlyPriceCents);
    const annualPrice = formatUsdCents(Math.round(PLAN_CATALOG.pro.annualPriceCents / 12));
    const container = browser.document.createElement("div");
    browser.document.body.append(container);
    root = createRoot(container as unknown as HTMLDivElement);

    await act(async () => {
      root?.render(billingElement(freeView, "monthly"));
    });
    expect(container.textContent).toContain(monthlyPrice);
    expect(container.textContent).not.toContain(annualPrice);

    await act(async () => {
      root?.render(billingElement(freeView, "annual"));
    });
    expect(container.textContent).toContain(annualPrice);
    expect(container.textContent).not.toContain(monthlyPrice);
  });

  test("reviewing an upgrade shows the exact charge and sends no confirmation until the owner confirms", async () => {
    const calls: string[] = [];
    const paid = { ...retryingView, health: "current" as const, actions: ["open_portal" as const] };
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      calls.push(new URL(String(url)).pathname);
      if (String(url).endsWith("/preview")) return Response.json({ quote: {
        id: "018f5f6a-4c31-7c75-9a4f-8f74f977bc12", tier: "business", interval: "monthly", kind: "immediate",
        amountDue: 745, currency: "usd", effectiveAt: "2026-10-27T12:00:00.000Z", expiresAt: "2099-10-27T12:10:00.000Z",
      } });
      if (String(url).endsWith("/confirm")) return Response.json({ kind: "pending_payment", effectiveAt: null });
      return Response.json({ kind: "reconciled", view: { ...paid, planChange: { state: "pending_payment", tier: "business", interval: "monthly", effectiveAt: null } } });
    }) as unknown as typeof fetch;
    const container = await renderBilling(paid);
    const review = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Review Business"));
    await act(async () => { review?.click(); await browser.happyDOM.waitUntilComplete(); });
    const dialog = browser.document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Pay $7.45 and upgrade now");
    expect(calls).toEqual(["/api/billing/plan-change/preview"]);

    const confirm = [...(dialog?.querySelectorAll("button") ?? [])].find((button) => button.textContent?.includes("Pay $7.45"));
    await act(async () => { confirm?.click(); await browser.happyDOM.waitUntilComplete(); });
    expect(calls).toEqual(["/api/billing/plan-change/preview", "/api/billing/plan-change/confirm", "/api/billing/reconcile"]);
    expect(container.textContent).toContain("Your current plan remains active");
    expect(container.textContent).not.toContain("Review Business");
  });

  test("a failed confirmation keeps the quote open without applying a local upgrade", async () => {
    const paid = { ...retryingView, health: "current" as const, actions: ["open_portal" as const] };
    globalThis.fetch = mock(async (url: string | URL | Request) => String(url).endsWith("/preview")
      ? Response.json({ quote: {
        id: "018f5f6a-4c31-7c75-9a4f-8f74f977bc12", tier: "business", interval: "monthly", kind: "immediate",
        amountDue: 745, currency: "usd", effectiveAt: "2026-10-27T12:00:00.000Z", expiresAt: "2099-10-27T12:10:00.000Z",
      } })
      : Response.json({ error: "plan_change_quote_expired" }, { status: 409 })) as unknown as typeof fetch;
    const container = await renderBilling(paid);
    const review = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Review Business"));
    await act(async () => { review?.click(); await browser.happyDOM.waitUntilComplete(); });
    const dialog = browser.document.querySelector('[role="dialog"]');
    const confirm = [...(dialog?.querySelectorAll("button") ?? [])].find((button) => button.textContent?.includes("Pay $7.45"));
    await act(async () => { confirm?.click(); await browser.happyDOM.waitUntilComplete(); });
    expect(browser.document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("quote expired");
    expect(container.textContent).toContain("Current plan");
    expect(container.textContent).toContain("Review Business");
  });

  test("keeping the current plan names the change on screen, and an outdated one shows the current change", async () => {
    const seen = { state: "scheduled" as const, tier: "pro" as const, interval: "monthly" as const, effectiveAt: "2026-11-27T12:00:00.000Z" };
    const paid: WorkspaceBillingView = { ...retryingView, plan: "business", health: "current", actions: ["open_portal"], planChange: seen };
    const calls: Array<{ path: string; body: unknown }> = [];
    let outdated = true;
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (path.endsWith("/cancel")) {
        return outdated ? Response.json({ error: "plan_change_outdated" }, { status: 409 }) : Response.json({ kind: "unchanged", effectiveAt: null });
      }
      return Response.json({ kind: "reconciled", view: { ...paid, planChange: outdated ? { ...seen, tier: "creator" } : null } });
    }) as unknown as typeof fetch;
    const container = await renderBilling(paid);
    const keep = () => [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Keep current plan"));

    await act(async () => { keep()?.click(); await browser.happyDOM.waitUntilComplete(); });
    expect(calls).toEqual([
      { path: "/api/billing/plan-change/cancel", body: { change: seen } },
      { path: "/api/billing/reconcile", body: undefined },
    ]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("so nothing was removed");
    expect(container.textContent).toContain("Switching to Creator");
    expect(container.textContent).not.toContain("The scheduled plan change was removed");

    outdated = false;
    await act(async () => { keep()?.click(); await browser.happyDOM.waitUntilComplete(); });
    expect(calls[2]?.body).toEqual({ change: { ...seen, tier: "creator" } });
    expect(container.textContent).toContain("The scheduled plan change was removed");
    expect(keep()).toBeUndefined();
  });

  test("coming back from Checkout shows only the state the API verified", async () => {
    const free: WorkspaceBillingView = {
      ...retryingView,
      plan: "free",
      interval: null,
      health: "current",
      actions: ["start_checkout"],
    };
    const calls: Array<{ path: string; body: unknown }> = [];
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (path.endsWith("/checkout/return")) {
        return Response.json(
          { kind: "activating", retryAfterSeconds: 2, view: { ...free, health: "activating", workspaceAccessStatus: "pending_payment", actions: [] } },
          { status: 202, headers: { "Retry-After": "2" } },
        );
      }
      return Response.json({ view: { ...retryingView, health: "current", actions: ["open_portal"] }, ...settings });
    }) as unknown as typeof fetch;

    const container = await renderBilling(free, "cs_workspace_return");
    await act(async () => {
      await browser.happyDOM.waitUntilComplete();
    });

    // The session id goes to the API, which asks Stripe; the screen follows its answer, in order.
    expect(calls[0]).toEqual({ path: "/api/billing/checkout/return", body: { sessionId: "cs_workspace_return" } });
    expect(calls[1]?.path).toBe("/api/billing/state");
    expect(views.map((view) => view.health)).toEqual(["activating", "current"]);
    expect(views.map((view) => view.plan)).toEqual(["free", "pro"]);
    expect(container.textContent).not.toContain("Continue with Creator");
  });
});
