import type { GraphicProgram } from "./contract";
import { commentCardProgram } from "./families/comment-card";
import { horizontalBarsProgram } from "./families/horizontal-bars";
import { metricCardProgram } from "./families/metric-card";
import { trendLineProgram } from "./families/trend-line";

/** Every family program, by family id. A new family is one file in `families/` and one line here. */
export const MOTION_GRAPHIC_PROGRAMS: ReadonlyMap<string, GraphicProgram> = new Map(
  [
    metricCardProgram,
    commentCardProgram,
    horizontalBarsProgram,
    trendLineProgram,
  ].map((program) => [program.family, program]),
);

export function motionGraphicProgram(family: string): GraphicProgram | undefined {
  return MOTION_GRAPHIC_PROGRAMS.get(family);
}
