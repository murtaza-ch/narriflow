/** Multi-face detector samples (`reframe_detect.py --multi`). Scene evidence reads them. */
import type { Seam } from "./scene-dividers";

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

/** One detector sample in `--multi` mode: zero or more faces, sorted by cx,
 *  and the frame's divider-bar edge candidates, sorted by x. */
export interface MultiFaceSample {
  t: number;
  faces: DetectedFace[];
  seams: Seam[];
}
