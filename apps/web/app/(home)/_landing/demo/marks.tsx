import Link from "next/link";
import type { ReactNode } from "react";
import { ROUTES } from "../routes";
import type { PlanTagInfo } from "../types";
import "./demo.css";

/** `m:ss`, or `h:mm:ss` from an hour up. Negative values clamp to 0. */
export function formatTimecode(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/**
 * A time ruler from `from` to `to` seconds with a label every `step`
 * seconds and `ticks` minor ticks between labels (default 4). Labels are
 * `clock` (`0:00`, default) or `seconds` (`0`, `1s`, `2s`, like Morphic's
 * footer). Positions are percentages, so it stretches to its container.
 * Ticks use `--lp-text-4` (decorative), labels `--lp-text-2`.
 */
export function Ruler({
  from,
  to,
  step,
  ticks = 4,
  format = "clock",
  className,
}: {
  from: number;
  to: number;
  step: number;
  ticks?: number;
  format?: "clock" | "seconds";
  className?: string;
}) {
  const span = Math.max(1e-6, to - from);
  const labels: number[] = [];
  for (let t = from; t <= to + 1e-6; t += step) labels.push(Math.round(t * 1000) / 1000);
  const minor: number[] = [];
  const minorStep = step / (ticks + 1);
  for (let t = from; t <= to + 1e-6; t += minorStep) minor.push(Math.round(t * 1000) / 1000);
  const text = (t: number) => (format === "seconds" ? (t === 0 ? "0" : `${t}s`) : formatTimecode(t));

  return (
    <div className={className ? `lp-ruler ${className}` : "lp-ruler"} aria-hidden="true">
      {minor.map((t) => (
        <span key={`t${t}`} className="lp-ruler__tick" style={{ left: `${((t - from) / span) * 100}%` }} />
      ))}
      {labels.map((t) => (
        <span key={`l${t}`} className="lp-ruler__label lp-mono" style={{ left: `${((t - from) / span) * 100}%` }}>
          {text(t)}
        </span>
      ))}
    </div>
  );
}

/** A virality score chip: black tabular number on `--lp-sample-yellow` (sample content, not UI state). */
export function ScoreChip({ score, className }: { score: number; className?: string }) {
  return (
    <span className={className ? `lp-score lp-mono ${className}` : "lp-score lp-mono"} title={`Virality score ${score}`}>
      {score}
    </span>
  );
}

/** A Geist Mono timecode. `value` in seconds is formatted with `formatTimecode`; a string shows as given. */
export function Timecode({ value, className }: { value: number | string; className?: string }) {
  return (
    <span className={className ? `lp-timecode lp-mono ${className}` : "lp-timecode lp-mono"}>
      {typeof value === "number" ? formatTimecode(value) : value}
    </span>
  );
}

/**
 * The small tag on a plan-gated feature (spec 1.3). `feature` is resolved on
 * the server (`planTags[feature]` from `page.tsx`: tier from
 * `lowestTierWithFeature`, name from `PLAN_CATALOG`), so client components
 * never import the catalog. Links to `#pricing`. Renders nothing when every
 * plan (or no plan) has the feature. Works in server and client components.
 */
export function PlanTag({ feature, className }: { feature: PlanTagInfo; className?: string }) {
  if (!feature.tier || feature.tier === "free" || !feature.name) return null;
  return (
    <Link
      href={ROUTES.pricing}
      className={className ? `lp-plan-tag ${className}` : "lp-plan-tag"}
      aria-label={`Included from the ${feature.name} plan`}
    >
      {feature.name}
    </Link>
  );
}

/**
 * The Morphic two-tone section heading: `first` in `--lp-text`, `second` in
 * `--lp-text-3` on its own line. Pass `id` for `aria-labelledby`.
 */
export function TwoToneHeading({
  first,
  second,
  as: Tag = "h2",
  id,
  className,
}: {
  first: ReactNode;
  second: ReactNode;
  as?: "h1" | "h2" | "h3";
  id?: string;
  className?: string;
}) {
  return (
    <Tag id={id} className={className ? `lp-h2 ${className}` : "lp-h2"}>
      <span className="lp-h2__first">{first}</span> <span className="lp-h2__second">{second}</span>
    </Tag>
  );
}
