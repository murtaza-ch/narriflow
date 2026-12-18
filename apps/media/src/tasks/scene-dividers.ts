/** One straight vertical edge in one sampled frame, as `reframe_detect.py`
 * emits it: `x` as a fraction of the frame width, `h` the fraction of the frame
 * height it covers. */
export interface Seam {
  x: number;
  h: number;
}

/** A full-height divider bar between composited camera panels: its centre and
 * width (between its two edges) as fractions of the frame width. */
export interface Divider {
  x: number;
  w: number;
}

export const DIVIDER_POLICY = {
  /** A seam counts when it covers at least this much of the frame height. The
   * jaAI split-screen's panels are 0.77 of the height under a banner. */
  minSeamHeight: 0.75,
  /** An edge is a divider only when it is in at least this share of the shot's samples. */
  minPersistence: 0.8,
  /** Seams within this distance of an edge's position are the same edge. */
  jitter: 0.004,
  /** Persistent edges whose span stays within this distance merge into one divider:
   * a dark or coloured gap between two panels shows as two close edges. A lone
   * persistent edge is not a divider: its bar partner did not persist. */
  mergeSpan: 0.02,
} as const;

/** Absorbs float error in the tolerance comparisons (0.499 − 0.495 > 0.004 in binary). */
const EPSILON = 1e-9;

/**
 * The dividers of one shot, from every sample's seams and the shot's subjects.
 *
 * - A seam shorter than `minSeamHeight` is ignored.
 * - An edge persists when one of its seams sits within `jitter` of the same x
 *   in at least `minPersistence` of the shot's samples; a sample without seams
 *   still counts against it. Edges are found greedily, the best supported
 *   first, and placed at the median of their seams.
 * - Persistent edges spanning at most `mergeSpan` merge into one `{x, w}`; a
 *   group of one edge is dropped. The detector emits only the two edges of a
 *   flat bar, so a lone edge means the bar did not hold for the shot (on the
 *   calibration sources: a book spine's shadow between two cover faces).
 * - A divider is kept only when it lies between two subjects: some subject
 *   centre left of it and some right of it. A door frame or slide border with
 *   nobody on one side is not a divider. The caller decides what a subject is.
 */
export function shotDividers(
  sampleSeams: readonly (readonly Seam[])[],
  subjectCxs: readonly number[],
  policy: typeof DIVIDER_POLICY = DIVIDER_POLICY,
): Divider[] {
  const n = sampleSeams.length;
  if (n === 0 || subjectCxs.length < 2) return [];
  const remaining: number[][] = sampleSeams.map((seams) => seams.filter((seam) => seam.h >= policy.minSeamHeight).map((seam) => seam.x));
  const needed = policy.minPersistence * n;
  const edges: number[] = [];
  for (;;) {
    let best: Match[] = [];
    for (const candidate of [...new Set(remaining.flat())].sort((a, b) => a - b)) {
      const first = supportAt(remaining, candidate, policy.jitter);
      // Re-centre once on the matched seams' median so jitter on either side counts.
      const refined = supportAt(remaining, median(first.map((match) => match.x)), policy.jitter);
      const better = refined.length > first.length ? refined : first;
      if (better.length > best.length) best = better;
    }
    if (best.length === 0 || best.length < needed) break;
    edges.push(median(best.map((match) => match.x)));
    // Only the matched seams leave, so a thin bar's other edge keeps its own.
    for (const { sample, x } of best) remaining[sample]!.splice(remaining[sample]!.indexOf(x), 1);
  }
  edges.sort((a, b) => a - b);

  const dividers: Divider[] = [];
  let start = 0;
  for (let index = 1; index <= edges.length; index++) {
    if (index < edges.length && edges[index]! - edges[start]! <= policy.mergeSpan + EPSILON) continue;
    const lo = edges[start]!, hi = edges[index - 1]!;
    if (index - start >= 2) dividers.push({ x: round((lo + hi) / 2), w: round(hi - lo) });
    start = index;
  }
  return dividers.filter(({ x, w }) => subjectCxs.some((cx) => cx < x - w / 2) && subjectCxs.some((cx) => cx > x + w / 2));
}

interface Match {
  sample: number;
  x: number;
}

/** Samples with a seam within `jitter` of `centre`: the nearest seam of each. */
function supportAt(sampleXs: readonly (readonly number[])[], centre: number, jitter: number): Match[] {
  const matched: Match[] = [];
  for (const [sample, xs] of sampleXs.entries()) {
    let nearest: number | null = null;
    for (const x of xs) if (Math.abs(x - centre) <= jitter + EPSILON && (nearest === null || Math.abs(x - centre) < Math.abs(nearest - centre))) nearest = x;
    if (nearest !== null) matched.push({ sample, x: nearest });
  }
  return matched;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
