import { afterEach, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { identifyAnalytics, isPublicPagePath, isUntrackedPath, keepAnalyticsEvent, resetAnalytics, scrubAnalyticsEvent, track } from "./analytics";

const calls: unknown[][] = [];
afterEach(() => { calls.length = 0; delete (globalThis as { window?: unknown }).window; });
function install() {
  (globalThis as { window?: unknown }).window = { narriflowAnalytics: {
    capture: (...args: unknown[]) => calls.push(["capture", ...args]),
    identify: (...args: unknown[]) => calls.push(["identify", ...args]),
    reset: () => calls.push(["reset"]),
  } };
}

test("tracking is silent during server rendering and on untracked pages", () => {
  expect(() => track("checkout_start", { target_tier: "pro", billing_interval: "month" })).not.toThrow();
  (globalThis as { window?: unknown }).window = {};
  expect(() => { track("import_submit", { source: "link" }); identifyAnalytics("user"); resetAnalytics(); }).not.toThrow();
});

test("events and identity reach the installed client", () => {
  install();
  track("upgrade_prompt_view", { target_tier: "pro" });
  identifyAnalytics("user_clerk");
  resetAnalytics();
  expect(calls).toEqual([["capture", "upgrade_prompt_view", { target_tier: "pro" }], ["identify", "user_clerk"], ["reset"]]);
});

test("pages whose URL grants access never load analytics", () => {
  for (const path of ["/review/abc", "/share/abc", "/invite/abc"]) expect(isUntrackedPath(path)).toBe(true);
  for (const path of ["/", "/reviews", "/shared", "/home", "/invitations"]) expect(isUntrackedPath(path)).toBe(false);
});

test("capability tokens and query strings never leave in a URL property", () => {
  const event = scrubAnalyticsEvent({
    event: "$pageview",
    properties: {
      $current_url: "https://app.test/home?__clerk_handshake=secret#frag",
      $referrer: "https://app.test/invite/invitetoken?x=1",
      $pathname: "/share/sharetoken",
      utm_source: "newsletter",
      count: 2,
      $web_vitals_FCP_event: { navigationURL: "https://app.test/?secret=1", attribution: [{ url: "https://app.test/share/sharetoken?x=1" }] },
    },
    $set_once: { $initial_current_url: "https://app.test/?redirect_url=/review/reviewtoken" },
  });
  expect(event.properties).toEqual({
    $current_url: "https://app.test/home",
    $referrer: "https://app.test/invite/[token]",
    $pathname: "/share/[token]",
    utm_source: "newsletter",
    count: 2,
    $web_vitals_FCP_event: { navigationURL: "https://app.test/", attribution: [{ url: "https://app.test/share/[token]" }] },
  });
  expect(event.$set_once).toEqual({ $initial_current_url: "https://app.test/" });
  expect(scrubAnalyticsEvent(null)).toBeNull();
});

test("only public pages send a pageview", () => {
  for (const path of ["/", "/pricing", "/privacy/", "/terms", "/connector", "/blog", "/blog/launch", "/docs", "/docs/api/clips"]) expect(isPublicPagePath(path)).toBe(true);
  for (const path of ["/home", "/projects/p1", "/upload", "/settings/billing", "/blogs", "/docsx", "/pricingx", "/review/abc"]) expect(isPublicPagePath(path)).toBe(false);
  const pageview = (pathname?: string) => ({ event: "$pageview", properties: pathname === undefined ? {} : { $pathname: pathname } });
  expect(keepAnalyticsEvent(pageview("/blog/launch"))).toEqual(pageview("/blog/launch"));
  expect(keepAnalyticsEvent(pageview("/projects/p1"))).toBeNull();
  expect(keepAnalyticsEvent(pageview())).toBeNull();
  const exception = { event: "$exception", properties: { $pathname: "/projects/p1" } };
  expect(keepAnalyticsEvent(exception)).toBe(exception);
  expect(keepAnalyticsEvent(null)).toBeNull();
});

test("every marketing page counts as public", () => {
  const pages = readdirSync(join(import.meta.dir, "../app/(marketing)"), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith("_")).map(entry => `/${entry.name}`);
  expect(pages.length).toBeGreaterThan(0);
  for (const path of pages) expect(isPublicPagePath(path)).toBe(true);
});

test("campaign free text never leaves, and channel labels do unless they hold an email", () => {
  const event = scrubAnalyticsEvent({
    event: "$pageview",
    properties: {
      utm_source: "newsletter", utm_medium: "email", utm_campaign: "launch", utm_content: "Alex Morgan", utm_term: "a8f3c9e1d2b7",
      $set_once: { $initial_utm_content: "Alex Morgan", $initial_utm_term: "a8f3c9e1d2b7", $initial_utm_source: "newsletter" },
    },
    $set: { utm_campaign: "alex%40example.test", utm_source: "partner" },
    $set_once: { $initial_utm_content: "Alex Morgan", $initial_utm_term: "a8f3c9e1d2b7", $initial_utm_source: "alex@example.test", $initial_utm_medium: "email" },
  });
  expect(event.properties).toEqual({ utm_source: "newsletter", utm_medium: "email", utm_campaign: "launch", $set_once: { $initial_utm_source: "newsletter" } });
  expect(event.$set).toEqual({ utm_source: "partner" });
  expect(event.$set_once).toEqual({ $initial_utm_medium: "email" });
});
