import type { GraphicProgram } from "./contract";
import { commentCardProgram } from "./families/comment-card";
import { imagePostProgram } from "./families/image-post";
import { imageSequenceProgram } from "./families/image-sequence";
import { metricCardProgram } from "./families/metric-card";
import { reviewCardProgram } from "./families/review-card";

/** Every family program, by family id. A new family is one file in `families/` and one line here. */
export const MOTION_GRAPHIC_PROGRAMS: ReadonlyMap<string, GraphicProgram> = new Map(
  [
    metricCardProgram,
    commentCardProgram,
    reviewCardProgram,
    imagePostProgram,
    imageSequenceProgram,
  ].map((program) => [program.family, program]),
);

export function motionGraphicProgram(family: string): GraphicProgram | undefined {
  return MOTION_GRAPHIC_PROGRAMS.get(family);
}
