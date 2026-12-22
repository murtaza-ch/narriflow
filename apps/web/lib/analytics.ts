/** Installed by instrumentation-client.ts. The SDK loads only there, so pages never
 * import it, and tracking is silent on review pages or without a project token. */
export interface AnalyticsClient {
  capture(event: string, properties: Record<string, string>): void;
  identify(distinctId: string): void;
  reset(): void;
}
declare global {
  interface Window { narriflowAnalytics?: AnalyticsClient }
}
const client = () => (typeof window === "undefined" ? undefined : window.narriflowAnalytics);

/** Their URLs grant access, and their visitors are outside recipients who never signed up. */
const CAPABILITY_ROUTE = /\/(review|share|invite)\/[^/?#]+/;
export const isUntrackedPath = (pathname: string) => /^\/(review|share|invite|support)(\/|$)/.test(pathname);
/** The landing page, `(marketing)` pages, docs and blog: traffic and first touch come from
 * these. Signed-in work is counted by server events, so app pageviews stay home. */
export const isPublicPagePath = (pathname: string) => /^\/(?:(?:pricing|privacy|terms|connector)\/?|(?:blog|docs)(?:\/.*)?)?$/.test(pathname);

const scrubLink = (value: string) => value.replace(CAPABILITY_ROUTE, "/$1/[token]").replace(/[?#].*$/, "");
/** A personalised campaign link can put the recipient's name, email or a tracking token
 * in a UTM value, and the SDK copies it out of the URL before the URL is scrubbed.
 * `utm_content` and `utm_term` are free text, so they never leave. The channel fields
 * (`utm_source`, `utm_medium`, `utm_campaign`) do, unless a value holds an `@`, encoded or not. */
const FREE_TEXT_CAMPAIGN_KEY = /^(\$initial_)?utm_(content|term)$/;
const CAMPAIGN_KEY = /^(\$initial_)?utm_/;
const personalCampaignValue = (key: string, item: unknown) =>
  FREE_TEXT_CAMPAIGN_KEY.test(key) || (CAMPAIGN_KEY.test(key) && typeof item === "string" && /@|%40/i.test(item));

/** Recursive, because PostHog copies the page URL into nested objects such as web vitals. */
function scrubLinks(value: unknown): unknown {
  if (typeof value === "string") return /^(https?:\/\/|\/)/.test(value) ? scrubLink(value) : value;
  if (Array.isArray(value)) return value.map(scrubLinks);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (personalCampaignValue(key, item) ? [] : [[key, scrubLinks(item)]])));
  }
  return value;
}

/** Query strings hold Clerk handshakes and redirects, and a referrer can hold an invite
 * link. Campaign data survives, because PostHog copies UTM values into their own
 * properties, except free text and values holding an email. */
export function scrubAnalyticsEvent<Event extends { properties?: unknown; $set?: unknown; $set_once?: unknown } | null>(event: Event): Event {
  if (!event) return event;
  const scrubbed = { ...event };
  for (const section of ["properties", "$set", "$set_once"] as const) if (event[section]) scrubbed[section] = scrubLinks(event[section]);
  return scrubbed;
}

/** Drops app pageviews. Every other event passes, including `$exception`. */
export function keepAnalyticsEvent<Event extends { event?: string; properties?: unknown } | null>(event: Event): Event | null {
  if (event?.event !== "$pageview") return event;
  const pathname = (event.properties as { $pathname?: unknown } | undefined)?.$pathname;
  return typeof pathname === "string" && isPublicPagePath(pathname) ? event : null;
}

/** Intent only: what a person tried. What happened is recorded by the server, so
 * it survives ad blockers. docs/tracking-plan.md is the catalog. Never send text a
 * person typed, such as a title, a caption or a link. */
interface ClientEvents {
  import_submit: { source: "link" | "drive" | "rss" | "file" };
  upgrade_prompt_view: { target_tier: string };
  checkout_start: { target_tier: string; billing_interval: string };
}

export function track<Name extends keyof ClientEvents>(event: Name, properties: ClientEvents[Name]) {
  client()?.capture(event, { ...properties });
}
export function identifyAnalytics(distinctId: string) { client()?.identify(distinctId); }
export function resetAnalytics() { client()?.reset(); }
