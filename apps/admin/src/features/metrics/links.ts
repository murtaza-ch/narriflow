/** Where an item on the Overview leads: a list, filtered to what was counted. */
import type { AdminJobKind } from "@narriflow/validators/admin/jobs";
import type { AdminMetricWindow } from "@narriflow/validators/admin/metrics";

export type ListLink =
  | { to: "/jobs/$kind"; params: { kind: AdminJobKind }; search: Record<string, unknown> }
  | { to: "/workspaces"; search: Record<string, unknown> };

const jobs = (kind: AdminJobKind, search: Record<string, unknown> = {}): ListLink => ({
  to: "/jobs/$kind",
  params: { kind },
  search,
});

const HOUR_MS = 3_600_000;
const WINDOW_MS: Readonly<Record<AdminMetricWindow, number>> = {
  "1h": HOUR_MS,
  "24h": 24 * HOUR_MS,
  "7d": 7 * 24 * HOUR_MS,
  "30d": 30 * 24 * HOUR_MS,
};

/** Health alerts count the hour that ends 5 minutes before they are checked. */
const ALERT_WINDOW_MS = HOUR_MS + 5 * 60_000;

/** Job lists filter by UTC day, so a window opens on the day it starts in. */
const since = (ms: number, now: Date) => `${new Date(now.getTime() - ms).toISOString().slice(0, 10)}..`;

/** For counts with no window: without a range, a job list reads 7 days. */
const EVER = "2000-01-01..";

/** Only what a list holds. Dispatches, execution attempts, generation outcomes and image jobs have none. */
const ATTENTION: Readonly<Record<string, (now: Date) => ListLink>> = {
  render_queue_stuck: () => jobs("renders", { status: ["queued"], stuck: true }),
  // A failed variant leaves its render group failed or partial.
  render_failures: (now) => jobs("renders", { status: ["failed", "partial"], updated: since(ALERT_WINDOW_MS, now) }),
  publish_failures: (now) => jobs("posts", { status: ["failed"], updated: since(ALERT_WINDOW_MS, now) }),
  publish_delay: (now) => jobs("posts", { status: ["posted", "inbox_delivered"], updated: since(ALERT_WINDOW_MS, now) }),
  posts_need_attention: () => jobs("posts", { status: ["needs_attention"], updated: EVER }),
  source_refunds_open: () => jobs("imports", { needsRefund: true }),
  billing_attention: () => ({
    to: "/workspaces",
    search: { billingHealth: ["payment_action_required", "attention_required"] },
  }),
};

/** Null when no list shows what was counted. */
export const attentionLink = (key: string, now: Date = new Date()): ListLink | null => ATTENTION[key]?.(now) ?? null;

/** `kind` as `platform-metrics.ts` names failures. No list holds `execution:<function>` or `dub` failures. */
export function failureLink(
  kind: string,
  code: string,
  window: AdminMetricWindow,
  now: Date = new Date(),
): ListLink | null {
  const search = { ...(code === "unknown" ? {} : { q: code }), updated: since(WINDOW_MS[window], now) };
  const [family, stage] = kind.split(":");
  if (family === "render") return jobs("renders", { status: ["failed", "partial"], ...search });
  if (family === "publish") return jobs("posts", { status: ["failed"], ...search });
  if (family === "workflow" && stage) return jobs("runs", { type: [stage], status: ["failed"], ...search });
  return null;
}
