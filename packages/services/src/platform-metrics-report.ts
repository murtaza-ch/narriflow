import type { PrismaClient } from "@prisma/client";
import { getPrismaClient } from "@narriflow/db/client";
import { PRICING_TIER_ORDER } from "@narriflow/validators";
import { logFailure } from "./log-failure";
import { DISCORD_CONTENT_LIMIT, pingHeartbeat, postToDiscord } from "./operational-health";
import { readPlatformMetrics, type Outcomes, type Percentiles, type PlatformMetrics, type WindowMetrics } from "./platform-metrics";
import { readServiceEnvironment } from "./runtime-environment";

/** Two ways to read the platform metrics: the daily Discord summary (no customer
 * rows) and the full tables that `bun run metrics:report` prints. */

const signed = (value: number, unit = "") => `${value > 0 ? "+" : value < 0 ? "−" : "±"}${Math.abs(value)}${unit}`;
const usd = (value: number) => `$${value.toFixed(2)}`;
const percent = (value: number | null) => value === null ? "–" : `${(value * 100).toFixed(1)}%`;

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "–";
  const total = Math.round(seconds);
  if (total < 60) return `${total}s`;
  if (total < 3600) return `${Math.floor(total / 60)}m${total % 60 ? ` ${total % 60}s` : ""}`;
  return `${Math.floor(total / 3600)}h${Math.floor(total % 3600 / 60) ? ` ${Math.floor(total % 3600 / 60)}m` : ""}`;
}

/** A count and its change on the window before. */
const count = (current: number, previous: number) => `${current} (${signed(current - previous)})`;
/** A rate and its change, in percentage points. */
function rate(current: number | null, previous: number | null): string {
  if (current === null) return "–";
  return previous === null ? percent(current) : `${percent(current)} (${signed(Math.round((current - previous) * 1000) / 10, " pt")})`;
}
const succeeded = (outcomes: Outcomes) => outcomes.completed + outcomes.partial;

/** One line per measure: the last 24 hours against the day before, then the last 7
 * days against the week before. Aggregates only, so it is safe in a shared channel.
 * A 7-day figure whose rows a Free Project purge removes is marked and shows no change:
 * the week before has lost more of them, so the change would be the purge, not the trend. */
export function formatDailySummary(day: PlatformMetrics, week: PlatformMetrics): string {
  const d = day.current, dp = day.previous, w = week.current, wp = week.previous;
  const partial = new Set([...w.incomplete, ...wp.incomplete]);
  let marked = false;
  /** The 7-day part of a line: its change, or a mark when the section is incomplete. */
  const weekly = (section: string, value: string, change: string) => {
    if (!partial.has(section)) return `${value} (${change})`;
    marked = true;
    return `${value}*`;
  };
  const both = (label: string, section: string, pick: (metrics: WindowMetrics) => number) =>
    `${label}: ${count(pick(d), pick(dp))} · 7d ${weekly(section, String(pick(w)), signed(pick(w) - pick(wp)))}`;
  const weeklyRate = (section: string, kind: string) => {
    const current = w.successRate[kind] ?? null, previous = wp.successRate[kind] ?? null;
    if (current === null) return "–";
    return previous === null ? weekly(section, percent(current), "–") : weekly(section, percent(current), signed(Math.round((current - previous) * 1000) / 10, " pt"));
  };
  const job = (label: string, pick: (metrics: WindowMetrics) => Outcomes, kind: string) =>
    `${label}: ${succeeded(pick(d))} done, ${pick(d).failed} failed, ${rate(d.successRate[kind] ?? null, dp.successRate[kind] ?? null)} · 7d ${rate(w.successRate[kind] ?? null, wp.successRate[kind] ?? null)}`;
  const share = (part: number, whole: number, noun: string, value: number | null) => `${part} of ${whole} ${noun}${value === null ? "" : ` (${percent(value)})`}`;
  const failures = d.failures.slice().sort((a, b) => b.count - a.count).slice(0, 5).map(failure => `${failure.kind} \`${failure.code}\` ×${failure.count}`);
  const mrrTiers = PRICING_TIER_ORDER.filter(tier => day.mrr.byTier[tier]).map(tier => `${tier} ${usd(day.mrr.byTier[tier]!.mrrUsd)}`);
  const churnTiers = PRICING_TIER_ORDER.filter(tier => w.churn.byTier[tier]).map(tier => `${tier} ${w.churn.byTier[tier]!.leftPaid}/${w.churn.byTier[tier]!.paidAtStart}`);
  const lines = [
    `**Narriflow daily summary** · 24h to ${d.to.slice(0, 16).replace("T", " ")} UTC`,
    "_Each line: last 24h (change on the day before) · last 7 days (change on the week before)_",
    both("Signups", "signups", m => m.signups),
    `First clips: ${share(d.activation.firstClips, d.activation.signups, "signups", d.activation.firstClipsShare)} · 7d ${share(w.activation.firstClips, w.activation.signups, "signups", w.activation.firstClipsShare)}`,
    `First export: ${share(d.activation.firstExport, d.activation.signups, "signups", d.activation.firstExportShare)} · 7d ${share(w.activation.firstExport, w.activation.signups, "signups", w.activation.firstExportShare)}`,
    both("Active Workspaces", "activeWorkspaces", m => m.activeWorkspaces),
    both("Active users", "activeUsers", m => m.activeUsers),
    both("Projects", "projectsCreated", m => m.projectsCreated.total),
    both("Clips selected", "clipsSelected", m => m.clipsSelected.total),
    job("Imports", m => m.imports, "import"),
    job("Generations", m => m.generations, "generation"),
    job("Exports", m => m.exports, "export"),
    `Renders: ${d.renders.completed} done, ${d.renders.failed} failed, ${rate(d.successRate.render ?? null, dp.successRate.render ?? null)} · p90 ${formatDuration(d.renders.durationSeconds.p90)} · 7d ${weeklyRate("renders", "render")}`,
    `Posts: ${d.social.total.published} published, ${d.social.total.failed} failed · p95 delay ${formatDuration(d.social.publishDelayP95Seconds)} · 7d ${w.social.total.published} published, ${w.social.total.failed} failed`,
    both("Downloads", "downloads", m => m.downloads),
    `Time to clips: p50 ${formatDuration(d.timeToClipsSeconds.p50)}, p90 ${formatDuration(d.timeToClipsSeconds.p90)} · 7d p90 ${weekly("timeToClips", formatDuration(w.timeToClipsSeconds.p90), `was ${formatDuration(wp.timeToClipsSeconds.p90)}`)}`,
    both("Lost jobs", "lostJobs", m => m.lostJobs.deadLettered + m.lostJobs.expiredAttempts),
    `Top failures 24h: ${failures.length ? failures.join(" · ") : "none"}`,
    `Subscriptions 7d: ${w.subscriptions.new} new · ${w.subscriptions.upgraded} upgraded · ${w.subscriptions.downgraded} downgraded · ${w.subscriptions.cancelled} cancelled`,
    `Churn 7d: ${share(w.churn.leftPaid, w.churn.paidAtStart, "paid Workspaces", w.churn.rate)} left paid${churnTiers.length ? ` · ${churnTiers.join(" · ")}` : ""}`,
    `Estimated MRR: ${usd(day.mrr.totalUsd)}${mrrTiers.length ? ` (${mrrTiers.join(" · ")})` : ""}`,
    `Cost 7d${partial.has("cost") ? "*" : ""}: ${usd(w.cost.totalUsd)} · ${w.cost.costPerClipUsd.total === null ? "no clips" : `${usd(w.cost.costPerClipUsd.total)} a clip`} · margin ${w.incomplete.includes("margin") ? "est. " : ""}${usd(w.cost.marginUsd)}${w.cost.scaling.length ? "" : " · estimate, no invoice entered"}`,
    // Evaluated after every line above, so it sees each mark they set.
    `_Free Projects are deleted after 72 h; counts read live rows.${marked || partial.has("cost") ? " A 7-day figure marked * misses them and shows no change." : ""}_`,
    "Full tables: `bun run metrics:report -- --window 7d`",
  ];
  const message = lines.join("\n");
  return message.length > DISCORD_CONTENT_LIMIT ? `${message.slice(0, DISCORD_CONTENT_LIMIT - 1)}…` : message;
}

// ---------------------------------------------------------------------------
// Full tables for the terminal.

export function formatTable(header: string[], rows: Array<Array<string | number>>): string {
  const cells = [header, ...rows.map(row => row.map(String))];
  const widths = header.map((_, column) => Math.max(...cells.map(row => (row[column] ?? "").length)));
  const line = (row: string[]) => row.map((cell, column) => column === 0 ? cell.padEnd(widths[column]!) : cell.padStart(widths[column]!)).join("  ").trimEnd();
  return [line(cells[0]!), widths.map(width => "-".repeat(width)).join("  "), ...cells.slice(1).map(line)].join("\n");
}

const keys = (...records: Array<Record<string, unknown>>) => [...new Set(records.flatMap(record => Object.keys(record)))].sort();
const pct = (values: Percentiles) => [values.count, formatDuration(values.p50), formatDuration(values.p90)];

function outcomeTable(title: string, current: WindowMetrics, previous: WindowMetrics, pick: (metrics: WindowMetrics) => WindowMetrics["imports"]): string {
  const now = pick(current), before = pick(previous);
  const row = (label: string, a: Outcomes | undefined, b: Outcomes | undefined) => [label, a?.completed ?? 0, a?.partial ?? 0, a?.failed ?? 0, a?.cancelled ?? 0, b ? succeeded(b) + b.failed : 0];
  return `${title}\n${formatTable(["", "completed", "partial", "failed", "cancelled", "previous finished"], [
    row("all", now, before),
    ...keys(now.byTier, before.byTier).map(tier => row(`tier ${tier}`, now.byTier[tier], before.byTier[tier])),
    ...keys(now.bySourceType, before.bySourceType).map(source => row(`source ${source}`, now.bySourceType[source], before.bySourceType[source])),
  ])}`;
}

export function formatMetricsTables(metrics: PlatformMetrics): string {
  const c = metrics.current, p = metrics.previous;
  const pair = (label: string, a: number, b: number) => [label, a, b, signed(a - b)];
  const sections = [
    `Platform metrics, ${metrics.window}: ${c.from} to ${c.to} (previous ${p.from} to ${p.to})`,
    ...(c.incomplete.length || p.incomplete.length ? [`Past retention or the Free Project purge, so incomplete: current [${c.incomplete.join(", ")}] previous [${p.incomplete.join(", ")}]`] : []),
    `Activity\n${formatTable(["", "current", "previous", "change"], [
      pair("signups", c.signups, p.signups), pair("active Workspaces", c.activeWorkspaces, p.activeWorkspaces), pair("active users", c.activeUsers, p.activeUsers),
      pair("projects created", c.projectsCreated.total, p.projectsCreated.total), pair("imports submitted", c.importsSubmitted.total, p.importsSubmitted.total),
      pair("clips selected", c.clipsSelected.total, p.clipsSelected.total), pair("clips rendered", c.renders.completed, p.renders.completed),
      pair("renders failed", c.renders.failed, p.renders.failed), pair("downloads", c.downloads, p.downloads),
      pair("dubs completed", c.dubs.completed, p.dubs.completed), pair("dubs failed", c.dubs.failed, p.dubs.failed),
      pair("images completed", c.generatedImages.completed, p.generatedImages.completed), pair("images failed", c.generatedImages.failed, p.generatedImages.failed),
      pair("dead-lettered dispatches", c.lostJobs.deadLettered, p.lostJobs.deadLettered), pair("expired attempts", c.lostJobs.expiredAttempts, p.lostJobs.expiredAttempts),
    ])}`,
    `Activation (signups that reached it by the window's end)\n${formatTable(["", "current", "share", "previous", "share"], [
      ["signups", c.activation.signups, "", p.activation.signups, ""],
      ["first clips", c.activation.firstClips, percent(c.activation.firstClipsShare), p.activation.firstClips, percent(p.activation.firstClipsShare)],
      ["first export", c.activation.firstExport, percent(c.activation.firstExportShare), p.activation.firstExport, percent(p.activation.firstExportShare)],
    ])}`,
    `Created, by tier and source\n${formatTable(["", "projects", "imports", "clips"], [
      ...keys(c.projectsCreated.byTier, c.importsSubmitted.byTier, c.clipsSelected.byTier).map(tier => [`tier ${tier}`, c.projectsCreated.byTier[tier] ?? 0, c.importsSubmitted.byTier[tier] ?? 0, c.clipsSelected.byTier[tier] ?? 0]),
      ...keys(c.projectsCreated.bySourceType, c.importsSubmitted.bySourceType, c.clipsSelected.bySourceType).map(source => [`source ${source}`, c.projectsCreated.bySourceType[source] ?? 0, c.importsSubmitted.bySourceType[source] ?? 0, c.clipsSelected.bySourceType[source] ?? 0]),
    ])}`,
    outcomeTable("Imports", c, p, m => m.imports),
    outcomeTable("Clip generations", c, p, m => m.generations),
    outcomeTable("Exports", c, p, m => m.exports),
    `Success rate\n${formatTable(["kind", "current", "previous"], keys(c.successRate, p.successRate).map(kind => [kind, percent(c.successRate[kind] ?? null), percent(p.successRate[kind] ?? null)]))}`,
    `Social posts, by platform (published includes inbox deliveries and posts confirmed by hand)\n${formatTable(["platform", "scheduled", "published", "to inbox", "failed", "needs attention", "previous published", "previous failed"],
      keys(c.social.byPlatform, p.social.byPlatform).map(platform => {
        const now = c.social.byPlatform[platform], before = p.social.byPlatform[platform];
        return [platform, now?.scheduled ?? 0, now?.published ?? 0, now?.sentToInbox ?? 0, now?.failed ?? 0, now?.needsAttention ?? 0, before?.published ?? 0, before?.failed ?? 0];
      }))}
publish delay p95, automated direct posts: ${formatDuration(c.social.publishDelayP95Seconds)} (previous ${formatDuration(p.social.publishDelayP95Seconds)})`,
    `Timing\n${formatTable(["", "count", "p50", "p90"], [
      ["time to clips", ...pct(c.timeToClipsSeconds)], ["time to clips, previous", ...pct(p.timeToClipsSeconds)],
      ["render duration", ...pct(c.renders.durationSeconds)], ["render duration, previous", ...pct(p.renders.durationSeconds)],
      ...Object.keys(c.queueWaitSeconds).sort().map(name => [`queue wait ${name}`, ...pct(c.queueWaitSeconds[name]!)]),
    ])}`,
    `Failures by reason (top 5 per kind)\n${c.failures.length ? formatTable(["kind", "code", "count"], c.failures.map(failure => [failure.kind, failure.code, failure.count])) : "none"}`,
    `Subscriptions\n${formatTable(["", "new", "upgraded", "downgraded", "cancelled"], [
      ["all", c.subscriptions.new, c.subscriptions.upgraded, c.subscriptions.downgraded, c.subscriptions.cancelled],
      ["previous", p.subscriptions.new, p.subscriptions.upgraded, p.subscriptions.downgraded, p.subscriptions.cancelled],
      ...Object.keys(c.subscriptions.byTier).sort().map(tier => [`tier ${tier}`, c.subscriptions.byTier[tier]!.new, c.subscriptions.byTier[tier]!.upgraded, c.subscriptions.byTier[tier]!.downgraded, c.subscriptions.byTier[tier]!.cancelled]),
    ])}`,
    `Churn (paid at the window's start, not paid at its end)\n${formatTable(["tier", "paid at start", "left paid", "rate", "previous rate"], [
      ["all", c.churn.paidAtStart, c.churn.leftPaid, percent(c.churn.rate), percent(p.churn.rate)],
      ...PRICING_TIER_ORDER.filter(tier => c.churn.byTier[tier] || p.churn.byTier[tier]).map(tier => [tier, c.churn.byTier[tier]?.paidAtStart ?? 0, c.churn.byTier[tier]?.leftPaid ?? 0,
        percent(c.churn.byTier[tier]?.rate ?? null), percent(p.churn.byTier[tier]?.rate ?? null)]),
    ])}`,
    `Estimated MRR now (list prices; Stripe is the source of truth): ${usd(metrics.mrr.totalUsd)}\n${formatTable(["tier", "Workspaces", "MRR"],
      PRICING_TIER_ORDER.filter(tier => metrics.mrr.byTier[tier]).map(tier => [tier, metrics.mrr.byTier[tier]!.workspaces, usd(metrics.mrr.byTier[tier]!.mrrUsd)]))}`,
    `Cost${c.cost.scaling.length ? `, scaled to invoices ${c.cost.scaling.map(scale => `${scale.provider} ${scale.month} ×${scale.factor.toFixed(2)}`).join(", ")}` : ", estimated from rates (no invoice entered)"}\n${formatTable(["", "current", "previous", "per clip"], [
      ["compute (Modal)", usd(c.cost.modalUsd), usd(p.cost.modalUsd), c.cost.costPerClipUsd.modal === null ? "–" : usd(c.cost.costPerClipUsd.modal)],
      ["transcription", usd(c.cost.transcriptionUsd), usd(p.cost.transcriptionUsd), c.cost.costPerClipUsd.transcription === null ? "–" : usd(c.cost.costPerClipUsd.transcription)],
      ["shared invoices", usd(c.cost.sharedUsd), usd(p.cost.sharedUsd), c.cost.costPerClipUsd.shared === null ? "–" : usd(c.cost.costPerClipUsd.shared)],
      ["total", usd(c.cost.totalUsd), usd(p.cost.totalUsd), c.cost.costPerClipUsd.total === null ? "–" : usd(c.cost.costPerClipUsd.total)],
      ["no Workspace named", usd(c.cost.unattributedUsd), usd(p.cost.unattributedUsd), ""],
      ["revenue", usd(c.cost.revenueUsd), usd(p.cost.revenueUsd), ""],
      ["margin, all cost", usd(c.cost.marginUsd), usd(p.cost.marginUsd), ""],
    ])}`,
    `Margin by plan at the window's start (revenue is the window's share of list price at today's interval and seats; cost excludes "no Workspace named")\n${formatTable(["tier", "paid Workspaces", "revenue", "cost", "margin"],
      PRICING_TIER_ORDER.map(tier => c.cost.byPlan[tier]).flatMap((plan, index) => plan ? [[PRICING_TIER_ORDER[index]!, plan.workspaces, usd(plan.revenueUsd), usd(plan.costUsd), usd(plan.marginUsd)]] : []))}`,
    `Worst margin, 10 Workspaces\n${c.cost.worstWorkspaces.length ? formatTable(["Workspace", "tier", "revenue", "cost", "margin"], c.cost.worstWorkspaces.map(row => [row.workspaceId, row.tier, usd(row.revenueUsd), usd(row.costUsd), usd(row.marginUsd)])) : "none"}`,
  ];
  return sections.join("\n\n");
}

// ---------------------------------------------------------------------------

/** The daily cron's summary. Optional, like the alerts: with no `ALERT_WEBHOOK_URL` it
 * reads nothing. `SUMMARY_HEARTBEAT_URL`, when set, hears whether it was delivered. */
export async function runDailySummary(input: { scheduledAt: Date; database?: Pick<PrismaClient, "$queryRaw">; request?: typeof fetch; sleep?: (ms: number) => Promise<void> }): Promise<void> {
  const environment = readServiceEnvironment();
  const discord = environment.ALERT_WEBHOOK_URL, heartbeat = environment.SUMMARY_HEARTBEAT_URL;
  if (!discord) return;
  try {
    const database = input.database ?? getPrismaClient();
    if (!database) throw new Error("The daily summary requires a database scope");
    const day = await readPlatformMetrics(database, { window: "24h", end: input.scheduledAt });
    const week = await readPlatformMetrics(database, { window: "7d", end: input.scheduledAt });
    const delivered = await postToDiscord(discord, formatDailySummary(day, week), { request: input.request, sleep: input.sleep });
    await pingHeartbeat(heartbeat, delivered ? null : "Discord did not accept the daily summary", input.request);
  } catch (error) {
    logFailure("daily_summary_failed", error);
    await pingHeartbeat(heartbeat, "The daily summary could not be built", input.request);
  }
}
