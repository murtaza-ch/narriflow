import type { MotionGraphicFamilyEntry } from "../motion-graphic";
import { commentCard } from "./comment-card";
import { horizontalBars } from "./horizontal-bars";
import { metricCard } from "./metric-card";
import { trendLine } from "./trend-line";

/**
 * Every Motion Graphic family with its templates, in library display order. A new family is one
 * file in this folder and one line here; a new template id is also appended to `ids.snapshot.json`.
 */
export const MOTION_GRAPHIC_CATALOG: readonly MotionGraphicFamilyEntry[] = [
  metricCard,
  horizontalBars,
  trendLine,
  commentCard,
];
