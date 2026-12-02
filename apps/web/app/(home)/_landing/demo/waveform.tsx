import type { CSSProperties } from "react";
import "./demo.css";

/** A seeded PRNG (mulberry32) from a number or string seed. Same sequence on server and client. */
export function seededRandom(seed: number | string): () => number {
  let state = typeof seed === "number" ? seed >>> 0 : 2166136261;
  if (typeof seed === "string") {
    for (let i = 0; i < seed.length; i++) state = Math.imul(state ^ seed.charCodeAt(i), 16777619) >>> 0;
  }
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bar heights (0.12..1, three decimals) shaped like speech: a smoothed random
 * walk with syllable-scale jitter. Deterministic for a seed.
 */
export function waveformBars(seed: number | string, bars: number): number[] {
  const random = seededRandom(seed);
  const heights: number[] = [];
  let level = 0.55;
  for (let i = 0; i < bars; i++) {
    level += (random() - 0.5) * 0.35;
    level = Math.min(0.95, Math.max(0.25, level));
    const jitter = 0.55 + random() * 0.45;
    heights.push(Math.round(Math.min(1, Math.max(0.12, level * jitter)) * 1000) / 1000);
  }
  return heights;
}

export type WaveformProps = {
  seed: number | string;
  /** Number of bars. */
  bars: number;
  /** 0..1: bars left of this are "played" (full opacity), the rest dim. Omit for all full. */
  progress?: number;
  /**
   * Silences as [from, to] fractions of the strip (0..1). Their bars are
   * flattened and carry `data-cut`, so a section can collapse or mark them.
   */
  cuts?: ReadonlyArray<readonly [number, number]>;
  className?: string;
  style?: CSSProperties;
};

/**
 * Deterministic audio bars from a seed (identical markup on server and
 * client). Bars are spans scaled with `transform: scaleY(var(--h))` inside
 * a flex row; give the component a height (default 48px). Colour follows
 * `currentColor`. Works in server and client components.
 */
export function Waveform({ seed, bars, progress, cuts, className, style }: WaveformProps) {
  const heights = waveformBars(seed, bars);
  return (
    <div className={className ? `lp-wave ${className}` : "lp-wave"} style={style} aria-hidden="true">
      {heights.map((h, i) => {
        const at = (i + 0.5) / bars;
        const cut = cuts?.some(([from, to]) => at >= from && at <= to) ?? false;
        const played = progress === undefined || at <= progress;
        return (
          <span
            key={i}
            className="lp-wave__bar"
            data-cut={cut ? "" : undefined}
            data-dim={played ? undefined : ""}
            style={{ "--h": cut ? 0.06 : h } as CSSProperties}
          />
        );
      })}
    </div>
  );
}
