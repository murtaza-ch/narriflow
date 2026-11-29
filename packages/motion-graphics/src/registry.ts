import type { GraphicProgram } from "./contract";
import { commentCardProgram } from "./families/comment-card";
import { duoColumnsProgram } from "./families/duo-columns";
import { followCardProgram } from "./families/follow-card";
import { horizontalBarsProgram } from "./families/horizontal-bars";
import { metricCardProgram } from "./families/metric-card";
import { scoreGaugeProgram } from "./families/score-gauge";
import { singleProgressProgram } from "./families/single-progress";
import { subscribeCtaProgram } from "./families/subscribe-cta";
import { trendLineProgram } from "./families/trend-line";

/** Every family program, by family id. A new family is one file in `families/` and one line here. */
export const MOTION_GRAPHIC_PROGRAMS: ReadonlyMap<string, GraphicProgram> = new Map(
  [
    metricCardProgram,
    scoreGaugeProgram,
    horizontalBarsProgram,
    duoColumnsProgram,
    trendLineProgram,
    singleProgressProgram,
    followCardProgram,
    commentCardProgram,
    subscribeCtaProgram,
  ].map((program) => [program.family, program]),
);

export function motionGraphicProgram(family: string): GraphicProgram | undefined {
  return MOTION_GRAPHIC_PROGRAMS.get(family);
}
