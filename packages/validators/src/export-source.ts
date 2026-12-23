import { resolveDisplayGeometry } from "./source-display-geometry";
import type { SourceProbe } from "./source-probe";

const LONG_SIDE_4K_PX = 3840;
const SHORT_SIDE_4K_PX = 2160;

/**
 * The longest edited clip delivered in 4K, so that its render fits the 45-minute operation. Measured 2026-12-23: a 90 s
 * split layout with 17 Push ins takes 8 minutes; the heaviest HDR look takes 15 to 20 times the clip's length.
 */
export const MAX_4K_CLIP_SECONDS = 90;

/**
 * Whether a source has the pixels for a 4K export: at least 3840 px on its long
 * side or 2160 px on its short side, as displayed. Audio-only and unmeasured
 * sources do not, so an enlarged picture is never sold as 4K.
 */
export function sourceSupports4k(probe: SourceProbe | null): boolean {
  if (!probe?.video) return false;
  const { width, height } = resolveDisplayGeometry({ ...probe.video, facts: probe.facts });
  return Math.max(width, height) >= LONG_SIDE_4K_PX || Math.min(width, height) >= SHORT_SIDE_4K_PX;
}

/** Whether the displayed picture is wider than it is tall, so a tall export crops it. */
export function sourceIsWide(probe: SourceProbe | null): boolean {
  if (!probe?.video) return false;
  const { width, height } = resolveDisplayGeometry({ ...probe.video, facts: probe.facts });
  return width > height;
}

/** Why this clip cannot be delivered in 4K whatever the plan is, or null when it can. The Studio menu and
 * the export command share it, so the menu never offers a 4K that the command turns down. */
export function clip4kRefusal(facts: {
  sourceSupports4k: boolean;
  /** The clip's length as it is exported: see `clipExportDurationSec`. */
  durationSec: number;
}): "source_resolution" | "clip_length" | null {
  if (!facts.sourceSupports4k) return "source_resolution";
  // Lengths are shown in tenths of a second, so the limit is judged on the number a person sees.
  return Math.round(facts.durationSec * 10) / 10 > MAX_4K_CLIP_SECONDS ? "clip_length" : null;
}
