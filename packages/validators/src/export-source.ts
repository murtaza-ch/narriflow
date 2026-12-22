import { resolveDisplayGeometry } from "./source-display-geometry";
import type { SourceProbe } from "./source-probe";

const LONG_SIDE_4K_PX = 3840;
const SHORT_SIDE_4K_PX = 2160;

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
