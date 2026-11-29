import type { MotionGraphicFamilyEntry } from "../motion-graphic";
import { commentCard } from "./comment-card";
import { metricCard } from "./metric-card";
import { textPost } from "./text-post";
import { chatPair } from "./chat-pair";

/**
 * Every Motion Graphic family with its templates, in library display order. A new family is one
 * file in this folder and one line here; a new template id is also appended to `ids.snapshot.json`.
 */
export const MOTION_GRAPHIC_CATALOG: readonly MotionGraphicFamilyEntry[] = [
  metricCard,
  commentCard,
  textPost,
  chatPair,
];
