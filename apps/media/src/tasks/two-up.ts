/**
 * Multi-face detector samples (`reframe_detect.py --multi`) and their remap
 * onto the edited timeline. Scene evidence reads them.
 */
import { sourceToEdited } from "@narriflow/validators";
import type { ClipCutPlan } from "./cut-plan";

// ---------------------------------------------------------------------------
// Detector types (mirrors reframe_detect.py's --multi JSON output)
// ---------------------------------------------------------------------------

/** One detected face within a multi-face sample. All fields normalized 0..1
 *  and source-pixel-corrected — see reframe_detect.py's `--multi` mode. */
export interface DetectedFace {
  cx: number;
  cy: number;
  w: number;
  h: number;
  score: number;
  /** Mouth-region motion vs the previous sample (active-speaker signal) —
   *  see reframe_detect.py's "m"/"fm" doc. Absent/null on the first sample
   *  and on detector versions that predate the signal. */
  m?: number | null;
  /** Upper-face-region motion vs the previous sample — the head-motion
   *  normalizer for `m` (consumers use m/(fm+eps)). */
  fm?: number | null;
}

/** Whole-frame graphics evidence from reframe_detect.py's "content" field. */
export interface FrameContent {
  /** Share of non-flat pixels that are hard edges. */
  edge: number;
  /** Frame area covered by text-line shaped components. */
  text: number;
}

/** One detector sample in `--multi` mode: zero or more faces, sorted by cx. */
export interface MultiFaceSample {
  t: number;
  faces: DetectedFace[];
  /** Absent on detector output that predates the signal. */
  content?: FrameContent;
}

/**
 * Drops detector samples inside a deleted range and remaps the rest from
 * elapsed uncut-source seconds (what `reframe_detect.py` emits) onto the
 * edited timeline, as one flat time-sorted list.
 */
export function remapMultiFaceSamplesForCutPlan(
  samples: MultiFaceSample[],
  cutPlan: ClipCutPlan,
  clipStartSec: number,
): MultiFaceSample[] {
  if (cutPlan.isUncut) return samples;

  const out: MultiFaceSample[] = [];
  for (const sample of samples) {
    const sourceSec = clipStartSec + sample.t;
    const segment = cutPlan.segments.find(
      (s) => sourceSec >= s.sourceStartSec && sourceSec <= s.sourceEndSec,
    );
    if (!segment) continue; // inside a cut (or outside the window)
    out.push({ ...sample, t: sourceToEdited(cutPlan.map, sourceSec) });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}
