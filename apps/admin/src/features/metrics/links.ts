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

/** Job lists read 7 days unless asked; older open work needs the longest range. */
const ALL_OPEN = { updated: "365d" };

const ATTENTION: Readonly<Record<string, ListLink>> = {
  dispatch_dead_lettered: jobs("runs", { stuck: true }),
  dispatch_undelivered: jobs("runs", { stuck: true }),
  render_queue_stuck: jobs("renders", { status: ["queued"], stuck: true }),
  render_failures: jobs("renders", { status: ["failed"] }),
  attempts_expired: jobs("runs", { status: ["failed"] }),
  generation_failures: jobs("runs", { status: ["failed"] }),
  publish_failures: jobs("posts", { status: ["failed"] }),
  publish_delay: jobs("posts"),
  posts_need_attention: jobs("posts", { status: ["needs_attention"], ...ALL_OPEN }),
  source_refunds_open: jobs("imports", { needsRefund: true, ...ALL_OPEN }),
  billing_attention: { to: "/workspaces", search: { billingHealth: ["payment_action_required", "attention_required"] } },
};

/** Null when no list shows the thing, such as an image job's unknown outcome. */
export const attentionLink = (key: string): ListLink | null => ATTENTION[key] ?? null;

/** `kind` as `platform-metrics.ts` names failures: `workflow:<stage>`, `execution:<function>`, `render`, `publish` or `dub`. */
export function failureLink(kind: string, code: string, window: AdminMetricWindow): ListLink {
  const search = {
    ...(code === "unknown" ? {} : { q: code }),
    ...(window === "30d" ? { updated: "30d" } : {}),
  };
  const [family, stage] = kind.split(":");
  if (family === "render") return jobs("renders", { status: ["failed"], ...search });
  if (family === "publish") return jobs("posts", { status: ["failed"], ...search });
  if (family === "dub") return jobs("runs", { type: ["dubbing"], ...search });
  if (family === "workflow" && stage) return jobs("runs", { type: [stage], status: ["failed"], ...search });
  return jobs("runs", search);
}
