import type { MotionGraphicFamilyEntry } from "../motion-graphic";
import { commentCard } from "./comment-card";
import { imagePost } from "./image-post";
import { imageSequence } from "./image-sequence";
import { metricCard } from "./metric-card";
import { reviewCard } from "./review-card";

/**
 * Every Motion Graphic family with its templates, in library display order. A new family is one
 * file in this folder and one line here; a new template id is also appended to `ids.snapshot.json`.
 */
export const MOTION_GRAPHIC_CATALOG: readonly MotionGraphicFamilyEntry[] = [
  metricCard,
  commentCard,
  imagePost,
  reviewCard,
  imageSequence,
];
